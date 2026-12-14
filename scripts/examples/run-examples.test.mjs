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

test("a delete answered 429 is tried again and succeeds", async () => {
  const calls = fakeApi({
    DELETE: [{ status: 429 }, { status: 429 }, { status: 200 }],
  });
  assert.equal(await deleteVoice(voice), null);
  assert.equal(calls.length, 3);
});

test("a delete that keeps failing says why, after five tries", async () => {
  const calls = fakeApi({
    DELETE: Array.from({ length: 5 }, () => ({ status: 503, body: "busy" })),
  });
  assert.match(await deleteVoice(voice), /^HTTP 503 busy/);
  assert.equal(calls.length, 5);
});

test("a refused delete is not tried again and says why", async () => {
  const calls = fakeApi({
    DELETE: [{ status: 403, body: '{"message":"Permission denied"}' }],
  });
  assert.match(await deleteVoice(voice), /^HTTP 403 .*Permission denied/);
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

test("only the run's own voices and stale tagged ones are deleted; a failure is returned with its reason", async () => {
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
    DELETE: [
      { status: 200 },
      ...Array.from({ length: 5 }, () => ({ status: 429 })),
      { status: 200 },
    ],
  });
  const lines = [];
  console.log = line => lines.push(line);
  const left = await deleteTaggedVoices("[examples 1a2b3c4d]");
  const deleted = calls
    .filter(c => c.method === "DELETE")
    .map(c => c.url.slice(-32)[0]);
  assert.deepEqual([...new Set(deleted)], ["a", "b", "d"]);
  assert.deepEqual(
    left.map(v => [v._id[0], v.why.slice(0, 8)]),
    [["b", "HTTP 429"]]
  );
  assert.ok(
    lines.some(l => l.includes("Could not delete") && l.includes("HTTP 429"))
  );
});
