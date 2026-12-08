// Fails when overlay.yaml and sdk.yaml do not cover the committed spec, or
// when the webhook payloads do not match the examples in the docs.

import { readFileSync } from "node:fs";
import { loadContract } from "./contract.mjs";
import { checkWebhookExamples } from "./webhook-examples.mjs";

const { model, problems } = loadContract();
const page = new URL("../../agents/monitor/webhooks.mdx", import.meta.url);
checkWebhookExamples(readFileSync(page, "utf8"), model, problems);

for (const problem of problems) console.error(`- ${problem}`);
console.log(
  `${model.operations.length} operations, ${model.types.length} types, ` +
    `${model.webhooks.length} webhooks, ${problems.length} problems`
);
process.exit(problems.length ? 1 : 0);
