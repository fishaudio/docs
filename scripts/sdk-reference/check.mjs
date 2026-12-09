// No part of an SDK reference page may be read as code by the docs site.
//
// The SDK repositories write these pages from their docstrings as Markdown,
// but the site reads them as MDX, where `{...}` is a JavaScript expression and
// `<name>` a component. A docstring with `{{placeholders}}` or
// `<provider_key>` then breaks the page, and the site drops whole sections of
// it without failing the build (the Python Types page lost 119 of its 261
// sections this way).
//
// This parses each page as MDX, without running it, and fails when the page
// does not parse, holds an expression other than a comment, or uses a
// component or HTML tag outside the lists below. It also fails when a page is
// missing from the navigation in docs.json, or the navigation names a page
// that does not exist.
//
// Usage: node scripts/sdk-reference/check.mjs [page.mdx ...]
// Without arguments it checks every page under api-reference/sdk.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkMdx from "remark-mdx";
import remarkGfm from "remark-gfm";
import { visit } from "unist-util-visit";

const root = resolve(fileURLToPath(import.meta.url), "../../..");
const folder = "api-reference/sdk";

// The HTML the generators keep on purpose: anchors and the README logo.
const HTML = new Set([
  "a",
  "picture",
  "source",
  "img",
  "br",
  "p",
  "div",
  "sup",
  "sub",
  "kbd",
  "span",
]);
// Mintlify components that keep their content.
const COMPONENTS = new Set([
  "CodeGroup",
  "Note",
  "Tip",
  "Info",
  "Warning",
  "Check",
  "Card",
  "CardGroup",
  "Tabs",
  "Tab",
  "Steps",
  "Step",
  "Accordion",
  "AccordionGroup",
  "Frame",
]);

export function problems(text) {
  let tree;
  try {
    tree = unified()
      .use(remarkParse)
      .use(remarkGfm)
      .use(remarkMdx)
      .parse(
        text.replace(/^---\n[\s\S]*?\n---\n/, m =>
          "\n".repeat(m.split("\n").length - 1)
        )
      );
  } catch (error) {
    return [
      `line ${error.line ?? "?"}: does not parse as MDX: ${error.reason ?? error.message}`,
    ];
  }
  const found = [];
  visit(tree, node => {
    const line = node.position?.start.line;
    if (node.type === "mdxjsEsm") found.push(`line ${line}: import or export`);
    if (
      (node.type === "mdxFlowExpression" ||
        node.type === "mdxTextExpression") &&
      // A comment, {/* ... */}, is the only expression allowed.
      node.data?.estree?.body.length !== 0
    ) {
      found.push(`line ${line}: {${node.value.slice(0, 40)}} is read as code`);
    }
    if (
      (node.type === "mdxJsxFlowElement" ||
        node.type === "mdxJsxTextElement") &&
      !HTML.has(node.name) &&
      !COMPONENTS.has(node.name)
    ) {
      found.push(`line ${line}: <${node.name ?? ""}> is read as a component`);
    }
    for (const attribute of node.attributes ?? []) {
      if (
        attribute.type === "mdxJsxExpressionAttribute" ||
        (attribute.value !== null && typeof attribute.value === "object")
      ) {
        found.push(`line ${line}: an attribute of <${node.name}> is code`);
      }
    }
  });
  return found;
}

function pages(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return pages(path);
    return entry.name.endsWith(".mdx") ? [path] : [];
  });
}

function navigation() {
  const names = [];
  JSON.stringify(
    JSON.parse(readFileSync(join(root, "docs.json"), "utf8")).navigation,
    (key, value) => {
      if (typeof value === "string" && value.startsWith(`${folder}/`))
        names.push(value);
      return value;
    }
  );
  return names;
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  const all = process.argv.length <= 2;
  const files = all
    ? pages(join(root, folder))
    : process.argv.slice(2).map(f => resolve(f));
  const nav = navigation();
  const out = [];
  for (const file of files) {
    const name = relative(root, file);
    for (const problem of problems(readFileSync(file, "utf8")))
      out.push(`${name}: ${problem}`);
    if (
      name.startsWith(`${folder}/`) &&
      !nav.includes(name.replace(/\.mdx$/, ""))
    )
      out.push(`${name}: not in the navigation in docs.json`);
  }
  if (all) {
    for (const page of nav)
      if (!existsSync(join(root, `${page}.mdx`)))
        out.push(`docs.json: ${page} is in the navigation but does not exist`);
  }
  for (const line of out) console.log(line);
  console.log(`${files.length} pages, ${out.length} problems`);
  if (out.length) {
    console.log(
      "Escape { } and < outside code in the generator that writes the page (for Python: scripts/copy_docs.py in fish-audio-python), and keep docs.json and the pages in step."
    );
    process.exit(1);
  }
}
