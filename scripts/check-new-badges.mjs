// "New" marks the lead model of each of the two most recent launches, so
// it stays believable. A badge is <span className="va-new"
// data-launched="YYYY-MM-DD">New</span> in an .mdx page. This fails when more
// than two cards carry New, naming the oldest to remove, or when two cards
// share a launch date.
// From the docs root: node scripts/check-new-badges.mjs
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(import.meta.url), "../..");
const MAX_BADGES = 2;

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
      badges.push({
        file: rel,
        line,
        launched,
        card: card ?? "?",
      });
    }
  }
}

// One card per launch: two cards with the same launch date are two models
// of one launch, and only its lead model carries New.
const byDate = {};
for (const b of badges) (byDate[b.launched] ??= []).push(b);
for (const [date, same] of Object.entries(byDate)) {
  if (same.length < 2) continue;
  errors.push([
    same[1].file,
    same[1].line,
    `${same.map(b => b.card).join(", ")} share the launch date ${date}; New marks only the lead model of each launch. Keep it on one of them.`,
  ]);
}

// Newest first.
const ranked = [...badges].sort((a, b) => b.launched.localeCompare(a.launched));
const keep = ranked.slice(0, MAX_BADGES);
if (Object.values(byDate).every(same => same.length < 2))
  for (const b of ranked.slice(MAX_BADGES)) {
    errors.push([
      b.file,
      b.line,
      `"New" is on ${badges.length} cards; it marks only the lead models of the ${MAX_BADGES} most recent launches (${keep.map(k => `${k.card} ${k.launched}`).join(", ")}). Remove New from ${b.card} (launched ${b.launched}).`,
    ]);
  }

for (const [file, line, message] of errors) {
  if (process.env.GITHUB_ACTIONS)
    console.log(`::error file=${file},line=${line}::${message}`);
  else console.error(`${file}:${line}: ${message}`);
}
if (errors.length) process.exit(1);
console.log(
  `"New" is on ${badges.map(b => `${b.card} (${b.launched})`).join(", ") || "no card"}: ${badges.length} of at most ${MAX_BADGES}.`
);
