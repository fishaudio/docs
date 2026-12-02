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

// --- End to end ---------------------------------------------------------

// A fake R2 bucket over the S3 API (path-style, as the AWS SDK sends to an IP
// endpoint). `failGets` makes every GET return 500.
function fakeR2() {
  const objects = new Map();
  const log = [];
  const state = { failGets: false };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", c => chunks.push(c));
    req.on("end", () => {
      const key = decodeURIComponent(
        new URL(req.url, "http://x").pathname.replace(/^\/bucket\//, "")
      );
      log.push(`${req.method} ${key}`);
      if (req.method === "PUT") {
        objects.set(key, {
          body: Buffer.concat(chunks),
          type: req.headers["content-type"],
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
// returns 400 for the voices listed in `fail[text fragment]`, and never
// answers once `state.stallAfter` requests have been answered.
function fakeTTS() {
  const requests = [];
  const fail = {};
  const state = { stallAfter: Infinity, answered: 0 };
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
      res.end(audioBytes(request));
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

const PAGES = {
  "guide/intro.mdx": "The introduction page.",
  "guide/setup.mdx": "The setup page.",
  "api/errors.mdx": "Add \\<|speaker:N|> markers to the text.",
  "empty.mdx": "",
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
    const script = async (args = [], env = {}, killWhen = null) => {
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
          env: {
            PATH: process.env.PATH,
            FISH_API_KEY: "test-key",
            S3_BUCKET: "bucket",
            S3_ACCESS_KEY_ID: "id",
            S3_SECRET_ACCESS_KEY: "secret",
            S3_ENDPOINT: url(r2.server),
            S3_PUBLIC_URL: "https://audio.example",
            TTS_MODEL: "s3-pro",
            ...env,
          },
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
      await writeSite(dir, { "guide/setup.mdx": "The setup page, revised." });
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
      await writeSite(dir, { "guide/intro.mdx": "The introduction, revised." });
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
