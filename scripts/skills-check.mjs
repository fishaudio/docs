#!/usr/bin/env node
// Checks the SDK and API skills in .mintlify/skills:
//   - every code block parses (Python, JavaScript, TypeScript, Go, shell, JSON);
//   - every file SKILL.md points to exists, and every reference file is linked;
//   - every URL answers. docs.fish.audio/.well-known serves SKILL.md only, so an
//     agent that installed from there fetches references/ from GitHub.
//
// Usage: node scripts/skills-check.mjs        needs Node 24, python3, gofmt and bash
// SKILLS_REF=<owner>/<repo>/<commit> checks the GitHub URLs at that commit
// instead of on main, where a pull request's new files do not exist yet.

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const SKILLS = ["fish-audio-sdk", "fish-audio-api"];
const RAW = "https://raw.githubusercontent.com/fishaudio/docs/main/";
const ref = process.env.SKILLS_REF || "fishaudio/docs/main";
const tmp = mkdtempSync(path.join(tmpdir(), "skills-check-"));
const errors = [];
const urls = new Map(); // URL -> the first file that has it
let blocks = 0;

const run = (cmd, args, input) => {
  const r = spawnSync(cmd, args, { input, encoding: "utf8" });
  return r.status === 0 ? null : r.error?.message || r.stderr || r.stdout;
};
const node = code => {
  const file = path.join(tmp, "block.mjs");
  writeFileSync(file, code);
  return run(process.execPath, ["--check", file]);
};
const PY =
  "import ast,sys; compile(sys.stdin.read(),'block','exec',ast.PyCF_ALLOW_TOP_LEVEL_AWAIT|ast.PyCF_ONLY_AST)";
const parsers = {
  python: code => run("python3", ["-c", PY], code),
  js: node,
  ts: code => {
    try {
      return node(stripTypeScriptTypes(code));
    } catch (e) {
      return e.message;
    }
  },
  go: code =>
    run(
      "gofmt",
      ["-e"],
      /^package /m.test(code)
        ? code
        : `package p\nfunc _() error {\n${code}\n}\n`
    ),
  bash: code => run("bash", ["-n"], code),
  json: code => {
    try {
      JSON.parse(code);
      return null;
    } catch (e) {
      return e.message;
    }
  },
};

for (const skill of SKILLS) {
  const dir = path.join(".mintlify/skills", skill);
  const files = readdirSync(dir, { recursive: true }).filter(f =>
    f.endsWith(".md")
  );
  const index = readFileSync(path.join(dir, "SKILL.md"), "utf8");
  const description = /^description: (.*)$/m.exec(index)?.[1] ?? "";
  if (!description || description.length > 1024)
    errors.push(
      `${dir}/SKILL.md: the description must have 1 to 1,024 characters`
    );
  if (!index.includes(`${RAW}${dir}/`))
    errors.push(
      `${dir}/SKILL.md: does not say where to fetch a missing reference file`
    );

  for (const f of files) {
    const file = path.join(dir, f);
    const text = readFileSync(file, "utf8");
    if (f !== "SKILL.md") {
      if (!index.includes(`](${f})`))
        errors.push(`${file}: SKILL.md does not link to it`);
      urls.set(RAW + file, file);
    }
    for (const [, link] of text.matchAll(/\]\((?!https?:|#)([^)#\s]+)[^)]*\)/g))
      if (!existsSync(path.join(path.dirname(file), link)))
        errors.push(`${file}: links to ${link}, which does not exist`);
    for (const [url] of text.matchAll(
      /https:\/\/(?:docs\.fish\.audio|fish\.audio|github\.com|pkg\.go\.dev|raw\.githubusercontent\.com)\/[^\s`)<>"']*/g
    ))
      if (!urls.has(url)) urls.set(url, file);
    for (const m of text.matchAll(/^```(\w+)\n([\s\S]*?)^```$/gm)) {
      const line = text.slice(0, m.index).split("\n").length;
      if (!parsers[m[1]]) {
        errors.push(`${file}:${line}: no parser for a ${m[1]} block`);
        continue;
      }
      blocks++;
      const error = parsers[m[1]](m[2]);
      if (error) errors.push(`${file}:${line}: ${error.trim()}`);
    }
  }
}
rmSync(tmp, { recursive: true });

// A docs page this pull request adds is not live yet: its file is enough.
const isNewPage = url =>
  url.startsWith("https://docs.fish.audio/") &&
  existsSync(`${new URL(url).pathname.slice(1).replace(/\.md$/, "")}.mdx`);
await Promise.all(
  [...urls].map(async ([url, file]) => {
    if (isNewPage(url)) return;
    const target = url.replace(
      RAW,
      `https://raw.githubusercontent.com/${ref}/`
    );
    // A folder has no URL of its own on GitHub; its files are checked above.
    if (url.startsWith(RAW) && url.endsWith("/")) return;
    let answer;
    for (let i = 0; i < 6; i++) {
      answer = await fetch(target).then(
        r => r.status,
        e => e.cause?.code || e.message
      );
      if (answer === 200) return;
      await new Promise(r => setTimeout(r, 5000));
    }
    errors.push(`${file}: ${target} answers ${answer}`);
  })
);

for (const e of errors) console.error(e);
console.log(
  `Checked ${blocks} code blocks and ${urls.size} URLs: ${errors.length} problems.`
);
process.exit(errors.length ? 1 : 0);
