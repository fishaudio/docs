// Writes the generated part of one SDK into its checkout:
//   node generate.mjs typescript|python|go <checkout> [--only name,name]

import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadContract, sha256 } from "./contract.mjs";
import { slice } from "./emit.mjs";
import * as fixtures from "./fixtures.mjs";
import { go } from "./go.mjs";
import { python } from "./python.mjs";
import { lost, release } from "./released.mjs";
import { typescript } from "./typescript.mjs";

const EMITTERS = { python, typescript, go };
// Go keeps test data where its tools skip it; the file is the same.
const FIXTURES = { go: "testdata/agents.json" };
// In the format of sha256sum, so a checkout verifies itself:
//   shasum -a 256 -c generated.sha256
const MANIFEST = "generated.sha256";

const [language, checkout, flag, only] = process.argv.slice(2);
if (
  !EMITTERS[language] ||
  !checkout ||
  (flag && (flag !== "--only" || !only))
) {
  console.error(
    "usage: generate.mjs typescript|python|go <checkout> [--only name,name]"
  );
  process.exit(2);
}
const { model, problems } = loadContract();
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}

const at = path => join(checkout, path);
const fixturesPath = FIXTURES[language] ?? fixtures.PATH;
// Go's webhook verifier returns the payload types, so they come with any slice.
const part = only
  ? {
      ...slice(model, only.split(",")),
      ...(language === "go" ? { webhooks: model.webhooks } : {}),
    }
  : model;
// --only is for a checkout that has no more than that: the types and the list of
// files are written as a whole, so every other operation would be lost.
if (only && existsSync(at(fixturesPath))) {
  const lost = JSON.parse(readFileSync(at(fixturesPath), "utf8"))
    .map(call => call.name)
    .filter(name => !part.operations.some(o => o.name === name));
  if (lost.length) {
    console.error(
      `--only would remove ${lost.length} operations from this checkout, such as ` +
        `${lost[0]}. Nothing was changed. Run it without --only, or name them too.`
    );
    process.exit(1);
  }
}
const last = await release(language);
const options = { taken: goNames(), released: last.shapes };
const files = EMITTERS[language](part, options).set(
  fixturesPath,
  fixtures.fixtures(part)
);
// Of the whole contract, also when --only writes a part of it.
const whole = only ? EMITTERS[language](model, options) : files;
const gone = await lost(language, last, whole, model.breaks);
if (gone.length) {
  console.error(`${gone.join("\n")}\nNothing was changed.`);
  process.exit(1);
}
const major = model.breaks.find(b => b.sdk === language && b.major > last.major)?.major;
if (major) console.log(`Release this as version ${major}: it has breaks that sdk.yaml allows only there.`);
if (language === "python") layOut(files);
if (language === "go") gofmt(files);

// Nothing is written before all of it is known to be fine: a file that is there
// must be one this generator wrote, or already be what it would write.
const before = new Map(
  existsSync(at(MANIFEST))
    ? readFileSync(at(MANIFEST), "utf8")
        .trim()
        .split("\n")
        .map(line => line.split("  ").reverse())
    : []
);
const foreign = [...new Set([...before.keys(), ...files.keys()])].filter(
  path => {
    if (!existsSync(at(path))) return false;
    const text = readFileSync(at(path), "utf8");
    return sha256(text) !== before.get(path) && text !== files.get(path);
  }
);
if (foreign.length) {
  console.error(
    `not written by the generator, or edited since:\n${foreign.join("\n")}\n` +
      "Nothing was changed. Delete them if the generated version should replace them."
  );
  process.exit(1);
}

for (const path of before.keys()) {
  if (!files.has(path)) rmSync(at(path), { force: true });
}
for (const [path, text] of files) {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), text);
}
const manifest = [...files].sort(([a], [b]) => (a < b ? -1 : 1));
writeFileSync(
  at(MANIFEST),
  manifest.map(([path, text]) => `${sha256(text)}  ${path}\n`).join("")
);
console.log(`${files.size} files, ${part.operations.length} operations`);

// With the ruff and the configuration of the Python checkout. Its input is a file,
// because a pipe from execFileSync sometimes never ends on macOS.
function layOut(files) {
  const dir = mkdtempSync(join(tmpdir(), "sdk-"));
  const input = join(dir, "input.py");
  const ruff = (args, text) => {
    writeFileSync(input, text);
    const stdin = openSync(input);
    try {
      return execFileSync("uv", ["run", "--quiet", "ruff", ...args], {
        cwd: checkout,
        encoding: "utf8",
        stdio: [stdin, "pipe", "inherit"],
      });
    } finally {
      closeSync(stdin);
    }
  };
  try {
    for (const [path, text] of files) {
      if (!path.endsWith(".py")) continue;
      const name = ["--quiet", "--stdin-filename", path, "-"];
      const fixed = ruff(["check", "--fix", ...name], text);
      files.set(path, ruff(["format", ...name], fixed));
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
}

// The exported names of the Go checkout's own code, which a generated name
// must not take.
function goNames() {
  if (language !== "go") return [];
  const generated = existsSync(at(MANIFEST))
    ? readFileSync(at(MANIFEST), "utf8")
    : "";
  const names = new Set();
  for (const file of readdirSync(checkout)) {
    if (!file.endsWith(".go") || file.endsWith("_test.go")) continue;
    if (generated.includes(`  ${file}\n`)) continue;
    const text = readFileSync(at(file), "utf8");
    for (const m of text.matchAll(/^(?:type|func|var|const)\s+([A-Z]\w*)/gm))
      names.add(m[1]);
    for (const m of text.matchAll(/^\t([A-Z]\w*)(?:\s+[\w.[\]]+)?\s+=/gm)) names.add(m[1]);
  }
  return [...names];
}

function gofmt(files) {
  for (const [path, text] of files) {
    if (!path.endsWith(".go")) continue;
    files.set(
      path,
      execFileSync("gofmt", [], { input: text, encoding: "utf8", cwd: checkout })
    );
  }
}
