#!/usr/bin/env node
// Checks the SDK, API and OpenAI migration skills in .mintlify/skills:
//   - the frontmatter of each SKILL.md is plain or JSON-quoted `key: value`
//     lines, with the folder's name and a description;
//   - every fenced code block names its language and parses in it (Python,
//     JavaScript, TypeScript, Go, shell, JSON);
//   - every file a skill links to exists, every reference file is linked, and
//     every heading a link names exists;
//   - every https URL answers, and a docs URL with a heading names one of that page.
//     docs.fish.audio/.well-known serves SKILL.md only, so an agent that
//     installed from there fetches references/ from GitHub.
//
// It reads Markdown with patterns, not with a full parser, and does not cover:
//   - whether a statement is right, or whether code runs: names, types and
//     versions are not checked, and `await` outside a function is accepted;
//   - code that is only indented, and inline code. A fence counts at any
//     indentation, also where Markdown would show it as text;
//   - a shortcut link `[label]` without a definition, which Markdown shows as
//     text, and link targets with spaces or brackets in them;
//   - a link definition right under a line of text: it is read as a definition,
//     though Markdown reads it as text;
//   - a description that is only a number written like `1e1_0`: it passes;
//   - shell errors that only a newer bash warns about, when run on macOS.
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

const WITH_REFERENCES = ["fish-audio-sdk", "fish-audio-api"];
// One file each: what an agent needs is all in SKILL.md.
const SINGLE_FILE = ["fish-audio-migrate-openai"];
const SKILLS = [...WITH_REFERENCES, ...SINGLE_FILE];
const RAW = "https://raw.githubusercontent.com/fishaudio/docs/main/";
const DOCS = "https://docs.fish.audio/";
const ref = process.env.SKILLS_REF || "fishaudio/docs/main";
const tmp = mkdtempSync(path.join(tmpdir(), "skills-check-"));
const errors = [];
const urls = new Map(); // URL -> the first place that has it
const blocks = {}; // language -> number of blocks parsed

const run = (cmd, cmdArgs, input) => {
  const r = spawnSync(cmd, cmdArgs, { input, encoding: "utf8" });
  // A shell warning, such as a here-document that never ends, exits with 0.
  return r.status === 0 && !(cmd === "bash" && r.stderr)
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
    return node(stripTypeScriptTypes(code, { mode: "transform" }));
  } catch (e) {
    return e.message;
  }
};
const parsers = {
  python,
  js: node,
  ts: typescript,
  go: code => {
    if (/^package /m.test(code)) return run("gofmt", ["-e"], code);
    // A fragment: statements of a function, or else declarations.
    const error = run(
      "gofmt",
      ["-e"],
      `package p\nfunc _() error {\n${code}\n}\n`
    );
    return error && run("gofmt", ["-e"], `package p\n${code}`) ? error : null;
  },
  bash: code => run("bash", ["-n"], code),
  text: () => null, // a URL on its own line: nothing to parse
  json: code => {
    try {
      JSON.parse(code);
      return null;
    } catch (e) {
      return e.message;
    }
  },
};

parsers.javascript = parsers.js;
parsers.typescript = parsers.ts;
parsers.sh = parsers.bash;

// Splits a Markdown file into its fenced blocks and its prose. In `prose` each
// line of a block is empty, so line numbers stay true.
function split(text, file) {
  const prose = [];
  const fences = [];
  let open = null;
  for (const [i, whole] of text.split(/\r?\n/).entries()) {
    let line = whole;
    if (open) {
      // In a quote the space after each `>` is optional.
      for (let n = 0; n < open.quotes; n++)
        line = line.replace(/^[ \t]*> ?/, "");
      prose.push("");
      const end = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line);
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
        quotes: start[1].split(">").length - 1,
        indent: start[1].replace(/^.*> ?/, "").replace(/[-*+\d.)]/g, " "),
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
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
  const prose = split(body, "").prose.replace(/<!--[\s\S]*?-->/g, "");
  const plain = prose.replace(/`[^`\n]*`/g, "");
  for (const [, title] of prose
    .replace(/^ {0,3}(\S.*)\n {0,3}(?:=+|-+)[ \t]*$/gm, "# $1")
    .matchAll(/^ {0,3}#{1,6}[ \t]+(.+?)[ \t#]*$/gm)) {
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
  for (const [, id] of plain.matchAll(/<[^<>]*\sid\s*=\s*["']([^"']+)["']/g))
    ids.add(id);
  return ids;
}

// The name and description of a SKILL.md. An installer reads them as YAML. Only
// values that YAML surely reads as the same text pass: a JSON string, or a plain
// value that starts with a letter or digit and has nothing YAML gives a meaning to.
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
    if (key in fields) errors.push(`${file}: the frontmatter has ${key} twice`);
    fields[key] = value;
    let ok =
      !/:(\s|$)|\s#|^[^\p{L}\d]|^\d[\d.:_-]*(e[-+]?\d+)?$|^0[xob][\da-f_]+$|^(null|true|false|yes|no|on|off)$/iu.test(
        value
      );
    if (value.startsWith('"'))
      try {
        fields[key] = JSON.parse(value);
        ok = true;
      } catch {}
    if (!ok)
      errors.push(
        `${file}: YAML can misread the ${key} in the frontmatter; write it as a JSON string`
      );
  }
  return fields;
}

for (const skill of SKILLS) {
  const dir = path.join(".mintlify/skills", skill);
  const all = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(f => f.isFile() && f.name !== ".DS_Store")
    .map(f => path.relative(dir, path.join(f.parentPath, f.name)));
  const files = all.filter(f => f.endsWith(".md"));
  for (const f of all)
    if (!files.includes(f))
      errors.push(`${dir}/${f}: is not a .md file, so nothing here checks it`);
  const index = readFileSync(path.join(dir, "SKILL.md"), "utf8");
  const head = frontmatter(index, `${dir}/SKILL.md`);
  const { name, description = "" } = head ?? {};
  if (head && name !== skill)
    errors.push(`${dir}/SKILL.md: the name must be ${skill}, as the folder`);
  if (head && (!description.trim() || description.length > 1024))
    errors.push(
      `${dir}/SKILL.md: the description must have 1 to 1,024 characters`
    );
  const single = SINGLE_FILE.includes(skill);
  if (!single && !index.includes(`${RAW}${dir}/\``))
    errors.push(
      `${dir}/SKILL.md: does not say where to fetch a missing reference file`
    );
  if (!single && files.length < 2)
    errors.push(`${dir}: has no reference files`);

  const pages = new Map(
    files.map(f => [path.join(dir, f), readFileSync(path.join(dir, f), "utf8")])
  );
  const linked = new Set(); // the files SKILL.md links to
  let skillBlocks = 0;
  for (const [file, text] of pages) {
    const { fences, prose } = split(text, file);
    const f = path.relative(dir, file);
    if (f !== "SKILL.md") {
      urls.set(RAW + file, file);
    }

    // Links: [text](target), [text][label] with `[label]: target`, and <a href>.
    const visible = prose.replace(/<!--[\s\S]*?-->/g, "");
    // The same text and length, with inline code blank.
    const plain = visible.replace(/`[^`\n]*`/g, m => " ".repeat(m.length));
    const defined = new Map(); // of two definitions of a label the first counts
    const label = s => s.trim().toLowerCase().replace(/\s+/g, " ");
    const definition =
      /^ {0,3}\[([^\]]+)\]:[ \t]*\n?[ \t]*<?([^\s>]+)>?[ \t]*(?:["'(].*)?$/gm;
    for (const [, name, target] of visible.matchAll(definition))
      if (!defined.has(label(name))) defined.set(label(name), target);
    const links = [
      ...plain.matchAll(
        /(?=(?<!(?<!\\)(?:\\\\)*\\)\[(?:[^[\]]|\[[^\]]*\](?:\([^)]*\))?)*\]\(\s*<?([^)\s>]+))/g
      ),
      ...plain.matchAll(/\shref\s*=\s*["']?([^"'\s>]+)/gi),
    ].map(m => m[1]);
    const used = plain.replace(definition, m => " ".repeat(m.length));
    for (const m of used.matchAll(
      /(?<!(?<!\\)(?:\\\\)*\\)\[([^[\]]+)\](?!\()(?:\[([^\]]*)\])?/dg
    )) {
      // The label as written: it can hold inline code.
      const [words, name] = [1, 2].map(
        n => m.indices[n] && visible.slice(...m.indices[n])
      );
      const target = defined.get(label(name || words));
      if (target) links.push(target);
      else if (name !== undefined)
        errors.push(`${file}: the link [${words}][${name}] has no target`);
    }
    if (f === "SKILL.md")
      for (const link of links)
        linked.add(path.join(dir, link.replace(/[?#].*$/, "")));
    const targets = new Set([...links, ...defined.values()]);
    for (const target of targets) {
      if (/^((https?|wss?):\/\/|mailto:)/i.test(target)) continue; // read below
      const [rel, ...rest] = target.split("#");
      const hash = rest.join("#");
      const at = rel.replace(/\?.*$/, "");
      const to = at ? path.join(path.dirname(file), at) : file;
      if (!existsSync(to))
        errors.push(`${file}: links to ${target}, which does not exist`);
      else if (hash && !anchors(readFileSync(to, "utf8")).has(hash))
        errors.push(
          `${file}: links to ${target}, a heading that does not exist`
        );
    }

    for (const [found] of text.matchAll(
      /(?:https?|wss?):\/\/[^\s`<>"'\\|]+/gi
    )) {
      const url = found
        // A closing bracket belongs to the URL only if it opens there too.
        .replace(/[.,;:!?)\]*]+$/, end => {
          const body = found.slice(0, -end.length);
          const open = body.split("(").length - body.split(")").length;
          return /^\)*/.exec(end)[0].slice(0, Math.max(0, open));
        })
        .replace(/^\w+:\/\/[^/?#]+/, m => m.toLowerCase());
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
  for (const file of pages.keys())
    if (file !== path.join(dir, "SKILL.md") && !linked.has(file))
      errors.push(`${file}: SKILL.md does not link to it`);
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
  const [address, ...rest] = url.split("#");
  const hash = rest.join("#");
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
    for (let next; (next = queue.shift()); ) {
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
