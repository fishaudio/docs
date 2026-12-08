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
const hash = path => sha256(readFileSync(at(path)));
const before = existsSync(at(MANIFEST))
  ? readFileSync(at(MANIFEST), "utf8")
      .trim()
      .split("\n")
      .map(line => line.split("  "))
  : [];
const edited = before.filter(
  ([sum, path]) => existsSync(at(path)) && hash(path) !== sum
);
if (edited.length) {
  console.error(
    `edited by hand, so not overwritten: ${edited.map(([, path]) => path).join(", ")}`
  );
  process.exit(1);
}

const part = only ? slice(model, only.split(",")) : model;
const files = EMITTERS[language](part).set(
  fixtures.PATH,
  fixtures.fixtures(part)
);
for (const [, path] of before)
  if (!files.has(path)) rmSync(at(path), { force: true });
for (const [path, text] of files) {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), text);
}
if (language === "python") {
  const sources = [...files.keys()].filter(path => path.endsWith(".py"));
  for (const args of [
    ["check", "--fix", "--quiet"],
    ["format", "--quiet"],
  ]) {
    execFileSync("uv", ["run", "ruff", ...args, ...sources], {
      cwd: checkout,
      stdio: "inherit",
    });
  }
}
const manifest = [...files.keys()]
  .sort()
  .map(path => `${hash(path)}  ${path}\n`);
writeFileSync(at(MANIFEST), manifest.join(""));
console.log(`${files.size} files, ${part.operations.length} operations`);
