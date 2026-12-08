// Writes the generated part of one SDK into its checkout:
//   node generate.mjs typescript|python <checkout> [--only name,name]

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { loadContract, sha256 } from "./contract.mjs";
import { slice } from "./emit.mjs";
import * as fixtures from "./fixtures.mjs";
import { python } from "./python.mjs";
import { typescript } from "./typescript.mjs";

const EMITTERS = { python, typescript };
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
    "usage: generate.mjs typescript|python <checkout> [--only name,name]"
  );
  process.exit(2);
}
const { model, problems } = loadContract();
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}

const at = path => join(checkout, path);
const part = only ? slice(model, only.split(",")) : model;
const files = EMITTERS[language](part).set(
  fixtures.PATH,
  fixtures.fixtures(part)
);
if (language === "python") layOut(files);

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

// With the ruff and the configuration of the Python checkout.
function layOut(files) {
  const uv = (args, input) =>
    execFileSync("uv", ["run", "--quiet", "ruff", ...args], {
      cwd: checkout,
      encoding: "utf8",
      input,
    });
  for (const [path, text] of files) {
    if (!path.endsWith(".py")) continue;
    const name = ["--stdin-filename", path, "-"];
    const fixed = uv(["check", "--fix", "--quiet", ...name], text);
    files.set(path, uv(["format", "--quiet", ...name], fixed));
  }
}
