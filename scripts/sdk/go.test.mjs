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
    "AgentLLMCustomConfig.APIKey",
    "AgentLLMCustomConfig.Headers",
    "AgentLLMCustomConfigRedacted.Headers",
    "AgentSessionListenToken.Token",
    "AgentSessionRecordingTrack.URL",
    "AgentSessionToken.Token",
    "AgentToolSigningSecret.Secret",
    "AgentToolTestResult.ResponseHeaders",
    "AgentTransferDestination.Headers",
    "AgentTransferDestinationPatch.AuthPassword",
    "AgentTransferDestinationPatch.Headers",
    "ConversationInitWebhookPayload.Secret",
    "PhoneNumber.TerminationHeaders",
    "PhoneNumberSummary.TerminationHeaders",
    "PostCallWebhookPayload.Secret",
    "ToolHeader.Value",
    "WhatsAppAccount.WebhookVerifyToken",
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

test("every type that holds a credential, at any depth, has LogValue, and no other", () => {
  // What each struct names in its fields, and each union in its members,
  // read from the generated text.
  const uses = new Map();
  const secret = new Set();
  for (const [, name, body] of types.matchAll(/^type (\w+) struct \{\n([\s\S]*?)^\}/gm)) {
    const names = new Set();
    for (const [, go, tags] of body.matchAll(/^\t\w+ (\S+) `([^`]*)`/gm)) {
      for (const n of go.match(/\b[A-Z]\w*/g) ?? []) names.add(n);
      if (tags.includes('fishaudio:"sensitive"')) secret.add(name);
    }
    for (const [, member] of body.matchAll(/^\tOf\w+ \*(\w+)$/gm)) names.add(member);
    uses.set(name, names);
  }
  const holders = new Set(secret);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [name, names] of uses)
      if (!holders.has(name) && [...names].some(n => holders.has(n))) {
        holders.add(name);
        grew = true;
      }
  }
  const logged = [...types.matchAll(/^func \((\w) (\w+)\) LogValue\(\) slog\.Value \{ return slog\.StringValue\(fmt\.Sprintf\("%\+v", \1\)\) \}$/gm)].map(
    m => m[2]
  );
  assert.deepEqual(logged.toSorted(), [...holders].toSorted());
  // Nested in a slice (Tracks) and in an Opt of a slice (Transfers).
  for (const name of ["AgentSessionRecording", "AgentSessionTransferRecording", "AgentSessionToken"])
    assert.ok(holders.has(name), name);
  assert.equal([...all.matchAll(/\) LogValue\(\)/g)].length, logged.length);
});

test("campaign export sends a text operation and returns a string", () => {
  const source = files.get("agents_campaigns.go");
  assert.match(source, /Export\(.*\) \(string, error\)/);
  assert.match(source, /\/export",[^)]*text: true/);
});

test("a knowledge source file stays required; a web page has CreateFromURL", () => {
  const body = name =>
    types.match(new RegExp(`^type ${name} struct \\{\\n([\\s\\S]*?)^\\}`, "m"))[1];
  assert.match(body("KnowledgeSourcesCreateParams"), /^\tSource +File +`form:"source"`$/m);
  assert.doesNotMatch(body("KnowledgeSourcesCreateParams"), /URL|RefreshFrequency/);
  assert.match(body("KnowledgeSourcesCreateFromURLParams"), /^\tURL +string +`form:"url"`$/m);
  assert.doesNotMatch(body("KnowledgeSourcesCreateFromURLParams"), /File/);
  assert.match(
    all,
    /func \(s \*AgentsKnowledgeSourcesService\) CreateFromURL\(ctx context\.Context, params \*KnowledgeSourcesCreateFromURLParams/
  );
  assert.match(all, /use\s+(\/\/ )?CreateFromURL\./);
  // The URL rule is on CreateFromURL alone; Create sends as on main.
  const method = name => {
    const at = all.indexOf(`func (s *AgentsKnowledgeSourcesService) ${name}(`);
    return all.slice(at, all.indexOf("\n}\n", at));
  };
  assert.match(method("CreateFromURL"), /only: +&formOnly\{require: \[\]string\{"url"\}, refuse: \[\]string\{"source"\}\}/);
  assert.doesNotMatch(method("Create"), /only:/);
  assert.match(method("Create"), /body: +"multipart"/);
});

test("a refresh frequency read from a response goes into a request as it is", () => {
  // The requests take a plain string (Opt[string]), as in v1.14.0; the two
  // response enums are aliases of string, every other enum a type of its own.
  for (const name of ["KnowledgeSourceRefreshFrequency", "KnowledgeSourceSummaryRefreshFrequency"])
    assert.match(types, new RegExp(`^type ${name} = string$`, "m"));
  assert.equal(types.match(/^type \w+ = string$/gm).length, 2);
  for (const params of ["KnowledgeSourcesCreateFromURLParams", "KnowledgeSourcesUpdateParams"])
    assert.match(
      types.match(new RegExp(`^type ${params} struct \\{\\n([\\s\\S]*?)^\\}`, "m"))[1],
      /^\tRefreshFrequency Opt\[string\] `form:"refresh_frequency"`$/m
    );
});
