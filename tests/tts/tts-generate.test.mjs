// Unit tests for scripts/tts-generate.mjs. No network and no keys:
// run with `node --test tests/tts/`.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import {
  DEFAULT_MODEL,
  patchClient,
  resolveModel,
} from "../../scripts/tts-generate.mjs";

function fakeClientClass() {
  const calls = [];
  class FakeClient {
    constructor() {
      const textToSpeech = {
        convert(request, backend, requestOptions) {
          calls.push({ request, backend, requestOptions, self: this });
          return "audio";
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

test("a call without a model sends the configured model", () => {
  const { FakeClient, calls } = fakeClientClass();
  patchClient(FakeClient, "s3-pro");
  const client = new FakeClient();
  assert.equal(client.generateTTS("Hello", "voice-a"), "audio");
  client.generateTTS("Again", "voice-b");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].request, { text: "Hello", reference_id: "voice-a" });
  assert.equal(calls[0].backend, "s3-pro");
  assert.equal(calls[1].backend, "s3-pro");
  assert.equal(calls[0].self, client.sdk.textToSpeech);
});

test("an explicit model is kept, and patching twice wraps once", () => {
  const { FakeClient, calls } = fakeClientClass();
  patchClient(FakeClient, "s3-pro");
  patchClient(FakeClient, "s3-pro");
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
  patchClient(FishAudioClient, "s3-pro");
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
