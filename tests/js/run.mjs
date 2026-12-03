// End-to-end runner for the JavaScript examples in the docs.
// Extracts ```javascript blocks straight from the .mdx, substitutes placeholders, runs each
// verbatim in Node against the live Fish Audio API, and asserts it produced valid output.
//
// Key: $FISH_API_KEY, or FISH_API_KEY in the .env one directory above the repository
// root. Skips (exit 0) if neither has a key, so it is safe in CI without secrets.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

// Decodes the file with ffprobe: "ok" when it has at least one audio frame in the
// expected codec, otherwise a reason. Without ffprobe the file cannot be checked, and
// the case is reported as not verified instead of passed.
const HAS_FFPROBE = spawnSync("ffprobe", ["-version"], { stdio: "ignore" }).status === 0;
const CODEC = { mp3: /^mp3$/, wav: /^pcm_/ };
function probeAudio(path, kind) {
  const r = spawnSync("ffprobe", ["-v", "error", "-select_streams", "a:0", "-count_frames",
    "-show_entries", "stream=codec_name,nb_read_frames", "-of", "json", path], { encoding: "utf8" });
  const st = r.status === 0 ? JSON.parse(r.stdout).streams?.[0] : undefined;
  if (!st) return "ffprobe found no audio stream";
  if (!CODEC[kind].test(st.codec_name)) return `codec is ${st.codec_name}, expected ${kind}`;
  if (!(Number.parseInt(st.nb_read_frames, 10) > 0)) return "no decodable audio frame";
  return "ok";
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

// Each run has its own directory, so two runs never share or erase each other's ids.
// A run that leaves voices behind keeps its directory; later runs only report it.
const RUNS_ROOT = join(HERE, "_runs");
for (const d of existsSync(RUNS_ROOT) ? readdirSync(RUNS_ROOT) : []) {
  const f = join(RUNS_ROOT, d, "created-voice-ids.txt");
  if (existsSync(f)) console.log(`NOTE  an earlier run left voice ids in ${f}; delete them by hand`);
}
const RUNS = join(RUNS_ROOT, `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}`);
mkdirSync(RUNS, { recursive: true });
const CREATED = join(RUNS, "created-voice-ids.txt");
const HOOK = join(HERE, "record-creates.mjs");
const unrecorded = new Set(); // ids the hook created but could not write down

// Words of SAMPLE_TEXT that a transcript of the reference clip must contain.
const words = (t) => t.replace(/<\|[^|]*\|>/g, " ").toLowerCase().match(/[a-z0-9]+/g) || [];

let pass = 0, fail = 0, unverified = 0;
try {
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
    } catch (e) {
      ok = false;
      const stderr = e.stderr?.toString() || "";
      const lost = [...stderr.matchAll(/^FISH_TEST_UNRECORDED_VOICE (\w+)/gm)].map((m) => m[1]);
      for (const id of lost) unrecorded.add(id);
      err = lost.length ? `created voice ${lost.join(" ")} could not be recorded for cleanup`
        : (stderr || e.message).trim().split("\n").slice(-3).join(" | ");
    }
    for (const re of ok ? (c.stdout || []) : []) {
      if (!new RegExp(re, "m").test(stdout)) { ok = false; err = `output has no line matching /${re}/`; break; }
    }
    if (ok && c.transcript) {
      // every committed turn's text, without speaker tags, must have the fixture's words
      const said = new Set(words(stdout.split("\n").filter((l) => l.startsWith("committed ")).map((l) => l.split("): ").slice(1).join("): ")).join(" ")));
      const missing = words(c.transcript).filter((w) => !said.has(w));
      if (missing.length) { ok = false; err = `transcript lacks: ${missing.join(" ")}`; }
    }
    let note = "";
    if (ok && c.file) {
      const p = join(dir, c.file[0]);
      if (!existsSync(p)) { ok = false; err = `${c.file[0]} not written`; }
      else {
        const b = readFileSync(p);
        if (c.file[1] === "srt") { if (!b.toString().includes("-->")) { ok = false; err = `${c.file[0]} has no SRT cues`; } }
        else if (c.file[1] !== "any" && sniff(b) !== c.file[1]) { ok = false; err = `${c.file[0]} is ${sniff(b)} not ${c.file[1]}`; }
        else if (c.file[1] === "mp3" || c.file[1] === "wav") {
          if (!HAS_FFPROBE) note = "audio not verified: ffprobe is not installed";
          else { const r = probeAudio(p, c.file[1]); if (r !== "ok") { ok = false; err = `${c.file[0]}: ${r}`; } }
        }
      }
    }
    const status = !ok ? "FAIL" : note ? "UNVERIFIED" : "PASS";
    console.log(`${status}  ${spec.slug}::${c.name}` + (!ok ? `\n      ${err}` : note ? `\n      ${note}` : ""));
    !ok ? fail++ : note ? unverified++ : pass++;
  }
}
} finally {
  // Delete the voices this run created, and only those: the ids recorded from successful
  // POST /model responses (and any the hook reported it could not record). Never select
  // voices by title or list the account. Ids that could not be deleted stay in the file.
  const ids = new Set([...(existsSync(CREATED) ? readFileSync(CREATED, "utf8").split("\n").filter(Boolean) : []), ...unrecorded]);
  const left = [];
  for (const id of ids) {
    try { await client.voices.delete(id); console.log(`deleted test voice ${id}`); }
    catch (e) { console.log(`could not delete test voice ${id}: ${e.message}`); left.push(id); }
  }
  if (left.length) writeFileSync(CREATED, left.join("\n") + "\n");
  else rmSync(RUNS, { recursive: true, force: true });
  console.log(`\n=== ${pass}/${pass + fail + unverified} JS blocks passed` +
    (unverified ? `, ${unverified} not verified (install ffprobe)` : "") + " ===");
  if (unrecorded.size) console.log(`created voices whose ids the hook could not record: ${[...unrecorded].join(" ")}`);
  if (left.length) console.log(`${left.length} test voice(s) could not be deleted; ids kept in ${CREATED}: ${left.join(" ")}`);
  process.exitCode = fail || unverified || left.length ? 1 : 0;
}
