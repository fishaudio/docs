// Seeds one error of each kind into a small pair of skills and expects
// scripts/skills-check.mjs to report it. Run: node --test scripts/skills-check.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const CHECK = path.join(import.meta.dirname, "skills-check.mjs");
const root = mkdtempSync(path.join(tmpdir(), "skills-check-test-"));
after(() => rmSync(root, { recursive: true }));

// Answers instead of the network: 404 for an address with "missing" in it.
const stub = path.join(root, "stub.mjs");
writeFileSync(
  stub,
  `globalThis.fetch = async u => u.includes("missing")
    ? new Response("", { status: 404 }) : new Response("# Real heading");`
);

const SINGLE =
  "---\nname: fish-audio-migrate-openai\ndescription: Use it to migrate.\n---\n\n# Title\n\n```js\nf();\n```\n";
let n = 0;
/** Runs the check on three good skills, with the changes put in one of them. */
function check({
  skill = "",
  reference = "",
  extra,
  edit = t => t,
  single = SINGLE,
} = {}) {
  const dir = path.join(root, String(n++));
  const put = (file, text) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  for (const name of ["fish-audio-sdk", "fish-audio-api"]) {
    const at = `.mintlify/skills/${name}`;
    const own = name === "fish-audio-sdk";
    const text = `---
name: ${name}
description: Use it for speech.
---

# Title

[Errors](references/errors.md) from \`https://raw.githubusercontent.com/fishaudio/docs/main/${at}/\`.
${own ? skill : ""}
`;
    put(`${at}/SKILL.md`, own ? edit(text) : text);
    put(
      `${at}/references/errors.md`,
      `# Errors\n\n\`\`\`python\nprint(1)\n\`\`\`\n${own ? reference : ""}\n`
    );
  }
  put(".mintlify/skills/fish-audio-migrate-openai/SKILL.md", single);
  if (extra) put(`.mintlify/skills/fish-audio-sdk/${extra}`, "print(\n");
  put("live.mdx", "## A heading\n");
  const r = spawnSync(
    process.execPath,
    ["--import", stub, CHECK, "--root", dir],
    { encoding: "utf8" }
  );
  return { status: r.status, out: r.stdout + r.stderr };
}

const block = (lang, code, pad = "", mark = "```") =>
  `\n${pad}${mark}${lang}\n${pad}${code}\n${pad}${mark}\n`;

test("good skills pass, and the counts are right", () => {
  const { status, out } = check({
    skill:
      "https://docs.fish.audio/live.md#a-heading https://github.com/a/b/blob/main/g.md#real-heading",
    reference: block("bash", "ls", "   ") + "\nSee [top](#errors).",
  });
  assert.equal(status, 0, out);
  assert.match(out, /Parsed 4 code blocks \(2 python, 1 bash, 1 js\)/);
  assert.match(out, /Requested 4 addresses, 4 answered 200/);
  assert.match(out, /Found 2 headings/);
});

test("good input of other forms passes", () => {
  const { status, out } = check({
    edit: t =>
      t
        .replace("Use it", "2FA codes Use it")
        .replace("](references/errors.md)", "](references/errors.md#errors)"),
    reference:
      "\n[a](#more) [b](#my-title)\n\nMore\n----\n\n  ## My title\n" +
      "\n[l][see  this] \\[a](none.md) [q](errors.md?raw=1#errors)\n\n[see this]: errors.md\n" +
      "\n> ```python\n>if True:\n>    print(1)\n> ```\n" +
      block("typescript", "enum A { B }") +
      block("javascript", "f();") +
      block("sh", "ls") +
      block("go", "func f() {}"),
  });
  assert.equal(status, 0, out);
});

const bad = {
  "Python that does not parse": [
    { reference: block("python", "print(") },
    /SyntaxError/,
  ],
  "a return outside a function": [
    { reference: block("python", "return 1") },
    /'return' outside function/,
  ],
  "JavaScript that does not parse": [
    { reference: block("js", "const = 1") },
    /SyntaxError/,
  ],
  "TypeScript that does not parse": [
    { reference: block("ts", "const a: = 1") },
    /errors\.md:\d+: /,
  ],
  "Go that does not parse": [
    { reference: block("go", "x := := 1") },
    /expected/,
  ],
  "shell that does not parse": [
    { reference: block("bash", "if true; then") },
    /syntax error/,
  ],
  "JSON that does not parse": [{ reference: block("json", "{a}") }, /JSON/],
  "an error in an indented block": [
    { reference: block("python", "print(", "   ") },
    /SyntaxError/,
  ],
  "an error in a block of a list item": [
    { reference: "\n1. ```python\n   print(\n   ```\n" },
    /SyntaxError/,
  ],
  "an error in a tilde block": [
    { reference: block("python", "print(", "", "~~~") },
    /SyntaxError/,
  ],
  "an error in a longer fence": [
    { reference: block("python", "print(", "", "````") },
    /SyntaxError/,
  ],
  "an error with CRLF line ends": [
    { reference: block("python", "print(").replaceAll("\n", "\r\n") },
    /SyntaxError/,
  ],
  "a block without a language": [
    { reference: block("", "print(1)") },
    /name the language/,
  ],
  "a block in a language with no parser": [
    { reference: block("ruby", "puts 1") },
    /no parser for a ruby block/,
  ],
  "a block that is never closed": [
    { reference: "\n```python\nprint(1)\n" },
    /never closed/,
  ],
  "an empty block": [{ reference: "\n```bash\n```\n" }, /is empty/],
  "a link to a missing file": [
    { skill: "[a](references/none.md)" },
    /none\.md, which does not exist/,
  ],
  "a reference-style link to a missing file": [
    { skill: "[a][b]\n\n[b]: references/none.md" },
    /none\.md, which does not exist/,
  ],
  "a reference-style link without a target": [
    { skill: "[a][b]" },
    /has no target/,
  ],
  "an HTML link to a missing file": [
    { skill: '<a href="none.md">a</a>' },
    /none\.md, which does not exist/,
  ],
  "a link to a missing heading": [
    { skill: "[a](references/errors.md#none)" },
    /a heading that does not exist/,
  ],
  "a link to a missing heading of the same file": [
    { skill: "[a](#none)" },
    /a heading that does not exist/,
  ],
  "a reference file SKILL.md does not link": [
    { edit: t => t.replace("](references/errors.md)", "]") },
    /does not link to it/,
  ],
  "a reference file linked only in a comment": [
    {
      edit: t =>
        t.replace(
          "[Errors](references/errors.md)",
          "<!-- [Errors](references/errors.md) -->"
        ),
    },
    /does not link to it/,
  ],
  "an HTML link without quotes": [
    { skill: "<a href=none.md>a</a>" },
    /none\.md, which does not exist/,
  ],
  "a URL with one slash": [
    { skill: "[a](https:/example.com/a)" },
    /which does not exist/,
  ],
  "an id that is only in a sentence": [
    { skill: '[a](#x)\n\nSet id="x" on it.' },
    /a heading that does not exist/,
  ],
  "a link with two hashes": [
    { skill: "[a](references/errors.md#errors#none)" },
    /a heading that does not exist/,
  ],
  "a link definition with its target on the next line": [
    { skill: "[a][b]\n\n[b]:\n  references/none.md" },
    /none\.md, which does not exist/,
  ],
  "a reference file SKILL.md names without a link": [
    { edit: t => t.replace("[Errors](", "Errors](") },
    /does not link to it/,
  ],
  "an error in a quoted block": [
    { reference: "\n> ```python\n>print(\n> ```\n" },
    /SyntaxError/,
  ],
  "a reference file only in an unused link definition": [
    {
      edit: t =>
        t.replace(
          "[Errors](references/errors.md)",
          "Errors\n\n[unused]: references/errors.md\n\nand"
        ),
    },
    /does not link to it/,
  ],
  "a broken link definition before a good one": [
    { skill: "[x][r]\n\n[r]: none.md\n[r]: references/errors.md" },
    /none\.md, which does not exist/,
  ],
  "a heading that is only frontmatter": [
    { skill: "[a](#description-use-it-for-speech)" },
    /a heading that does not exist/,
  ],
  "a docs URL with two hashes": [
    { skill: "https://docs.fish.audio/live.md#a-heading#gone" },
    /heading that page does not have/,
  ],
  "a description that is a number": [
    { edit: t => t.replace("Use it for speech.", "0xFF") },
    /YAML can misread/,
  ],
  "a quoted fence inside a block that is not quoted": [
    { reference: "\n```python\nprint(1)\n> ```\nprint(2)\n```\n" },
    /SyntaxError/,
  ],
  "a broken link after a definition that is not one": [
    { skill: "[x][r]\n\n[r]: references/errors.md extra\n[r]: none.md" },
    /none\.md, which does not exist/,
  ],
  "a broken link whose label is inline code": [
    { skill: "[x][`b`]\n\n[`a`]: references/errors.md\n[`b`]: none.md" },
    /none\.md, which does not exist/,
  ],
  "a broken link after an escaped backslash": [
    { skill: "\\\\[a](none.md)" },
    /none\.md, which does not exist/,
  ],
  "a description of spaces": [
    { edit: t => t.replace("Use it for speech.", '"  "') },
    /1 to 1,024 characters/,
  ],
  "a dead docs URL": [
    { skill: "https://docs.fish.audio/missing.md" },
    /missing\.md answers 404/,
  ],
  "a dead docs URL inside a code block": [
    { reference: block("bash", "curl https://docs.fish.audio/missing.md") },
    /missing\.md answers 404/,
  ],
  "a dead URL of any other host": [
    { skill: "https://example.com/missing" },
    /missing answers 404/,
  ],
  "a docs URL with a missing heading": [
    { skill: "https://docs.fish.audio/live.md#none" },
    /heading that page does not have/,
  ],
  "a GitHub URL with a missing heading": [
    { skill: "https://github.com/a/b/blob/main/g.md#none" },
    /heading that page does not have/,
  ],
  "a GitHub folder that is not here": [
    { skill: "https://raw.githubusercontent.com/fishaudio/docs/main/none/" },
    /not a folder/,
  ],
  "no place to fetch a reference file": [
    { edit: t => t.replace("raw.githubusercontent.com", "example.com") },
    /does not say where to fetch/,
  ],
  "no frontmatter": [
    { edit: t => t.replace("---\n", "") },
    /does not start with a frontmatter/,
  ],
  "a description only in the body": [
    { edit: t => `${t.replace(/^description.*\n/m, "")}\ndescription: x` },
    /1 to 1,024 characters/,
  ],
  "a description that is too long": [
    { edit: t => t.replace("for speech", "x".repeat(1030)) },
    /1 to 1,024 characters/,
  ],
  "a description YAML misreads": [
    { edit: t => t.replace("for speech", "for this: speech") },
    /YAML can misread/,
  ],
  "a description that is null": [
    { edit: t => t.replace("Use it for speech.", "null") },
    /YAML can misread/,
  ],
  "a description that is only a comment": [
    { edit: t => t.replace("Use it for speech.", "# speech") },
    /YAML can misread/,
  ],
  "a description with a quote inside its quotes": [
    { edit: t => t.replace("Use it for speech.", '"Use "it" now"') },
    /YAML can misread/,
  ],
  "a description given twice": [
    { edit: t => t.replace("description:", "description: One.\ndescription:") },
    /description twice/,
  ],
  "a reference file linked only inside inline code": [
    {
      edit: t =>
        t.replace(
          "[Errors](references/errors.md)",
          "`[Errors](references/errors.md)`"
        ),
    },
    /does not link to it/,
  ],
  "a heading that is only an id in a code block": [
    {
      skill: "[a](references/errors.md#x)",
      reference: block("js", "const a = '<a id=\"x\">';"),
    },
    /a heading that does not exist/,
  ],
  "an HTML link with spaces around =": [
    { skill: '<a href = "none.md">a</a>' },
    /none\.md, which does not exist/,
  ],
  "a dead URL with an upper-case scheme": [
    { skill: "HTTPS://example.com/missing" },
    /missing answers 404/,
  ],
  "a file that is not .md": [
    { extra: "references/more.mdx" },
    /more\.mdx: is not a \.md file/,
  ],
  "a here-document that never ends": [
    { reference: block("bash", "cat <<EOF\nhi") },
    /here-document/,
  ],
  "a name that is not the folder's": [
    { edit: t => t.replace("name: fish-audio-sdk", "name: other") },
    /name must be fish-audio-sdk/,
  ],
  "an error in a skill of one file": [
    { single: SINGLE + block("python", "print(") },
    /fish-audio-migrate-openai\/SKILL\.md/,
  ],
};
// The shell of macOS (3.2) does not warn about it; that of CI does.
if (!spawnSync("bash", ["-n"], { input: "cat <<EOF\n" }).stderr.length)
  delete bad["a here-document that never ends"];
for (const [kind, [seed, message]] of Object.entries(bad))
  test(`fails on ${kind}`, () => {
    const { status, out } = check(seed);
    assert.equal(status, 1, out);
    assert.match(out, message);
    assert.match(out, /\n1 problems?\./);
  });

test("a URL keeps a closing bracket that it opened", () => {
  const { out } = check({
    skill: "[a](https://example.com/missing_(b)) (https://example.com/c)",
  });
  assert.match(out, /missing_\(b\) answers 404/);
  assert.match(out, /\n1 problem\./);
});

test("a description of one word that starts with a digit passes", () => {
  const { status, out } = check({
    edit: t => t.replace("Use it for speech.", "2FA"),
  });
  assert.equal(status, 0, out);
});
