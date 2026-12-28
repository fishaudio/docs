// The names an SDK has released must stay, with the types they have. The list is
// the generated code of its last release, read from GitHub each time, so there is
// nothing to update after a release. Each language's own parser reads it: how the
// code is laid out does not matter, and what a reader does not know is an error.

import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import ts from "typescript";

const run = promisify(execFile);
const LIMIT = { maxBuffer: 2 ** 28 };
// The older package of the Python repository has v* tags.
const PREFIX = { python: "fish-audio-sdk-v", typescript: "v", go: "v" };

// The last release: the highest version on main, and no pre-release.
export async function release(language) {
  const dir = mkdtempSync(join(tmpdir(), "sdk-release-"));
  const git = async (...args) => (await run("git", ["-C", dir, ...args], LIMIT)).stdout;
  try {
    const url = `https://github.com/fishaudio/fish-audio-${language}`;
    await git("clone", "--quiet", "--bare", "--single-branch", url, ".");
    const tags = (await git("tag", "--merged", "HEAD", "--sort=-v:refname")).split("\n");
    const version = new RegExp(`^${PREFIX[language]}(\\d+)\\.\\d+\\.\\d+$`);
    const tag = tags.find(t => version.test(t));
    if (!tag) throw new Error(`no release on the main branch of ${url}`);
    const read = path => git("show", `${tag}:${path}`);
    const paths = (await read("generated.sha256")).trim().split("\n").map(l => l.split("  ")[1]);
    const files = new Map(await Promise.all(paths.map(async p => [p, await read(p)])));
    return { tag, major: Number(version.exec(tag)[1]), ...(await names(language, files)) };
  } finally {
    rmSync(dir, { recursive: true });
  }
}

// What of a release is gone or changed in the new files, one line each, and then
// what to do about it. `breaks` are the changes sdk.yaml allows.
export async function lost(language, released, files, breaks = []) {
  const { tag, major, shapes } = released;
  const next = await names(language, files);
  if (shapes.size < next.shapes.size / 2) {
    return [
      `${language} ${tag}: only ${shapes.size} names could be read from the release, and the generator ` +
        `writes ${next.shapes.size}. Nothing was compared: correct how released.mjs reads it`,
    ];
  }
  const plain = word => next.aliases.get(word) ?? word;
  const gone = word => shapes.has(word) && !next.shapes.has(plain(word));
  const same = ([a, ...was], [b, ...is]) => {
    if (a === "=" || b === "=") return a === b && was[0] === is[0];
    return plain(a) === plain(b) && was.length === is.length && was.every((t, i) => fits(t, is[i]));
  };
  // A union has no order. It may gain a type, and an open enum a value.
  const fits = (a, b) => {
    const [was, is] = [members(a), members(b)];
    const open = was.some(([word]) => word === "string" || word === "str");
    const added = is.filter(t => !was.some(w => same(w, t)));
    return (
      was.every(w => is.some(t => same(w, t))) &&
      added.every(([word]) => (word === "=" ? open : next.shapes.has(word)))
    );
  };
  const problems = [];
  const found = new Set();
  for (const [name, was] of shapes) {
    const current = name.replace(/^\w+/, plain);
    const is = next.shapes.get(current);
    // One line for a type that is gone, not one more for each field or value
    // that is gone with it.
    const [owner] = current.split(".");
    const exported = /^fishaudio\..*\.(\w+)$/.exec(name)?.[1];
    const type = exported ?? (was[0][0] === "const" ? was[0][1][0] : owner);
    if (!is && type !== current && gone(type)) continue;
    if (is && was.every(a => is.some(b => fits(a, b)))) continue;
    const change = is ? `was ${was.map(show).join("; ")} and is ${is.map(show).join("; ")}` : "is gone";
    const entry = breaks.find(b => b.sdk === language && b.name === name && b.change === change);
    if (entry) found.add(entry);
    if (entry?.major !== major + 1) problems.push(`${language} ${tag}: ${name}: ${change}`);
  }
  if (problems.length) {
    problems.push(
      `${language}: the next release would break code that uses these ${problems.length} names. ` +
        'What to do for each: "A released name stays" in scripts/sdk/README.txt.'
    );
  }
  for (const b of breaks) {
    if (b.sdk !== language) continue;
    if (!found.has(b)) {
      problems.push(
        `sdk.yaml breaks: ${language} ${b.name}: "${b.change}" in version ${b.major} is no change ` +
          `against ${tag}. Correct the entry, or delete it once it is released`
      );
    } else if (b.major !== major + 1) {
      problems.push(
        `sdk.yaml breaks: ${language} ${b.name}: major is ${b.major}. The last release is ${tag}, ` +
          `so only version ${major + 1} may ship a break`
      );
    }
  }
  return problems;
}

const members = type => (type[0] === "|" ? type.slice(1).flatMap(members) : [type]);

const show = type => {
  const [word, ...args] = type;
  if (word === "|") return [...new Set(members(type).map(show))].join(" | ");
  if (word === "=") return args[0];
  if (word !== "()") return args.length ? `${word}[${args.map(show).join(", ")}]` : word;
  const [[, ...result], ...parameters] = args;
  return `(${parameters.map(([n, ...t]) => `${n}: ${t.map(show).join(", ")}`).join(", ")}) => ${result.map(show).join(", ")}`;
};

// The names that files declare, each with its types (an overload has several),
// and the aliases. A type is [word, ...arguments]: ["|", ...] is a union and
// ["=", text] a literal; ["()", result, ...parameters] is a method, and its
// parameters are [name, type] in order.
export async function names(language, files) {
  const shapes = new Map();
  const aliases = new Map();
  for (const { name, type, alias } of await READ[language](files)) {
    if (alias) aliases.set(name, alias);
    shapes.set(name, [...(shapes.get(name) ?? []), type ?? ["alias"]]);
  }
  // An alias has the types of what it names.
  for (const [name, of] of aliases) shapes.set(name, shapes.get(of) ?? [["alias"]]);
  return { shapes, aliases };
}

const program = (command, ...args) => async files => {
  const dir = mkdtempSync(join(tmpdir(), "sdk-names-"));
  try {
    const input = join(dir, "files.json");
    writeFileSync(input, JSON.stringify(Object.fromEntries(files)));
    return JSON.parse((await run(command, [...args, input], LIMIT)).stdout);
  } finally {
    rmSync(dir, { recursive: true });
  }
};
const beside = name => fileURLToPath(new URL(name, import.meta.url));

const READ = {
  go: program("go", "run", beside("released-names.go")),
  python: program("python3", "-I", beside("released-names.py")),
  typescript: files =>
    [...files].flatMap(([path, text]) => (path.endsWith(".ts") ? typescriptNames(path, text) : [])),
};

function typescriptNames(path, text) {
  const entries = [];
  const put = (name, type) => entries.push({ name, type });
  const { SyntaxKind: Kind } = ts;
  const typeOf = node => {
    if (ts.isParenthesizedTypeNode(node)) return typeOf(node.type);
    if (ts.isUnionTypeNode(node)) return ["|", ...node.types.map(typeOf)];
    if (ts.isArrayTypeNode(node)) return ["[]", typeOf(node.elementType)];
    if (ts.isLiteralTypeNode(node)) {
      const { literal } = node;
      if (literal.kind === Kind.NullKeyword) return ["null"];
      return ["=", ts.isStringLiteral(literal) ? JSON.stringify(literal.text) : literal.getText()];
    }
    if (ts.isTypeReferenceNode(node)) {
      const word = (node.typeName.right ?? node.typeName).text;
      const args = (node.typeArguments ?? []).map(typeOf);
      // OpenEnum<"a" | "b"> takes any string.
      return word === "OpenEnum" ? ["|", ...args, ["string"]] : [word, ...args];
    }
    const word = ts.tokenToString(node.kind);
    if (!word) throw new Error(`${path}: released.mjs does not know ${node.getText()}`);
    return [word];
  };
  const optional = (node, type) => (node.questionToken || node.initializer ? ["|", type, ["undefined"]] : type);
  const fields = (owner, members) => {
    for (const m of members) put(`${owner}.${m.name.text}`, optional(m, typeOf(m.type)));
  };
  const methodType = (owner, { parameters, type }) => {
    // What a list has beside its items, one entry each: it may gain one.
    const [item, extra] = type.typeArguments ?? [];
    if (extra) fields(owner, extra.members);
    return [
      "()",
      ["=>", [type.typeName.text, ...(item ? [typeOf(item)] : [])]],
      ...parameters.map(p => [p.name.text, optional(p, typeOf(p.type))]),
    ];
  };
  for (const node of ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true).statements) {
    const name = node.name?.text;
    if (ts.isInterfaceDeclaration(node)) {
      put(name, ["interface"]);
      fields(name, node.members);
    } else if (ts.isTypeAliasDeclaration(node)) {
      if (ts.isTypeReferenceNode(node.type) && !node.type.typeArguments) {
        entries.push({ name, alias: node.type.typeName.text });
      } else put(name, typeOf(node.type));
    } else if (ts.isClassDeclaration(node)) {
      put(name, ["class"]);
      fields(name, node.members.filter(ts.isPropertyDeclaration));
      const methods = node.members.filter(ts.isMethodDeclaration);
      for (const m of methods) {
        // With overloads, callers see those and not the implementation.
        const overloads = methods.some(o => o.name.text === m.name.text && !o.body);
        if (!m.body || !overloads) put(`${name}.${m.name.text}`, methodType(`${name}.${m.name.text}`, m));
      }
    } else if (!ts.isImportDeclaration(node)) {
      throw new Error(`${path}: released.mjs does not know ${Kind[node.kind]}`);
    }
  }
  return entries;
}
