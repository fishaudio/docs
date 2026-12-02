// Tests for the audio manifest: scripts/tts-manifest.mjs, and the whole of
// scripts/tts-generate.mjs run as a child process against a local fake R2
// (S3 API) and a local fake TTS API. No network and no keys.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import {
  audioHash,
  emptyManifest,
  manifestKey,
  parseManifest,
  prunePages,
  recordVoice,
  voicesToGenerate,
} from "../../scripts/tts-manifest.mjs";
import { findPlayer, stripNonRendered } from "../../scripts/tts-pages.mjs";

const require = createRequire(import.meta.url);
const { decode } = await import(
  pathToFileURL(
    createRequire(require.resolve("fish-audio")).resolve("@msgpack/msgpack")
  ).href
);
const { S3Uploader } = await import(
  pathToFileURL(
    path.join(
      path.dirname(require.resolve("speak-mintlify/package.json")),
      "dist/core/s3-upload.js"
    )
  ).href
);

// --- Unit tests ---------------------------------------------------------

test("the hash changes with the text, the model and the voice", () => {
  const base = { text: "Hello", model: "s3-pro", voiceId: "a" };
  const hash = audioHash(base);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(audioHash({ ...base }), hash);
  assert.notEqual(audioHash({ ...base, text: "Hello." }), hash);
  assert.notEqual(audioHash({ ...base, model: "s2.1-pro" }), hash);
  assert.notEqual(audioHash({ ...base, voiceId: "b" }), hash);
});

test("voicesToGenerate returns changed voices, or all of them with force", () => {
  const manifest = emptyManifest();
  const hashes = { a: "h1", b: "h2" };
  assert.deepEqual(voicesToGenerate(manifest, "p.mdx", hashes), ["a", "b"]);
  recordVoice(manifest, "p.mdx", "a", { hash: "h1" });
  assert.deepEqual(voicesToGenerate(manifest, "p.mdx", hashes), ["b"]);
  recordVoice(manifest, "p.mdx", "b", { hash: "h2" });
  assert.deepEqual(voicesToGenerate(manifest, "p.mdx", hashes), []);
  assert.deepEqual(voicesToGenerate(manifest, "p.mdx", hashes, true), [
    "a",
    "b",
  ]);
  assert.deepEqual(voicesToGenerate(manifest, "p.mdx", { a: "h3", b: "h2" }), [
    "a",
  ]);
});

test("parseManifest accepts a version 1 manifest and rejects anything else", () => {
  const manifest = emptyManifest();
  recordVoice(manifest, "p.mdx", "a", { hash: "h1" });
  assert.deepEqual(parseManifest(JSON.stringify(manifest)), manifest);
  assert.throws(() => parseManifest("{"), /not valid JSON/);
  assert.throws(() => parseManifest("null"), /not a version 1/);
  assert.throws(() => parseManifest('{"version":2,"pages":{}}'), /version 1/);
  assert.throws(() => parseManifest('{"version":1,"pages":[]}'), /version 1/);
});

test("prunePages drops pages that no longer exist", () => {
  const manifest = emptyManifest();
  recordVoice(manifest, "a.mdx", "v", { hash: "1" });
  recordVoice(manifest, "b.mdx", "v", { hash: "2" });
  assert.deepEqual(prunePages(manifest, ["a.mdx"]), ["b.mdx"]);
  assert.deepEqual(Object.keys(manifest.pages), ["a.mdx"]);
  assert.equal(manifestKey(), "audio/_manifest.json");
});

test("recordVoice adds to a page entry that has no voices", () => {
  const manifest = emptyManifest();
  manifest.pages["p.mdx"] = {};
  recordVoice(manifest, "p.mdx", "a", { hash: "h1" });
  assert.deepEqual(manifest.pages["p.mdx"], { voices: { a: { hash: "h1" } } });
  assert.deepEqual(voicesToGenerate(manifest, "p.mdx", { a: "h1" }), []);
});

test("findPlayer finds a rendered player and its page value", () => {
  assert.deepEqual(findPlayer('Text\n\n<AudioTranscript page="a-b" />\n'), {
    page: "a-b",
  });
  assert.deepEqual(findPlayer("<AudioTranscript page='a-b'/>"), {
    page: "a-b",
  });
  assert.deepEqual(findPlayer("<AudioTranscript voices={voices} />"), {
    page: null,
  });
  assert.deepEqual(findPlayer("<AudioTranscript page={slug} />"), {
    page: null,
  });
  assert.equal(findPlayer("<AudioTranscriptList />"), null);
  assert.equal(findPlayer("No player here."), null);
});

test("a player in code or a comment is not a player", () => {
  const cases = [
    '```mdx\n<AudioTranscript page="x" />\n```',
    '~~~\n<AudioTranscript page="x" />\n~~~',
    '  ```jsx title="Example"\n  <AudioTranscript />\n  ```',
    "````md\n```\n<AudioTranscript />\n```\n````",
    "```\nnever closed\n<AudioTranscript />",
    'Use `<AudioTranscript page="x" />` here.',
    '{/* <AudioTranscript page="x" /> */}',
    "{/*\n<AudioTranscript />\n*/}",
    "<!-- <AudioTranscript /> -->",
  ];
  for (const content of cases) assert.equal(findPlayer(content), null, content);
  // Text after a closed fence is kept.
  assert.deepEqual(
    findPlayer('```\ncode\n```\n\n<AudioTranscript page="p" />'),
    {
      page: "p",
    }
  );
  assert.equal(stripNonRendered("a `b` c"), "a  c");
});

// --- End to end ---------------------------------------------------------

// A fake R2 bucket over the S3 API (path-style, as the AWS SDK sends to an IP
// endpoint). `state` switches: `failGets` answers every GET with 500,
// `noBucket` answers everything with 404 NoSuchBucket, `stallGets` and
// `stallAudio` never answer GETs or .mp3 PUTs.
function fakeR2() {
  const objects = new Map();
  const log = [];
  const state = {
    failGets: false,
    noBucket: false,
    stallGets: false,
    stallAudio: false,
  };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", c => chunks.push(c));
    req.on("end", () => {
      const key = decodeURIComponent(
        new URL(req.url, "http://x").pathname.replace(/^\/bucket\//, "")
      );
      log.push(`${req.method} ${key}`);
      if (state.noBucket) {
        res.writeHead(404, { "content-type": "application/xml" });
        return res.end(
          "<Error><Code>NoSuchBucket</Code><Message>no such bucket</Message></Error>"
        );
      }
      if (req.method === "GET" && state.stallGets) return;
      if (req.method === "PUT" && state.stallAudio && key.endsWith(".mp3")) {
        return;
      }
      if (req.method === "PUT") {
        objects.set(key, {
          body: Buffer.concat(chunks),
          type: req.headers["content-type"],
          cacheControl: req.headers["cache-control"],
        });
        res.writeHead(200, { etag: '"etag"' });
        return res.end();
      }
      if (req.method === "GET" && state.failGets) {
        res.writeHead(500, { "content-type": "application/xml" });
        return res.end(
          "<Error><Code>InternalError</Code><Message>test</Message></Error>"
        );
      }
      if (req.method === "GET" && objects.has(key)) {
        res.writeHead(200, { "content-type": objects.get(key).type });
        return res.end(objects.get(key).body);
      }
      res.writeHead(404, { "content-type": "application/xml" });
      res.end(
        "<Error><Code>NoSuchKey</Code><Message>no such key</Message></Error>"
      );
    });
  });
  return { server, objects, log, state };
}

// A fake TTS API. It answers with bytes naming the model, voice and text,
// returns 400 for the voices listed in `fail[text fragment]`, answers with no
// bytes when `state.empty`, and never answers once `state.stallAfter`
// requests have been answered.
function fakeTTS() {
  const requests = [];
  const fail = {};
  const state = { stallAfter: Infinity, answered: 0, empty: false };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", c => chunks.push(c));
    req.on("end", () => {
      const body = decode(Buffer.concat(chunks));
      const request = {
        model: req.headers.model,
        voice: body.reference_id,
        text: body.text,
      };
      requests.push(request);
      if (state.answered >= state.stallAfter) return; // never answers
      state.answered += 1;
      const failing = Object.entries(fail).some(
        ([fragment, voices]) =>
          body.text.includes(fragment) && voices.includes(body.reference_id)
      );
      if (failing) {
        res.writeHead(400, { "content-type": "application/json" });
        return res.end('{"status":400,"message":"rejected by the test"}');
      }
      res.writeHead(200, { "content-type": "audio/mpeg" });
      res.end(state.empty ? Buffer.alloc(0) : audioBytes(request));
    });
  });
  return { server, requests, fail, state };
}

function audioBytes({ model, voice, text }) {
  const digest = crypto.createHash("sha256").update(text).digest("hex");
  return Buffer.from(`${model}|${voice}|${digest}`);
}

const listen = server =>
  new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const close = server => {
  server.closeAllConnections();
  return new Promise(resolve => server.close(resolve));
};
const url = server => `http://127.0.0.1:${server.address().port}`;

const VOICES = { "voice-a": "A", "voice-b": "B" };

async function writeSite(dir, pages, voices = VOICES) {
  const lines = Object.entries(voices).map(([id, name]) => `  ${id}: ${name}`);
  await writeFile(
    path.join(dir, "speaker-config.yaml"),
    `voices:\n${lines.join("\n")}\n`
  );
  for (const [file, body] of Object.entries(pages)) {
    await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await writeFile(
      path.join(dir, file),
      `---\ntitle: ${file}\n---\n\n${body}\n`
    );
  }
}

// Page text followed by the page player, with the page value the player
// needs (the audio path slug).
const slugOf = file =>
  file
    .replace(/\.mdx$/, "")
    .split("/")
    .slice(-2)
    .join("-")
    .toLowerCase();
const withPlayer = (file, text, page = slugOf(file)) =>
  `${text}\n\n<AudioTranscript page="${page}" />`;

const PAGES = {
  "guide/intro.mdx": withPlayer("guide/intro.mdx", "The introduction page."),
  "guide/setup.mdx": withPlayer("guide/setup.mdx", "The setup page."),
  "api/errors.mdx": withPlayer(
    "api/errors.mdx",
    "Add \\<|speaker:N|> markers to the text."
  ),
  "empty.mdx": withPlayer("empty.mdx", ""),
  // No player: no audio.
  "notes.mdx": "Notes without a player.",
  // The player only in a code block, inline code and an MDX comment.
  "examples/code.mdx": [
    "Code that shows the player.",
    "",
    "```mdx",
    '<AudioTranscript page="examples-code" />',
    "```",
    "",
    "Write `<AudioTranscript />` where it should show. {/* <AudioTranscript /> */}",
  ].join("\n"),
};

async function withSite(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tts-manifest-"));
  const r2 = fakeR2();
  const tts = fakeTTS();
  await Promise.all([listen(r2.server), listen(tts.server)]);
  try {
    await writeSite(dir, PAGES);
    // Runs the script to the end, or kills it (SIGKILL, as when a job is
    // cancelled) once `killWhen()` is true.
    // `env` overrides the defaults; a variable set to undefined is unset.
    const script = async (args = [], env = {}, killWhen = null) => {
      const childEnv = {
        PATH: process.env.PATH,
        FISH_API_KEY: "test-key",
        S3_BUCKET: "bucket",
        S3_ACCESS_KEY_ID: "id",
        S3_SECRET_ACCESS_KEY: "secret",
        S3_ENDPOINT: url(r2.server),
        S3_PUBLIC_URL: "https://audio.example",
        TTS_MODEL: "s3-pro",
        TTS_R2_TIMEOUT_SECONDS: "2",
        ...env,
      };
      for (const name of Object.keys(childEnv)) {
        if (childEnv[name] === undefined) delete childEnv[name];
      }
      const preload =
        "data:text/javascript," +
        encodeURIComponent(
          `const f = globalThis.fetch; globalThis.fetch = (u, o) => ` +
            `f(String(u).replace("https://api.fish.audio", ${JSON.stringify(url(tts.server))}), o);`
        );
      const child = spawn(
        process.execPath,
        [
          "--import",
          preload,
          path.resolve("scripts/tts-generate.mjs"),
          "generate",
          dir,
          ...args,
        ],
        {
          env: childEnv,
          // The site is the working directory, so a .env there is read and
          // one in the repository is not.
          cwd: dir,
        }
      );
      let output = "";
      child.stdout.on("data", d => (output += d));
      child.stderr.on("data", d => (output += d));
      const poll =
        killWhen &&
        setInterval(() => {
          if (killWhen()) child.kill("SIGKILL");
        }, 20);
      const code = await new Promise(resolve => child.on("close", resolve));
      clearInterval(poll);
      const sent = tts.requests.splice(0);
      const writes = r2.log.splice(0).filter(line => line.startsWith("PUT"));
      return { code, output, sent, writes };
    };
    const manifest = () =>
      JSON.parse(r2.objects.get("audio/_manifest.json").body.toString());
    await run({ dir, r2, tts, script, manifest });
  } finally {
    await Promise.all([close(r2.server), close(tts.server)]);
    await rm(dir, { recursive: true, force: true });
  }
}

const sentPairs = sent =>
  sent.map(r => `${r.text.split(" ")[1]}/${r.voice}`).sort();

test(
  "first run generates every page and voice, at the player's paths, and writes the manifest",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ r2, script, manifest }) => {
      const run = await script();
      assert.equal(run.code, 0, run.output);
      assert.match(run.output, /No manifest at audio\/_manifest\.json yet/);
      assert.equal(run.sent.length, 6, run.output);
      assert.ok(run.sent.every(r => r.model === "s3-pro"));
      // Pages without a player, or with one only in code, get no audio.
      assert.match(run.output, /Skipped \(no player\): 2\n/);
      assert.ok(
        run.sent.every(r => !/Notes|Code that/.test(r.text)),
        run.output
      );
      // Tag tokens are not sent.
      assert.ok(
        run.sent.every(r => !r.text.includes("<|")),
        run.output
      );
      assert.match(
        run.output,
        /Generated: 3\n {2}Unchanged: 0\n {2}No text: 1\n {2}Failed: 0/
      );

      // The same keys speak-mintlify's uploader uses, which are the URLs the
      // page player builds: audio/<page>/<voice id>.mp3.
      const uploader = new S3Uploader({ pathPrefix: "audio" });
      for (const file of [
        "guide/intro.mdx",
        "guide/setup.mdx",
        "api/errors.mdx",
      ]) {
        for (const voice of Object.keys(VOICES)) {
          const key = uploader.generateKey(file, voice);
          assert.ok(r2.objects.has(key), `${key} missing`);
          assert.equal(r2.objects.get(key).type, "audio/mpeg");
        }
      }
      assert.ok(r2.objects.has("audio/guide-intro/voice-a.mp3"));
      assert.ok(r2.objects.has("audio/api-errors/voice-b.mp3"));

      const m = manifest();
      assert.equal(m.version, 1);
      assert.deepEqual(Object.keys(m.pages).sort(), [
        "api/errors.mdx",
        "guide/intro.mdx",
        "guide/setup.mdx",
      ]);
      // Each hash is of the text actually sent, after tag stripping.
      for (const r of run.sent) {
        const file = r.text.includes("introduction")
          ? "guide/intro.mdx"
          : r.text.includes("setup")
            ? "guide/setup.mdx"
            : "api/errors.mdx";
        const entry = m.pages[file].voices[r.voice];
        assert.equal(entry.model, "s3-pro");
        assert.equal(
          entry.hash,
          audioHash({ text: r.text, model: "s3-pro", voiceId: r.voice })
        );
      }
    });
  }
);

test(
  "a second run with nothing changed generates and uploads nothing",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ r2, script }) => {
      assert.equal((await script()).code, 0);
      const before = new Map(r2.objects);
      const run = await script();
      assert.equal(run.code, 0, run.output);
      assert.deepEqual(run.sent, []);
      assert.deepEqual(run.writes, []);
      assert.match(run.output, /Generated: 0\n {2}Unchanged: 3\n/);
      assert.deepEqual(new Map(r2.objects), before);
    });
  }
);

test(
  "changing one page regenerates only that page",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ dir, script, r2 }) => {
      assert.equal((await script()).code, 0);
      await writeSite(dir, {
        "guide/setup.mdx": withPlayer(
          "guide/setup.mdx",
          "The setup page, revised."
        ),
      });
      const run = await script();
      assert.equal(run.code, 0, run.output);
      assert.deepEqual(sentPairs(run.sent), ["setup/voice-a", "setup/voice-b"]);
      assert.deepEqual(run.writes.sort(), [
        "PUT audio/_manifest.json",
        "PUT audio/guide-setup/voice-a.mp3",
        "PUT audio/guide-setup/voice-b.mp3",
      ]);
      const setup = run.sent.find(r => r.voice === "voice-a");
      assert.deepEqual(
        r2.objects.get("audio/guide-setup/voice-a.mp3").body,
        audioBytes(setup)
      );
      assert.equal((await script()).sent.length, 0);
    });
  }
);

test(
  "changing the model regenerates everything",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ script, manifest }) => {
      assert.equal((await script()).code, 0);
      const run = await script([], { TTS_MODEL: "s2.1-pro" });
      assert.equal(run.code, 0, run.output);
      assert.equal(run.sent.length, 6);
      assert.ok(run.sent.every(r => r.model === "s2.1-pro"));
      assert.equal(
        manifest().pages["guide/intro.mdx"].voices["voice-b"].model,
        "s2.1-pro"
      );
      assert.equal(
        (await script([], { TTS_MODEL: "s2.1-pro" })).sent.length,
        0
      );
    });
  }
);

test(
  "a new voice in speaker-config.yaml is generated for every page; the others are kept",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ dir, script }) => {
      assert.equal((await script()).code, 0);
      await writeSite(dir, {}, { ...VOICES, "voice-c": "C" });
      const run = await script();
      assert.equal(run.code, 0, run.output);
      assert.deepEqual(sentPairs(run.sent), [
        "introduction/voice-c",
        "markers/voice-c",
        "setup/voice-c",
      ]);
      // Replacing a voice ID generates the new one.
      await writeSite(dir, {}, { "voice-a": "A", "voice-d": "D" });
      const replaced = await script();
      assert.equal(replaced.sent.length, 3, replaced.output);
      assert.ok(replaced.sent.every(r => r.voice === "voice-d"));
    });
  }
);

test("--force regenerates everything", { timeout: 60_000 }, async () => {
  await withSite(async ({ script, manifest }) => {
    assert.equal((await script()).code, 0);
    const before = manifest();
    const run = await script(["--force"]);
    assert.equal(run.code, 0, run.output);
    assert.equal(run.sent.length, 6);
    const after = manifest();
    const time = m => m.pages["guide/intro.mdx"].voices["voice-a"].updatedAt;
    assert.notEqual(time(after), time(before));
    assert.equal((await script()).sent.length, 0);
  });
});

test(
  "audio that fails is not recorded, the run exits 1, and the next run retries only it",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ script, tts, manifest }) => {
      tts.fail["setup"] = ["voice-b"];
      const run = await script();
      assert.equal(run.code, 1, run.output);
      assert.match(run.output, /✗ guide\/setup\.mdx: 1 of 2 voice\(s\) failed/);
      assert.match(run.output, /Generated: 2\n.*\n.*\n {2}Failed: 1/);
      assert.match(run.output, /1 page\(s\) failed; exiting with status 1\./);
      const m = manifest();
      assert.deepEqual(Object.keys(m.pages["guide/setup.mdx"].voices), [
        "voice-a",
      ]);

      delete tts.fail["setup"];
      const retry = await script();
      assert.equal(retry.code, 0, retry.output);
      assert.deepEqual(sentPairs(retry.sent), ["setup/voice-b"]);
      assert.equal((await script()).sent.length, 0);
    });
  }
);

test(
  "a manifest that cannot be read stops the run before any TTS",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ r2, script }) => {
      r2.state.failGets = true;
      const run = await script();
      assert.equal(run.code, 1, run.output);
      assert.match(run.output, /could not read audio\/_manifest\.json/);
      assert.deepEqual(run.sent, []);
      assert.deepEqual(run.writes, []);
    });
  }
);

test(
  "a damaged manifest stops a normal run; --force replaces it",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ r2, script, manifest }) => {
      r2.objects.set("audio/_manifest.json", {
        body: Buffer.from("{ not json"),
        type: "application/json",
      });
      const run = await script();
      assert.equal(run.code, 1, run.output);
      assert.match(run.output, /not valid JSON.*Run with --force/);
      assert.deepEqual(run.sent, []);

      const forced = await script(["--force"]);
      assert.equal(forced.code, 0, forced.output);
      assert.equal(forced.sent.length, 6);
      assert.equal(manifest().version, 1);
    });
  }
);

test(
  "--dry-run reads the manifest and reports, but generates and writes nothing",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ dir, script }) => {
      assert.equal((await script()).code, 0);
      await writeSite(dir, {
        "guide/intro.mdx": withPlayer(
          "guide/intro.mdx",
          "The introduction, revised."
        ),
      });
      const run = await script(["--dry-run"]);
      assert.equal(run.code, 0, run.output);
      assert.match(
        run.output,
        /guide\/intro\.mdx: would generate 2 voice\(s\)/
      );
      assert.match(run.output, /Would generate: 1\n {2}Unchanged: 2\n/);
      assert.deepEqual(run.sent, []);
      assert.deepEqual(run.writes, []);
    });
  }
);

test(
  "a deleted page is dropped from the manifest; its audio stays",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ dir, r2, script, manifest }) => {
      assert.equal((await script()).code, 0);
      await rm(path.join(dir, "guide/setup.mdx"));
      const run = await script();
      assert.equal(run.code, 0, run.output);
      assert.deepEqual(run.sent, []);
      assert.match(run.output, /Removed 1 page\(s\)/);
      assert.equal(manifest().pages["guide/setup.mdx"], undefined);
      assert.ok(r2.objects.has("audio/guide-setup/voice-a.mp3"));
    });
  }
);

test(
  "a run that is killed keeps the audio it finished; the next run does the rest",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ r2, tts, script, manifest }) => {
      // The first page's two voices are answered, then every request hangs.
      tts.state.stallAfter = 2;
      const deadline = Date.now() + 10_000;
      const killed = await script(
        [],
        {},
        () => r2.objects.has("audio/_manifest.json") || Date.now() > deadline
      );
      assert.equal(killed.code, null, killed.output); // killed by the signal
      const done = Object.keys(manifest().pages);
      assert.equal(done.length, 1, killed.output);
      assert.deepEqual(Object.keys(manifest().pages[done[0]].voices).sort(), [
        "voice-a",
        "voice-b",
      ]);

      tts.state.stallAfter = Infinity;
      const rest = await script();
      assert.equal(rest.code, 0, rest.output);
      assert.equal(rest.sent.length, 4, rest.output);
      assert.match(rest.output, /Generated: 2\n {2}Unchanged: 1\n/);
    });
  }
);

test(
  "--force: a voice that fails is left out, and the next normal run generates only it",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ script, tts, manifest }) => {
      assert.equal((await script()).code, 0);
      tts.fail["setup"] = ["voice-b"];
      const forced = await script(["--force"]);
      assert.equal(forced.code, 1, forced.output);
      // 6 page and voice pairs; the failing one is also retried.
      assert.equal(new Set(sentPairs(forced.sent)).size, 6);
      assert.deepEqual(
        Object.keys(manifest().pages["guide/setup.mdx"].voices),
        ["voice-a"]
      );

      delete tts.fail["setup"];
      const next = await script();
      assert.equal(next.code, 0, next.output);
      assert.deepEqual(sentPairs(next.sent), ["setup/voice-b"]);
    });
  }
);

test(
  "--force: a run killed after one page leaves the rest to the next normal run",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ r2, tts, script, manifest }) => {
      // A complete manifest first, so stale entries would show.
      assert.equal((await script()).code, 0);
      tts.state.answered = 0;
      tts.state.stallAfter = 2;
      const deadline = Date.now() + 10_000;
      const pagesRecorded = () => {
        const body = r2.objects.get("audio/_manifest.json")?.body;
        return body ? Object.keys(JSON.parse(body).pages).length : 0;
      };
      const killed = await script(
        ["--force"],
        {},
        () => pagesRecorded() === 1 || Date.now() > deadline
      );
      assert.equal(killed.code, null, killed.output);
      assert.equal(Object.keys(manifest().pages).length, 1, killed.output);

      tts.state.stallAfter = Infinity;
      const rest = await script();
      assert.equal(rest.code, 0, rest.output);
      assert.equal(rest.sent.length, 4, rest.output);
      assert.match(rest.output, /Generated: 2\n {2}Unchanged: 1\n/);
    });
  }
);

test(
  "an empty TTS response fails that audio and is not recorded",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ r2, tts, script }) => {
      tts.state.empty = true;
      const run = await script();
      assert.equal(run.code, 1, run.output);
      assert.match(run.output, /the TTS response was empty/);
      assert.ok(![...r2.objects.keys()].some(k => k.endsWith(".mp3")));
      const m = JSON.parse(
        r2.objects.get("audio/_manifest.json")?.body ?? '{"pages":{}}'
      );
      assert.deepEqual(m.pages, {});
    });
  }
);

test(
  "no MDX files stops the run before the manifest is read or written",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ dir, r2, script }) => {
      assert.equal((await script()).code, 0);
      const before = r2.objects.get("audio/_manifest.json").body;
      r2.log.splice(0);
      await writeFile(path.join(dir, ".speakignore"), "**/*.mdx\n");
      for (const args of [[], ["--force"]]) {
        const run = await script(args);
        assert.equal(run.code, 1, run.output);
        assert.match(run.output, /no MDX files found/);
        assert.deepEqual(run.sent, []);
        assert.deepEqual(run.writes, []);
      }
      assert.deepEqual(r2.objects.get("audio/_manifest.json").body, before);
    });
  }
);

test(
  "two pages with the same audio path stop the run before any TTS",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ dir, script }) => {
      await writeSite(dir, {
        "more/guide/intro.mdx": withPlayer(
          "more/guide/intro.mdx",
          "Another introduction."
        ),
      });
      const run = await script();
      assert.equal(run.code, 1, run.output);
      assert.match(
        run.output,
        /would share the audio path audio\/guide-intro\//
      );
      assert.deepEqual(run.sent, []);
      assert.deepEqual(run.writes, []);
    });
  }
);

test(
  "a missing bucket is an error, not an empty manifest",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ r2, script }) => {
      r2.state.noBucket = true;
      const run = await script();
      assert.equal(run.code, 1, run.output);
      assert.match(run.output, /could not read audio\/_manifest\.json/);
      assert.deepEqual(run.sent, []);
    });
  }
);

test(
  "R2 requests that hang time out: a manifest read stops the run, an audio upload fails that audio",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ r2, script, manifest }) => {
      r2.state.stallGets = true;
      const started = Date.now();
      // Killed after 20 s if the timeout does not work.
      const read = await script(
        [],
        { TTS_R2_TIMEOUT_SECONDS: "1" },
        () => Date.now() - started > 20_000
      );
      assert.equal(read.code, 1, read.output);
      assert.match(read.output, /could not read audio\/_manifest\.json/);
      assert.deepEqual(read.sent, []);
      assert.ok(Date.now() - started < 20_000);

      r2.state.stallGets = false;
      r2.state.stallAudio = true;
      const uploadStarted = Date.now();
      const upload = await script(
        [],
        { TTS_R2_TIMEOUT_SECONDS: "1" },
        () => Date.now() - uploadStarted > 20_000
      );
      assert.equal(upload.code, 1, upload.output);
      assert.match(upload.output, /Failed: 3/);
      assert.equal(r2.objects.has("audio/_manifest.json"), false);
      r2.state.stallAudio = false;
      assert.equal((await script()).sent.length, 6);
      assert.equal(Object.keys(manifest().pages).length, 3);
    });
  }
);

test(
  "the manifest is written as JSON with no-cache",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ r2, script }) => {
      assert.equal((await script()).code, 0);
      const stored = r2.objects.get("audio/_manifest.json");
      assert.equal(stored.type, "application/json");
      assert.equal(stored.cacheControl, "no-cache");
    });
  }
);

test(
  "a .env in the working directory is read; set variables win",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ dir, script }) => {
      await writeFile(
        path.join(dir, ".env"),
        "TTS_MODEL=s2.1-pro\nFISH_API_KEY=from-dotenv\n"
      );
      const run = await script([], { TTS_MODEL: undefined });
      assert.equal(run.code, 0, run.output);
      assert.ok(run.sent.length > 0);
      assert.ok(
        run.sent.every(r => r.model === "s2.1-pro"),
        run.output
      );
      assert.match(run.output, /TTS model: s2\.1-pro/);
    });
  }
);

test(
  "--force: a run killed before any page finishes leaves everything to the next normal run",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ r2, tts, script, manifest }) => {
      assert.equal((await script()).code, 0);
      tts.state.stallAfter = tts.state.answered; // every request hangs
      const deadline = Date.now() + 10_000;
      const killed = await script(
        ["--force"],
        {},
        () => tts.requests.length > 0 || Date.now() > deadline
      );
      assert.equal(killed.code, null, killed.output);
      assert.deepEqual(manifest().pages, {});
      assert.ok(r2.objects.has("audio/guide-intro/voice-a.mp3"));

      tts.state.stallAfter = Infinity;
      const next = await script();
      assert.equal(next.code, 0, next.output);
      assert.equal(next.sent.length, 6, next.output);
    });
  }
);

test(
  "a page that gains a player is generated; one that loses it leaves the manifest, and its audio stays",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ dir, r2, script, manifest }) => {
      assert.equal((await script()).code, 0);
      await writeSite(dir, {
        "notes.mdx": withPlayer("notes.mdx", "Notes without a player."),
        "guide/setup.mdx": "The setup page.",
      });
      const run = await script();
      assert.equal(run.code, 0, run.output);
      assert.deepEqual(run.sent.map(r => r.voice).sort(), [
        "voice-a",
        "voice-b",
      ]);
      assert.ok(run.sent.every(r => r.text.startsWith("Notes")));
      assert.ok(r2.objects.has("audio/notes/voice-a.mp3"));
      assert.match(run.output, /Removed 1 page\(s\)/);
      assert.deepEqual(Object.keys(manifest().pages).sort(), [
        "api/errors.mdx",
        "guide/intro.mdx",
        "notes.mdx",
      ]);
      assert.ok(r2.objects.has("audio/guide-setup/voice-a.mp3"));
    });
  }
);

test(
  "a player whose page value is not the audio path fails that page without TTS",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ dir, script }) => {
      await writeSite(dir, {
        "guide/setup.mdx": withPlayer(
          "guide/setup.mdx",
          "The setup page.",
          "setup"
        ),
      });
      const run = await script();
      assert.equal(run.code, 1, run.output);
      assert.match(
        run.output,
        /✗ guide\/setup\.mdx: <AudioTranscript page="setup"> does not match the audio path; use page="guide-setup"/
      );
      assert.ok(
        run.sent.every(r => !r.text.includes("setup")),
        run.output
      );
      assert.equal(run.sent.length, 4);
    });
  }
);

test(
  "no page with a player stops the run before the manifest is read or written",
  { timeout: 60_000 },
  async () => {
    await withSite(async ({ dir, r2, script }) => {
      assert.equal((await script()).code, 0);
      const before = r2.objects.get("audio/_manifest.json").body;
      for (const file of [
        "guide/intro.mdx",
        "guide/setup.mdx",
        "api/errors.mdx",
        "empty.mdx",
      ]) {
        await rm(path.join(dir, file));
      }
      r2.log.splice(0);
      for (const args of [[], ["--force"]]) {
        const run = await script(args);
        assert.equal(run.code, 1, run.output);
        assert.match(
          run.output,
          /no page in .* has an <AudioTranscript> player/
        );
        assert.deepEqual(run.sent, []);
        assert.deepEqual(run.writes, []);
      }
      assert.deepEqual(r2.objects.get("audio/_manifest.json").body, before);
    });
  }
);
