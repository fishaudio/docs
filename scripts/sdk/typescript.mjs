// The TypeScript SDK: src/agents/, one class per namespace, and types.ts.

import {
  WEBHOOK,
  described,
  methodNames,
  namespaces,
  pascal,
  received,
  refs,
  unique,
  withDependencies,
} from "./emit.mjs";

const HEADER =
  "// Generated from the Fish Audio API specification. Do not edit.\n";
const WIDTH = 100;
// Extended by hand: src/agents/custom/ has a class of the same name.
const CUSTOM = ["agents.tests.batches"];
const OPTIONS = {
  never: "RequestOptions",
  read: "RetryableRequestOptions",
  idempotency: "IdempotentRequestOptions",
};

// Method names may be any of these, but a parameter may not.
const RESERVED = new Set(
  (
    "arguments await break case catch class const continue debugger default delete do else enum " +
    "eval export extends false finally for function if implements import in instanceof interface " +
    "let new null package private protected public return static super switch this throw true " +
    "try typeof var void while with yield"
  ).split(" ")
);

export function typescript(source) {
  const model = methodNames(source, name => name.split(".").map(camel).join("."));
  const files = new Map([["src/agents/types.ts", typesFile(model)]]);
  const spaces = namespaces(model.operations);
  // Types.ts and types.ts are one file on a Mac.
  unique(["types", ...spaces.map(s => className(s.path).toLowerCase())]);
  for (const space of spaces) {
    files.set(`src/agents/${className(space.path)}.ts`, classFile(space));
  }
  return files;
}

// agents.knowledge.sources -> KnowledgeSources; agents -> Agents
const className = path => pascal(path.replace(/^agents\./, ""));
const last = path => path.split(".").at(-1);
const camel = name => pascal(name).replace(/^./, c => c.toLowerCase());
const indent = (text, by = "    ") => text.replace(/^(?=.)/gm, by);

function doc(description, deprecated) {
  let text = described({ description, deprecated }, "@deprecated").trim();
  if (deprecated) text = text.replace(/^Deprecated: /m, "@deprecated ");
  if (!text) return "";
  const lines = text.replaceAll("*/", "*\\/").split("\n");
  if (lines.length === 1) return `/** ${lines[0]} */\n`;
  return `/**\n${lines.map(l => ` * ${l}`.trimEnd()).join("\n")}\n */\n`;
}

function type(t) {
  switch (t.kind) {
    case "integer":
      return "number";
    case "any":
      return "unknown";
    case "file":
      return "File";
    case "enum": {
      const values = t.values.map(v => JSON.stringify(v)).join(" | ");
      // One value is a tag that tells the members of a union apart.
      return t.values.length > 1 && t.values.every(v => typeof v === "string")
        ? `OpenEnum<${values}>`
        : values;
    }
    case "array": {
      const items = type(t.items);
      return items.includes(" | ") &&
        (t.items.kind === "union" ||
          (t.items.kind === "enum" && !items.startsWith("OpenEnum<")))
        ? `(${items})[]`
        : `${items}[]`;
    }
    case "map":
      return `Record<string, ${type(t.values)}>`;
    case "union":
      return [...new Set(t.of.map(type))].join(" | ");
    case "ref":
      return t.name;
  }
  return t.kind;
}

const field = f =>
  `${doc(f.description, f.deprecated)}${f.name}${f.required ? "" : "?"}: ${type(f.type)}${f.required ? "" : " | undefined"};\n`;

const object = (name, description, fields) =>
  `${doc(description)}export interface ${name} {\n${indent(fields.map(field).join(""))}}\n`;

// The request object of a method: a named type of the API, or one made here
// from the query, the form or an unnamed body.
function request(operation) {
  const { name, query, body } = operation;
  if (!query.length && !body) return null;
  if (body?.type && !query.length) return { type: body.type };
  const at = name.lastIndexOf(".");
  const own =
    className(name.slice(0, at)) + pascal(name.slice(at + 1)) + "Params";
  if (body?.variants) {
    if (query.length) throw new Error(`${name}: a query and body variants`);
    return {
      type: own,
      declare: `export type ${own} = ${body.variants.map(v => v.type).join(" | ")};\n`,
    };
  }
  return {
    type: own,
    declare: object(own, "", [
      ...query,
      ...(body?.fields ?? []),
      // The fields only the other methods send: never, so a literal or a
      // typed variable that carries one does not compile.
      ...(body?.only?.refuse ?? []).map(name => ({
        name,
        type: { kind: "never" },
        required: false,
        description: "",
      })),
    ]),
  };
}

function typesFile(model) {
  const sent = model.operations.flatMap(({ query, body }) => [
    ...[...query, ...(body?.fields ?? [])].flatMap(f => refs(f.type)),
    ...(body?.type ? [body.type] : []),
    ...(body?.variants?.map(v => v.type) ?? []),
  ]);
  const types = new Map(model.types.map(t => [t.name, t]));
  const declared = withDependencies([...sent, ...received(model)], types).flatMap(t => [
    [t.name, object(t.name, t.description, t.fields)],
    ...(t.former ?? []).map(old => [
      old,
      `${doc(`Deprecated: use \`${t.name}\`.`, true)}export type ${old} = ${t.name};\n`,
    ]),
  ]);
  for (const operation of model.operations) {
    const own = request(operation);
    if (own?.declare) declared.push([own.type, own.declare]);
  }
  if (model.webhooks.length) {
    const members = WEBHOOK.type(model).of.map(t => `\n    | ${type(t)}`);
    declared.push([
      WEBHOOK.name,
      `${doc(WEBHOOK.description)}export type ${WEBHOOK.name} =${members.join("")};\n`,
    ]);
  }
  unique(declared.map(([name]) => name));
  declared.sort(([a], [b]) => (a < b ? -1 : 1));
  return [
    HEADER,
    `import type { OpenEnum } from "../http/types.js";\n`,
    ...declared.map(([, text]) => text),
  ].join("\n");
}

function classFile({ path, children, operations: methods }) {
  const name = className(path);
  const members = [...methods.map(m => m.name), ...children].map(last);
  unique(["constructor", "_client", ...members.map(camel)], path);
  const text = methods.map(method).join("\n");
  const imports = [`import type { HttpClient } from "../http/HttpClient.js";`];
  const kinds = [...new Set(methods.map(m => OPTIONS[m.retry]))];
  if (text.includes("OpenEnum<")) kinds.push("OpenEnum");
  kinds.sort();
  if (text.includes("PagePromise<")) {
    imports.push(`import type { PagePromise } from "../http/page.js";`);
  }
  if (text.includes("ResponsePromise<")) {
    imports.push(`import type { ResponsePromise } from "../http/response.js";`);
  }
  if (kinds.length)
    imports.push(
      `import type { ${kinds.join(", ")} } from "../http/types.js";`
    );
  for (const child of children.toSorted()) {
    const file = `${CUSTOM.includes(child) ? "custom/" : ""}${className(child)}`;
    imports.push(`import { ${className(child)} } from "./${file}.js";`);
  }
  if (text.includes("types."))
    imports.push(`import type * as types from "./types.js";`);

  const fields = children
    .map(c => `readonly ${camel(last(c))}: ${className(c)};\n`)
    .join("");
  const parameter = methods.length
    ? "private readonly _client: HttpClient"
    : "_client: HttpClient";
  const set = children
    .map(c => `this.${camel(last(c))} = new ${className(c)}(_client);\n`)
    .join("");
  const constructor = `constructor(${parameter}) {${set && `\n${indent(set)}`}}\n`;
  const body = [fields, constructor, text].filter(Boolean).join("\n");
  return `${HEADER}\n${imports.join("\n")}\n\nexport class ${name} {\n${indent(body)}}\n`;
}

function method(operation) {
  const { pathParams, query, body, response, retry, timeout, path } = operation;
  const name = camel(last(operation.name));
  const own = request(operation);
  const bodies = body?.variants ?? [{ fields: body?.fields ?? [] }];
  const optional = bodies.some(
    b => ![...query, ...b.fields].some(f => f.required)
  );
  const parameters = pathParams.map(p => `${camel(p.name)}: ${type(p.type)}`);
  if (own)
    parameters.push(`request: types.${own.type}${optional ? " = {}" : ""}`);
  parameters.push(`options?: ${OPTIONS[retry]}`);

  // types.ts is imported as a whole here.
  const local = t =>
    type(
      JSON.parse(JSON.stringify(t), (_, v) =>
        v?.kind === "ref" ? { ...v, name: `types.${v.name}` } : v
      )
    );
  const extra = response.extra?.length
    ? `, { ${response.extra.map(f => `${f.name}${f.required ? "" : "?"}: ${local(f.type)}`).join("; ")} }`
    : "";
  const result = {
    none: () => "ResponsePromise<void>",
    text: () => "ResponsePromise<string>",
    object: () => `ResponsePromise<types.${response.type}>`,
    page: () => `PagePromise<${local(response.item)}${extra}>`,
  }[response.kind]();

  const line = `${name}(${parameters.join(", ")}): ${result} {`;
  const head =
    line.length + 4 <= WIDTH
      ? line
      : `${name}(\n${parameters.map(p => `    ${p},\n`).join("")}): ${result} {`;

  // Both a query and a body: the request object is split again, as on main.
  const split = query.length > 0 && body;
  const locals = [
    ...pathParams.map(p => camel(p.name)),
    ...(split ? [...query.map(f => f.name), "body", "form"] : []),
  ];
  unique(["request", "options", ...locals], operation.name);
  const reserved = locals.find(n => RESERVED.has(n));
  if (reserved) throw new Error(`${operation.name}: ${reserved} is reserved`);
  const call = [
    `method: "${operation.method}",`,
    `path: "${path}",`,
    pathParams.length &&
      `pathParams: { ${pathParams.map(p => `${p.name}: ${camel(p.name)}`).join(", ")} },`,
    // Query only: the request object as on main; the client sends only
    // these names in the query, in the caller's order.
    query.length &&
      (split
        ? `query: { ${query.map(f => f.name).join(", ")} },`
        : `query: request,\nqueryFields: [${query.map(f => JSON.stringify(f.name)).join(", ")}],`),
    body &&
      `${body.encoding === "json" ? "body" : "form"}${split ? "," : ": request,"}`,
    // A method beside the operation's own: the SDK refuses, before sending,
    // a blank required field and the fields only the other methods send.
    body?.only &&
      `only: { require: [${body.only.require.map(f => JSON.stringify(f)).join(", ")}], refuse: [${body.only.refuse.map(f => JSON.stringify(f)).join(", ")}] },`,
    `retry: "${retry}",`,
    timeout && `timeoutInSeconds: ${timeout},`,
    response.kind === "none" && "noContent: true,",
    response.kind === "text" && "text: true,",
    response.sensitive?.length &&
      `sensitive: [${response.sensitive.map(p => `[${p.map(k => `"${k}"`).join(", ")}]`).join(", ")}],`,
  ].filter(Boolean);
  const inner = [
    `{\n${indent(call.join("\n"))}\n},`,
    response.kind === "page" && `"${response.items}",`,
    "options,",
  ].filter(Boolean);
  const statements = [
    split &&
      `const { ${query.map(f => f.name).join(", ")}, ...${body.encoding === "json" ? "body" : "form"} } = request;`,
    `return this._client.${response.kind === "page" ? "list" : "request"}(\n${indent(inner.join("\n"))}\n);`,
  ].filter(Boolean);
  const text = doc(siblingNames(operation, camel), operation.deprecated);
  if (operation.queryAdded) {
    // Released without a request object: options in first place stay the options.
    const options = OPTIONS[retry];
    const overload = args =>
      `${text}${name}(\n${[...parameters.slice(0, -2), ...args].map(p => `    ${p},\n`).join("")}): ${result}`;
    const asked = query.map(f => `"${f.name}" in request`).join(" || ");
    statements.unshift(`if (options === undefined && !(request && (${asked}))) {\n    options = request as ${options};\n    request = {};\n}`);
    return (
      `${overload([`request?: types.${own.type}`, `options?: ${options}`])};\n` +
      `${overload([`options?: ${options}`])};\n` +
      `${overload([`request: types.${own.type} | ${options} = {}`, `options?: ${options}`]).slice(text.length)} {\n` +
      `${indent(statements.join("\n"))}\n}\n`
    );
  }
  return `${text}${head}\n${indent(statements.join("\n"))}\n}\n`;
}

// Only the descriptions sdk.yaml gives the methods of one operation name a
// sibling as {{name}}; every other description keeps its braces.
function siblingNames(op, spell) {
  const text = op.description || op.summary;
  return op.siblings ? text.replace(/\{\{(\w+)\}\}/g, (_, m) => spell(m)) : text;
}
