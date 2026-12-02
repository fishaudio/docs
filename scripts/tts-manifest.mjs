// The audio manifest: which audio in R2 is current for which page text.
//
// It lives next to the audio, at `<prefix>/_manifest.json` (prefix `audio`),
// and records one hash for each page and voice:
//
//   {
//     "version": 1,
//     "pages": {
//       "features/text-to-speech.mdx": {
//         "voices": {
//           "<voice id>": { "hash": "<sha256>", "model": "s3-pro", "updatedAt": "<ISO time>" }
//         }
//       }
//     }
//   }
//
// The hash covers the text sent to TTS, the model and the voice ID, so
// changing any of them makes that audio out of date. The audio files keep the
// paths the page player reads (`<prefix>/<slug>/<voice id>.mp3`); the
// manifest only decides which of them to regenerate.

import crypto from "node:crypto";

export const MANIFEST_VERSION = 1;

export function manifestKey(prefix = "audio") {
  return `${prefix}/_manifest.json`;
}

export function emptyManifest() {
  return { version: MANIFEST_VERSION, pages: {} };
}

export function audioHash({ text, model, voiceId }) {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify({ v: MANIFEST_VERSION, model, voiceId, text }))
    .digest("hex");
}

// Parses a stored manifest. Throws on anything that is not a version 1
// manifest, so a damaged file is never read as "nothing generated yet".
export function parseManifest(body) {
  let data;
  try {
    data = JSON.parse(body);
  } catch (error) {
    throw new Error(`the audio manifest is not valid JSON: ${error.message}`);
  }
  if (
    data?.version !== MANIFEST_VERSION ||
    typeof data.pages !== "object" ||
    data.pages === null ||
    Array.isArray(data.pages)
  ) {
    throw new Error(
      `the audio manifest is not a version ${MANIFEST_VERSION} manifest`
    );
  }
  return data;
}

// The voices of a page whose audio has to be generated: all of them with
// `force`, otherwise those whose recorded hash differs from `hashes`.
export function voicesToGenerate(manifest, file, hashes, force = false) {
  const recorded = manifest.pages[file]?.voices ?? {};
  return Object.keys(hashes).filter(
    voiceId => force || recorded[voiceId]?.hash !== hashes[voiceId]
  );
}

export function recordVoice(manifest, file, voiceId, entry) {
  const page = (manifest.pages[file] ??= { voices: {} });
  page.voices[voiceId] = entry;
}

// Drops pages that no longer exist. Their audio stays in R2: a page player
// elsewhere may still point at it.
export function prunePages(manifest, files) {
  const keep = new Set(files);
  const removed = Object.keys(manifest.pages).filter(file => !keep.has(file));
  for (const file of removed) delete manifest.pages[file];
  return removed;
}
