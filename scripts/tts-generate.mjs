#!/usr/bin/env node
// Generates the audio the page player reads: one MP3 per page and voice in
// R2, at `audio/<slug>/<voice id>.mp3` (snippets/audio-transcript.jsx).
//
// It uses speak-mintlify's own pieces, so pages, text, voices and paths stay
// what they were: the MDX file list, the text extraction, the voices in
// speaker-config.yaml, the R2 uploader and its paths, and the TTS client with
// its retries. What this script adds:
//
// - Unchanged audio is skipped. audio/_manifest.json in R2 records a hash of
//   the text sent, the model and the voice for each page and voice (see
//   scripts/tts-manifest.mjs). Only audio whose hash changed is generated;
//   `--force` regenerates everything. The manifest is saved after each page,
//   and audio that failed is not recorded, so the next run retries it.
// - Every request sends TTS_MODEL (default s3-pro). speak-mintlify 1.2.0
//   calls `textToSpeech.convert({ text, reference_id })` without a model, and
//   the fish-audio 0.1 SDK then sends `model: s1`.
// - A request fails when no audio arrives for TTS_STREAM_IDLE_SECONDS
//   (default 300), and the client's retry runs it again. The SDK's own
//   timeout ends at the response headers, and the audio is read with no
//   limit. A long page that keeps streaming is not cut off.
// - `<|...|>` tokens are removed from the text: a literal `<|speaker:N|>` is
//   rejected with 400 "malformed speaker token", and a valid `<|speaker:0|>`
//   switches speakers mid-page.
// - The script exits 1 when any page fails.
//
// Pages are not edited: they use the `page=` form of the player.
//
// Usage: node scripts/tts-generate.mjs generate <directory> [--force] [--dry-run]

import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  audioHash,
  emptyManifest,
  manifestKey,
  parseManifest,
  prunePages,
  recordVoice,
  voicesToGenerate,
} from "./tts-manifest.mjs";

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

function speakMintlify() {
  const require = createRequire(import.meta.url);
  const root = path.dirname(require.resolve("speak-mintlify/package.json"));
  const file = relative => pathToFileURL(path.join(root, relative)).href;
  return {
    load: relative => import(file(relative)),
    // @aws-sdk/client-s3 is speak-mintlify's dependency, not ours.
    s3: () =>
      import(
        pathToFileURL(
          createRequire(path.join(root, "package.json")).resolve(
            "@aws-sdk/client-s3"
          )
        ).href
      ),
  };
}

async function readManifest(s3, uploader, key, force) {
  let body;
  try {
    const response = await uploader.client.send(
      new s3.GetObjectCommand({ Bucket: uploader.config.bucket, Key: key })
    );
    body = await response.Body.transformToString();
  } catch (error) {
    if (error?.name === "NoSuchKey") {
      console.log(`No manifest at ${key} yet: generating all audio.`);
      return emptyManifest();
    }
    throw new Error(`could not read ${key}: ${error.message}`);
  }
  try {
    return parseManifest(body);
  } catch (error) {
    if (!force) {
      throw new Error(
        `${error.message} (${key}). Run with --force to regenerate all audio and write a new one.`
      );
    }
    console.log(`Ignoring ${key} (--force): ${error.message}`);
    return emptyManifest();
  }
}

async function writeManifest(s3, uploader, key, manifest) {
  await uploader.client.send(
    new s3.PutObjectCommand({
      Bucket: uploader.config.bucket,
      Key: key,
      Body: `${JSON.stringify(manifest, null, 2)}\n`,
      ContentType: "application/json",
      CacheControl: "no-cache",
    })
  );
}

export function parseArgs(argv) {
  const [command, directory = ".", ...rest] = argv;
  if (command !== "generate") {
    throw new Error(
      "usage: node scripts/tts-generate.mjs generate <directory> [--force] [--dry-run]"
    );
  }
  const options = { force: false, dryRun: false };
  for (const arg of rest) {
    if (arg === "--force") options.force = true;
    else if (arg === "--dry-run") options.dryRun = true;
    else throw new Error(`unknown option: ${arg}`);
  }
  return { directory, ...options };
}

// Returns the number of pages that failed.
export async function generate({ directory, force, dryRun }) {
  const model = resolveModel();
  const idleMs = resolveIdleMs();
  const sm = speakMintlify();
  const [
    { resolveConfig },
    { validateGenerateConfig },
    { extractCleanText },
    { FishAudioClient },
    { createS3Uploader },
    { findMDXFiles, readFile },
    s3,
  ] = await Promise.all([
    sm.load("dist/core/config.js"),
    sm.load("dist/core/validators.js"),
    sm.load("dist/core/extractor.js"),
    sm.load("dist/core/fish-api.js"),
    sm.load("dist/core/s3-upload.js"),
    sm.load("dist/core/utils.js"),
    sm.s3(),
  ]);

  const config = await resolveConfig({ force, dryRun }, directory);
  validateGenerateConfig(config);
  patchClient(FishAudioClient, model, idleMs);
  const fish = new FishAudioClient(config.fishApiKey);
  const uploader = createS3Uploader({
    bucket: config.s3Bucket,
    region: config.s3Region,
    endpoint: config.s3Endpoint,
    accessKeyId: config.s3AccessKeyId,
    secretAccessKey: config.s3SecretAccessKey,
    publicUrl: config.s3PublicUrl,
    pathPrefix: config.s3PathPrefix,
  });
  const key = manifestKey(config.s3PathPrefix);

  console.log(`TTS model: ${model}`);
  console.log(`TTS stream idle limit: ${idleMs / 1000}s`);
  console.log(`Voices: ${config.voiceIds.length}`);
  if (force) console.log("--force: regenerating all audio.");
  if (dryRun) console.log("--dry-run: no audio is generated or uploaded.");

  const manifest = await readManifest(s3, uploader, key, force);
  const files = await findMDXFiles(config.pattern, directory);
  console.log(`Found ${files.length} MDX file(s)`);

  const counts = { generated: 0, unchanged: 0, noText: 0, failed: 0 };
  for (const file of files) {
    const content = await readFile(path.join(directory, file));
    const text = stripTagTokens(await extractCleanText(content));
    if (!text.trim()) {
      console.log(`- ${file}: no extractable text`);
      counts.noText += 1;
      continue;
    }
    const hashes = Object.fromEntries(
      config.voiceIds.map(voiceId => [
        voiceId,
        audioHash({ text, model, voiceId }),
      ])
    );
    const todo = voicesToGenerate(manifest, file, hashes, force);
    if (todo.length === 0) {
      console.log(`- ${file}: unchanged`);
      counts.unchanged += 1;
      continue;
    }
    if (dryRun) {
      console.log(`- ${file}: would generate ${todo.length} voice(s)`);
      counts.generated += 1;
      continue;
    }
    const started = Date.now();
    const errors = [];
    let recorded = false;
    for (const voiceId of todo) {
      try {
        const audio = await fish.generateTTS(text, voiceId);
        await uploader.uploadAudio(audio, file, voiceId);
        recordVoice(manifest, file, voiceId, {
          hash: hashes[voiceId],
          model,
          updatedAt: new Date().toISOString(),
        });
        recorded = true;
      } catch (error) {
        errors.push(`${voiceId}: ${error.message}`);
      }
    }
    if (recorded) await writeManifest(s3, uploader, key, manifest);
    const seconds = Math.round((Date.now() - started) / 1000);
    if (errors.length > 0) {
      console.log(
        `✗ ${file}: ${errors.length} of ${todo.length} voice(s) failed (${seconds}s)`
      );
      for (const error of errors) console.log(`    ${error}`);
      counts.failed += 1;
    } else {
      console.log(`✓ ${file}: generated ${todo.length} voice(s) (${seconds}s)`);
      counts.generated += 1;
    }
  }

  const removed = prunePages(manifest, files);
  if (removed.length > 0 && !dryRun) {
    console.log(
      `Removed ${removed.length} page(s) that no longer exist from the manifest.`
    );
    await writeManifest(s3, uploader, key, manifest);
  }

  console.log("\nSummary:");
  console.log(
    `  ${dryRun ? "Would generate" : "Generated"}: ${counts.generated}`
  );
  console.log(`  Unchanged: ${counts.unchanged}`);
  console.log(`  No text: ${counts.noText}`);
  console.log(`  Failed: ${counts.failed}`);
  return counts.failed;
}

async function main() {
  const failed = await generate(parseArgs(process.argv.slice(2)));
  if (failed > 0) {
    console.error(`${failed} page(s) failed; exiting with status 1.`);
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    await main();
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  }
}
