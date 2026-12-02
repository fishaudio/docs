#!/usr/bin/env node
// Runs the speak-mintlify CLI with a Fish Audio TTS model.
//
// speak-mintlify 1.2.0 calls `textToSpeech.convert({ text, reference_id })`
// without a model, and the fish-audio 0.1 SDK it depends on then sends
// `model: s1`. This script makes every call send TTS_MODEL (default s3-pro)
// and leaves everything else to speak-mintlify: text extraction, hashing,
// voices from speaker-config.yaml, and the R2 paths the page player reads.
//
// Usage: node scripts/tts-generate.mjs generate . [--force] [--dry-run]

import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_MODEL = "s3-pro";

export function resolveModel(env = process.env) {
  const model = (env.TTS_MODEL ?? "").trim();
  return model || DEFAULT_MODEL;
}

// Wraps the SDK's textToSpeech.convert on each client so that a call without
// a model (speak-mintlify's only call) sends `model`. A model passed
// explicitly is kept.
export function patchClient(FishAudioClient, model) {
  const generateTTS = FishAudioClient.prototype.generateTTS;
  if (generateTTS.patchedModel) return;
  const patched = function (text, voiceId) {
    const tts = this.sdk.textToSpeech;
    if (!tts.patchedModel) {
      const convert = tts.convert.bind(tts);
      tts.convert = (request, backend, requestOptions) =>
        convert(request, backend ?? model, requestOptions);
      tts.patchedModel = model;
    }
    return generateTTS.call(this, text, voiceId);
  };
  patched.patchedModel = model;
  FishAudioClient.prototype.generateTTS = patched;
}

function speakMintlifyFile(relative) {
  const require = createRequire(import.meta.url);
  const root = path.dirname(require.resolve("speak-mintlify/package.json"));
  return pathToFileURL(path.join(root, relative)).href;
}

async function main() {
  const model = resolveModel();
  const { FishAudioClient } = await import(
    speakMintlifyFile("dist/core/fish-api.js")
  );
  patchClient(FishAudioClient, model);
  console.log(`TTS model: ${model}`);
  // The CLI parses process.argv when it loads.
  await import(speakMintlifyFile("dist/cli.js"));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
