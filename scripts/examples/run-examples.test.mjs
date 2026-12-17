// The cleanup of the voices the examples create: what it deletes, what it
// leaves, and what it says when the API will not delete one.
//   node --test scripts/examples/run-examples.test.mjs
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

process.env.EXAMPLES_API_RETRY_MS = "1";
process.env.FISH_API_KEY = "test-key";
const { deleteVoice, deleteTaggedVoices } = await import("./run-examples.mjs");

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

test("only the run's own voices and stale tagged ones are deleted, the run's first; a spent quota is returned as such", async () => {
  const old = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
  const now = new Date().toISOString();
  const items = [
    { _id: "a".repeat(32), title: "Mine [examples 1a2b3c4d]", created_at: now },
    {
      _id: "b".repeat(32),
      title: "Mine too [examples 1a2b3c4d]",
      created_at: now,
    },
    {
      _id: "c".repeat(32),
      title: "Another run [examples 99999999]",
      created_at: now,
    },
    {
      _id: "d".repeat(32),
      title: "Left over [examples 88888888]",
      created_at: old,
    },
    {
      _id: "e".repeat(32),
      title: "Someone's [examples 1a2b3c4d] copy",
      created_at: old,
    },
    { _id: "f".repeat(32), title: "Someone's voice", created_at: old },
  ];
  const calls = fakeApi({
    GET: [{ body: { items } }],
    // a deleted; b 429, waits, 429 again: quota spent, d is not tried.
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
  assert.deepEqual(
    left.map(v => [v._id[0], v.mine, v.quota]),
    [
      ["b", true, true],
      ["d", false, true],
    ]
  );
  assert.ok(
    lines.some(l => l.includes("Could not delete") && l.includes("HTTP 429"))
  );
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
