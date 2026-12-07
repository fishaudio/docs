// Unit tests for scripts/tts-generate.mjs. No network and no keys:
// run with `node --test tests/tts/`.

import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import {
  DEFAULT_IDLE_SECONDS,
  DEFAULT_MODEL,
  patchClient,
  resolveIdleMs,
  resolveModel,
  stripTagTokens,
} from "../../scripts/tts-generate.mjs";

function fakeClientClass() {
  const calls = [];
  class FakeClient {
    constructor() {
      const textToSpeech = {
        convert(request, backend, requestOptions) {
          calls.push({ request, backend, requestOptions, self: this });
          return new Response(new Uint8Array([7])).body;
        },
      };
      this.sdk = { textToSpeech };
    }
    generateTTS(text, voiceId) {
      return this.sdk.textToSpeech.convert({ text, reference_id: voiceId });
    }
  }
  return { FakeClient, calls };
}

test("resolveModel defaults to s3-pro and reads TTS_MODEL", () => {
  assert.equal(DEFAULT_MODEL, "s3-pro");
  assert.equal(resolveModel({}), "s3-pro");
  assert.equal(resolveModel({ TTS_MODEL: "  " }), "s3-pro");
  assert.equal(resolveModel({ TTS_MODEL: "s2.1-pro" }), "s2.1-pro");
});

test("a call without a model sends the configured model", async () => {
  const { FakeClient, calls } = fakeClientClass();
  patchClient(FakeClient, "s3-pro", 100);
  const client = new FakeClient();
  const audio = await client.generateTTS("Hello", "voice-a");
  assert.deepEqual(
    [...new Uint8Array(await new Response(audio).arrayBuffer())],
    [7]
  );
  await client.generateTTS("Again", "voice-b");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].request, {
    text: "Hello",
    reference_id: "voice-a",
  });
  assert.equal(calls[0].backend, "s3-pro");
  assert.equal(calls[1].backend, "s3-pro");
  assert.equal(calls[0].self, client.sdk.textToSpeech);
});

test("an explicit model is kept, and patching twice wraps once", () => {
  const { FakeClient, calls } = fakeClientClass();
  patchClient(FakeClient, "s3-pro", 100);
  patchClient(FakeClient, "s3-pro", 100);
  const client = new FakeClient();
  client.sdk.textToSpeech.convert({ text: "x" }, "drama-3");
  client.generateTTS("y", "v");
  assert.equal(calls[0].backend, "drama-3");
  assert.equal(calls[1].backend, "s3-pro");
});

test("speak-mintlify 1.2.0 still calls convert the way the patch expects", async () => {
  const require = createRequire(import.meta.url);
  const root = path.dirname(require.resolve("speak-mintlify/package.json"));
  const pkg = require(path.join(root, "package.json"));
  assert.equal(pkg.version, "1.2.0");
  const { FishAudioClient } = await import(
    pathToFileURL(path.join(root, "dist/core/fish-api.js")).href
  );
  patchClient(FishAudioClient, "s3-pro", 100);
  const client = new FishAudioClient("test-key");
  const seen = [];
  const sdkConvert = client.sdk.textToSpeech.convert;
  // Replace the SDK's network call; the patch wraps whatever convert it finds.
  client.sdk.textToSpeech.convert = (request, backend) => {
    seen.push({ request, backend });
    return new Response(new Uint8Array([1, 2, 3])).body;
  };
  assert.notEqual(client.sdk.textToSpeech.convert, sdkConvert);
  const buffer = await client.generateTTS("Hello", "voice-a");
  assert.deepEqual([...buffer], [1, 2, 3]);
  assert.deepEqual(seen, [
    { request: { text: "Hello", reference_id: "voice-a" }, backend: "s3-pro" },
  ]);
});

test("resolveIdleMs defaults to 300 s and reads TTS_STREAM_IDLE_SECONDS", () => {
  assert.equal(DEFAULT_IDLE_SECONDS, 300);
  assert.equal(resolveIdleMs({}), 300_000);
  assert.equal(resolveIdleMs({ TTS_STREAM_IDLE_SECONDS: " " }), 300_000);
  assert.equal(resolveIdleMs({ TTS_STREAM_IDLE_SECONDS: "90" }), 90_000);
  assert.throws(() => resolveIdleMs({ TTS_STREAM_IDLE_SECONDS: "0" }));
  assert.throws(() => resolveIdleMs({ TTS_STREAM_IDLE_SECONDS: "ten" }));
});

test("a call gets an abort signal, and one passed explicitly is kept", async () => {
  const { FakeClient, calls } = fakeClientClass();
  patchClient(FakeClient, "s3-pro", 1000);
  const client = new FakeClient();
  await client.generateTTS("Hello", "voice-a");
  const own = new AbortController().signal;
  await client.sdk.textToSpeech.convert({ text: "x" }, undefined, {
    abortSignal: own,
    maxRetries: 0,
  });
  assert.ok(calls[0].requestOptions.abortSignal instanceof AbortSignal);
  assert.equal(calls[1].requestOptions.abortSignal, own);
  assert.equal(calls[1].requestOptions.maxRetries, 0);
});

// The real speak-mintlify client against a local server. `serve(n, res)`
// answers request number n. Each test imports a fresh copy of the module:
// patchClient wraps a class once, and an earlier test patched the cached one.
async function withServer(name, idleMs, serve, run) {
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests += 1;
    req.resume();
    res.writeHead(200, { "content-type": "audio/mpeg" });
    serve(requests, res);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const require = createRequire(import.meta.url);
    const root = path.dirname(require.resolve("speak-mintlify/package.json"));
    const href = pathToFileURL(path.join(root, "dist/core/fish-api.js")).href;
    const { FishAudioClient } = await import(`${href}?${name}`);
    patchClient(FishAudioClient, "s3-pro", idleMs);
    const client = new FishAudioClient("test-key");
    client.sdk._options.baseUrl = `http://127.0.0.1:${server.address().port}`;
    await run(client, () => requests);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

// The SDK's own timeout ends at the headers, so without the patch the first
// attempt here never finishes.
test(
  "audio that stops arriving fails the attempt, and the retry succeeds",
  { timeout: 15_000 },
  async () => {
    await withServer(
      "stall",
      300,
      (n, res) => {
        if (n === 1) {
          res.write(Buffer.from([1]));
          return; // never ends
        }
        res.end(Buffer.from([4, 5, 6]));
      },
      async (client, requests) => {
        const buffer = await client.generateTTS("Hello", "voice-a");
        assert.deepEqual([...buffer], [4, 5, 6]);
        assert.equal(requests(), 2);
      }
    );
  }
);

test(
  "audio that keeps arriving is not cut off, however long it takes",
  { timeout: 15_000 },
  async () => {
    await withServer(
      "steady",
      300,
      (n, res) => {
        let sent = 0;
        const tick = setInterval(() => {
          sent += 1;
          if (sent < 8) {
            res.write(Buffer.from([sent]));
          } else {
            clearInterval(tick);
            res.end(Buffer.from([sent]));
          }
        }, 150);
      },
      async (client, requests) => {
        const started = Date.now();
        const buffer = await client.generateTTS("Hello", "voice-a");
        assert.deepEqual([...buffer], [1, 2, 3, 4, 5, 6, 7, 8]);
        assert.equal(requests(), 1);
        assert.ok(Date.now() - started >= 1000);
      }
    );
  }
);

test("tag tokens are removed from the text sent to TTS", async () => {
  assert.equal(
    stripTagTokens("add \\<|speaker:N|> markers to text"),
    "add markers to text"
  );
  assert.equal(
    stripTagTokens("<|speaker:0|> 你好。 <|speaker:1|> 很开心。"),
    " 你好。 很开心。"
  );
  assert.equal(
    stripTagTokens("wrap in \\<|phoneme_start|>ha0\\<|phoneme_end|> tags"),
    "wrap in ha0 tags"
  );
  assert.equal(stripTagTokens("no \\<| or |> here"), "no or here");
  assert.equal(
    stripTagTokens("cues such as [laughter]"),
    "cues such as [laughter]"
  );

  const { FakeClient, calls } = fakeClientClass();
  patchClient(FakeClient, "s3-pro", 100);
  await new FakeClient().generateTTS("use \\<|speaker:N|> tags", "voice-a");
  assert.deepEqual(calls[0].request, {
    text: "use tags",
    reference_id: "voice-a",
  });
});
