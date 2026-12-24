// The Go SDK: package fishaudio, agents_types.go with every type, and one
// agents_<namespace>.go per namespace with its service. Requests, retries,
// errors, Opt and pages are hand-written in the SDK (agents_core.go, opt.go,
// page.go). The text is laid out by gofmt (see generate.mjs).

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
  "// Code generated from the Fish Audio API specification. DO NOT EDIT.\n\npackage fishaudio\n";
// Upper case in a Go name, as Go spells them (AgentID, not AgentId).
const INITIALISMS = new Set(
  "api asr http https id ids ip json llm sip sms tcp tls ttft tts udp uri url usd uuid".split(
    " "
  )
);
// Words Go spells in mixed case.
const SPELLED = { ids: "IDs", whatsapp: "WhatsApp" };
const goWord = w =>
  SPELLED[w.toLowerCase()] ??
  (INITIALISMS.has(w.toLowerCase())
    ? w.toUpperCase()
    : w[0].toUpperCase() + w.slice(1));
// Characters of an enum value that a constant spells out.
const SYMBOLS = { "#": "hash", "*": "star", "+": "plus" };
// Names a generated type cannot use for a field: its own methods.
const METHODS = new Set(["RawJSON", "MarshalJSON", "UnmarshalJSON", "Format", "LogValue"]);
const KEYWORDS = new Set(
  (
    "break case chan const continue default defer else fallthrough for func go goto if " +
    "import interface map package range return select struct switch type var"
  ).split(" ")
);

// --- names ---------------------------------------------------------------

// agent_id -> AgentID; test_custom_llm -> TestCustomLLM
const goName = name =>
  name
    .replace(/^_+/, "")
    .split(/[._\-\s]+/)
    .filter(Boolean)
    .map(goWord)
    .join("");
const lower = name => {
  const go = goName(name);
  const lead = go.match(/^[A-Z]+(?=[A-Z][a-z]|$)/)?.[0] ?? go[0];
  const out = lead.toLowerCase() + go.slice(lead.length);
  return KEYWORDS.has(out) ? `${out}_` : out;
};
// agents.knowledge.sources -> AgentsKnowledgeSourcesService
const serviceName = path => `${goName(path)}Service`;
const last = path => path.split(".").at(-1);
// The name of a request type made here: SessionsListParams, with Go's
// initialisms (KnowledgeSourcesCreateFromURLParams).
const paramsName = operation => {
  const at = operation.name.lastIndexOf(".");
  const space = operation.name.slice(0, at).replace(/^agents\./, "");
  return pascal(space) + goName(operation.name.slice(at + 1)) + "Params";
};
// Words of a Go name: AgentSessionToolCallItem -> Agent Session Tool Call Item
const words = name => name.match(/[A-Z]+(?![a-z])|[A-Z][a-z0-9]*/g) ?? [name];

// Go doc comments have no code spans: pkg.go.dev would show the backticks of
// `GET /v1/agent/templates`, so the text keeps only what is inside them.
// A fenced block, if a description had one, is left as it is. A span may run
// over a line break of its paragraph, as the API wraps its text, but not over
// an empty line or one of spaces only: there `comment` starts a new paragraph.
export const plainCode = text =>
  text
    .split(/(^```[^\n]*\n[\s\S]*?^```[^\n]*$)/m)
    .map((part, i) =>
      i % 2
        ? part
        : part.replace(/`([^`\n]+(?:\n(?!\s*\n)[^`\n]+)*)`/g, "$1")
    )
    .join("");

export function comment(text, indent = "") {
  const clean = plainCode(text).trim();
  if (!clean) return "";
  const out = [];
  for (const paragraph of clean.split(/\n\s*\n/)) {
    if (out.length) out.push("");
    let line = "";
    for (const word of paragraph.split(/\s+/)) {
      if (line && line.length + word.length + 1 > 76) {
        out.push(line);
        line = word;
      } else line = line ? `${line} ${word}` : word;
    }
    if (line) out.push(line);
  }
  return out.map(l => `${indent}//${l ? ` ${l}` : ""}\n`).join("");
}

// "Deprecated: use `overrides.voice.voice_id`." names Go's Overrides.Voice.VoiceID.
const goNote = text =>
  text.replace(/^Deprecated: .*/m, note =>
    note.replace(/`([a-z][\w.]*)`/g, (_, path) => path.split(".").map(goName).join("."))
  );

// --- types ---------------------------------------------------------------

const isNull = t => t.kind === "null";
const nullable = t => t.kind === "union" && t.of.some(isNull);
const strip = t => {
  if (t.kind !== "union") return t;
  const of = t.of.filter(x => !isNull(x));
  return of.length === 1 ? of[0] : { kind: "union", of };
};
const isTag = t => t.kind === "enum" && t.values.length === 1;
const scalar = t =>
  ["string", "integer", "number", "boolean", "enum", "any", "null"].includes(
    t.kind
  );

// The name of the constant for a value of an enum.
const constant = (name, value) => {
  const spelled = value.replace(/[#*+]/g, c => `_${SYMBOLS[c]}_`);
  return name + goName(spelled.replace(/[^A-Za-z0-9]+/g, "_") || "Empty");
};

class Emitter {
  constructor(model, taken, released) {
    this.model = model;
    this.released = released;
    this.types = new Map(model.types.map(t => [t.name, t]));
    this.taken = new Set(taken);
    this.enums = new Map(); // Go name -> { values, former }
    this.former = new Map(); // former Go name -> text
    this.unions = new Map(); // Go name -> { members, tag, labels }
    this.declared = new Map(); // Go name -> text
    this.uses = new Map(); // Go name -> the Go types its fields name
    this.secret = new Set(); // Go names with a sensitive field of their own
  }

  // The types that hold a credential: a sensitive field of their own, or one
  // in a field, slice, map, Opt or union member of a type, at any depth.
  holders() {
    const uses = new Map(this.uses);
    for (const [name, u] of this.unions) uses.set(name, new Set(u.members));
    const out = new Set(this.secret);
    for (let grew = true; grew; ) {
      grew = false;
      for (const [name, names] of uses) {
        if (!out.has(name) && [...names].some(n => out.has(n))) {
          out.add(name);
          grew = true;
        }
      }
    }
    return out;
  }

  // A Go name for a new type; the same name twice is an error.
  claim(name, where) {
    if (this.taken.has(name)) {
      throw new Error(
        `${where}: ${name} is a name the SDK already has; name it in overlay.yaml`
      );
    }
    if (this.declared.has(name) || this.enums.has(name) || this.unions.has(name)) {
      throw new Error(`${where}: two types named ${name}`);
    }
  }

  enumType(name, { values, former = [] }, where) {
    const old = this.enums.get(name);
    if (old) {
      if (JSON.stringify(old.values) !== JSON.stringify(values))
        throw new Error(`${where}: two enums named ${name}`);
      return name;
    }
    this.claim(name, where);
    if (!values.every(v => typeof v === "string")) {
      throw new Error(`${where}: an enum of ${typeof values[0]}`);
    }
    this.enums.set(name, { values, former });
    return name;
  }

  // The union of several named objects: a struct with one pointer per member.
  unionType(refsOf, where, fallback) {
    const members = refsOf.map(r => r.name);
    const key = members.toSorted().join("|");
    for (const [name, u] of this.unions)
      if (u.key === key) return name;
    const split = members.map(words);
    let head = 0;
    while (split.every(w => w[head] && w[head] === split[0][head])) head++;
    let tail = 0;
    while (
      split.every(
        w => w.length - tail - 1 > head && w.at(-tail - 1) === split[0].at(-tail - 1)
      )
    )
      tail++;
    const joined = [...split[0].slice(0, head), ...split[0].slice(split[0].length - tail)];
    const name = joined.length >= 2 ? joined.join("") : fallback;
    const labels = split.map(w => w.slice(head, w.length - tail).join(""));
    unique(labels, where);
    // The field that tells the members apart: a one-value enum in each.
    const tagged = members.map(m =>
      this.types.get(m).fields.filter(f => isTag(f.type))
    );
    const tag = tagged[0]
      .map(f => f.name)
      .find(n => tagged.every(fs => fs.some(f => f.name === n)));
    if (!tag) throw new Error(`${where}: no field tells ${members} apart`);
    const values = tagged.map(fs => fs.find(f => f.name === tag).type.values[0]);
    unique(values, `${where} ${tag}`);
    this.claim(name, where);
    this.unions.set(name, { key, members, labels, tag, values });
    return name;
  }

  // The Go type of a field. owner + field name a new enum or union.
  type(t, owner, field) {
    const where = `${owner}.${field}`;
    const base = strip(t);
    switch (base.kind) {
      case "string":
        return "string";
      case "integer":
        return "int";
      case "number":
        return "float64";
      case "boolean":
        return "bool";
      case "any":
      case "null":
        return "any";
      case "file":
        return "File";
      case "ref":
        return base.name;
      case "enum":
        // An enum of other values than text, such as `all: true`.
        if (base.values.every(v => typeof v === "boolean")) return "bool";
        if (base.values.every(v => Number.isInteger(v))) return "int";
        if (base.values.every(v => typeof v === "number")) return "float64";
        if (isTag(base)) return "string";
        return this.enumType(owner + goName(field), base, where);
      case "array":
        return `[]${this.type(base.items, owner, field)}`;
      case "map":
        return `map[string]${this.type(base.values, owner, field)}`;
      case "union": {
        if (base.of.every(scalar)) {
          const enums = base.of.filter(x => x.kind === "enum");
          // Tags of several objects, merged: one string.
          if (enums.length === base.of.length) return "string";
          return "any";
        }
        if (base.of.every(x => x.kind === "ref")) {
          return this.unionType(base.of, where, owner + goName(field));
        }
        throw new Error(`${where}: a union of ${base.of.map(x => x.kind)}`);
      }
    }
    throw new Error(`${where}: unknown kind ${base.kind}`);
  }

  // Required and not null: the plain type; anything else: Opt.
  fieldType(f, owner) {
    const go = this.type(f.type, owner, f.name);
    return f.required && !nullable(f.type) && !isNull(f.type)
      ? go
      : `Opt[${go}]`;
  }

  // The fields of a struct; tag is json, query or form.
  fields(fields, owner, tag = () => "json") {
    const names = fields.map(f => goName(f.name));
    unique(names, owner);
    const bad = names.find(n => METHODS.has(n) || !/^[A-Z]\w*$/.test(n));
    if (bad) throw new Error(`${owner}: ${bad} cannot be a field`);
    const uses = new Set();
    const text = fields
      .map(f => {
        const go = this.fieldType(f, owner);
        for (const n of go.match(/\b[A-Z]\w*/g) ?? []) uses.add(n);
        if (f.sensitive) this.secret.add(owner);
        return (
          `${comment(goNote(described(f, "Deprecated: the API no longer uses it.")), "\t")}` +
          `\t${goName(f.name)} ${go} \`${tag(f)}:"${f.name}"${f.sensitive ? ' fishaudio:"sensitive"' : ""}\`\n`
        );
      })
      .join("");
    this.uses.set(owner, uses);
    return text;
  }

  struct(name, description, body, { tags = [], json = true } = {}) {
    this.claim(name, name);
    const tagSet = tags
      .map(f => `\tif t.${goName(f.name)} == "" {\n\t\tt.${goName(f.name)} = ${JSON.stringify(f.type.values[0])}\n\t}\n`)
      .join("");
    // fmt would print RawJSON, and with it every credential in the body:
    // formatObject prints the exported fields, a sensitive one as [redacted].
    // A parameter type (json: false) has no RawJSON or MarshalJSON.
    const formatDoc = json
      ? `// Format prints the exported fields, as fmt would, with a credential the API
// sent shown as [redacted]; RawJSON and MarshalJSON still have it.`
      : `// Format prints the exported fields, as fmt would, with a credential shown
// as [redacted].`;
    const format = `
${formatDoc}
func (t ${name}) Format(f fmt.State, verb rune) { formatObject(f, verb, t) }
`;
    const methods = json
      ? `
// RawJSON returns the object as the API sent it, with every field.
func (t ${name}) RawJSON() json.RawMessage { return t.raw }

// MarshalJSON leaves an absent Opt out.
func (t ${name}) MarshalJSON() ([]byte, error) {
\ttype plain ${name}
${tagSet}\treturn marshalObject(plain(t))
}

// UnmarshalJSON keeps the object in RawJSON.
func (t *${name}) UnmarshalJSON(data []byte) error {
\ttype plain ${name}
\treturn unmarshalObject(data, (*plain)(t), &t.raw)
}
`
      : "";
    const raw = json ? "\n\traw json.RawMessage\n" : "";
    this.declared.set(
      name,
      `${comment(description || `${name} is an object of the Agent API.`)}type ${name} struct {\n${body}${raw}}\n${format}${methods}`
    );
  }

  objectType(t) {
    const tags = t.fields.filter(f => isTag(f.type) && f.required);
    this.struct(t.name, t.description, this.fields(t.fields, t.name), {
      tags,
    });
  }

  // A released type under its former name is the same type, and so are the
  // enums its fields own, with their constants: those that were released.
  formerNames(t) {
    for (const old of t.former ?? []) {
      const alias = (from, to) => {
        if (!this.released.has(from)) return;
        this.claim(from, from);
        const { values = [] } = this.enums.get(to) ?? {};
        const consts = values
          .filter(v => this.released.has(constant(from, v)))
          .map(v => `\t${constant(from, v)} ${from} = ${constant(to, v)}\n`);
        this.former.set(
          from,
          `// ${from} is the former name of ${to}.\n//\n// Deprecated: use ${to}.\ntype ${from} = ${to}\n` +
            (consts.length ? `\n// Deprecated: use the constants of ${to}.\nconst (\n${consts.join("")})\n` : "")
        );
      };
      alias(old, t.name);
      for (const f of t.fields) {
        if (this.enums.has(t.name + goName(f.name))) alias(old + goName(f.name), t.name + goName(f.name));
      }
    }
  }

  enumText(name, { values, former }) {
    unique(values.map(v => constant(name, v)), name);
    const consts = values.map(
      v =>
        (former.includes(v) ? "\t// Deprecated: the API no longer lists it.\n" : "") +
        `\t${constant(name, v)} ${name} = ${JSON.stringify(v)}\n`
    );
    return (
      `// ${name} is a value the API knows; it may also send or accept a value\n` +
      `// that this version of the SDK has no constant for.\ntype ${name} string\n\n` +
      `const (\n${consts.join("")})\n`
    );
  }

  unionText(name, { members, labels, tag, values }) {
    const fields = members
      .map((m, i) => `\tOf${labels[i]} *${m}\n`)
      .join("");
    const cases = members
      .map(
        (m, i) =>
          `\tcase ${JSON.stringify(values[i])}:\n\t\tu.Of${labels[i]} = new(${m})\n\t\treturn json.Unmarshal(data, u.Of${labels[i]})\n`
      )
      .join("");
    const sends = members
      .map((m, i) => `\tcase u.Of${labels[i]} != nil:\n\t\treturn json.Marshal(u.Of${labels[i]})\n`)
      .join("");
    return `// ${name} is one of ${members.join(", ")}: the field
// of that type is set, as the ${JSON.stringify(tag)} field of the object says. For a
// ${JSON.stringify(tag)} this version of the SDK does not know, none is set, and RawJSON
// has the object.
type ${name} struct {
${fields}
\traw json.RawMessage
}

// RawJSON returns the object as the API sent it.
func (u ${name}) RawJSON() json.RawMessage { return u.raw }

// Format prints the member that is set, or the ${JSON.stringify(tag)} of a member this
// version of the SDK does not know; never RawJSON.
func (u ${name}) Format(f fmt.State, verb rune) {
\tformatUnion(f, verb, u, ${JSON.stringify(tag)}, ${members.map((m, i) => `u.Of${labels[i]}`).join(", ")})
}

// MarshalJSON writes the member that is set, or else the object as the API
// sent it, for a member this version of the SDK does not know. A member it
// knows that the caller took out is not sent again.
func (u ${name}) MarshalJSON() ([]byte, error) {
\tswitch {
${sends}\t}
\tif u.raw != nil {
\t\tswitch tag, _ := unionTag(u.raw, ${JSON.stringify(tag)}); tag {
\t\tcase ${values.map(v => JSON.stringify(v)).join(", ")}:
\t\tdefault:
\t\t\treturn u.raw, nil
\t\t}
\t}
\treturn nil, errors.New("fishaudio: ${name} has no member set")
}

// UnmarshalJSON sets the member that the ${JSON.stringify(tag)} field names.
func (u *${name}) UnmarshalJSON(data []byte) error {
\t*u = ${name}{raw: append(json.RawMessage(nil), data...)}
\ttag, ok := unionTag(data, ${JSON.stringify(tag)})
\tif !ok {
\t\treturn nil
\t}
\tswitch tag {
${cases}\t}
\treturn nil
}
`;
  }
}

// A type of the API under its Go name: AgentSessionLlmFallback ->
// AgentSessionLLMFallback.
const typeName = name => words(name).map(goWord).join("");

// The model with every type under its Go name.
function goTypes(model) {
  const walk = v => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== "object") return v;
    const out = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    if (v.kind === "ref") out.name = typeName(v.name);
    return out;
  };
  const renamed = walk(model);
  for (const t of renamed.types) {
    t.name = typeName(t.name);
    if (t.former) t.former = t.former.map(typeName);
  }
  for (const o of renamed.operations) {
    if (o.body?.type) o.body.type = typeName(o.body.type);
    for (const variant of o.body?.variants ?? []) variant.type = typeName(variant.type);
    if (o.response.type) o.response.type = typeName(o.response.type);
  }
  unique(renamed.types.map(t => t.name), "Go type names");
  return renamed;
}

// `taken`: the names of the SDK's own code. `released`: what has the names of the
// last release (released.mjs).
export function go(source, { taken = [], released = new Map() } = {}) {
  const model = goTypes(methodNames(source, name => name.split(".").map(goName).join(".")));
  const e = new Emitter(model, taken, released);
  const sent = model.operations.flatMap(({ query, body }) => [
    ...[...query, ...(body?.fields ?? [])].flatMap(f => refs(f.type)),
    ...(body?.type ? [body.type] : []),
    ...(body?.variants?.map(v => v.type) ?? []),
  ]);
  // What a receiver answers to a webhook, such as InboundCallResponse.
  const answered = model.webhooks.flatMap(w => (w.response ? [w.response.name] : []));
  const needed = withDependencies(
    [...sent, ...received(model), ...answered],
    e.types
  );
  for (const t of needed) e.objectType(t);

  const files = new Map();
  const spaces = namespaces(model.operations);
  for (const space of spaces) {
    files.set(
      `agents_${space.path.replace(/^agents\.?/, "").replaceAll(".", "_") || "agents"}.go`,
      serviceFile(space, e)
    );
  }
  // Last: the methods above add the request types they make.
  if (model.webhooks.length) {
    const members = WEBHOOK.type(model).of;
    const name = e.unionType(members, WEBHOOK.name, WEBHOOK.name);
    if (name !== WEBHOOK.name) {
      e.unions.set(WEBHOOK.name, e.unions.get(name));
      e.unions.delete(name);
    }
  }
  for (const t of needed) e.formerNames(t);
  const parts = [
    ...e.former,
    ...[...e.declared].map(([name, text]) => [name, text]),
    ...[...e.enums].map(([name, values]) => [name, e.enumText(name, values)]),
    ...[...e.unions].map(([name, u]) => [name, e.unionText(name, u)]),
  ].sort(([a], [b]) => (a < b ? -1 : 1));
  // slog would write a struct through encoding/json, credential and all: a
  // type that holds one gives slog the text Format prints instead.
  const holders = e.holders();
  const text = parts
    .map(([name, t]) =>
      holders.has(name) ? t + logValue(name, e.unions.has(name) ? "u" : "t") : t
    )
    .join("\n");
  const imports = [
    "encoding/json",
    ...(text.includes("errors.New") ? ["errors"] : []),
    "fmt",
    ...(holders.size ? ["log/slog"] : []),
  ];
  files.set(
    "agents_types.go",
    `${HEADER}\nimport (\n${imports.map(i => `\t"${i}"\n`).join("")})\n\n${text}`
  );
  return files;
}

// LogValue for a type that holds a credential: slog's JSONHandler would
// otherwise marshal it, and MarshalJSON keeps every credential.
const logValue = (name, recv) => `
// LogValue gives log/slog the text %+v prints, with each credential shown as
// [redacted]; slog would otherwise write the object through MarshalJSON.
func (${recv} ${name}) LogValue() slog.Value { return slog.StringValue(fmt.Sprintf("%+v", ${recv})) }
`;

function serviceFile({ path, children, operations }, e) {
  const name = serviceName(path);
  e.claim(name, path);
  const members = [
    ...operations.map(o => goName(last(o.name))),
    ...children.map(c => goName(last(c))),
  ];
  unique(["client", ...members], path);
  const fields = children
    .map(c => `\t${goName(last(c))} *${serviceName(c)}\n`)
    .join("");
  const build = children
    .map(c => `\t\t${goName(last(c))}: new${serviceName(c)}(c),\n`)
    .join("");
  const methods = operations.map(o => method(o, e)).join("\n");
  const doc = comment(
    path === "agents"
      ? "AgentsService is the Agent API: client.Agents."
      : `${name} is client.${path.split(".").map(goName).join(".")}.`
  );
  const usesContext = operations.length > 0;
  const imports = [
    ...(usesContext ? ["context"] : []),
    "fmt",
    ...(methods.includes("strconv.Itoa(") ? ["strconv"] : []),
    ...(methods.includes(" * time.Second") ? ["time"] : []),
  ];
  return `${HEADER}${imports.length ? `\nimport (\n${imports.map(i => `\t"${i}"\n`).join("")})\n` : ""}
${doc}type ${name} struct {
\tclient *Client
${fields}}

func new${name}(c *Client) *${name} {
\treturn &${name}{
\t\tclient: c,
${build}\t}
}

// Format prints the service without the client's API key.
func (s ${name}) Format(f fmt.State, _ rune) { formatService(f, "${name}", s.client) }
${methods ? `\n${methods}` : ""}`;
}

function method(o, e) {
  const { pathParams, query, body, response, retry, timeout } = o;
  const released = goName(last(o.name));
  const name = o.queryAdded ? `${released}WithParams` : released;
  // The request type: a named type of the API, or one made here.
  let params = null;
  if (body?.variants) {
    if (query.length) throw new Error(`${o.name}: a query and body variants`);
    params = paramsName(o);
    e.claim(params, o.name);
    const marker = `is${params}`;
    e.declared.set(
      params,
      `// ${params} is the body of ${o.name}: ${body.variants.map(v => `*${v.type}`).join(" or ")}.\n` +
        `type ${params} interface{ ${marker}() }\n\n` +
        body.variants.map(v => `func (*${v.type}) ${marker}() {}\n`).join("")
    );
  } else if (body?.type && !query.length) {
    params = body.type;
  } else if (query.length || body) {
    params = paramsName(o);
    const where = new Map([
      ...query.map(f => [f, "query"]),
      ...(body?.fields ?? []).map(f => [
        f,
        body.encoding === "json" ? "json" : "form",
      ]),
    ]);
    e.struct(
      params,
      `${params} holds the parameters of ${o.name}.`,
      e.fields([...where.keys()], params, f => where.get(f)),
      { json: false }
    );
  }
  const ids = pathParams.map(p => lower(p.name));
  unique(["ctx", "params", "opts", "out", ...ids], o.name);
  // A path id is a string, or an int (an agent's version_number).
  const idTypes = pathParams.map(p => {
    const t = e.type(p.type, goName(o.name), p.name);
    if (t !== "string" && t !== "int") throw new Error(`${o.name}: path parameter ${p.name} is ${t}`);
    return t;
  });
  const args = [
    "ctx context.Context",
    ...ids.map((id, i) => `${id} ${idTypes[i]}`),
    ...(params ? [`params ${body?.variants ? "" : "*"}${params}`] : []),
    "opts ...RequestOptions",
  ];
  const op = [
    `method: "${o.method}"`,
    `path: "${o.path}"`,
    ...(ids.length
      ? [`pathParams: []string{${ids.map((id, i) => (idTypes[i] === "int" ? `strconv.Itoa(${id})` : id)).join(", ")}}`]
      : []),
    ...(params ? ["params: params"] : []),
    ...(body ? [`body: "${body.encoding}"`] : []),
    // A method beside the operation's own: the SDK refuses, before sending,
    // a blank required field and the fields only the other methods send.
    ...(body?.only
      ? [
          `only: &formOnly{require: []string{${body.only.require.map(f => JSON.stringify(f)).join(", ")}}, refuse: []string{${body.only.refuse.map(f => JSON.stringify(f)).join(", ")}}}`,
        ]
      : []),
    `retry: retry${pascal(retry)}`,
    ...(timeout ? [`timeout: ${timeout} * time.Second`] : []),
    ...(response.kind === "none" ? ["noContent: true"] : []),
    ...(response.kind === "text" ? ["text: true"] : []),
  ];
  const literal = `&operation{\n\t\t${op.join(",\n\t\t")},\n\t}`;
  let result, statements;
  if (response.kind === "none") {
    result = "error";
    statements = `return s.client.sendOp(ctx, ${literal}, opts, nil)`;
  } else if (response.kind === "text") {
    result = "(string, error)";
    statements =
      `var out string\n\terr := s.client.sendOp(ctx, ${literal}, opts, &out)\n` +
      `\treturn out, err`;
  } else if (response.kind === "object") {
    result = `(*${response.type}, error)`;
    statements =
      `var out ${response.type}\n\tif err := s.client.sendOp(ctx, ${literal}, opts, &out); err != nil {\n` +
      `\t\treturn nil, err\n\t}\n\treturn &out, nil`;
  } else {
    const item = e.type(response.item, paramsName(o).replace(/Params$/, ""), "item");
    result = `(*Page[${item}], error)`;
    statements = `return list[${item}](ctx, s.client, ${literal}, ${JSON.stringify(response.items)}, opts)`;
  }
  const description =
    siblingNames(o, goName) +
    (o.deprecated ? "\n\nDeprecated: the API no longer offers it." : "");
  const service = serviceName(o.name.split(".").slice(0, -1).join("."));
  const text = `${comment(`${name} sends ${o.method} ${o.path}.\n\n${description}`)}func (s *${service}) ${name}(${args.join(", ")}) ${result} {\n\t${statements}\n}\n`;
  if (!o.queryAdded) return text;
  // Released without parameters, which Go cannot add to a method.
  const short = args.filter(a => !a.startsWith("params ")).join(", ");
  return (
    `${comment(`${released} is ${name} without parameters.`)}func (s *${service}) ${released}(${short}) ${result} {\n` +
    `\treturn s.${name}(${["ctx", ...ids, "nil", "opts..."].join(", ")})\n}\n\n${text}`
  );
}

// Only the descriptions sdk.yaml gives the methods of one operation name a
// sibling as {{name}}; every other description keeps its braces.
function siblingNames(op, spell) {
  const text = op.description || op.summary;
  return op.siblings ? text.replace(/\{\{(\w+)\}\}/g, (_, m) => spell(m)) : text;
}
