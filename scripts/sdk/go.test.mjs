import assert from "node:assert/strict";
import { test } from "node:test";
import { loadContract } from "./contract.mjs";
import { comment, go, plainCode } from "./go.mjs";

const { model } = loadContract();
const files = go(model);
const types = files.get("agents_types.go");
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

test("each credential of a response is tagged sensitive, and nothing else", () => {
  const tagged = [...types.matchAll(/^type (\w+) struct \{\n([\s\S]*?)^\}/gm)].flatMap(
    ([, name, body]) =>
      [...body.matchAll(/^\t(\w+) .*fishaudio:"sensitive"/gm)].map(m => `${name}.${m[1]}`)
  );
  assert.deepEqual(tagged.toSorted(), [
    "AgentBackgroundSoundPreview.URL",
    "AgentSessionListenToken.Token",
    "AgentSessionRecordingTrack.URL",
    "AgentSessionToken.Token",
    "AgentToolSigningSecret.Secret",
  ]);
});

test("every generated struct and union prints through formatObject or formatUnion", () => {
  const structs = [...all.matchAll(/^type (\w+) struct \{/gm)].map(m => m[1]);
  const services = structs.filter(n => n.endsWith("Service"));
  const objects = structs.filter(n => !n.endsWith("Service"));
  assert.ok(objects.length > 100);
  for (const name of objects) {
    const unions = all.includes(`func (u ${name}) Format(f fmt.State, verb rune) {\n\tformatUnion(f, verb, u, `);
    const object = all.includes(
      `func (t ${name}) Format(f fmt.State, verb rune) { formatObject(f, verb, t) }`
    );
    assert.ok(unions !== object, `${name}: one Format through formatObject or formatUnion`);
  }
  for (const name of services) {
    assert.ok(all.includes(`func (s ${name}) Format(f fmt.State, _ rune) {`), name);
  }
  // The union's Format names each member, so none is printed raw.
  const union = types.match(/func \(u AgentSessionItem\) Format[\s\S]*?\n\}/)[0];
  for (const member of ["OfMessage", "OfToolCall", "OfTransfer", "OfToolResult"]) {
    assert.ok(union.includes(`u.${member}`), member);
  }
});
