// The Python SDK: fishaudio.resources.agents, one module per namespace with the
// sync and the async client from one template, and fishaudio.types.agents.
// The text is not laid out; ruff does that with the configuration of the Python
// repository (see generate.mjs).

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
  "# Generated from the Fish Audio API reference. Do not edit: the next run overwrites it.\n";

const KEYWORDS = new Set(
  (
    "False None True and as assert async await break class continue def del elif else except " +
    "finally for from global if import in is lambda nonlocal not or pass raise return try " +
    "while with yield"
  ).split(" ")
);
const str = JSON.stringify;

// --- names ---------------------------------------------------------------

// `_id` is `id` and `from` is `from_`, read through an alias.
const attribute = name => {
  const plain = name.replace(/^_+/, "");
  return KEYWORDS.has(plain) ? `${plain}_` : plain;
};
// AgentSessionOverridesPayload is AgentSessionOverridesParam. These two keep
// "Payload", because the API takes an AgentLLMFallback too. The list is fixed, so
// that a new type in the API never moves a released name: if one clashes, the
// check fails, and the new type gets another title in overlay.yaml.
const KEEP = ["AgentLLMFallbackPayload", "AgentLLMFallbackModelPayload"];
const paramName = name =>
  `${KEEP.includes(name) ? name : name.replace(/Payload$/, "")}Param`;
// Extended by hand: the base classes are in fishaudio.core.batches.
const BASE = { "agents.tests.batches": "BatchWait" };
const className = path => `${pascal(path)}Client`;
const moduleName = path => path.replace(/^agents\./, "").replaceAll(".", "_");

// --- types ---------------------------------------------------------------

const literal = values =>
  `Literal[${values.map(v => (v === true ? "True" : v === false ? "False" : str(v))).join(", ")}]`;

function typeText(type, direction, types) {
  const go = t => typeText(t, direction, types);
  const sent = direction === "request";
  switch (type.kind) {
    case "string":
      return "str";
    case "integer":
      return "int";
    case "number":
      return "float";
    case "boolean":
      return "bool";
    case "file":
      return "FileInput";
    case "null": // a field that only ever was null: nothing is known of its type
    case "any":
      return "Any";
    case "ref":
      return sent ? paramName(type.name) : type.name;
    case "array":
      return sent ? `Sequence[${go(type.items)}]` : `list[${go(type.items)}]`;
    case "map":
      return sent
        ? `Mapping[str, ${go(type.values)}]`
        : `dict[str, ${go(type.values)}]`;
    case "enum":
      // The API may know a newer value than the SDK, and one that was received
      // can be sent back. One with a single value is the tag of a union, which
      // must stay exact for a type checker to narrow.
      return type.values.length === 1 || typeof type.values[0] !== "string"
        ? literal(type.values)
        : `Union[${literal(type.values)}, str]`;
    case "union": {
      const options = type.of.filter(t => t.kind !== "null");
      const texts = [...new Set(options.map(go))];
      let text = texts.length > 1 ? `Union[${texts.join(", ")}]` : texts[0];
      const tag = !sent && options.length > 1 && tagOf(options, types);
      if (tag) {
        const models = options.map(
          o => `${str(tagValue(o, tag, types))}: ${o.name}`
        );
        text = `Annotated[${text}, one_of(${str(tag)}, {${models.join(", ")}})]`;
      }
      return options.length < type.of.length ? `Optional[${text}]` : text;
    }
  }
  throw new Error(`unknown kind ${type.kind}`);
}

const tagValue = (ref, tag, types) => {
  const type = types.get(ref.name).fields.find(f => f.name === tag)?.type;
  return type?.kind === "enum" && type.values.length === 1
    ? type.values[0]
    : undefined;
};

// The field that says which of several objects one is.
function tagOf(options, types) {
  if (!options.every(o => o.kind === "ref")) return undefined;
  const tag = types
    .get(options[0].name)
    .fields.map(f => f.name)
    .find(name => {
      const values = options.map(o => tagValue(o, name, types));
      return (
        !values.includes(undefined) && new Set(values).size === values.length
      );
    });
  if (!tag) throw new Error(`no tag in ${options.map(o => o.name)}`);
  return tag;
}

const nullable = text =>
  text.startsWith("Optional[") || text === "Any" ? text : `Optional[${text}]`;

// --- text ----------------------------------------------------------------

// The forms of an argument entry that pydoc-markdown's Google processor reads
// (pydoc_markdown/contrib/processors/google.py, `_param_res`). Below a section
// heading such as `Args:`, any line in one of these forms starts a new entry.
const ENTRY_FORMS = [
  /^\S+:\s+.+$/,
  /^\S+\s+\([^)]+\):\s+.+$/,
  /^\S+\s+--\s+.+$/,
  /^\S+\s+\{\[\S+\]\}\s+--\s+.+$/,
  /^\S+\s+\{\S+\}\s+--\s+.+$/,
];
export const startsEntry = line => ENTRY_FORMS.some(form => form.test(line));

// Greedy wrap to `width`, except that no line after the first may read as an
// entry. Reading as an entry only gets more likely as a line grows, so a break
// before word `s` is safe when the whole rest of the block from `s` does not
// read as one. At a full line, break at the latest safe word that leaves the
// line at least two words (for an entry, not its name alone); with none, the
// line runs past `width`. Every break moves the line start forward, so this ends.
function wrapBlock(block, width) {
  const words = block.split(/\s+/);
  const safe = s => !startsEntry(words.slice(s).join(" "));
  const lines = [];
  let start = 0;
  let length = words[0].length;
  for (let i = 1; i < words.length; i++) {
    if (length + 1 + words[i].length <= width) {
      length += 1 + words[i].length;
      continue;
    }
    let s = i;
    while (s >= start + 2 && !safe(s)) s--;
    if (s < start + 2 && !(s === start + 1 && i === start + 1 && safe(s))) {
      length += 1 + words[i].length;
      continue;
    }
    lines.push(words.slice(start, s).join(" "));
    start = s;
    i = s;
    length = words[s].length;
  }
  lines.push(words.slice(start).join(" "));
  return lines.join("\n");
}

export function wrap(text, width) {
  return text
    .trim()
    .split(/\n{2,}/)
    .map(block =>
      /^\s*([-*|]|\d+\.|```)/m.test(block) ? block : wrapBlock(block, width)
    )
    .join("\n\n");
}
const indent = (text, by) => text.replace(/^(?=.)/gm, " ".repeat(by));
const escape = text =>
  text.replaceAll("\\", "\\\\").replaceAll('"""', '\\"\\"\\"');

function docstring(text, by) {
  const body = escape(wrap(text, 88 - by));
  const oneLine =
    !body.includes("\n") && body.length + by + 6 <= 88 && !body.endsWith('"');
  return indent(oneLine ? `"""${body}"""` : `"""\n${body}\n"""`, by);
}

// One entry of an `Args:` section. Its paragraphs become lines of the entry, so
// a paragraph that would start with a line in an entry form runs on from the
// paragraph before.
export const entry = (name, text) => {
  const paragraphs = [];
  for (const paragraph of `${name}: ${text.trim()}`.split(/\n{2,}/)) {
    const prose = !/^\s*([-*|]|\d+\.|```)/m.test(paragraph);
    const opening = paragraph.split(/\s+/).join(" ");
    if (paragraphs.length && prose && startsEntry(opening))
      paragraphs[paragraphs.length - 1] += ` ${paragraph}`;
    else paragraphs.push(paragraph);
  }
  const body = wrap(paragraphs.join("\n\n"), 72).replace(/\n\n/g, "\n");
  return body.replace(/\n(?=.)/g, "\n    ");
};

// --- fishaudio.types.agents ----------------------------------------------

const DEPRECATED = ["Deprecated.", /^Deprecated\b/m];
const describe = f => {
  const text = described(f, ...DEPRECATED);
  return text ? `\n${docstring(text, 4)}` : "";
};
// A released type under its former name.
const alias = ([old, now]) => `${old} = ${now}\n${docstring(`Deprecated: use \`${now}\`.`, 0)}\n`;

function responseModel(type, types) {
  unique(
    type.fields.map(f => attribute(f.name)),
    type.name
  );
  const fields = type.fields.map(f => {
    const name = attribute(f.name);
    let text = typeText(f.type, "response", types);
    if (!f.required) text = nullable(text);
    // repr=False: APIModel shows a credential masked (core/models.py).
    const args = [
      !f.required && "default=None",
      name !== f.name && `alias=${str(f.name)}`,
      f.sensitive && "repr=False",
    ].filter(Boolean);
    const value =
      args.length > (f.required ? 0 : 1)
        ? ` = Field(${args.join(", ")})`
        : f.required
          ? ""
          : " = None";
    return `    ${name}: ${text}${value}${describe(f)}`;
  });
  const doc = type.description ? `${docstring(type.description, 4)}\n\n` : "";
  return `class ${type.name}(APIModel):\n${doc}${fields.join("\n") || "    pass"}\n`;
}

function paramDict(type, types) {
  const required = type.fields.some(f => f.required);
  const fields = type.fields.map(f => {
    if (attribute(f.name) !== f.name)
      throw new Error(`${type.name}.${f.name} is no key`);
    const text = typeText(f.type, "request", types);
    return `    ${f.name}: ${f.required ? `Required[${text}]` : text}${describe(f)}`;
  });
  const doc = type.description ? `${docstring(type.description, 4)}\n\n` : "";
  return `class ${paramName(type.name)}(TypedDict, total=False):\n${doc}${fields.join("\n") || "    pass"}\n`;
}

// Only what the text uses: ruff would remove the rest, but not from __init__.
const uses = (text, names) =>
  names.filter(n => new RegExp(`\\b${n}\\b`).test(text));
const from = (module, names) =>
  names.length ? `from ${module} import ${names.join(", ")}\n` : "";
const TYPING = ["Annotated", "Any", "Literal", "Optional", "Union"];
const ABC = ["Mapping", "Sequence"];

// --- fishaudio.resources.agents ------------------------------------------

const SYNC = {
  prefix: "",
  def: "def",
  wait: "",
  page: "Page",
  kind: "Synchronous",
};
const ASYNC = {
  prefix: "Async",
  def: "async def",
  wait: "await ",
  page: "AsyncPager",
  kind: "Asynchronous",
};

// One class, for both clients: `mode` is all that differs.
function client({ path, operations, children }, mode, types) {
  const members = [...operations.map(op => op.name), ...children].map(n =>
    n.split(".").at(-1)
  );
  unique(["_client", ...(BASE[path] ? ["wait"] : []), ...members], path);
  const keyword = members.find(n => KEYWORDS.has(n));
  if (keyword) throw new Error(`${path}.${keyword} is a keyword`);
  const inits = children.map(
    c =>
      `        self.${c.split(".").at(-1)} = ${mode.prefix}${className(c)}(client_wrapper)`
  );
  return `
class ${mode.prefix}${className(path)}${BASE[path] ? `(${mode.prefix}${BASE[path]})` : ""}:
    """${mode.kind} operations of \`\`client.${path}\`\`."""

    def __init__(self, client_wrapper: ${mode.prefix}ClientWrapper):
        self._client = client_wrapper
${inits.join("\n")}

${operations.map(op => method(op, mode, types)).join("\n\n")}
`;
}

function method(op, mode, types) {
  const fields = op.body?.fields ?? [];
  const { response } = op;
  const page = response.kind === "page";
  // A list whose items have no schema gives plain objects.
  const result =
    response.kind === "object"
      ? response.type
      : page
        ? (response.item.name ?? "APIModel")
        : undefined;
  if (page && !["ref", "map"].includes(response.item.kind)) {
    throw new Error(`${op.name}: the items of a list are objects`);
  }
  const text = response.kind === "text";
  const returns = page
    ? `${mode.page}[${result}]`
    : (result ?? (text ? "str" : "None"));

  const keywords = [...fields, ...op.query].sort(
    (a, b) => b.required - a.required
  );
  unique(
    [
      ...["self", "parse", "no_content"],
      "idempotency_key",
      "request_options",
      ...[...op.pathParams, ...keywords].map(f => attribute(f.name)),
    ],
    op.name
  );
  const argument = f => {
    const text = typeText(f.type, "request", types);
    return `${attribute(f.name)}: ${text}${f.required ? "" : " = OMIT"}`;
  };
  const args = [
    "self",
    ...op.pathParams.map(argument),
    "*",
    ...keywords.map(argument),
    ...(op.retry === "idempotency"
      ? ["idempotency_key: Optional[str] = None"]
      : []),
    "request_options: Optional[RequestOptions] = None",
  ];

  const describedArgs = [
    ...[...op.pathParams, ...keywords]
      .map(f => [f, described(f, ...DEPRECATED)])
      .filter(([, text]) => text)
      .map(([f, text]) => entry(attribute(f.name), text)),
    ...(op.retry === "idempotency"
      ? [
          entry(
            "idempotency_key",
            "Your own key for this request. For 24 hours, the same key with the same body returns what the first request created instead of acting again; with a changed body it is refused (422, reason `idempotency_key_reuse`). So reuse it with the same arguments when you repeat the call yourself, for example after a timeout; after 24 hours, check whether the first request took effect before you send it again. By default each call gets a new one, which the SDK's own retries share."
          ),
        ]
      : []),
    "request_options: Request-level overrides",
  ];
  const doc = `${wrap(siblingNames(op, m => m), 80)}\n\nArgs:\n${indent(describedArgs.join("\n"), 4)}`;

  const table = list =>
    `{${list.map(f => `${str(f.name)}: ${attribute(f.name)}`).join(", ")}}`;
  const files = fields.filter(f => f.type.kind === "file");
  const multipart = op.body?.encoding === "multipart";
  const call = [
    ...(page ? [] : [str(op.method)]),
    str(op.path),
    ...(page ? [`items=${str(response.items)}`, `model=${result}`] : []),
    ...(op.pathParams.length ? [`path_params=${table(op.pathParams)}`] : []),
    ...(op.query.length ? [`query=${table(op.query)}`] : []),
    ...(op.body && !multipart ? [`body=${table(fields)}`] : []),
    ...(multipart
      ? [
          `form=${table(fields.filter(f => !files.includes(f)))}`,
          `files=${table(files)}`,
        ]
      : []),
    // A method beside the operation's own: the SDK refuses, before sending,
    // a blank required field and the fields only the other methods send.
    ...(op.body?.only
      ? [
          `only={"require": [${op.body.only.require.map(str).join(", ")}], "refuse": [${op.body.only.refuse.map(str).join(", ")}]}`,
        ]
      : []),
    ...(page ? [] : [`retry=${str(op.retry)}`]),
    ...(op.retry === "idempotency" ? ["idempotency_key=idempotency_key"] : []),
    ...(op.timeout ? [`timeout=${op.timeout}`] : []),
    "request_options=request_options",
  ].join(", ");

  const body = page
    ? `return self._client.send_list(${call})`
    : `response = ${mode.wait}self._client.send(${call})\n        ` +
      (text
        ? "return response.text"
        : result
          ? `return parse(response, ${result})`
          : "no_content(response)");

  // An async list is no coroutine: it is awaited for a page or looped over.
  return `    ${page ? "def" : mode.def} ${op.name.split(".").at(-1)}(${args.join(", ")},) -> ${returns}:
${indent(`"""\n${escape(doc)}\n"""`, 8)}
        ${body}`;
}

// --- files ---------------------------------------------------------------

// `released`: what has the names of the last release (released.mjs).
export function python(source, { released = new Map() } = {}) {
  const model = methodNames(source, name => name);
  const types = new Map(model.types.map(t => [t.name, t]));
  const files = new Map();
  const sent = model.operations.flatMap(({ query, body }) =>
    [...query, ...(body?.fields ?? [])].flatMap(f => refs(f.type))
  );

  const params = withDependencies(sent, types);
  const models = withDependencies(received(model), types);
  // A former name as a param, as a model, or both: whichever was released.
  const former = (list, name) =>
    list
      .flatMap(t => (t.former ?? []).map(old => [name(old), name(t.name)]))
      .filter(([old]) => released.has(`fishaudio.types.agents.${old}`));
  const paramAliases = former(params, paramName);
  const modelAliases = former(models, name => name);
  const paramNames = [...params.map(t => paramName(t.name)), ...paramAliases.map(([old]) => old)];
  const names = [
    ...paramNames,
    ...models.map(t => t.name),
    ...modelAliases.map(([old]) => old),
    ...(model.webhooks.length ? [WEBHOOK.name] : []),
  ];
  unique(names);

  const paramText = [
    ...params.map(t => paramDict(t, types)),
    ...paramAliases.map(alias),
  ].join("\n\n");
  files.set(
    "src/fishaudio/types/agents/params.py",
    `${HEADER}"""What the methods of \`\`client.agents\`\` take: plain dicts."""\n\n` +
      from("collections.abc", uses(paramText, ABC)) +
      from("typing", uses(paramText, TYPING)) +
      `\nfrom typing_extensions import Required, TypedDict\n\n\n${paramText}`
  );
  const modelText = [
    ...models.map(t => responseModel(t, types)),
    ...modelAliases.map(alias),
    ...(model.webhooks.length
      ? [
          `${WEBHOOK.name} = ${typeText(WEBHOOK.type(model), "response", types)}\n` +
            `${docstring(WEBHOOK.description, 0)}\n`,
        ]
      : []),
  ].join("\n\n");
  files.set(
    "src/fishaudio/types/agents/responses.py",
    `${HEADER}"""What the methods of \`\`client.agents\`\` return."""\n\n` +
      from("typing", uses(modelText, TYPING)) +
      `\n${from("pydantic", uses(modelText, ["Field"]))}\n` +
      from("fishaudio.core.models", uses(modelText, ["APIModel", "one_of"])) +
      `\n\n${modelText}`
  );
  const all = list => `__all__ = [${[...list].sort().map(str).join(", ")}]\n`;
  files.set(
    "src/fishaudio/types/agents/__init__.py",
    `${HEADER}"""Types of \`\`client.agents\`\`."""\n\n` +
      from(
        ".params",
        paramNames
      ) +
      from(".responses", names.slice(paramNames.length)) +
      `\n${all(names)}`
  );

  const clients = [];
  for (const space of namespaces(model.operations)) {
    const { path, children } = space;
    const text = [SYNC, ASYNC].map(m => client(space, m, types)).join("\n");
    const both = c => [className(c), `Async${className(c)}`];
    clients.push([moduleName(path), both(path)]);
    files.set(
      `src/fishaudio/resources/agents/${moduleName(path)}.py`,
      `${HEADER}"""\`\`client.${path}\`\`."""\n\n` +
        from("collections.abc", uses(text, ABC)) +
        from("typing", uses(text, TYPING)) +
        "\n" +
        from(
          "fishaudio.core",
          uses(text, [
            "OMIT",
            "APIModel",
            "AsyncClientWrapper",
            "AsyncPager",
            "ClientWrapper",
            "FileInput",
            "Page",
            "RequestOptions",
            "no_content",
            "parse",
          ])
        ) +
        from(
          "fishaudio.core.batches",
          uses(text, ["AsyncBatchWait", "BatchWait"])
        ) +
        from("fishaudio.types.agents", uses(text, names)) +
        "\n" +
        children.map(c => from(`.${moduleName(c)}`, both(c))).join("") +
        `\n${text}`
    );
  }
  unique(clients.flatMap(([, names]) => names));
  files.set(
    "src/fishaudio/resources/agents/__init__.py",
    `${HEADER}"""\`\`client.agents\`\`."""\n\n` +
      clients.map(([module, names]) => from(`.${module}`, names)).join("") +
      `\n${all(clients.flatMap(([, names]) => names))}`
  );
  return files;
}

// Only the descriptions sdk.yaml gives the methods of one operation name a
// sibling as {{name}}; every other description keeps its braces.
function siblingNames(op, spell) {
  const text = op.description || op.summary;
  return op.siblings ? text.replace(/\{\{(\w+)\}\}/g, (_, m) => spell(m)) : text;
}
