#!/usr/bin/env node
// Checks the SDK and API skills in .mintlify/skills:
//   - the frontmatter of each SKILL.md is what a skill installer reads;
//   - every code block names its language and parses in it (Python, JavaScript,
//     TypeScript, Go, shell, JSON), whatever its fence or indentation;
//   - every file a skill points to exists, every reference file is linked, and
//     every heading a link names exists;
//   - every URL answers, and a docs URL with a heading names one of that page.
//     docs.fish.audio/.well-known serves SKILL.md only, so an agent that
//     installed from there fetches references/ from GitHub.
//
// Usage: node scripts/skills-check.mjs [--root <folder>] [--offline]
//        needs Node 24, python3, gofmt and bash
// SKILLS_REF=<owner>/<repo>/<commit> checks the GitHub URLs at that commit
// instead of on main, where a pull request's new files do not exist yet.
//
// Not requested, and counted in the output: API endpoints (they need a key), the
// GitHub folder prefix (it has no page of its own; every file under it is
// requested), and a docs page this pull request adds (its file is read instead).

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
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    root: {
      type: "string",
      default: path.dirname(path.dirname(fileURLToPath(import.meta.url))),
    },
    offline: { type: "boolean", default: false },
  },
});
process.chdir(args.root);

const SKILLS = ["fish-audio-sdk", "fish-audio-api"];
const RAW = "https://raw.githubusercontent.com/fishaudio/docs/main/";
const DOCS = "https://docs.fish.audio/";
const ref = process.env.SKILLS_REF || "fishaudio/docs/main";
const tmp = mkdtempSync(path.join(tmpdir(), "skills-check-"));
const errors = [];
const urls = new Map(); // URL -> the first place that has it
const blocks = {}; // language -> number of blocks parsed

const run = (cmd, cmdArgs, input) => {
  const r = spawnSync(cmd, cmdArgs, { input, encoding: "utf8" });
  return r.status === 0
    ? null
    : r.error?.message || r.stderr || r.stdout || `${cmd} failed`;
};
const node = code => {
  const file = path.join(tmp, "block.mjs");
  writeFileSync(file, code);
  return run(process.execPath, ["--check", file]);
};
// A full compile, not only a parse: it also refuses a `return` outside a function.
const PY =
  "import ast,sys; compile(sys.stdin.read(),'block','exec',ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)";
const python = code => run("python3", ["-c", PY], code);
const typescript = code => {
  try {
    return node(stripTypeScriptTypes(code));
  } catch (e) {
    return e.message;
  }
};
const parsers = {
  python,
  js: node,
  ts: typescript,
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

// Splits a Markdown file into its fenced blocks and its prose. In `prose` each
// line of a block is empty, so line numbers stay true.
function split(text, file) {
  const prose = [];
  const fences = [];
  let open = null;
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    if (open) {
      prose.push("");
      const end = /^[ \t>]*(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (
        end &&
        end[1][0] === open.mark[0] &&
        end[1].length >= open.mark.length
      )
        open = null;
      else
        open.code.push(
          line.startsWith(open.indent)
            ? line.slice(open.indent.length)
            : line.trimStart()
        );
      continue;
    }
    // A fence can be indented, also in a list item (`- ` or `1. `) or a quote.
    const start =
      /^((?:[ \t]|>|[-*+][ \t]|\d+[.)][ \t])*)(`{3,}|~{3,})(.*)$/.exec(line);
    if (start && !(start[2][0] === "`" && start[3].includes("`"))) {
      open = {
        line: i + 1,
        mark: start[2],
        indent: start[1].replace(/[-*+\d.)]/g, " "),
        lang: start[3].trim().split(/\s+/)[0],
        code: [],
      };
      fences.push(open);
      prose.push("");
    } else prose.push(line);
  }
  if (open) errors.push(`${file}:${open.line}: the code block is never closed`);
  return { fences, prose: prose.join("\n") };
}

// The heading ids of a page, as GitHub and the docs host make them: also those
// of the `id="…"` a page sets itself.
function anchors(text) {
  const ids = new Set();
  const seen = new Map();
  const { prose } = split(text, "");
  for (const [, title] of prose.matchAll(/^#{1,6}[ \t]+(.+?)[ \t#]*$/gm)) {
    const own = /\{#([\w-]+)\}\s*$/.exec(title);
    const slug = title
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .trim()
      .replace(/\s/g, "-");
    const n = seen.get(slug) ?? 0;
    seen.set(slug, n + 1);
    ids.add(own ? own[1] : n ? `${slug}-${n}` : slug);
    ids.add(slug.replace(/-+/g, "-"));
  }
  for (const [, id] of text.matchAll(/\bid=["']([^"']+)["']/g)) ids.add(id);
  return ids;
}

// The name and description of a SKILL.md. An installer reads them as YAML, so
// a plain value that YAML would cut or refuse (`: `, ` #`) is an error here.
function frontmatter(text, file) {
  const block = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text)?.[1];
  if (block === undefined) {
    errors.push(`${file}: does not start with a frontmatter block`);
    return null;
  }
  const fields = {};
  for (const line of block.split(/\r?\n/)) {
    const [, key, value] = /^([\w-]+):[ \t]+(.*\S)[ \t]*$/.exec(line) ?? [];
    if (!key) {
      errors.push(
        `${file}: the frontmatter line "${line}" is not "key: value"`
      );
      continue;
    }
    const quoted = /^(["']).*\1$/.test(value);
    if (!quoted && /: | #|^[[\]{}&*!|>%@`"',?-]/.test(value))
      errors.push(
        `${file}: quote the ${key} in the frontmatter; YAML misreads it`
      );
    fields[key] = quoted ? value.slice(1, -1) : value;
  }
  return fields;
}

for (const skill of SKILLS) {
  const dir = path.join(".mintlify/skills", skill);
  const files = readdirSync(dir, { recursive: true }).filter(f =>
    f.endsWith(".md")
  );
  const index = readFileSync(path.join(dir, "SKILL.md"), "utf8");
  const head = frontmatter(index, `${dir}/SKILL.md`);
  const { name, description = "" } = head ?? {};
  if (head && name !== skill)
    errors.push(`${dir}/SKILL.md: the name must be ${skill}, as the folder`);
  if (head && (!description || description.length > 1024))
    errors.push(
      `${dir}/SKILL.md: the description must have 1 to 1,024 characters`
    );
  if (!index.includes(`${RAW}${dir}/\``))
    errors.push(
      `${dir}/SKILL.md: does not say where to fetch a missing reference file`
    );
  if (files.length < 2) errors.push(`${dir}: has no reference files`);

  const pages = new Map(
    files.map(f => [path.join(dir, f), readFileSync(path.join(dir, f), "utf8")])
  );
  let skillBlocks = 0;
  for (const [file, text] of pages) {
    const { fences, prose } = split(text, file);
    const f = path.relative(dir, file);
    if (f !== "SKILL.md") {
      if (!index.includes(`](${f})`))
        errors.push(`${file}: SKILL.md does not link to it`);
      urls.set(RAW + file, file);
    }

    // Links: [text](target), [text][label] with `[label]: target`, and <a href>.
    const defined = new Map();
    for (const [, label, target] of prose.matchAll(
      /^ {0,3}\[([^\]]+)\]:[ \t]*<?([^\s>]+)>?/gm
    ))
      defined.set(label.toLowerCase(), target);
    const plain = prose.replace(/`[^`\n]*`/g, m => " ".repeat(m.length));
    const targets = [
      ...[...plain.matchAll(/\]\(\s*<?([^)\s>]+)[^)]*\)/g)].map(m => m[1]),
      ...[...plain.matchAll(/\bhref=["']([^"']+)["']/g)].map(m => m[1]),
      ...defined.values(),
    ];
    for (const [, words, label] of plain.matchAll(/\[([^\]]+)\]\[([^\]]*)\]/g))
      if (!defined.has((label || words).toLowerCase()))
        errors.push(`${file}: the link [${words}][${label}] has no target`);
    for (const target of targets) {
      if (/^[a-z][a-z+.-]*:/i.test(target)) continue; // a URL, read below
      const [rel, hash] = target.split("#");
      const to = rel ? path.join(path.dirname(file), rel) : file;
      if (!existsSync(to))
        errors.push(`${file}: links to ${target}, which does not exist`);
      else if (hash && !anchors(readFileSync(to, "utf8")).has(hash))
        errors.push(
          `${file}: links to ${target}, a heading that does not exist`
        );
    }

    for (const [found] of text.matchAll(
      /(?:https?|wss?):\/\/[^\s`<>"'\\|]+/g
    )) {
      const url = found.replace(/[.,;:!?)\]*]+$/, "");
      if (!urls.has(url)) urls.set(url, file);
    }

    for (const { line, lang, code } of fences) {
      if (!parsers[lang]) {
        errors.push(
          `${file}:${line}: ${lang ? `no parser for a ${lang}` : "name the language of this"} block`
        );
        continue;
      }
      skillBlocks++;
      blocks[lang] = (blocks[lang] ?? 0) + 1;
      const error = code.some(l => l.trim())
        ? parsers[lang](code.join("\n") + "\n")
        : "the block is empty";
      if (error) errors.push(`${file}:${line}: ${error.trim()}`);
    }
  }
  if (!skillBlocks) errors.push(`${dir}: no code block was found`);
}
rmSync(tmp, { recursive: true });

const requests = new Map(); // address -> { file, hashes }: headings its text must have
const skipped = { endpoint: 0, folder: 0, "new page": 0 };
const isApi = url => /^(https|wss):\/\/api\.fish\.audio(\/|$)/.test(url);
let headings = 0;

// The .mdx file of a docs URL in this checkout, if there is one.
const pageFile = url => {
  const at = `${url.slice(DOCS.length).replace(/\.md$/, "")}.mdx`;
  return url.startsWith(DOCS) && existsSync(at) ? at : null;
};
for (const [url, file] of urls) {
  if (isApi(url)) {
    skipped.endpoint++;
    continue;
  }
  if (url.startsWith(RAW) && url.endsWith("/")) {
    if (existsSync(url.slice(RAW.length))) skipped.folder++;
    else errors.push(`${file}: ${url} is not a folder of this repository`);
    continue;
  }
  if (url.startsWith("http://") || !URL.canParse(url)) {
    errors.push(`${file}: ${url} is not an https URL`);
    continue;
  }
  const [address, hash] = url.split("#");
  if (hash && address.startsWith(DOCS)) {
    // The SDK references are rendered from generated pages in this repository too.
    const page = pageFile(address);
    if (!page)
      errors.push(`${file}: ${url} names a heading of an unknown page`);
    else if (!anchors(readFileSync(page, "utf8")).has(hash))
      errors.push(`${file}: ${url} names a heading that page does not have`);
    else headings++;
  }
  // A heading of a Markdown file on GitHub is looked up in its source.
  const source =
    hash &&
    /^https:\/\/github\.com\/([^/]+\/[^/]+)\/blob\/(.+\.md)$/.exec(address);
  const at = source
    ? `https://raw.githubusercontent.com/${source[1]}/${source[2]}`
    : address;
  const asked = requests.get(at) ?? { file, hashes: [] };
  if (source) asked.hashes.push(hash);
  requests.set(at, asked);
}

const request = async (target, wantText) => {
  let answer;
  let text;
  for (let i = 0; i < 12; i++) {
    answer = await fetch(target, { signal: AbortSignal.timeout(20_000) }).then(
      async r => {
        if (wantText && r.ok) text = await r.text();
        else r.body?.cancel();
        return r.status;
      },
      e => e.cause?.code || e.message
    );
    // Only a busy or unreachable host is worth another try. GitHub's file host
    // can answer 404 for a commit it has not got yet.
    if (answer === 200) break;
    if (answer === 404 && !target.startsWith("https://raw.")) break;
    await new Promise(r => setTimeout(r, 5000));
  }
  return { answer, text };
};
let requested = 0;
const queue = args.offline ? [] : [...requests];
await Promise.all(
  Array.from({ length: 8 }, async () => {
    for (let next; (next = queue.shift());) {
      const [address, { file, hashes }] = next;
      const target = address.replace(
        RAW,
        `https://raw.githubusercontent.com/${ref}/`
      );
      const { answer, text } = await request(target, hashes.length > 0);
      if (answer === 200) {
        requested++;
        for (const hash of hashes)
          if (anchors(text).has(hash)) headings++;
          else
            errors.push(
              `${file}: ${address}#${hash} names a heading that page does not have`
            );
      }
      // A docs page this pull request adds is not live yet: its file is enough.
      else if (answer === 404 && isNewPage(address)) skipped["new page"]++;
      else errors.push(`${file}: ${target} answers ${answer}`);
    }
  })
);

// Whether main has no such page: a page that main has must answer.
function isNewPage(url) {
  const page = pageFile(url);
  if (!page) return false;
  const onMain = spawnSync("git", ["cat-file", "-e", `origin/main:${page}`]);
  const hasMain = spawnSync("git", [
    "rev-parse",
    "-q",
    "--verify",
    "origin/main",
  ]);
  return hasMain.status === 0 && onMain.status !== 0;
}

for (const e of errors) console.error(e);
const count = o =>
  Object.entries(o)
    .map(([k, n]) => `${n} ${k}`)
    .join(", ");
const total = Object.values(blocks).reduce((a, b) => a + b, 0);
console.log(
  `Parsed ${total} code blocks (${count(blocks)}).\n` +
    (args.offline
      ? `Requested no URLs (--offline).\n`
      : `Requested ${requests.size} addresses, ${requested} answered 200; not requested or not live: ${count(skipped)}.\n`) +
    `Found ${headings} headings that URLs name.\n` +
    `${errors.length} ${errors.length === 1 ? "problem" : "problems"}.`
);
process.exit(errors.length ? 1 : 0);
