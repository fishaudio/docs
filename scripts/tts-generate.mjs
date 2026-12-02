#!/usr/bin/env node
// Runs the speak-mintlify CLI with a Fish Audio TTS model.
//
// speak-mintlify 1.2.0 calls `textToSpeech.convert({ text, reference_id })`
// without a model, and the fish-audio 0.1 SDK it depends on then sends
// `model: s1`. This script makes every call send TTS_MODEL (default s3-pro)
// and leaves everything else to speak-mintlify: text extraction, hashing,
// voices from speaker-config.yaml, and the R2 paths the page player reads.
//
// It also stops a call whose audio stops arriving. The SDK's own timeout ends
// at the response headers, and speak-mintlify then reads the streamed audio
// with no limit, so one stalled stream held the job until GitHub killed it.
// A call now fails when no audio arrives for TTS_STREAM_IDLE_SECONDS
// (default 300), and speak-mintlify retries it. A long page that keeps
// streaming is not cut off.
//
// Two more things speak-mintlify does not do:
// - Page text that documents tags such as `<|speaker:0|>` or
//   `<|phoneme_start|>` reaches the model as real tags: a literal
//   `<|speaker:N|>` is rejected with 400 "malformed speaker token", and a
//   valid one switches speakers mid-page. Those tokens are removed from the
//   text before it is sent.
// - It prints "Failed: N" and still exits 0, so a run where every page
//   failed (an invalid key, say) looked green. This script exits 1 when the
//   summary reports failures.
//
// Usage: node scripts/tts-generate.mjs generate . [--force] [--dry-run]

import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_MODEL = "s3-pro";

export const DEFAULT_IDLE_SECONDS = 300;

export function resolveModel(env = process.env) {
  const model = (env.TTS_MODEL ?? "").trim();
  return model || DEFAULT_MODEL;
}

export function resolveIdleMs(env = process.env) {
  const raw = (env.TTS_STREAM_IDLE_SECONDS ?? "").trim();
  if (!raw) return DEFAULT_IDLE_SECONDS * 1000;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(
      `TTS_STREAM_IDLE_SECONDS must be a positive number, got "${raw}"`
    );
  }
  return seconds * 1000;
}

// Removes <|...|> tokens, and any stray `<|` or `|>`, from text sent to TTS.
// Page text may carry an MDX escape before them (`\<|speaker:0|>`).
export function stripTagTokens(text) {
  return text
    .replace(/\\?<\|[^\s|<>]{0,64}\|>/g, " ")
    .replace(/\\?<\||\|>/g, " ")
    .replace(/[ \t]{2,}/g, " ");
}

// Reads the failure count from speak-mintlify's summary line, "Failed: N".
export function failedCount(line) {
  // eslint-disable-next-line no-control-regex
  const plain = String(line).replace(/\u001b\[[0-9;]*m/g, "");
  const match = /^\s*Failed: (\d+)\s*$/.exec(plain);
  return match ? Number(match[1]) : 0;
}

// Calls convert with an abort signal that fires when no audio has arrived for
// idleMs: from the request until the first chunk, and between chunks. Aborting
// the request also errors the audio stream, so whoever reads it gets an error.
async function convertWithIdleTimeout(
  convert,
  request,
  backend,
  options,
  idleMs
) {
  const controller = new AbortController();
  let timer;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () => controller.abort(new Error(`no audio for ${idleMs / 1000}s`)),
      idleMs
    );
  };
  arm();
  let audio;
  try {
    audio = await convert(request, backend, {
      ...options,
      abortSignal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    throw error;
  }
  const { readable, writable } = new TransformStream({
    transform(chunk, out) {
      arm();
      out.enqueue(chunk);
    },
    flush() {
      clearTimeout(timer);
    },
  });
  // The audio's errors reach `readable` through the pipe; this only stops
  // the timer when the stream fails some other way.
  audio.pipeTo(writable).catch(() => clearTimeout(timer));
  return readable;
}

// Wraps the SDK's textToSpeech.convert on each client so that a call without
// a model (speak-mintlify's only call) sends `model` and fails when its audio
// stops arriving for idleMs. A model or abort signal passed explicitly is
// kept; a call with its own signal gets no idle timeout.
export function patchClient(
  FishAudioClient,
  model,
  idleMs = DEFAULT_IDLE_SECONDS * 1000
) {
  const generateTTS = FishAudioClient.prototype.generateTTS;
  if (generateTTS.patchedModel) return;
  const patched = function (text, voiceId) {
    const tts = this.sdk.textToSpeech;
    if (!tts.patchedModel) {
      const convert = tts.convert.bind(tts);
      tts.convert = (request, backend, requestOptions) => {
        const cleaned =
          typeof request?.text === "string"
            ? { ...request, text: stripTagTokens(request.text) }
            : request;
        return requestOptions?.abortSignal
          ? convert(cleaned, backend ?? model, requestOptions)
          : convertWithIdleTimeout(
              convert,
              cleaned,
              backend ?? model,
              requestOptions,
              idleMs
            );
      };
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
  const idleMs = resolveIdleMs();
  const { FishAudioClient } = await import(
    speakMintlifyFile("dist/core/fish-api.js")
  );
  patchClient(FishAudioClient, model, idleMs);
  console.log(`TTS model: ${model}`);
  console.log(`TTS stream idle limit: ${idleMs / 1000}s`);
  // speak-mintlify reports failed pages only in its summary.
  let failed = 0;
  const log = console.log;
  console.log = (...args) => {
    failed += failedCount(args.join(" "));
    log(...args);
  };
  process.on("exit", code => {
    if (failed > 0 && code === 0) {
      console.error(`${failed} page(s) failed; exiting with status 1.`);
      process.exitCode = 1;
    }
  });
  // The CLI parses process.argv when it loads.
  await import(speakMintlifyFile("dist/cli.js"));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
