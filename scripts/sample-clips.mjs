#!/usr/bin/env node
// Regenerates the audio clips that pages play next to an example
// (<AudioClip> under a code block). Each clip is the real output of the
// request the page shows: same endpoint, headers and JSON body. The audio
// frames are kept as the API returns them, with no re-encoding; ffmpeg only
// adds an MP3 info header (`-c:a copy`), without which a browser may show
// the length as unknown. Needs ffmpeg on PATH.
//
// When an example changes, change its entry below to match the page, then run:
//
//   FISH_API_KEY=... node scripts/sample-clips.mjs            # all clips
//   FISH_API_KEY=... node scripts/sample-clips.mjs tts-quick-start
//
// Rules for a clip: `s3-pro`, no voice or a public Fish Audio library voice
// (never a cloned real person), short text, under 100 KB. Commit the MP3s in
// samples/ together with the page change.

import { rename, rm, stat } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// name -> { page, model, body }: `page` is where the request is shown.
const clips = {
  "tts-quick-start": {
    page: "features/text-to-speech.mdx (Quick start)",
    model: "s3-pro",
    body: { text: "Hello from Fish Audio!", format: "mp3" },
  },
  "tts-specific-voice": {
    page: "features/text-to-speech.mdx (Use a specific voice)",
    model: "s3-pro",
    // "Hannah", public, by Fish Official
    body: {
      text: "This uses a specific voice.",
      reference_id: "9a9cf47702da476aa4629e2506d4a857",
      format: "mp3",
    },
  },
};

const apiKey = process.env.FISH_API_KEY;
if (!apiKey) {
  console.error("Set FISH_API_KEY.");
  process.exit(1);
}

const wanted = process.argv.slice(2);
for (const name of wanted) {
  if (!clips[name]) {
    console.error(`Unknown clip: ${name}. Known: ${Object.keys(clips).join(", ")}`);
    process.exit(1);
  }
}

if (spawnSync("ffmpeg", ["-version"]).status !== 0) {
  console.error("ffmpeg not found on PATH; install it first (no request was sent).");
  process.exit(1);
}

let failed = false;
for (const [name, clip] of Object.entries(clips)) {
  if (wanted.length && !wanted.includes(name)) continue;
  const res = await fetch("https://api.fish.audio/v1/tts", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      model: clip.model,
    },
    body: JSON.stringify(clip.body),
  });
  if (!res.ok) {
    console.error(`${name}: HTTP ${res.status} ${await res.text()}`);
    failed = true;
    continue;
  }
  const audio = Buffer.from(await res.arrayBuffer());
  const file = path.join(root, "samples", `${name}.mp3`);
  const tmp = `${file}.tmp.mp3`;
  const remux = spawnSync(
    "ffmpeg",
    ["-v", "error", "-y", "-i", "pipe:0", "-map_metadata", "-1", "-c:a", "copy", "-write_xing", "1", "-id3v2_version", "0", tmp],
    { input: audio },
  );
  if (remux.status !== 0) {
    console.error(`${name}: ffmpeg failed, ${file} left as it was: ${remux.stderr}`);
    await rm(tmp, { force: true });
    failed = true;
    continue;
  }
  await rename(tmp, file);
  const kb = Math.round((await stat(file)).size / 1024);
  console.log(`${name}: samples/${name}.mp3, ${kb} KB (${clip.page})`);
  if (kb > 100) console.warn(`${name}: over 100 KB, shorten the example text`);
}
process.exit(failed ? 1 : 0);
