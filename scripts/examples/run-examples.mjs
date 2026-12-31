#!/usr/bin/env node
// Runs the code examples in the docs pages and the SDK READMEs against the
// real Fish Audio API, as a developer who copies them would.
//
// Usage:
//   node scripts/examples/run-examples.mjs [--list] [--only <substring>] <file|dir> ...
//
// Each fenced code block in python, javascript/js, typescript/ts or go is an
// example. A bash block is an example only when it calls api.fish.audio
// (install, export and playback commands are not). Every example runs unless
// the line above its fence marks it:
//
//   {/* example: skip <reason> */}      in .mdx (MDX comment, not rendered)
//   <!-- example: skip <reason> -->     in .md (HTML comment, not rendered)
//
// or, for a block that uses what the block before it in the same language
// made, `example: continues`: it then runs with that block in front. A block
// marked `example: setup` (a page's client set up for another provider's SDK)
// runs as an example, and every later fragment in its language on the page
// runs after it instead of after the prelude. A block
// that shows how to handle an API error says `example: expects-api-error 400`
// with the HTTP status it expects; any other error status still fails it.
//
// A skipped example is listed with its reason in every run; a marker without
// a reason is an error. See scripts/examples/README.md.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  cp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
  appendFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Sample clips the docs serve at /samples/: pages download them by name, so
// an example that names one gets the real file, not a generated clip.
const SAMPLES = path.join(HERE, "..", "..", "samples");
const PRELUDE = path.join(HERE, "prelude");
const HOOKS = path.join(HERE, "hooks");
// What an example's process gets from the runner's environment.
const CHILD_ENV =
  /^(PATH|HOME|USER|LANG|LC_\w+|TMPDIR|TEMP|TMP|TZ|SSL_CERT_\w+|(?:HTTPS?|ALL|NO)_PROXY|(?:https?|all|no)_proxy|FISH_API_KEY|REFERENCE_ID|EXAMPLES_PROTECTED_VOICES|GO\w+|CGO_\w+|XDG_\w+)$/;
const TIMEOUT_MS = Number(process.env.EXAMPLES_TIMEOUT_MS || 150_000);
const CONCURRENCY = Number(process.env.EXAMPLES_CONCURRENCY || 4);
const RETRY_DELAY_MS = 15_000;
// A public voice from the Fish Audio library, for examples that need one.
const DEFAULT_VOICE = "802e3bc2b27e49c2995d23ef70e6ac89";

// Every audio file name an example mentions (such as "meeting.wav" or
// "@speech.mp3") is there when it runs: a short clip the runner makes with the
// API at the start, in the format the extension names. A file the example
// writes is simply overwritten.
const AUDIO_NAME = /[\w./-]*\.(wav|mp3|pcm|opus|ogg|flac|m4a)\b/g;
const IMAGE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

const LANG = {
  python: "python",
  py: "python",
  javascript: "js",
  js: "js",
  typescript: "ts",
  ts: "ts",
  go: "go",
  bash: "bash",
  sh: "bash",
  shell: "bash",
  curl: "bash",
};

// ---------------------------------------------------------------- extraction

export function extractExamples(file, text) {
  const lines = text.split("\n");
  const out = [];
  // The latest `example: setup` block in each language.
  const setups = {};
  for (let i = 0; i < lines.length; i++) {
    // A CommonMark fence: three or more backticks or tildes, then the
    // language. It closes at a line of the same character, at least as long.
    // It may sit in a list item ("1. ```python") or a block quote ("> ```").
    const open =
      /^((?:\s*(?:>|(?:[-*+]|\d{1,9}[.)])(?=\s)))*\s*)(`{3,}|~{3,})\s*([\w+-]+)?(.*)$/.exec(
        lines[i]
      );
    if (!open) continue;
    const [, lead, fence, tag = ""] = open;
    if (fence[0] === "`" && open[4].includes("`")) continue;
    const quoted = lead.includes(">");
    // A list item's content is indented to where its fence starts.
    const indent = quoted ? "" : " ".repeat(lead.length);
    const unquote = l => (quoted ? l.replace(/^\s*(>\s?)+/, "") : l);
    const close = new RegExp(
      `^${quoted ? "[\\s>]*" : "\\s*"}${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`
    );
    let j = i + 1;
    while (j < lines.length && !close.test(lines[j])) j++;
    const body = lines
      .slice(i + 1, j)
      .map(unquote)
      .map(l => (l.startsWith(indent) ? l.slice(indent.length) : l.trimStart()))
      .join("\n");
    const lang = LANG[tag.toLowerCase()];
    const startLine = i + 1;
    i = j;
    if (!lang) continue;
    if (lang === "bash" && !/api\.fish\.audio/.test(body)) continue;

    let k = startLine - 2;
    while (k >= 0 && lines[k].trim() === "") k--;
    const prev = k >= 0 ? lines[k].trim() : "";
    const marker =
      /^\{\/\*\s*example:\s*(.*?)\s*\*\/\}$/.exec(prev) ||
      /^<!--\s*example:\s*(.*?)\s*-->$/.exec(prev);
    let skip = null;
    let markerError = null;
    let continues = null;
    let expectsApiError = null;
    let isSetup = false;
    if (marker) {
      const m = /^skip\b\s*(.*)$/.exec(marker[1]);
      const e = /^expects-api-error\b\s*(.*)$/.exec(marker[1]);
      if (e) {
        if (/^[45]\d\d$/.test(e[1])) expectsApiError = e[1];
        else
          markerError =
            "example: expects-api-error needs the HTTP status it expects, such as 400";
      } else if (/^setup$/.test(marker[1])) {
        if (!["python", "js", "ts"].includes(lang))
          markerError =
            "example: setup works for Python, JavaScript and TypeScript blocks";
        else isSetup = true;
      } else if (/^continues$/.test(marker[1])) {
        continues = [...out].reverse().find(e => e.lang === lang);
        if (!continues)
          markerError =
            "example: continues, but no earlier example in this language on the page";
        else if (continues.skip || continues.markerError) {
          // Running it would run the skipped block too.
          markerError = `example: continues, but the block it continues (line ${continues.line}) is skipped or has a bad marker; skip this one too`;
          continues = null;
        }
      } else if (!m) markerError = `unknown example marker "${marker[1]}"`;
      else if (!m[1]) markerError = "example: skip needs a reason";
      else skip = m[1];
    }
    // A block that continues the one before it runs with that block's code
    // in front, as a reader who followed the page would have it.
    const code = continues ? `${continues.code}\n${body}` : body;
    const ex = {
      file,
      line: startLine,
      lang,
      code,
      skip,
      markerError,
      continues: !!continues,
      expectsApiError,
      // Run in front of this block, if it is a fragment, instead of the
      // prelude.
      setup: setups[lang]?.code ?? null,
      setupLine: setups[lang]?.line ?? null,
    };
    out.push(ex);
    if (isSetup) setups[lang] = ex;
  }
  return out;
}

// A block that uses a name only its page gives it (the client made earlier,
// the reader's own helper functions, an SDK import further up) is a fragment:
// it runs after the prelude for its language, which provides those names
// (prelude/*). Any other block is complete and runs exactly as written; in Go
// that is a `package main` program. A block wrongly taken as complete fails
// with a missing name, so the mistake shows.
const PAGE_NAMES = {
  python:
    "client FishAudio AsyncFishAudio Prosody ReferenceAudio TTSConfig save os asyncio audio_bytes sample send_to_websocket send_to_player update_captions play_audio text_chunks stream_text llm_tokens traceparent current_traceparent",
  js: "client fishAudio audioFile request textStream audio traceparent currentTraceparent readFile writeFile createReadStream FishAudioClient play FishAudioError FishAudioTimeoutError RealtimeSTTError RealtimeTTSError RealtimeEvents NotFoundError UnauthorizedError BadRequestError ForbiddenError TooManyRequestsError RateLimitError APIConnectionError PlaybackError PaymentRequiredError UnprocessableEntityError ServerError",
};
PAGE_NAMES.ts = PAGE_NAMES.js;

function defines(code, name, lang) {
  const n = name.replace(/\$/g, "\\$");
  const forms =
    lang === "python"
      ? [
          `^\\s*(async\\s+def|def|class)\\s+${n}\\b`,
          `^\\s*${n}\\s*(,[^=\\n]*)?=(?!=)`,
          `^\\s*[\\w, ]*\\b${n}\\s*=(?!=)`,
          `\\bimport\\s+([\\w.]+\\s+as\\s+)?${n}\\b`,
          `^\\s*from\\s+\\S+\\s+import\\s+[^\\n]*\\b${n}\\b`,
          `^\\s*from\\s+\\S+\\s+import\\s*\\([^)]*\\b${n}\\b`,
          `\\b(for|as)\\s+(\\w+\\s*,\\s*)*${n}\\b`,
          `\\bdef\\s+\\w+\\([^)]*\\b${n}\\b`,
        ]
      : [
          `\\b(const|let|var|function|class)\\s+${n}\\b`,
          `\\b(const|let|var)\\s*[{[][^=]*\\b${n}\\b[^=]*[}\\]]\\s*=`,
          `^\\s*import\\b[^;]*\\b${n}\\b[^;]*\\bfrom\\b`,
          `\\(\\s*([\\w\\s,]*,\\s*)?${n}\\b[^)]*\\)\\s*(=>|\\{)`,
          `\\b${n}\\s*=>`,
        ];
  return forms.some(f => new RegExp(f, "m").test(code));
}

function uses(code, name) {
  // As a name, not as a property (x.client), a key (client: ...) or a word
  // inside a string or comment on the same line.
  const n = name.replace(/\$/g, "\\$");
  return code
    .split("\n")
    .map(l =>
      l.replace(/(#|\/\/).*$/, "").replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""')
    )
    .some(l => new RegExp(`(?<![\\w.$])${n}\\b(?!\\s*:(?!:))`).test(l));
}

// The top-level names a setup block defines (its client, its imports).
function setupNames(code, lang) {
  const names = new Set();
  const add = list =>
    list
      .split(",")
      .map(n => n.trim().split(/\s+as\s+/).pop().trim())
      .filter(n => /^[A-Za-z_$][\w$]*$/.test(n))
      .forEach(n => names.add(n));
  for (const line of code.split("\n")) {
    let m;
    if (lang === "python") {
      if ((m = /^([A-Za-z_]\w*)\s*(?::[^=]*)?=(?!=)/.exec(line))) add(m[1]);
      else if ((m = /^(?:async\s+def|def|class)\s+(\w+)/.exec(line))) add(m[1]);
      else if ((m = /^from\s+\S+\s+import\s+\(?([^)#]*)/.exec(line))) add(m[1]);
      else if ((m = /^import\s+([^#]*)/.exec(line)))
        add(m[1].replace(/\.\w+/g, ""));
    } else {
      if ((m = /^(?:export\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/.exec(line)))
        add(m[1]);
      else if ((m = /^import\s+(?:type\s+)?([^"']*?)\s+from\b/.exec(line)))
        add(m[1].replace(/[{}*]/g, ",").replace(/\btype\s+/g, ""));
    }
  }
  return [...names];
}

export function isFragment(ex) {
  if (ex.lang === "go") return !/^package\s+main\b/m.test(ex.code);
  const names = PAGE_NAMES[ex.lang];
  if (!names) return false;
  // On a page with a setup block, the names it defines are page names too.
  const all = [
    ...names.split(" "),
    ...(ex.setup ? setupNames(ex.setup, ex.lang) : []),
  ];
  return all.some(n => uses(ex.code, n) && !defines(ex.code, n, ex.lang));
}

// Placeholders a reader replaces with their own values. The runner puts in a
// working value so that the rest of the example still runs.
const KEY_EXPR = {
  python: '__import__("os").environ["FISH_API_KEY"]',
  js: "process.env.FISH_API_KEY",
  ts: "process.env.FISH_API_KEY",
  go: 'os.Getenv("FISH_API_KEY")',
};
// A block that changes or deletes a voice must never get the shared voice:
// it gets an id that cannot exist, and fails with a 404 if it runs.
const CHANGES_VOICE =
  /\bvoices\.(update|delete)\s*\(|\.Voices\.(Update|Delete)\s*\(|(-X|--request)\s+(DELETE|PATCH|PUT)\b|method\s*[:=]\s*["'](DELETE|PATCH|PUT)["']|requests\.(delete|patch|put)\s*\(|http\.Method(Delete|Patch|Put)\b/i;
const NO_VOICE = "00000000000000000000000000000000";
export function fillPlaceholders(ex) {
  let code = tagTitles(ex.code);
  const voice = CHANGES_VOICE.test(code)
    ? NO_VOICE
    : process.env.REFERENCE_ID || DEFAULT_VOICE;
  if (KEY_EXPR[ex.lang])
    code = code.replace(
      /(["'])(your_api_key|your_api_key_here|YOUR_API_KEY)\1/g,
      KEY_EXPR[ex.lang]
    );
  if (ex.lang === "bash") {
    code = code.replace(
      /'Authorization: Bearer <token>'/g,
      '"Authorization: Bearer $FISH_API_KEY"'
    );
    code = code.replace(/Bearer <token>/g, "Bearer $FISH_API_KEY");
  } else if (KEY_EXPR[ex.lang])
    code = code.replace(
      /(["'])Bearer <token>\1/g,
      `"Bearer " + ${KEY_EXPR[ex.lang]}`
    );
  code = code.replace(
    /(["'])(your_model_id|YOUR_VOICE_ID|your_voice_id|model-id|<voice-id>|<model-id>|speaker-[a-z]-id)\1/g,
    `$1${voice}$1`
  );
  // "/path/to/your/audio/file.mp3" and the like: the sample file of that type.
  code = code.replace(
    /(["'])\/?path\/to\/your\/[^"'\n]*?\.(\w+)\1/g,
    (_, q, ext) => `${q}${ext === "png" ? "image.png" : `audio.${ext}`}${q}`
  );
  return code;
}

async function collectFiles(args) {
  const files = [];
  for (const a of args) {
    const s = await stat(a);
    if (s.isDirectory()) {
      for (const e of await readdir(a, { recursive: true })) {
        if (
          /\.(md|mdx)$/.test(e) &&
          !e.split(path.sep).includes("node_modules")
        )
          files.push(path.join(a, e));
      }
    } else files.push(a);
  }
  return files.sort();
}

// ------------------------------------------------------------------- running

const children = new Set();
// Set when the run is cancelled: no new example or retry starts, and the
// runner's own requests are tried once, so cleanup fits in GitHub's grace time.
let stopping = false;

// The key never reaches the log: it is cut out of everything an example
// prints (GitHub also masks secrets, but does not promise to).
function redact(text) {
  const key = process.env.FISH_API_KEY;
  return key ? text.split(key).join("***") : text;
}

function run(cmd, args, opts = {}) {
  return new Promise(resolve => {
    // A cancelled run starts nothing new: the kill pass has already run.
    if (stopping)
      return resolve({ code: "stopped", out: "Stopped before it ran." });
    const child = spawn(cmd, args, {
      ...opts,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    children.add(child.pid);
    let out = "";
    const add = d => {
      out += d;
      // Redact before cutting, so the cut cannot leave part of the key.
      if (out.length > 200_000) out = redact(out).slice(-100_000);
    };
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    }, opts.timeout ?? TIMEOUT_MS);
    child.on("close", code => {
      children.delete(child.pid);
      clearTimeout(timer);
      resolve({ code: timedOut ? "timeout" : code, out: redact(out) });
    });
    child.on("error", e => {
      children.delete(child.pid);
      clearTimeout(timer);
      resolve({ code: "spawn-error", out: String(e) });
    });
  });
}

// The runner's own requests (sample clips, the voice list) are tried three
// times (a delete five), so a passing network error or 5xx does not stop the run. A 429
// or 503 that says when to come back (Retry-After, in seconds, at most a
// minute) waits that long instead. With `pass429`, a 429 is returned to the
// caller instead (deleting voices has its own rule for it).
const apiRetryMs = () => Number(process.env.EXAMPLES_API_RETRY_MS ?? 5_000);
async function apiFetch(url, init = {}, tries = 3, { pass429 = false } = {}) {
  let last;
  let wait = 0;
  for (let attempt = 0; attempt < (stopping ? 1 : tries); attempt++) {
    if (attempt)
      await new Promise(r => setTimeout(r, wait ?? apiRetryMs() * attempt));
    wait = null;
    try {
      const res = await fetch(url, {
        ...init,
        headers: {
          Authorization: `Bearer ${process.env.FISH_API_KEY}`,
          ...init.headers,
        },
      });
      if (res.status < 500 && (res.status !== 429 || pass429)) return res;
      const after = Number(res.headers.get("retry-after"));
      if (res.headers.get("retry-after") && after >= 0)
        wait = Math.min(after, 60) * 1000;
      last = new Error(
        `HTTP ${res.status} ${(await res.text()).slice(0, 200)}`
      );
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

async function makeFixtures(dir) {
  await mkdir(dir, { recursive: true });
  const make = async (format, tries = 3) => {
    try {
      return await makeOnce(format);
    } catch (e) {
      if (tries <= 1 || stopping || e.answered) throw e;
      await new Promise(r => setTimeout(r, 5000));
      return make(format, tries - 1);
    }
  };
  const makeOnce = async format => {
    const res = await apiFetch("https://api.fish.audio/v1/tts", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        model: "s3-pro-free",
      },
      body: JSON.stringify({
        text: "Hello from Fish Audio. This short clip is the sample audio for the documentation examples.",
        format,
        sample_rate: format === "wav" || format === "pcm" ? 16000 : undefined,
      }),
    });
    if (!res.ok)
      throw Object.assign(
        new Error(
          `could not make the ${format} fixture: HTTP ${res.status} ${await res.text()}`
        ),
        { answered: true }
      );
    // A body cut off midway is tried again, like a failed request.
    return Buffer.from(await res.arrayBuffer());
  };
  const wav = await make("wav");
  const mp3 = await make("mp3");
  const pcm = await make("pcm");
  const fixtures = { wav, mp3, pcm, opus: await make("opus") };
  fixtures.ogg = fixtures.opus;
  fixtures.flac = fixtures.m4a = wav; // read as audio by the API, which detects the format
  await writeFile(
    path.join(dir, "fixtures.json"),
    JSON.stringify(Object.keys(fixtures))
  );
  for (const [ext, data] of Object.entries(fixtures))
    await writeFile(path.join(dir, `_sample.${ext}`), data);
  // A 1x1 PNG, for examples that upload a cover image.
  await writeFile(
    path.join(dir, "image.png"),
    Buffer.from(IMAGE_PNG, "base64")
  );
}

async function placeFixtures(fixtures, dir, code) {
  await cp(path.join(fixtures, "image.png"), path.join(dir, "image.png"));
  for (const m of code.matchAll(AUDIO_NAME)) {
    const name = m[0].replace(/^@/, "");
    if (name.includes("://") || name.startsWith("/") || name.includes(".."))
      continue;
    const dest = path.join(dir, name);
    await mkdir(path.dirname(dest), { recursive: true });
    const own = path.join(SAMPLES, name);
    await cp(existsSync(own) ? own : path.join(fixtures, `_sample.${m[1]}`), dest);
  }
  // The usual names for "your audio", also when the example builds the name.
  for (const name of ["audio.wav", "audio.mp3", "speech.wav"])
    await cp(
      path.join(fixtures, `_sample.${name.split(".")[1]}`),
      path.join(dir, name)
    );
}

const goImports = [
  "context",
  "errors",
  "fmt",
  "io",
  "log",
  "os",
  "time",
  "strings",
];

function goProgram(ex, code) {
  if (!isFragment(ex)) return code;
  // Hoist import lines out of the fragment and run the rest inside a function
  // that may return an error, after the prelude's ctx and client. goimports
  // then fixes the import list.
  const imports = [];
  // Type and function declarations go to package level; the rest runs in run().
  const decls = [];
  const rest = [];
  const src = code.split("\n");
  for (let i = 0; i < src.length; i++) {
    if (/^(type|func)\s/.test(src[i])) {
      let j = i;
      if (!/}\s*$/.test(src[i]) || /{\s*$/.test(src[i]))
        while (j < src.length && src[j] !== "}") j++;
      decls.push(...src.slice(i, j + 1));
      i = j;
    } else rest.push(src[i]);
  }
  const body = rest
    .filter(l => {
      const m = /^import\s+(.*)$/.exec(l.trim());
      if (m && !m[1].startsWith("(")) {
        imports.push(m[1]);
        return false;
      }
      return true;
    })
    .join("\n");
  return `package main

import (
\tfishaudio "github.com/fishaudio/fish-audio-go"
${goImports.map(p => `\t"${p}"`).join("\n")}
${imports.map(p => `\t${p}`).join("\n")}
)

${decls.join("\n")}

var (
\tctx    = context.Background()
\tclient = fishaudio.NewClient()
\t// Stand for the reader's own audio and long text.
\taudioData, _ = os.ReadFile("audio.wav")
\tlongText = "Hello from Fish Audio. This is a longer text for the stream."
)

func main() {
\tif err := run(); err != nil {
\t\tlog.Fatal(err)
\t}
}

func run() error {
${body}
\treturn nil
}
`;
}

async function runGo(ex, code, dir, env) {
  const src = goProgram(ex, code);
  await writeFile(path.join(dir, "main.go"), src);
  // Next to the example, not in it: logs the API's error answers (hooks/).
  await cp(
    path.join(HOOKS, "go", "zz_examples_http_log.go"),
    path.join(dir, "zz_examples_http_log.go")
  );
  // A fragment gets its imports from goimports; a whole program builds as
  // written, so a missing import fails it.
  let r = { code: 0 };
  if (isFragment(ex)) {
    const goimports = process.env.EXAMPLES_GOIMPORTS || "goimports";
    r = await run(goimports, ["-w", "main.go"], { cwd: dir, env });
    if (r.code !== 0) return r;
  }
  // A fragment may declare a value it does not use, which Go refuses to
  // compile; mark those as used and build again.
  for (let attempt = 0; attempt < 3; attempt++) {
    r = await run("go", ["build", "-o", "example", "."], { cwd: dir, env });
    if (r.code === 0 || !isFragment(ex)) break;
    const unused = [...r.out.matchAll(/declared and not used: (\w+)/g)].map(
      m => m[1]
    );
    if (!unused.length) break;
    // Mark each one used on the line after it is declared, in its own scope.
    const lines = (await readFile(path.join(dir, "main.go"), "utf8")).split(
      "\n"
    );
    const at = [
      ...r.out.matchAll(/main\.go:(\d+):\d+: declared and not used: (\w+)/g),
    ].map(m => [Number(m[1]), m[2]]);
    const indent = l => /^\s*/.exec(l)[0].replace(/ {4}/g, "\t").length;
    for (const [ln, name] of at.sort((a, b) => b[0] - a[0])) {
      // Before the end of the scope it was declared in: the first later line
      // indented less, or the wrapper's closing "return nil".
      const own = indent(lines[ln - 1]);
      let k = ln;
      while (
        k < lines.length &&
        lines[k] !== "\treturn nil" &&
        (lines[k].trim() === "" || indent(lines[k]) >= own)
      )
        k++;
      // An unused err is returned, so that an API error fails the example;
      // any other value is marked used.
      lines.splice(
        k,
        0,
        name === "err"
          ? `${"\t".repeat(own)}if err != nil {\n${"\t".repeat(own + 1)}return err\n${"\t".repeat(own)}}`
          : `${"\t".repeat(own)}_ = ${name}`
      );
    }
    const text = lines.join("\n");
    await writeFile(path.join(dir, "main.go"), text);
  }
  if (r.code !== 0) return r;
  return run(path.join(dir, "example"), ["audio.wav"], { cwd: dir, env });
}

async function runOne(ex, workRoot, fixtures, idx) {
  const dir = path.join(workRoot, ex.lang === "go" ? "go" : ".", `ex-${idx}`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  // An example gets the API key and what its toolchain needs, not the rest
  // of the runner's environment.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => CHILD_ENV.test(k))
  );
  Object.assign(env, {
    // setup.sh puts a silent ffplay and mpv there, for examples that play audio.
    PATH: `${path.join(workRoot, "bin")}${path.delimiter}${process.env.PATH}`,
    REFERENCE_ID: process.env.REFERENCE_ID || DEFAULT_VOICE,
    EXAMPLES_HTTP_LOG: path.join(dir, "http-errors.log"),
    // The hooks refuse to change or delete these voices.
    EXAMPLES_PROTECTED_VOICES: [DEFAULT_VOICE, process.env.REFERENCE_ID]
      .filter(Boolean)
      .join(","),
    PYTHONPATH: path.join(HOOKS, "python"),
    PYTHONDONTWRITEBYTECODE: "1",
  });
  const r = await runIn(ex, dir, env, workRoot, fixtures);
  // An example that exits 0 after the API answered it with an error (it
  // caught and printed the error, or read the error body as data) fails.
  // A block marked expects-api-error may get only the status it names.
  if (r.code === 0 && existsSync(env.EXAMPLES_HTTP_LOG)) {
    const errors = (await readFile(env.EXAMPLES_HTTP_LOG, "utf8"))
      .split("\n")
      .filter(l => l.trim() && l.split(" ")[0] !== ex.expectsApiError)
      .join("\n");
    if (errors)
      return {
        code: "api-error",
        out: `${r.out}\nError: the API answered ${errors.split("\n").join(", ")} and the example still exited 0`,
      };
  }
  return r;
}

async function runIn(ex, dir, env, workRoot, fixtures) {
  const frag = isFragment(ex);
  const code = fillPlaceholders(ex);
  // A fragment on a page with a setup block runs after that block.
  const setup =
    frag && ex.setup ? fillPlaceholders({ ...ex, code: ex.setup }) + "\n" : null;
  await placeFixtures(fixtures, dir, code);
  // An example that reads the audio path from its command line gets a sample.
  const argv = ["audio.wav"];
  switch (ex.lang) {
    case "python": {
      const pre =
        setup ??
        (frag ? await readFile(path.join(PRELUDE, "prelude.py"), "utf8") : "");
      await writeFile(path.join(dir, "example.py"), pre + code + "\n");
      return run(
        process.env.EXAMPLES_PYTHON || "python3",
        ["example.py", ...argv],
        { cwd: dir, env }
      );
    }
    case "js":
    case "ts": {
      const pre =
        setup ??
        (frag ? await readFile(path.join(PRELUDE, "prelude.mjs"), "utf8") : "");
      const name = ex.lang === "ts" ? "example.mts" : "example.mjs";
      await writeFile(path.join(dir, name), pre + code + "\n");
      // Node runs TypeScript by stripping the types, so a complete TypeScript
      // example, or a fragment with its page's setup in front, is
      // type-checked first: a wrong field type fails it.
      if (ex.lang === "ts" && (!frag || setup)) {
        const tc = await run(
          path.join(workRoot, "node_modules", ".bin", "tsc"),
          [
            "--noEmit",
            "--strict",
            "--skipLibCheck",
            "--target",
            "es2022",
            "--module",
            "nodenext",
            "--types",
            "node",
            name,
          ],
          { cwd: dir, env }
        );
        if (tc.code !== 0) return tc;
      }
      return run(
        "node",
        [
          "--import",
          pathToFileURL(path.join(HOOKS, "http-log.mjs")).href,
          name,
          ...argv,
        ],
        { cwd: dir, env }
      );
    }
    case "go":
      return runGo(ex, code, dir, env);
    case "bash": {
      const pre = await readFile(path.join(PRELUDE, "prelude.sh"), "utf8");
      await writeFile(path.join(dir, "example.sh"), pre + code + "\n");
      return run("bash", ["example.sh"], { cwd: dir, env });
    }
  }
}

async function pool(items, n, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < items.length && !stopping) {
        const i = next++;
        results[i] = await fn(items[i], i);
      }
    })
  );
  return results;
}

// Voices the examples create (cloning examples) are deleted at the end of the
// run, so a daily run does not fill the account with copies. The runner adds
// a tag of its own to the title of every voice an example creates ("My Voice
// [examples 1a2b3c4d]"), and deletes exactly the voices with its tag: never a
// voice someone else made, nor one another run is still using. A tagged voice
// older than two hours is left from an earlier run (killed, or out of delete
// quota): the sweep (--sweep, examples-sweep.yaml) deletes it, not the runs.
//
// The API lets a team delete 60 voices an hour and answers 429 after that.
// Running out of that quota is not a fault of the examples: the run's voices
// stay, tagged, for the sweep, and the run passes with a warning. A voice that
// cannot be deleted for any other reason fails the run.
const TAG_PREFIX = "[examples ";
const RUN_TAG = `${TAG_PREFIX}${randomUUID().slice(0, 8)}]`;
// Only a title that ends in exactly such a tag is the runner's.
const TAG_RE = /\[examples [0-9a-f]{8}\]$/;
const STALE_MS = 2 * 60 * 60 * 1000;
const CREATES_VOICE =
  /\bvoices\.(ivc\.)?create\s*\(|\.Voices\.Create\s*\(|\/model\b[\s\S]*(--form|-F)\s|(--form|-F)\s[\s\S]*\/model\b|POST[\s\S]{0,80}\/model["'\s]/;

// The title of a voice a block creates gets the run's tag.
export function tagTitles(code, tag = RUN_TAG) {
  if (!CREATES_VOICE.test(code)) return code;
  // curl first: its rewritten `"title=..."` no longer looks like `title="..."`.
  return code
    .replace(
      /(--form|-F)\s+(?:(["'])title=([^"'\n]+)\2|title=(["'])([^"'\n]+)\4|title=([^\s"'\\]+))/g,
      (_, flag, _q1, a, _q2, b, c) => `${flag} "title=${a ?? b ?? c} ${tag}"`
    )
    .replace(
      /(\btitle\s*[:=]\s*)(["'])([^"'\n]+)\2/gi,
      (_, a, q, t) => `${a}${q}${t} ${tag}${q}`
    );
}

async function taggedVoices() {
  const voices = [];
  for (let page = 1; page <= 10; page++) {
    const res = await apiFetch(
      `https://api.fish.audio/model?self=true&sort_by=created_at&page_size=100&page_number=${page}&title=${encodeURIComponent(TAG_PREFIX)}`
    );
    if (!res.ok)
      throw new Error(`could not list your voices: HTTP ${res.status}`);
    const items = (await res.json()).items;
    if (!Array.isArray(items))
      throw new Error("could not list your voices: the answer had no items");
    voices.push(...items.filter(v => TAG_RE.test(v.title ?? "")));
    if (items.length < 100) break;
  }
  return voices;
}

// Returns null when the voice is gone, or { why, quota } when it is not;
// `quota` is true when the API refused for the team's delete quota (a 429
// that says "delete rate limit"). A 5xx or a network error is tried five times. A 429
// waits once per cleanup, as long as Retry-After asks (at most a minute), in
// case the limit is a short burst; after a second quota 429, or a Retry-After
// over a minute, the quota counts as spent and the cleanup sends no more
// deletes (`state` carries that). Any other 429 is a failure.
const QUOTA_WAIT_MAX_S = 60;
const CLEANUP_CAP_MS = Number(process.env.EXAMPLES_CLEANUP_CAP_MS || 120_000);
export async function deleteVoice(v, state = {}) {
  if ([DEFAULT_VOICE, process.env.REFERENCE_ID].includes(v._id))
    return { why: "it is a voice the examples share", quota: false };
  if (state.spent)
    return { why: `the delete quota is used up (${state.spent})`, quota: true };
  try {
    for (;;) {
      const res = await apiFetch(
        `https://api.fish.audio/model/${v._id}`,
        { method: "DELETE" },
        5,
        { pass429: true }
      );
      if (res.ok || res.status === 404) return null;
      const answer = `HTTP ${res.status} ${(await res.text()).slice(0, 200)}`;
      if (res.status !== 429) return { why: answer, quota: false };
      const quota = /delete rate limit/i.test(answer);
      const header = res.headers.get("retry-after");
      const after = header === null ? NaN : Number(header);
      if (state.waited || stopping || after > QUOTA_WAIT_MAX_S) {
        if (quota) state.spent = answer;
        return { why: answer, quota };
      }
      state.waited = true;
      await new Promise(r =>
        setTimeout(r, after >= 0 ? after * 1000 : apiRetryMs())
      );
    }
  } catch (e) {
    return { why: e.message, quota: false };
  }
}

// With a run tag: deletes that run's voices, and no other. Without (the
// sweep): deletes tagged voices older than two hours that earlier runs left,
// at most `max`. A run never spends its time on other runs' leftovers: that
// is the sweep's job, with its own budget. Returns every voice it tried and
// could not delete, with the reason. Past `budgetMs` the rest are not tried
// and count as failures.
export async function deleteTaggedVoices(
  runTag = RUN_TAG,
  { max = Infinity, budgetMs = 90 * 1000 } = {}
) {
  const state = {};
  const deadline = Date.now() + budgetMs;
  const left = [];
  const tagged = await taggedVoices();
  const todo = runTag
    ? tagged.filter(v => v.title.endsWith(runTag))
    : tagged
        // younger: another run may still be using it
        .filter(v => Date.now() - Date.parse(v.created_at) > STALE_MS)
        .slice(0, max);
  for (const v of todo) {
    const res =
      Date.now() > deadline && !state.spent
        ? { why: "the cleanup ran out of time", quota: false }
        : await deleteVoice(v, state);
    console.log(
      `${res ? "Could not delete" : "Deleted"} the voice "${v.title}" (${v._id}) that ${runTag ? "an example" : "an earlier run"} created${res ? `: ${res.why}` : ""}.`
    );
    if (res) left.push({ ...v, mine: !!runTag, why: res.why, quota: res.quota });
  }
  return left;
}

// A voice created during the run without the tag (its title was not a plain
// string the runner could tag) is reported, not deleted: it might be someone
// else's.
async function untaggedNewVoices(startedAt) {
  const res = await apiFetch(
    "https://api.fish.audio/model?self=true&sort_by=created_at&page_size=100"
  );
  if (!res.ok)
    throw new Error(`could not list your voices: HTTP ${res.status}`);
  const items = (await res.json()).items;
  if (!Array.isArray(items))
    throw new Error("could not list your voices: the answer had no items");
  return items.filter(
    v => !TAG_RE.test(v.title ?? "") && Date.parse(v.created_at) >= startedAt
  );
}

// GitHub workflow commands: escape a message and a property value.
const escData = v =>
  String(v).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escProp = v => escData(v).replace(/:/g, "%3A").replace(/,/g, "%2C");

// The line a reader would look at first: the error, not the stack below it.
function errorLine(out) {
  const lines = out.trim().split("\n");
  const hit = lines.find(l =>
    /(^\w*(Error|Exception)\b|\bError:|error:|undefined:|not defined|declared and not used|^curl: |^panic:|^\S+\.go:\d+)/.test(
      l.trim()
    )
  );
  return (hit || lines.slice(-1)[0] || "no output").trim().slice(0, 300);
}

// ---------------------------------------------------------------------- main

async function main() {
  // Nothing the runner prints carries the key.
  for (const k of ["log", "error", "warn"]) {
    const orig = console[k].bind(console);
    console[k] = (...a) => orig(...a.map(x => redact(String(x))));
  }
  const argv = process.argv.slice(2);
  // --sweep: run no example; delete tagged voices that earlier runs left
  // (older than two hours), at most EXAMPLES_SWEEP_MAX (default 30) so later
  // runs keep most of the hour's delete quota. Out of quota is a warning.
  if (argv.includes("--sweep")) {
    const max = Number(process.env.EXAMPLES_SWEEP_MAX || 30);
    if (argv.length > 1 || !Number.isInteger(max) || max < 1 || max > 30) {
      console.error(
        "usage: run-examples.mjs --sweep (alone; EXAMPLES_SWEEP_MAX a whole number from 1 to 30)"
      );
      process.exit(2);
    }
    if (!process.env.FISH_API_KEY) {
      console.error("FISH_API_KEY is not set.");
      process.exit(2);
    }
    const left = await deleteTaggedVoices(null, { max, budgetMs: 5 * 60 * 1000 });
    const quota = left.filter(v => v.quota);
    if (quota.length)
      console.log(
        `::warning::The delete quota (60 voices an hour for the team) is used up; ${quota.length} left-over voice(s) stay for the next sweep.`
      );
    for (const v of left.filter(v => !v.quota))
      console.log(
        `::error::A voice an earlier run left could not be deleted: "${escData(v.title)}" (${v._id}): ${escData(v.why)}.`
      );
    process.exit(left.some(v => !v.quota) ? 1 : 0);
  }
  const list = argv.includes("--list");
  const onlyIdx = argv.indexOf("--only");
  const only = onlyIdx >= 0 ? argv[onlyIdx + 1] : null;
  let targets = argv.filter(
    (a, i) => !a.startsWith("--") && !(onlyIdx >= 0 && i === onlyIdx + 1)
  );
  // The workflow passes the pages as a JSON list.
  if (!targets.length && process.env.EXAMPLES_PATHS)
    targets = JSON.parse(process.env.EXAMPLES_PATHS);
  if (!targets.length) {
    console.error(
      "usage: run-examples.mjs [--list] [--only <substring>] <file|dir> ..."
    );
    process.exit(2);
  }

  const files = await collectFiles(targets);
  // A page directory with no example at all, or (with --require-examples) a
  // file without one, means the extractor broke or the page lost them.
  const requireAll = argv.includes("--require-examples");
  for (const t of targets) {
    const dir = (await stat(t)).isDirectory();
    if (!dir && !requireAll) continue;
    let n = 0;
    const at = path.resolve(t);
    for (const f of files.filter(f =>
      dir
        ? path.resolve(f).startsWith(at + path.sep)
        : path.resolve(f) === at
    ))
      n += extractExamples(f, await readFile(f, "utf8")).filter(
        e => !e.skip && !e.markerError
      ).length;
    if (!n) {
      console.error(`::error::No example to run in ${escData(t)}.`);
      process.exit(1);
    }
  }
  let examples = [];
  for (const f of files)
    examples.push(...extractExamples(f, await readFile(f, "utf8")));
  if (only)
    examples = examples.filter(e => `${e.file}:${e.line}`.includes(only));

  const badMarkers = examples.filter(e => e.markerError);
  const skipped = examples.filter(e => e.skip);
  const toRun = examples.filter(e => !e.skip && !e.markerError);

  if (list) {
    for (const e of examples)
      console.log(
        `${e.file}:${e.line}\t${e.lang}\t${e.markerError ? "BAD MARKER" : e.skip ? `skip: ${e.skip}` : isFragment(e) ? (e.setup ? `run (fragment, after the setup at line ${e.setupLine})` : "run (fragment)") : "run"}`
      );
    console.log(
      `\n${examples.length} examples: ${toRun.length} run, ${skipped.length} skipped, ${badMarkers.length} bad markers`
    );
    process.exit(badMarkers.length ? 1 : 0);
  }

  if (!process.env.FISH_API_KEY) {
    console.error("FISH_API_KEY is not set.");
    process.exit(2);
  }
  if (!Number.isInteger(CONCURRENCY) || CONCURRENCY < 1) {
    console.error("EXAMPLES_CONCURRENCY must be a positive whole number.");
    process.exit(2);
  }

  const workRoot =
    process.env.EXAMPLES_WORKDIR || path.join(tmpdir(), "fish-examples");
  const fixtures = path.join(workRoot, "_fixtures");
  await makeFixtures(fixtures);

  const started = Date.now();
  // Voices left for the sweep because the delete quota was used up.
  let quotaLeft = [];
  const cleanUp = async () => {
    try {
      // At most two minutes, whatever the API does.
      let timer;
      const [left, untagged] = await Promise.race([
        (async () => [
          await deleteTaggedVoices(),
          await untaggedNewVoices(started),
        ])(),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("the cleanup did not finish in two minutes")),
            CLEANUP_CAP_MS
          );
        }),
      ]).finally(() => clearTimeout(timer));
      for (const v of untagged)
        console.log(
          `::error::A voice was created during the run without the runner's tag, so it was not deleted: "${escData(v.title)}" (${v._id}). If an example made it, give that example a plain title string; delete the voice by hand.`
        );
      quotaLeft = left.filter(v => v.quota && v.mine);
      const failed = left.filter(v => !v.quota && v.mine);
      if (quotaLeft.length)
        console.log(
          `::warning::The team's voice delete quota (60 an hour) is used up, so ${quotaLeft.length} voice(s) this run created stay on the test account, tagged: ${escData(quotaLeft.map(v => `"${v.title}" (${v._id})`).join(", "))}. The examples themselves passed or failed as reported. The sweep (examples-sweep.yaml) deletes them after two hours.`
        );
      for (const v of failed)
        console.log(
          `::error::The voice "${escData(v.title)}" (${v._id}) that an example created could not be deleted (${escData(v.why)}). The sweep (examples-sweep.yaml) deletes it after two hours; if it is still there then, delete it by hand.`
        );
      return failed.length === 0 && untagged.length === 0;
    } catch (e) {
      console.log(
        `::error::Voices created by the examples were not cleaned up: ${escData(e.message)}`
      );
      return false;
    }
  };
  // One cleanup, whichever path gets there first.
  let cleanup = null;
  const cleanUpOnce = () => (cleanup ??= cleanUp());
  // A cancelled run (a newer push, or by hand) still deletes its voices. The
  // first signal owns the cleanup; GitHub's later SIGTERM finds it running.
  for (const sig of ["SIGINT", "SIGTERM"])
    process.on(sig, async () => {
      if (stopping) return;
      stopping = true;
      for (const pid of children)
        try {
          process.kill(-pid, "SIGKILL");
        } catch {}
      console.log(`Stopped (${sig}); deleting the voices the examples made.`);
      // A create that was in flight may still finish on the server: wait
      // for it, within the 7.5 s GitHub gives before it terminates the job.
      await new Promise(r => setTimeout(r, 5_000));
      await cleanUpOnce();
      process.exit(130);
    });
  // An error in the runner itself (not in an example) fails that example,
  // and the voices are cleaned up whatever happens.
  const attempt = (ex, i) =>
    (stopping
      ? Promise.resolve({ code: "stopped", out: "Stopped before it ran." })
      : runOne(ex, workRoot, fixtures, i)
    ).catch(e => ({
      code: "runner-error",
      out: `Error: the runner could not run this example: ${e.stack ?? e}`,
    }));
  let results;
  let cleaned = false;
  try {
    results = await pool(toRun, CONCURRENCY, async (ex, i) => {
      let r = await attempt(ex, i);
      let retried = false;
      if (r.code !== 0 && !stopping) {
        // One retry, so that a dropped connection or a passing 5xx does not
        // turn the run red. An example that is really broken fails twice.
        retried = true;
        await new Promise(res => setTimeout(res, RETRY_DELAY_MS));
        const first = r;
        r = await attempt(ex, i);
        if (r.code !== 0) r.firstOut = first.out;
      }
      const status =
        r.code === 0 ? (retried ? "passed on retry" : "passed") : "failed";
      console.log(
        `${status === "failed" ? "FAIL" : status === "passed" ? "ok  " : "RETRY"} ${ex.file}:${ex.line} (${ex.lang}${isFragment(ex) ? ", fragment" : ""})`
      );
      return {
        ex,
        status,
        out: r.out,
        code: r.code,
        error: r.code === 0 ? null : errorLine(r.out),
      };
    });
  } finally {
    // On a signal, the handler cleans up (after waiting for creates in
    // flight) and exits.
    if (stopping) await new Promise(() => {});
    cleaned = await cleanUpOnce();
  }

  const failed = results.filter(r => r.status === "failed");
  const flaky = results.filter(r => r.status === "passed on retry");

  for (const r of failed) {
    const tail = r.out.trim().split("\n").slice(-25).join("\n");
    // The example's own output cannot issue workflow commands.
    const token = randomUUID();
    console.log(
      `\n::group::FAILED ${escData(`${r.ex.file}:${r.ex.line}`)} (exit ${r.code})\n::stop-commands::${token}\n${tail}\n::${token}::\n::endgroup::`
    );
    console.log(
      `::error file=${escProp(r.ex.file)},line=${r.ex.line}::${escData(`This example fails when run as written: ${errorLine(r.out)}`)}`
    );
  }
  for (const r of flaky)
    console.log(
      `::warning file=${escProp(r.ex.file)},line=${r.ex.line}::This example failed once and passed on retry.`
    );
  for (const e of badMarkers)
    console.log(
      `::error file=${escProp(e.file)},line=${e.line}::${escData(e.markerError)}`
    );

  const summary = [
    `## Docs examples`,
    ``,
    `${results.length} run in ${Math.round((Date.now() - started) / 1000)} s: ${results.length - failed.length} passed (${flaky.length} on retry), ${failed.length} failed. ${skipped.length} skipped by marker, ${badMarkers.length} bad markers.`,
    ``,
    ...(failed.length
      ? [
          `### Failed`,
          ``,
          ...failed.map(
            r => `- \`${r.ex.file}:${r.ex.line}\` (${r.ex.lang}): ${r.error}`
          ),
          ``,
        ]
      : []),
    ...(quotaLeft.length
      ? [
          `### Voices left for the sweep`,
          ``,
          `The delete quota (60 voices an hour for the team) was used up, so ${quotaLeft.length} voice(s) this run created were not deleted. They keep the run's tag and are deleted by the sweep (examples-sweep.yaml) after two hours.`,
          ``,
        ]
      : []),
    `### Skipped by marker`,
    ``,
    ...skipped.map(e => `- \`${e.file}:${e.line}\` (${e.lang}): ${e.skip}`),
    ``,
  ].join("\n");
  console.log(`\n${summary}`);
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY, redact(summary));
  if (process.env.EXAMPLES_REPORT)
    await writeFile(
      process.env.EXAMPLES_REPORT,
      JSON.stringify(
        results.map(r => ({
          file: r.ex.file,
          line: r.ex.line,
          lang: r.ex.lang,
          status: r.status,
          error: r.error,
          out: r.out.slice(-4000),
        })),
        null,
        2
      )
    );

  process.exit(failed.length || badMarkers.length || !cleaned ? 1 : 0);
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  await main().catch(e => {
    process.stderr.write(
      `::error::The examples runner failed: ${escData(redact(String(e?.stack ?? e)))}\n`
    );
    process.exit(1);
  });
