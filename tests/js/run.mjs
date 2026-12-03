// End-to-end runner for the JavaScript examples in the docs.
// Extracts ```javascript blocks straight from the .mdx, substitutes placeholders, runs each
// verbatim in Node against the live Fish Audio API, and asserts it produced valid output.
//
// Key: $FISH_API_KEY, or FISH_API_KEY in the .env one directory above the repository
// root. Skips (exit 0) if neither has a key, so it is safe in CI without secrets.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { FishAudioClient } from "fish-audio";
import { SPECS } from "./specs.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FISH = resolve(HERE, "../..");
const WS = resolve(FISH, "..");
const PUBLIC_VOICE = "9a9cf47702da476aa4629e2506d4a857";

function resolveKey() {
  if (process.env.FISH_API_KEY) return process.env.FISH_API_KEY.trim();
  try {
    const m = readFileSync(join(WS, ".env"), "utf8").match(/^\s*(?:export\s+)?FISH_API_KEY\s*=\s*(.+)$/m);
    if (m) return m[1].trim().replace(/^["']|["']$/g, "");
  } catch {}
  return null;
}
const KEY = resolveKey();
if (!KEY) { console.log("SKIP: FISH_API_KEY not found (env or workspace .env)"); process.exit(0); }
process.env.FISH_API_KEY = KEY;

const client = new FishAudioClient({ apiKey: KEY });
const toBytes = async (s) => { const c = []; for await (const x of s) c.push(Buffer.from(x)); return Buffer.concat(c); };
const sniff = (b) =>
  (b.slice(0, 3).toString() === "ID3" || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) ? "mp3"
  : b.slice(0, 4).toString() === "RIFF" ? "wav"
  : b.slice(0, 4).toString() === "OggS" ? "opus" : "?";

// True when the file holds at least one decodable audio frame. Uses ffprobe when it is
// installed; otherwise checks the first MP3 frame header after any ID3 tag, or a WAV
// data chunk with samples in it.
const HAS_FFPROBE = spawnSync("ffprobe", ["-version"], { stdio: "ignore" }).status === 0;
function hasAudio(path, b) {
  if (HAS_FFPROBE) {
    const r = spawnSync("ffprobe", ["-v", "error", "-select_streams", "a", "-count_frames",
      "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", path], { encoding: "utf8" });
    return r.status === 0 && Number.parseInt(r.stdout, 10) > 0;
  }
  if (b.slice(0, 4).toString() === "RIFF") {
    const i = b.indexOf("data", 12);
    return i > 0 && b.length >= i + 8 && b.readUInt32LE(i + 4) > 0 && b.length > i + 8;
  }
  let o = 0;
  if (b.slice(0, 3).toString() === "ID3" && b.length >= 10) {
    o = 10 + ((b[6] & 0x7f) << 21 | (b[7] & 0x7f) << 14 | (b[8] & 0x7f) << 7 | (b[9] & 0x7f));
  }
  if (b.length < o + 4 || b[o] !== 0xff || (b[o + 1] & 0xe0) !== 0xe0) return false;
  const version = (b[o + 1] >> 3) & 3, layer = (b[o + 1] >> 1) & 3;
  const bitrate = b[o + 2] >> 4, rate = (b[o + 2] >> 2) & 3;
  return version !== 1 && layer !== 0 && bitrate !== 0 && bitrate !== 15 && rate !== 3;
}

function jsBlocks(mdxRel) {
  const src = readFileSync(join(FISH, mdxRel), "utf8");
  const re = /```javascript[^\n]*\n([\s\S]*?)```/g;
  const out = []; let m;
  while ((m = re.exec(src))) out.push(m[1]);
  return out;
}

// One reference clip, reused as recipe input (speech.wav / reference.wav / sample.wav).
// It says the transcript the cloning examples send with reference.wav.
const SAMPLE_TEXT = "Exact transcript of what is said in reference.wav.";
const sampleWav = await toBytes(
  await client.textToSpeech.convert({ text: SAMPLE_TEXT, format: "wav" }, "s2-pro")
);

const RUNS = join(HERE, "_runs");
rmSync(RUNS, { recursive: true, force: true });
mkdirSync(RUNS, { recursive: true });
const CREATED = join(RUNS, "created-voice-ids.txt");
const HOOK = join(HERE, "record-creates.mjs");

let pass = 0, fail = 0;
for (const spec of SPECS) {
  const blocks = jsBlocks(spec.mdx);
  for (const c of spec.cases) {
    let code = blocks[c.block];
    if (code === undefined) { console.log(`FAIL  ${spec.slug}::${c.name}\n      block ${c.block} not found`); fail++; continue; }
    for (const [k, v] of Object.entries(c.subs || {})) code = code.split(k).join(v.replace("<PUBLIC_VOICE>", PUBLIC_VOICE));
    const dir = join(RUNS, `${spec.slug}-${c.block}`);
    mkdirSync(dir, { recursive: true });
    for (const f of ["speech.wav", "reference.wav", "sample.wav"]) writeFileSync(join(dir, f), sampleWav);
    writeFileSync(join(dir, "run.mjs"), code);
    let ok = true, err = "", stdout = "";
    try {
      stdout = execFileSync(process.execPath, ["--import", HOOK, "run.mjs"], {
        cwd: dir, env: { ...process.env, FISH_TEST_CREATED_IDS: CREATED }, stdio: "pipe", timeout: 180000,
      }).toString();
    } catch (e) { ok = false; err = (e.stderr?.toString() || e.message).trim().split("\n").slice(-3).join(" | "); }
    for (const re of ok ? (c.stdout || []) : []) {
      if (!new RegExp(re, "m").test(stdout)) { ok = false; err = `output has no line matching /${re}/`; break; }
    }
    if (ok && c.file) {
      const p = join(dir, c.file[0]);
      if (!existsSync(p)) { ok = false; err = `${c.file[0]} not written`; }
      else {
        const b = readFileSync(p);
        if (c.file[1] === "srt") { if (!b.toString().includes("-->")) { ok = false; err = `${c.file[0]} has no SRT cues`; } }
        else if (c.file[1] !== "any" && sniff(b) !== c.file[1]) { ok = false; err = `${c.file[0]} is ${sniff(b)} not ${c.file[1]}`; }
        else if (c.file[1] !== "any" && !hasAudio(p, b)) { ok = false; err = `${c.file[0]} has no decodable audio frame`; }
      }
    }
    console.log(`${ok ? "PASS" : "FAIL"}  ${spec.slug}::${c.name}` + (ok ? "" : `\n      ${err}`));
    ok ? pass++ : fail++;
  }
}

// Delete the voices this run created, and only those: the ids recorded from successful
// POST /model responses. Never select voices by title or list the account.
const createdIds = existsSync(CREATED) ? readFileSync(CREATED, "utf8").split("\n").filter(Boolean) : [];
for (const id of new Set(createdIds)) {
  try { await client.voices.delete(id); console.log(`deleted test voice ${id}`); }
  catch (e) { console.log(`could not delete test voice ${id}: ${e.message}`); fail++; }
}

console.log(`\n=== ${pass}/${pass + fail} JS blocks passed ===`);
process.exit(fail ? 1 : 0);
