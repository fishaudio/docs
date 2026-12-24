// Fails when overlay.yaml and sdk.yaml do not cover the committed spec, when the
// webhook payloads do not match the examples in the docs, when an SDK cannot be
// written from them, or when it would lose a name of its last release.

import { readFileSync } from "node:fs";
import { loadContract } from "./contract.mjs";
import { go } from "./go.mjs";
import { python } from "./python.mjs";
import { lost, release } from "./released.mjs";
import { typescript } from "./typescript.mjs";
import { checkWebhookExamples } from "./webhook-examples.mjs";

const { model, problems } = loadContract();
const page = new URL("../../agents/monitor/webhooks.mdx", import.meta.url);
checkWebhookExamples(readFileSync(page, "utf8"), model, problems);
// With a problem in the model, what the emitters say would only repeat it.
const found = (problems.length ? [] : [python, typescript, go]).map(async emit => {
  try {
    const last = await release(emit.name);
    return await lost(emit.name, last, emit(model, { released: last.shapes }), model.breaks);
  } catch (error) {
    return [`${emit.name}: ${error.message}`];
  }
});
problems.push(...(await Promise.all(found)).flat());

for (const problem of problems) console.error(`- ${problem}`);
console.log(
  `${model.operations.length} operations, ${model.types.length} types, ` +
    `${model.webhooks.length} webhooks, ${problems.length} problems`
);
process.exit(problems.length ? 1 : 0);
