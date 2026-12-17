// "New" marks the lead model of each of the two most recent launches, so
// it stays believable. A badge is exactly
//   <span className="va-new" data-launched="YYYY-MM-DD">New</span>
// as the first line of a model card. This fails when more than two cards
// carry New (naming the oldest to remove), when two share a launch date,
// or when "va-new" appears outside a {/* comment */} in any other form.
// From the docs root: node scripts/check-new-badges.mjs
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(import.meta.url), "../..");
const MAX_BADGES = 2;
const BADGE =
  /^ *<span className="va-new" data-launched="(\d{4}-\d{2}-\d{2})">New<\/span>$/;

function isDate(s) {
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

// {/* comments */} may show the badge as an example; they are blanked out
// with the same number of lines, so line numbers stay right.
function withoutComments(text) {
  return text.replace(/\{\/\*[\s\S]*?\*\/\}/g, c => c.replace(/[^\n]/g, " "));
}

const errors = [];
const badges = [];

for (const file of mdxFiles(root)) {
  const lines = withoutComments(readFileSync(file, "utf8")).split("\n");
  const rel = relative(root, file);
  lines.forEach((text, i) => {
    if (!text.includes("va-new")) return;
    const line = i + 1;
    const m = text.match(BADGE);
    if (!m || !isDate(m[1])) {
      errors.push([
        rel,
        line,
        `"va-new" here is not a badge in the one form this check reads: <span className="va-new" data-launched="YYYY-MM-DD">New</span>, alone on its line, with a real date.`,
      ]);
      return;
    }
    const card = lines
      .slice(0, i)
      .reverse()
      .find(l => l.trim())
      ?.match(/<Card title="([^"]*)"/)?.[1];
    if (!card) {
      errors.push([
        rel,
        line,
        `a "New" badge must be the first line of a <Card>.`,
      ]);
      return;
    }
    badges.push({ file: rel, line, launched: m[1], card });
  });
}

// One card per launch: only a launch's lead model carries New.
const byDate = {};
for (const b of badges) (byDate[b.launched] ??= []).push(b);
const shared = Object.entries(byDate).filter(([, same]) => same.length > 1);
for (const [date, same] of shared) {
  errors.push([
    same[1].file,
    same[1].line,
    `${same.map(b => b.card).join(", ")} share the launch date ${date}; New marks only the lead model of each launch. Keep it on one of them.`,
  ]);
}

if (!shared.length && badges.length > MAX_BADGES) {
  const ranked = [...badges].sort((a, b) =>
    b.launched.localeCompare(a.launched)
  );
  const keep = ranked.slice(0, MAX_BADGES);
  for (const b of ranked.slice(MAX_BADGES)) {
    errors.push([
      b.file,
      b.line,
      `"New" is on ${badges.length} cards; it marks only the lead models of the ${MAX_BADGES} most recent launches (${keep.map(k => `${k.card} ${k.launched}`).join(", ")}). Remove New from ${b.card} (launched ${b.launched}).`,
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
  `"New" is on ${badges.map(b => `${b.card} (${b.launched})`).join(", ") || "no card"}: ${badges.length} of at most ${MAX_BADGES}.`
);
