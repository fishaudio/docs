import assert from "node:assert/strict";
import { test } from "node:test";
import { loadContract } from "./contract.mjs";
import { comment, go, plainCode } from "./go.mjs";

const { model } = loadContract();
const files = go(model);
const all = [...files.values()].join("\n");
// The lines of every doc comment in the generated files.
const comments = all
  .split("\n")
  .filter(line => /^\s*\/\//.test(line))
  .join("\n");

test("a doc comment keeps a code span's text without its backticks", () => {
  assert.equal(
    plainCode("Use `GET /v1/agent/templates` with `template`."),
    "Use GET /v1/agent/templates with template."
  );
  // A span the line wrap would cut is joined before the wrap.
  assert.equal(
    comment(`${"word ".repeat(14)}\`POST /v1/agent/agents/{agent_id}/config\` here`),
    `// ${"word ".repeat(13)}word POST\n// /v1/agent/agents/{agent_id}/config here\n`
  );
  // Text without a closing backtick and fenced blocks stay as written.
  assert.equal(plainCode("a ` b"), "a ` b");
  const fenced = "Before `x`.\n\n```go\nv := `raw`\n```\n\nAfter `y`.";
  assert.equal(plainCode(fenced), "Before x.\n\n```go\nv := `raw`\n```\n\nAfter y.");
});

test("no generated doc comment shows a markdown backtick", () => {
  assert.match(comments, /GET \/v1\/agent\/templates/);
  assert.doesNotMatch(comments, /`/);
});
