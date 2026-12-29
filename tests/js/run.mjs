// End-to-end runner for the JavaScript examples in the docs.
// Extracts ```javascript blocks straight from the .mdx, substitutes placeholders, runs each
// verbatim in Node against the live Fish Audio API, and asserts it produced valid output.
//
// Key: $FISH_API_KEY, or FISH_API_KEY in the .env one directory above the repository
// root. Skips (exit 0) if neither has a key, so it is safe in CI without secrets.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { FishAudioClient } from "fish-audio";
import { deleteVoice, tagTitles } from "../../scripts/examples/run-examples.mjs";
import { SPECS } from "./specs.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FISH = resolve(HERE, "../..");
const WS = resolve(FISH, "..");
const SAMPLES = join(FISH, "samples");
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
function probeAudio(path, kind, want = {}) {
  const r = spawnSync("ffprobe", ["-v", "error", "-select_streams", "a:0", "-count_frames",
    "-show_entries", "stream=codec_name,nb_read_frames,sample_rate,channels", "-of", "json", path], { encoding: "utf8" });
  const st = r.status === 0 ? JSON.parse(r.stdout).streams?.[0] : undefined;
  if (!st) return "ffprobe found no audio stream";
  if (!CODEC[kind].test(st.codec_name)) return `codec is ${st.codec_name}, expected ${kind}`;
  if (!(Number.parseInt(st.nb_read_frames, 10) > 0)) return "no decodable audio frame";
  if (want.sample_rate && Number(st.sample_rate) !== want.sample_rate) return `sample rate is ${st.sample_rate}, expected ${want.sample_rate}`;
  if (want.channels && Number(st.channels) !== want.channels) return `${st.channels} channels, expected ${want.channels}`;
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
// It says the transcript the cloning examples send with reference.wav. A transcript of
// it must contain SAMPLE_PHRASE, word for word and in order ("reference.wav" can be
// read aloud in more than one way, so the phrase stops before it).
const SAMPLE_TEXT = "Exact transcript of what is said in reference.wav.";
const SAMPLE_PHRASE = "exact transcript of what is said";
if (!SAMPLE_TEXT.toLowerCase().startsWith(SAMPLE_PHRASE)) throw new Error("SAMPLE_PHRASE must be in SAMPLE_TEXT");
const sampleWav = await toBytes(
  await client.textToSpeech.convert({ text: SAMPLE_TEXT, format: "wav" }, "s2-pro")
);

// Each run has its own directory, so two runs never share or erase each other's ids.
// A finished run that could not delete some voices keeps its directory with a
// finished.json; a directory without it belongs to a run that is still going or was
// interrupted. Later runs only report these directories and never touch them.
const RUNS_ROOT = join(HERE, "_runs");
for (const d of existsSync(RUNS_ROOT) ? readdirSync(RUNS_ROOT) : []) {
  const f = join(RUNS_ROOT, d, "created-voice-ids.jsonl");
  if (!existsSync(f)) continue;
  if (existsSync(join(RUNS_ROOT, d, "finished.json"))) console.log(`NOTE  a finished run could not delete the voices listed in ${f}; delete them by hand`);
  else console.log(`NOTE  ${f} belongs to a run that is still going or was interrupted. Check that it has stopped before you delete the voices it lists`);
}
const RUNS = join(RUNS_ROOT, `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}`);
mkdirSync(RUNS, { recursive: true });
const CREATED = join(RUNS, "created-voice-ids.jsonl");
const HOOK = join(HERE, "record-creates.mjs");
const unrecorded = new Set(); // ids the hook created but could not write down
let unknownCreates = 0; // creates whose response had no id: reported, never deleted

// Lowercase words of a transcript, without speaker tags such as <|speaker:0|>.
const words = (t) => t.replace(/<\|[^|]*\|>/g, " ").toLowerCase().match(/[a-z0-9]+/g) || [];

let pass = 0, fail = 0, unverified = 0;
try {
for (const spec of SPECS) {
  const blocks = jsBlocks(spec.mdx);
  for (const c of spec.cases) {
    let code = blocks[c.block];
    if (code === undefined) { console.log(`FAIL  ${spec.slug}::${c.name}\n      block ${c.block} not found`); fail++; continue; }
    for (const [k, v] of Object.entries(c.subs || {})) code = code.split(k).join(v.replace("<PUBLIC_VOICE>", PUBLIC_VOICE));
    // The title tag of the examples runner: its sweep (examples-sweep.yaml) deletes
    // tagged voices that an interrupted run left, and a run next to this one ignores them.
    code = tagTitles(code);
    const dir = join(RUNS, `${spec.slug}-${c.block}`);
    mkdirSync(dir, { recursive: true });
    for (const f of ["speech.wav", "reference.wav", "sample.wav"]) writeFileSync(join(dir, f), sampleWav);
    // The sample clips the docs serve at /samples/, which pages download by name.
    for (const f of readdirSync(SAMPLES)) writeFileSync(join(dir, f), readFileSync(join(SAMPLES, f)));
    writeFileSync(join(dir, "run.mjs"), code);
    let ok = true, err = "", stdout = "";
    try {
      stdout = execFileSync(process.execPath, ["--import", pathToFileURL(HOOK).href, "run.mjs"], {
        cwd: dir, env: { ...process.env, FISH_TEST_CREATED_IDS: CREATED }, stdio: "pipe", timeout: 180000,
      }).toString();
    } catch (e) {
      ok = false;
      const stderr = e.stderr?.toString() || "";
      const lost = [...stderr.matchAll(/^FISH_TEST_UNRECORDED_VOICE (\{.*\})$/gm)].map((m) => JSON.parse(m[1]).id);
      for (const id of lost) id ? unrecorded.add(id) : unknownCreates++;
      err = lost.length ? `created voice ${lost.map((id) => id ?? "(id unknown)").join(" ")} could not be recorded for cleanup`
        : (stderr || e.message).trim().split("\n").slice(-3).join(" | ");
    }
    for (const re of ok ? (c.stdout || []) : []) {
      if (!new RegExp(re, "m").test(stdout)) { ok = false; err = `output has no line matching /${re}/`; break; }
    }
    for (const re of ok ? (c.forbid || []) : []) {
      const m = stdout.match(new RegExp(re, "m"));
      if (m) { ok = false; err = `output has a line matching /${re}/: ${m[0]}`; break; }
    }
    if (ok && c.transcript) {
      // the committed text, without speaker tags, must contain SAMPLE_PHRASE in order
      const said = words(stdout.split("\n").filter((l) => l.startsWith("committed ")).map((l) => l.split("): ").slice(1).join("): ")).join(" ")).join(" ");
      if (!` ${said} `.includes(` ${words(SAMPLE_PHRASE).join(" ")} `)) { ok = false; err = `transcript does not contain "${SAMPLE_PHRASE}": ${said}`; }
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
          else { const r = probeAudio(p, c.file[1], c.audio); if (r !== "ok") { ok = false; err = `${c.file[0]}: ${r}`; } }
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
  // A line that does not parse (a partial record from a failed append) is skipped and
  // reported, and kept in the file; the readable ids are still deleted.
  const recorded = [], damaged = [];
  for (const l of existsSync(CREATED) ? readFileSync(CREATED, "utf8").split("\n").filter(Boolean) : []) {
    let id; try { id = JSON.parse(l).id; } catch {}
    typeof id === "string" && id ? recorded.push(id) : damaged.push(l);
  }
  const ids = new Set([...recorded, ...unrecorded]);
  const left = [];
  let failedDeletes = 0; // not counting the team's hourly delete quota: the sweep deletes those
  const state = {};
  for (const id of ids) {
    const res = await deleteVoice({ _id: id }, state);
    if (!res) { console.log(`deleted test voice ${id}`); continue; }
    console.log(`could not delete test voice ${id}: ${res.why}`);
    left.push(id);
    if (!res.quota) failedDeletes++;
  }
  if (left.length || damaged.length) {
    // Write the new list next to the old one and rename it over, so the old list stays
    // whole until the new one is complete.
    writeFileSync(CREATED + ".tmp", [...left.map((id) => JSON.stringify({ id })), ...damaged].map((l) => l + "\n").join(""));
    renameSync(CREATED + ".tmp", CREATED);
    writeFileSync(join(RUNS, "finished.json"), JSON.stringify({ finished: new Date().toISOString() }) + "\n");
  } else rmSync(RUNS, { recursive: true, force: true });
  console.log(`\n=== ${pass}/${pass + fail + unverified} JS blocks passed` +
    (unverified ? `, ${unverified} not verified (install ffprobe)` : "") + " ===");
  if (unrecorded.size) console.log(`created voices whose ids the hook could not record: ${[...unrecorded].join(" ")}`);
  if (unknownCreates) console.log(`${unknownCreates} voice(s) were created but the response had no id, so nothing was deleted for them; check the account`);
  if (damaged.length) console.log(`${damaged.length} line(s) in ${CREATED} could not be read, so no voice was deleted for them; check the account: ${damaged.join(" | ")}`);
  if (left.length) console.log(`${left.length} test voice(s) could not be deleted; ids kept in ${CREATED}: ${left.join(" ")}`);
  process.exitCode = fail || unverified || failedDeletes || damaged.length || unknownCreates ? 1 : 0;
}
