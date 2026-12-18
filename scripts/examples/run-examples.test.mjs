// The cleanup of the voices the examples create: what it deletes, what it
// leaves, and what it says when the API will not delete one. And which code a
// fragment runs after (the prelude, or its page's `example: setup` block).
//   node --test scripts/examples/run-examples.test.mjs
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

process.env.EXAMPLES_API_RETRY_MS = "1";
process.env.FISH_API_KEY = "test-key";
const { deleteVoice, deleteTaggedVoices, extractExamples, isFragment } =
  await import("./run-examples.mjs");

const realFetch = globalThis.fetch;
const realLog = console.log;
afterEach(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
});

// Answers each request with the next of `replies` for its method; records
// every request.
function fakeApi(replies) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    calls.push({ method, url: String(url) });
    const next = replies[method].shift();
    if (next instanceof Error) throw next;
    const { status = 200, body = "", headers = {} } = next ?? {};
    return new Response(
      typeof body === "string" ? body : JSON.stringify(body),
      {
        status,
        headers,
      }
    );
  };
  return calls;
}

const voice = {
  _id: "0123456789abcdef0123456789abcdef",
  title: "My Voice [examples 1a2b3c4d]",
};

test("a delete answered 429 waits once and succeeds", async () => {
  const calls = fakeApi({
    DELETE: [{ status: 429 }, { status: 200 }],
  });
  assert.equal(await deleteVoice(voice), null);
  assert.equal(calls.length, 2);
});

test("a second 429 means the quota is spent: no more deletes are sent", async () => {
  const calls = fakeApi({
    DELETE: [
      { status: 429, body: "Model delete rate limit exceeded" },
      { status: 429, body: "Model delete rate limit exceeded" },
    ],
  });
  const state = {};
  const first = await deleteVoice(voice, state);
  assert.equal(first.quota, true);
  assert.match(first.why, /^HTTP 429 Model delete rate limit/);
  const second = await deleteVoice(voice, state);
  assert.equal(second.quota, true);
  assert.equal(calls.length, 2);
});

test("a Retry-After over a minute is not waited for", async () => {
  const calls = fakeApi({
    DELETE: [
      { status: 429, body: "Model delete rate limit exceeded", headers: { "Retry-After": "1800" } },
    ],
  });
  const started = Date.now();
  const res = await deleteVoice(voice);
  assert.equal(res.quota, true);
  assert.equal(calls.length, 1);
  assert.ok(Date.now() - started < 5_000);
});

test("a delete that keeps failing says why, after five tries", async () => {
  const calls = fakeApi({
    DELETE: Array.from({ length: 5 }, () => ({ status: 503, body: "busy" })),
  });
  const res = await deleteVoice(voice);
  assert.match(res.why, /^HTTP 503 busy/);
  assert.equal(res.quota, false);
  assert.equal(calls.length, 5);
});

test("a refused delete is not tried again and says why", async () => {
  const calls = fakeApi({
    DELETE: [{ status: 403, body: '{"message":"Permission denied"}' }],
  });
  const res = await deleteVoice(voice);
  assert.match(res.why, /^HTTP 403 .*Permission denied/);
  assert.equal(res.quota, false);
  assert.equal(calls.length, 1);
});

test("a voice already gone counts as deleted", async () => {
  fakeApi({ DELETE: [{ status: 404 }] });
  assert.equal(await deleteVoice(voice), null);
});

test("Retry-After sets the wait", async () => {
  // With the base wait raised to a minute, only Retry-After: 0 keeps this fast.
  process.env.EXAMPLES_API_RETRY_MS = "60000";
  try {
    const calls = fakeApi({
      DELETE: [
        { status: 429, headers: { "Retry-After": "0" } },
        { status: 200 },
      ],
    });
    const started = Date.now();
    assert.equal(await deleteVoice(voice), null);
    assert.equal(calls.length, 2);
    assert.ok(Date.now() - started < 5_000);
  } finally {
    process.env.EXAMPLES_API_RETRY_MS = "1";
  }
});

test("a run deletes only its own voices; a spent quota is returned as such", async () => {
  const old = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
  const now = new Date().toISOString();
  const items = [
    { _id: "a".repeat(32), title: "Mine [examples 1a2b3c4d]", created_at: now },
    { _id: "b".repeat(32), title: "Mine too [examples 1a2b3c4d]", created_at: now },
    { _id: "c".repeat(32), title: "Another run [examples 99999999]", created_at: now },
    { _id: "d".repeat(32), title: "Left over [examples 88888888]", created_at: old },
    { _id: "e".repeat(32), title: "Someone's [examples 1a2b3c4d] copy", created_at: old },
    { _id: "f".repeat(32), title: "Someone's voice", created_at: old },
  ];
  const calls = fakeApi({
    GET: [{ body: { items } }],
    // a deleted; b 429, waits, 429 again: quota spent.
    DELETE: [
      { status: 200 },
      { status: 429, body: "Model delete rate limit exceeded" },
      { status: 429, body: "Model delete rate limit exceeded" },
    ],
  });
  const lines = [];
  console.log = line => lines.push(line);
  const left = await deleteTaggedVoices("[examples 1a2b3c4d]");
  const deleted = calls
    .filter(c => c.method === "DELETE")
    .map(c => c.url.slice(-32)[0]);
  assert.deepEqual(deleted, ["a", "b", "b"]);
  assert.deepEqual(left.map(v => [v._id[0], v.mine, v.quota]), [["b", true, true]]);
  assert.ok(lines.some(l => l.includes("Could not delete") && l.includes("HTTP 429")));
});

test("the sweep deletes only stale tagged voices, at most max", async () => {
  const old = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
  const now = new Date().toISOString();
  const items = [
    { _id: "a".repeat(32), title: "Fresh [examples 1a2b3c4d]", created_at: now },
    { _id: "b".repeat(32), title: "Old [examples 88888888]", created_at: old },
    { _id: "c".repeat(32), title: "Old too [examples 77777777]", created_at: old },
  ];
  const calls = fakeApi({ GET: [{ body: { items } }], DELETE: [{ status: 200 }] });
  console.log = () => {};
  const left = await deleteTaggedVoices(null, { max: 1 });
  assert.deepEqual(
    calls.filter(c => c.method === "DELETE").map(c => c.url.slice(-32)[0]),
    ["b"]
  );
  assert.deepEqual(left, []);
});

test("a 429 that is not the delete quota fails", async () => {
  fakeApi({
    DELETE: [
      { status: 429 },
      { status: 429, body: "IP rate limit exceeded", headers: { "Retry-After": "120" } },
    ],
  });
  const res = await deleteVoice(voice);
  assert.equal(res.quota, false);
  assert.match(res.why, /^HTTP 429 IP rate limit/);
});

test("past the cleanup budget, the rest are not tried and fail", async () => {
  const now = new Date().toISOString();
  const items = [
    { _id: "a".repeat(32), title: "Mine [examples 1a2b3c4d]", created_at: now },
  ];
  const calls = fakeApi({ GET: [{ body: { items } }], DELETE: [] });
  console.log = () => {};
  const left = await deleteTaggedVoices("[examples 1a2b3c4d]", { budgetMs: -1 });
  assert.equal(calls.filter(c => c.method === "DELETE").length, 0);
  assert.deepEqual(left.map(v => [v.mine, v.quota]), [[true, false]]);
});

// A page that sets up another provider's client once: its later fragments run
// after that block, not after the Fish Audio prelude.
test("a fragment runs after the setup block of its language", () => {
  const page = [
    "{/* example: setup */}",
    "",
    "```python",
    "client = OpenAI()",
    "```",
    "",
    "{/* example: setup */}",
    "```javascript",
    "const client = new OpenAI();",
    "```",
    "",
    "```python",
    "client.audio.speech.create()",
    "```",
    "",
    "```ts",
    "await client.models.list();",
    "```",
    "",
    "```go",
    "client.TTS.Convert(ctx, nil)",
    "```",
  ].join("\n");
  const [setupPy, setupJs, py, ts, go] = extractExamples("page.mdx", page);
  assert.equal(setupPy.setup, null);
  assert.equal(setupJs.setup, null);
  assert.equal(py.setup, "client = OpenAI()");
  assert.equal(py.setupLine, 3);
  assert.ok(isFragment(py));
  // A TypeScript block needs a TypeScript setup block: a JavaScript one is
  // not valid where types are, and the other way round.
  assert.equal(ts.setup, null);
  assert.equal(go.setup, null);
});

test("a fragment before any setup block keeps the prelude", () => {
  const page = [
    "```python",
    "client.tts.convert(text='Hi')",
    "```",
    "{/* example: setup */}",
    "```python",
    "client = OpenAI()",
    "```",
  ].join("\n");
  const [before] = extractExamples("page.mdx", page);
  assert.equal(before.setup, null);
});

test("example: setup on a Go or shell block is a bad marker", () => {
  for (const lang of ["go", "bash"]) {
    const [ex] = extractExamples(
      "page.mdx",
      `{/* example: setup */}\n\`\`\`${lang}\ncurl https://api.fish.audio/v1/tts\n\`\`\``
    );
    assert.match(ex.markerError, /setup works for Python/);
  }
});

test("a block that uses a name the setup defines is a fragment", () => {
  const page = [
    "{/* example: setup */}",
    "```python",
    "from acme import init",
    "provider = init()",
    "```",
    "```python",
    "provider.run()",
    "```",
    "{/* example: setup */}",
    "```ts",
    'import { Acme } from "acme";',
    "const acme = new Acme();",
    "```",
    "```ts",
    "await acme.run();",
    "```",
    "```ts",
    'import { Acme } from "acme";',
    "const other = new Acme();",
    "```",
  ].join("\n");
  const [, py, , ts, whole] = extractExamples("page.mdx", page);
  assert.ok(isFragment(py));
  assert.ok(isFragment(ts));
  assert.ok(!isFragment(whole));
});
