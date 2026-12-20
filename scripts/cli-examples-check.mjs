// Validate CLI command examples in cli/*.mdx and .mintlify/skills/fish-audio-cli/
// offline against the installed `fa` binary's `--help` tree and offline API catalog.
// From the docs root: node scripts/cli-examples-check.mjs
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(import.meta.url), "../..");
const faEnv = {
  ...process.env,
  NO_COLOR: "1",
  FISHAUDIO_UPDATE_CHECK: "0",
};

function runFa(...args) {
  return execFileSync("fa", args, {
    encoding: "utf8",
    env: faEnv,
  }).replaceAll("\r\n", "\n");
}

function parseCommands(help) {
  const block =
    help.match(/(?:^|\n)Commands:\n([\s\S]+?)(?:\n\n|\n*$)/)?.[1] ?? "";
  const names = [];
  for (const line of block.split("\n")) {
    const m = line.match(/^  ([a-z][a-z0-9-]*)\b/);
    if (!m || m[1] === "help") continue;
    const aliases = [];
    const aliasMatch = line.match(/\[alias(?:es)?: ([^\]]+)\]/);
    if (aliasMatch) {
      for (const raw of aliasMatch[1].split(",")) {
        const alias = raw.trim();
        if (alias) aliases.push(alias);
      }
    }
    names.push({ name: m[1], aliases });
  }
  return names;
}

function parseOptions(help) {
  const options = new Map();
  const block =
    help.match(
      /(?:^|\n)Options:\n([\s\S]+?)(?:\n\n[A-Z]|\n(?:Examples:|Commands:|Arguments:)|\n*$)/
    )?.[1] ?? "";
  const lines = block.split("\n");
  let currentFlags = [];

  const register = (flag, takesValue) => {
    options.set(flag, { takesValue, possibleValues: null });
  };

  for (const line of lines) {
    const header = line.match(
      /^ *(?:(-[a-zA-Z]), )?(--[a-z][a-z0-9-]*)(?: <([^>]+)>)?(?:\s|$)/
    );
    if (header) {
      currentFlags = [];
      const [, shortFlag, longFlag, valueName] = header;
      const takesValue = Boolean(valueName);
      if (shortFlag) {
        register(shortFlag, takesValue);
        currentFlags.push(shortFlag);
      }
      register(longFlag, takesValue);
      currentFlags.push(longFlag);
      continue;
    }
    const shortOnly = line.match(/^ *(-[a-zA-Z])(?: <([^>]+)>)?(?:\s|$)/);
    if (shortOnly) {
      currentFlags = [];
      const [, shortFlag, valueName] = shortOnly;
      register(shortFlag, Boolean(valueName));
      currentFlags.push(shortFlag);
      continue;
    }
    if (currentFlags.length > 0) {
      const aliasMatch = line.match(/\[alias(?:es)?: ([^\]]+)\]/);
      if (aliasMatch) {
        const template = options.get(currentFlags[0]);
        for (const raw of aliasMatch[1].split(",")) {
          const flag = raw.trim();
          if (flag.startsWith("-")) {
            options.set(flag, {
              takesValue: template.takesValue,
              possibleValues: template.possibleValues,
            });
            currentFlags.push(flag);
          }
        }
      }
      const valuesMatch = line.match(/\[possible values: ([^\]]+)\]/);
      if (valuesMatch) {
        const vals = new Set(valuesMatch[1].split(",").map(v => v.trim()));
        for (const flag of currentFlags) {
          options.get(flag).possibleValues = vals;
        }
      }
    }
  }
  return options;
}

function buildTree(path = []) {
  const help = runFa(...path, "--help");
  const usageLines = [...help.matchAll(/^(?:Usage: |       )(fa .+)$/gm)].map(
    m => m[1]
  );
  const subcommandEntries = parseCommands(help);
  const options = parseOptions(help);
  const children = new Map();
  for (const { name, aliases } of subcommandEntries) {
    const child = buildTree([...path, name]);
    children.set(name, child);
    for (const alias of aliases) children.set(alias, child);
  }
  const requiresSubcommand =
    subcommandEntries.length > 0 &&
    usageLines.every(u => u.includes("<COMMAND>"));
  return {
    path,
    options,
    children,
    requiresSubcommand,
  };
}

function tokenizeShell(input) {
  const normalized = input.replace(/\\\n[ \t]*/g, " ");
  const commands = [];
  let current = [];
  let token = "";
  let inSingle = false;
  let inDouble = false;
  let hasToken = false;

  const pushToken = () => {
    if (hasToken) {
      current.push(token);
      token = "";
      hasToken = false;
    }
  };
  const pushCommand = () => {
    pushToken();
    if (current.length > 0) {
      commands.push(current);
      current = [];
    }
  };

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    const next = normalized[i + 1];

    if (inSingle) {
      if (ch === "'") inSingle = false;
      else token += ch;
      continue;
    }
    // Bash still evaluates command substitutions inside double quotes.
    if (inDouble && !(ch === "$" && next === "(")) {
      if (ch === "\\" && next !== undefined) {
        token += next;
        i++;
      } else if (ch === '"') {
        inDouble = false;
      } else {
        token += ch;
      }
      continue;
    }

    if (ch === "#" && !hasToken && current.length === 0) {
      while (i < normalized.length && normalized[i] !== "\n") i++;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      hasToken = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      hasToken = true;
      continue;
    }
    if (ch === "\\" && next !== undefined) {
      token += next;
      hasToken = true;
      i++;
      continue;
    }
    if (ch === "$" && next === "(") {
      // Extract nested command substitution $(...)
      let depth = 1;
      let j = i + 2;
      let sQuote = false;
      let dQuote = false;
      while (j < normalized.length && depth > 0) {
        const c = normalized[j];
        if (sQuote) {
          if (c === "'") sQuote = false;
        } else if (dQuote) {
          if (c === "\\" && j + 1 < normalized.length) j++;
          else if (c === '"') dQuote = false;
        } else if (c === "'") {
          sQuote = true;
        } else if (c === '"') {
          dQuote = true;
        } else if (c === "(") {
          depth++;
        } else if (c === ")") {
          depth--;
        }
        j++;
      }
      const inner = normalized.slice(i + 2, j - 1);
      commands.push(...tokenizeShell(inner));
      token += "$SUBSHELL";
      hasToken = true;
      i = j - 1;
      continue;
    }

    if (ch === "\n" || ch === ";") {
      pushCommand();
      continue;
    }
    if (ch === "|" || ch === "&") {
      if (next === ch) i++;
      pushCommand();
      continue;
    }
    if (ch === " " || ch === "\t") {
      pushToken();
      continue;
    }
    if (ch === ">" || ch === "<") {
      pushToken();
      if (next === ">" || next === "&") i++;
      // Mark redirection operator as a separate token
      current.push(ch);
      continue;
    }
    token += ch;
    hasToken = true;
  }
  pushCommand();
  return commands;
}

// Only consume control words at command boundaries. A quoted argument such
// as the text in `fa tts "if"` is part of the command and must be preserved.
const controlWords = new Set([
  "if",
  "elif",
  "then",
  "else",
  "while",
  "until",
  "do",
  "!",
]);

function stripRedirectionsAndEnv(argv) {
  const out = [];
  let skippingRedirectTarget = false;
  let started = false;
  for (const raw of argv) {
    if (skippingRedirectTarget) {
      skippingRedirectTarget = false;
      continue;
    }
    if (raw === ">" || raw === "<") {
      skippingRedirectTarget = true;
      continue;
    }
    if (/^\d+[<>]/.test(raw)) {
      continue;
    }
    if (
      !started &&
      (controlWords.has(raw) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(raw))
    ) {
      continue;
    }
    started = true;
    out.push(raw);
  }
  return out;
}

function extractYamlRunBlocks(yaml) {
  const blocks = [];
  const lines = yaml.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(\s*(?:-\s+)?)run:\s*(\||>)?-?\s*(.*)$/);
    if (!m) continue;
    const indent = m[1].length;
    if (m[2]) {
      const body = [];
      let blockIndent = null;
      for (let j = i + 1; j < lines.length; j++) {
        const line = lines[j];
        if (line.trim() === "") {
          body.push("");
          continue;
        }
        const curIndent = line.match(/^(\s*)/)[1].length;
        if (curIndent <= indent) break;
        if (blockIndent === null) blockIndent = curIndent;
        body.push(line.slice(blockIndent));
        i = j;
      }
      blocks.push(body.join("\n"));
    } else if (m[3].trim()) {
      blocks.push(m[3].trim());
    }
  }
  return blocks;
}

function collectFiles() {
  if (process.argv.length > 2) {
    return process.argv.slice(2).map(f => resolve(f));
  }
  const cliDir = join(root, "cli");
  const files = readdirSync(cliDir)
    .filter(f => f.endsWith(".mdx"))
    .sort()
    .map(f => join(cliDir, f));
  const skillDir = join(root, ".mintlify/skills/fish-audio-cli");
  for (const f of readdirSync(skillDir).sort()) {
    if (f.endsWith(".md")) files.push(join(skillDir, f));
  }
  return files;
}

function validateFaCommand(argv, tree, location, errors, unattended) {
  const args = argv.slice(1);
  if (args.length === 0) return;

  let node = tree;
  let i = 0;
  // Traverse subcommands (allowing global flags before/after subcommands)
  while (i < args.length) {
    const tok = args[i];
    if (tok === "--") break;
    if (tok.startsWith("-")) {
      const optName = tok.includes("=") ? tok.slice(0, tok.indexOf("=")) : tok;
      const spec = node.options.get(optName);
      if (spec) {
        if (spec.takesValue && !tok.includes("=")) i += 2;
        else i += 1;
        continue;
      }
      // Might be a flag belonging to a child subcommand only after the child is named
      break;
    }
    if (node.children.has(tok)) {
      node = node.children.get(tok);
      i++;
      continue;
    }
    break;
  }

  // Re-scan all tokens after the resolved subcommand prefix for flag validity
  const resolvedName = ["fa", ...node.path].join(" ");
  let afterDoubleDash = false;
  let consumedSub = 0;
  const subPath = node.path;

  for (let idx = 0; idx < args.length; idx++) {
    const tok = args[idx];
    if (afterDoubleDash) continue;
    if (tok === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (consumedSub < subPath.length && tok === subPath[consumedSub]) {
      consumedSub++;
      continue;
    }
    if (!tok.startsWith("-") || tok === "-") continue;

    const eqIdx = tok.indexOf("=");
    const flag = eqIdx === -1 ? tok : tok.slice(0, eqIdx);
    const inlineVal = eqIdx === -1 ? null : tok.slice(eqIdx + 1);
    const spec = node.options.get(flag) ?? tree.options.get(flag);
    if (!spec) {
      errors.push(
        `${location}: unknown flag \`${flag}\` for \`${resolvedName}\` (in: ${argv.join(" ")})`
      );
      continue;
    }
    if (spec.takesValue) {
      const value = inlineVal !== null ? inlineVal : args[idx + 1];
      if (value === undefined) {
        errors.push(
          `${location}: flag \`${flag}\` requires a value for \`${resolvedName}\` (in: ${argv.join(" ")})`
        );
        continue;
      }
      if (inlineVal === null) idx++;
      if (
        spec.possibleValues &&
        !value.includes("$") &&
        !/^[A-Z0-9_<>|]+$/.test(value) &&
        !spec.possibleValues.has(value)
      ) {
        errors.push(
          `${location}: invalid value \`${value}\` for \`${flag}\` on \`${resolvedName}\` (expected one of: ${[...spec.possibleValues].join(", ")})`
        );
      }
    }
  }

  if (
    node.requiresSubcommand &&
    !args.includes("--help") &&
    !args.includes("-h") &&
    !args.includes("--version") &&
    !args.includes("-V")
  ) {
    errors.push(
      `${location}: \`${resolvedName}\` requires a valid subcommand (in: ${argv.join(" ")})`
    );
  }

  // Help lists optional flags, but unattended writes cannot prompt.
  if (!args.includes("--help") && !args.includes("-h")) {
    const stdinBody = args.some(
      (arg, i) =>
        arg === "--body=-" || (arg === "--body" && args[i + 1] === "-")
    );
    const sessionDelete = [
      "fa agent sessions delete",
      "fa agent delete-agent-sessions",
    ].includes(resolvedName);
    if (sessionDelete && args.includes("--dry-run") && args.includes("--yes")) {
      errors.push(
        `${location}: preview and confirmed deletion are mutually exclusive`
      );
    }
    const guarded = [
      "fa agent publish",
      "fa agent call start",
      "fa agent create-phone-call",
    ];
    if (
      (unattended || stdinBody) &&
      (guarded.includes(resolvedName) ||
        (sessionDelete && !args.includes("--dry-run"))) &&
      !args.includes("--yes")
    ) {
      errors.push(
        `${location}: unattended ${resolvedName} requires --yes after approval`
      );
    }
    if (
      unattended &&
      resolvedName === "fa agent delete" &&
      !args.some(a => a === "--confirm-name" || a.startsWith("--confirm-name="))
    ) {
      errors.push(`${location}: unattended deletion requires --confirm-name`);
    }
  }

  // Offline verify `fa api show <METHOD> <PATH> ...` directly against the CLI catalog
  if (
    node.path.length === 2 &&
    node.path[0] === "api" &&
    node.path[1] === "show" &&
    !args.some(a => a.includes("$"))
  ) {
    const res = spawnSync("fa", args, { encoding: "utf8", env: faEnv });
    if (res.status !== 0) {
      errors.push(
        `${location}: offline command \`${argv.join(" ")}\` failed: ${(res.stderr || res.stdout).trim()}`
      );
    }
  }
}

function checkSafetyPatterns(code, commands, location, errors) {
  const has = (...path) =>
    commands.some(argv => path.every((part, i) => argv[i + 1] === part));
  if (
    commands.length > 1 &&
    (has("auth", "revoke-exposed") || has("auth", "token", "mint"))
  ) {
    errors.push(
      `${location}: isolate token minting and key revocation in separate examples`
    );
  }
  const hasPush = has("agent", "push");
  const hasPublish = has("agent", "publish");
  if (hasPush && hasPublish && !/\bset\s+-[a-zA-Z]*e/.test(code)) {
    errors.push(
      `${location}: script combines \`fa agent push\` and \`fa agent publish\` without \`set -e\` / \`set -euo pipefail\``
    );
  }

  if (
    has("dictionary", "version", "publish") &&
    />\s*["']?(?:\.\/)?rules\.json\b/.test(code)
  ) {
    errors.push(`${location}: use --rules - instead of overwriting rules.json`);
  }
}

const tree = buildTree();
if (!tree.children.has("agent") || !tree.children.has("asr")) {
  throw Error("Expected Fish Audio CLI (`fa`) on PATH");
}

const files = collectFiles();
const blockRe =
  /^([ \t]*)```([a-zA-Z0-9_-]+)([^\n]*)\n([\s\S]*?)\n\1```[ \t]*$/gm;
const errors = [];
let faCommandCount = 0;
let shellBlockCount = 0;

function checkShell(code, location, unattended) {
  const syntax = spawnSync("bash", ["-n"], { input: code, encoding: "utf8" });
  if (syntax.status !== 0) {
    errors.push(
      `${location}: bash syntax error: ${syntax.error?.message ?? syntax.stderr.trim()}`
    );
  }
  const commands = tokenizeShell(code)
    .map(stripRedirectionsAndEnv)
    .filter(argv => argv[0] === "fa" || argv[0] === "fishaudio");
  checkSafetyPatterns(code, commands, location, errors);
  for (const argv of commands) {
    faCommandCount++;
    validateFaCommand(argv, tree, location, errors, unattended);
  }
}

for (const file of files) {
  const rel = relative(root, file);
  const unattended =
    rel === join("cli", "ci.mdx") ||
    rel.startsWith(join(".mintlify", "skills", "fish-audio-cli"));
  const text = readFileSync(file, "utf8");
  let match;
  let blockIdx = 0;
  while ((match = blockRe.exec(text)) !== null) {
    blockIdx++;
    const indent = match[1];
    const lang = match[2];
    const body = indent
      ? match[4].replace(new RegExp(`^${indent}`, "gm"), "")
      : match[4];
    const lineNum = text.slice(0, match.index).split("\n").length;
    const loc = `${rel}:${lineNum} (block #${blockIdx})`;

    if (lang === "sh" || lang === "bash") {
      shellBlockCount++;
      checkShell(body, loc, unattended);
    } else if (lang === "yaml" || lang === "yml") {
      for (const runScript of extractYamlRunBlocks(body)) {
        const cleaned = runScript.replace(/\$\{\{[^}]+\}\}/g, "GHA_EXPR");
        shellBlockCount++;
        checkShell(cleaned, `${loc} [yaml run]`, true);
      }
    }
  }
}

if (errors.length > 0) {
  for (const err of errors) console.error(err);
  process.exit(1);
}
console.log(
  `Verified ${faCommandCount} CLI commands across ${shellBlockCount} shell blocks in ${files.length} files (offline).`
);
