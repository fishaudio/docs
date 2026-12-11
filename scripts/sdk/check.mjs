// Fails when overlay.yaml and sdk.yaml do not cover the committed spec, when the
// webhook payloads do not match the examples in the docs, or when an SDK cannot
// be written from them.

import { readFileSync } from "node:fs";
import { loadContract } from "./contract.mjs";
import { go } from "./go.mjs";
import { python } from "./python.mjs";
import { typescript } from "./typescript.mjs";
import { checkWebhookExamples } from "./webhook-examples.mjs";

const { model, problems } = loadContract();
const page = new URL("../../agents/monitor/webhooks.mdx", import.meta.url);
checkWebhookExamples(readFileSync(page, "utf8"), model, problems);
// With a problem in the model, what the emitters say would only repeat it.
for (const emit of problems.length ? [] : [python, typescript, go]) {
  try {
    emit(model);
  } catch (error) {
    problems.push(`${emit.name}: ${error.message}`);
  }
}

for (const problem of problems) console.error(`- ${problem}`);
console.log(
  `${model.operations.length} operations, ${model.types.length} types, ` +
    `${model.webhooks.length} webhooks, ${problems.length} problems`
);
process.exit(problems.length ? 1 : 0);
