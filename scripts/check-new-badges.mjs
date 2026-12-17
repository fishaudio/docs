// "New" marks the models of the two most recent launches, so it stays
// believable. A badge is <span className="va-new" data-launched="YYYY-MM-DD">
// New</span> in an .mdx page. This fails when the badges name more than two
// launch dates (models launched together share one date and count once),
// and says which ones to remove.
// From the docs root: node scripts/check-new-badges.mjs
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(import.meta.url), "../..");
const MAX_LAUNCHES = 2;

function isDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function* mdxFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* mdxFiles(path);
    else if (entry.name.endsWith(".mdx")) yield path;
  }
}

// Comments ({/* ... */}) and fenced code blocks may show the badge as an
// example; they are blanked out with the same number of lines, so line
// numbers stay right.
function withoutExamples(text) {
  const blank = c => c.replace(/[^\n]/g, " ");
  return text
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blank)
    .replace(/^(\s*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1\2[^\n]*$/gm, blank);
}

const errors = [];
const badges = [];

for (const file of mdxFiles(root)) {
  const text = withoutExamples(readFileSync(file, "utf8"));
  if (!text.includes("va-new")) continue;
  const rel = relative(root, file);
  for (const m of text.matchAll(
    /<[a-zA-Z]+\s[^>]*?\bclassName=(["'])(?:[^"']*\s)?va-new(?:\s[^"']*)?\1[^>]*>/g
  )) {
    const line = text.slice(0, m.index).split("\n").length;
    const launched = m[0].match(/\bdata-launched=(["'])([^"']*)\1/)?.[2];
    const card = text
      .slice(0, m.index)
      .match(/<Card title="([^"]*)"[^>]*>\s*$/)?.[1];
    if (launched === undefined || !isDate(launched)) {
      errors.push([
        rel,
        line,
        `a "New" badge needs data-launched="YYYY-MM-DD", the model's launch date.`,
      ]);
    } else {
      badges.push({ file: rel, line, launched, card: card ?? "?" });
    }
  }
}

const launches = [...new Set(badges.map(b => b.launched))].sort().reverse();
if (launches.length > MAX_LAUNCHES) {
  const keep = launches.slice(0, MAX_LAUNCHES);
  for (const b of badges.filter(b => !keep.includes(b.launched))) {
    errors.push([
      b.file,
      b.line,
      `"New" marks only the ${MAX_LAUNCHES} most recent launches (${keep.join(", ")}). Remove New from ${b.card} (launched ${b.launched}).`,
    ]);
  }
}

for (const [file, line, message] of errors) {
  if (process.env.GITHUB_ACTIONS)
    console.log(`::error file=${file},line=${line}::${message}`);
  else console.error(`${file}:${line}: ${message}`);
}
if (errors.length) process.exit(1);
console.log(
  `"New" is on ${badges.map(b => `${b.card} (${b.launched})`).join(", ") || "no card"}: ${launches.length} of at most ${MAX_LAUNCHES} launches.`
);
