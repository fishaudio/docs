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
// Rules for a clip: `s3-pro`; no voice, a public Fish Audio library voice, or
// a voice cloned from a synthetic samples/ file (never a real person); short
// text; under 100 KB (set `mp3_bitrate: 64` for a longer line). Commit the
// MP3s in samples/ together with the page change.

import { readFile, rename, rm, stat } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// "Hannah", public, by Fish Official
const HANNAH = "9a9cf47702da476aa4629e2506d4a857";

// name -> { page, model, body }: `page` is where the request is shown.
const clips = {
  "tts-quick-start": {
    page: "features/text-to-speech.mdx (Quick start, snippets/first-request)",
    model: "s3-pro",
    body: { text: "Hello! Welcome to Fish Audio.", format: "mp3" },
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
  "emotions-happy": {
    page: "developer-guide/core-features/emotions.mdx (How It Works)",
    model: "s3-pro",
    body: { text: "[happy] What a beautiful day!", reference_id: HANNAH, format: "mp3" },
  },
  "emotions-sad": {
    page: "developer-guide/core-features/emotions.mdx (How It Works)",
    model: "s3-pro",
    body: { text: "[sad] I'm sorry to hear that.", reference_id: HANNAH, format: "mp3" },
  },
  "emotions-excited": {
    page: "developer-guide/core-features/emotions.mdx (How It Works)",
    model: "s3-pro",
    body: { text: "[excited] This is amazing news!", reference_id: HANNAH, format: "mp3" },
  },
  "s3-pro-hard-text": {
    page: "developer-guide/models-pricing/models/s3-pro.mdx (Benchmarks)",
    model: "s3-pro",
    body: {
      text: "Take 2.5 mg twice daily, and call Dr. Okafor at (415) 555-0137 before 9:30 a.m. on Dec. 3.",
      reference_id: HANNAH,
      format: "mp3",
      mp3_bitrate: 64, // keeps the clip under 100 KB
    },
  },
  "s3-pro-languages": {
    page: "developer-guide/models-pricing/models/s3-pro.mdx (Supported languages)",
    model: "s3-pro",
    body: {
      text: "Welcome to Fish Audio. Bienvenidos a Fish Audio. Fish Audioへようこそ。欢迎来到 Fish Audio。",
      reference_id: HANNAH,
      format: "mp3",
      mp3_bitrate: 64, // keeps the clip under 100 KB
    },
  },
  "voice-cloning-output": {
    page: "features/voice-cloning.mdx (Use your cloned voice)",
    model: "s3-pro",
    // A private voice is cloned from this file as the page shows
    // (train_mode fast), used once, and deleted again.
    clone: "samples/sample-voice.mp3",
    body: { text: "Now I speak in my cloned voice." },
  },
};

// Clones a temporary private voice from a samples/ file, as the voice cloning
// page does, and returns its id.
async function cloneVoice(file) {
  const form = new FormData();
  form.append("type", "tts");
  form.append("title", "sample-clips (temporary)");
  form.append("visibility", "private");
  form.append("train_mode", "fast");
  form.append("voices", new Blob([await readFile(path.join(root, file))]), path.basename(file));
  const res = await fetch("https://api.fish.audio/model", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  });
  if (!res.ok) throw new Error(`cloning failed: HTTP ${res.status} ${await res.text()}`);
  const voice = await res.json();
  try {
    for (let i = 0; voice.state !== "trained" && i < 30; i++) {
      if (voice.state === "failed") break;
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const check = await fetch(`https://api.fish.audio/model/${voice._id}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      Object.assign(voice, await check.json());
    }
  } catch (error) {
    await deleteVoice(voice._id);
    throw error;
  }
  if (voice.state !== "trained") {
    await deleteVoice(voice._id);
    throw new Error(`cloned voice ended in state ${voice.state}`);
  }
  return voice._id;
}

async function deleteVoice(id) {
  try {
    const res = await fetch(`https://api.fish.audio/model/${id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (res.ok) return;
    console.warn(`Could not delete the temporary voice ${id}: HTTP ${res.status}; delete it by hand.`);
  } catch (error) {
    console.warn(`Could not delete the temporary voice ${id}: ${error.message}; delete it by hand.`);
  }
}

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
  let clonedId;
  if (clip.clone) {
    try {
      clonedId = await cloneVoice(clip.clone);
    } catch (error) {
      console.error(`${name}: ${error.message}`);
      failed = true;
      continue;
    }
  }
  const body = clonedId ? { ...clip.body, reference_id: clonedId } : clip.body;
  let audio;
  try {
    const res = await fetch("https://api.fish.audio/v1/tts", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        model: clip.model,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${await res.text()}`);
    audio = Buffer.from(await res.arrayBuffer());
  } catch (error) {
    console.error(`${name}: ${error.message}`);
    failed = true;
    continue;
  } finally {
    // The temporary voice goes once the audio has been read, or on any error.
    if (clonedId) await deleteVoice(clonedId);
  }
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
