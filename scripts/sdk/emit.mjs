// What the emitters share. An emitter takes the model and returns its files as
// a map of path to text.

export const pascal = name =>
  name.replace(/(^|[._])([a-z0-9])/g, (_, __, letter) => letter.toUpperCase());

// The model with some operations only. It keeps every type: which names are
// free depends on all of them, also on those this slice does not use.
export function slice(model, names) {
  const missing = names.filter(n => !model.operations.some(o => o.name === n));
  if (missing.length) throw new Error(`no operation ${missing.join(", ")}`);
  const operations = model.operations.filter(o => names.includes(o.name));
  return { ...model, operations, webhooks: [] };
}

// The namespaces as a tree: agents, agents.knowledge, agents.knowledge.sources.
export function namespaces(operations) {
  const all = new Map();
  const get = path => {
    if (!all.has(path)) {
      all.set(path, { path, children: [], operations: [] });
      const parent = path.split(".").slice(0, -1).join(".");
      if (parent) get(parent).children.push(path);
    }
    return all.get(path);
  };
  get("agents");
  for (const operation of operations) {
    get(operation.name.split(".").slice(0, -1).join(".")).operations.push(
      operation
    );
  }
  // agents.tests.tools and agents.tests_tools would be one file, and so would
  // agents and agents.agents.
  unique(
    [...all.keys()].map(p => p.replace(/^agents\./, "").replaceAll(".", "_"))
  );
  return [...all.values()];
}

export function unique(names, where = "") {
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  if (twice)
    throw new Error(`${where && `${where}: `}two things named ${twice}`);
}

// The description of a deprecated field ends with what to use instead, in a
// paragraph "Deprecated: ...". One that does not say gets the plain text.
export const described = ({ description, deprecated }, plain, said = /^Deprecated: /m) =>
  deprecated && !said.test(description)
    ? `${description}\n\n${plain}`.trim()
    : description;

// The names of the types a type refers to itself.
export function refs(type) {
  switch (type.kind) {
    case "ref":
      return [type.name];
    case "array":
      return refs(type.items);
    case "map":
      return refs(type.values);
    case "union":
      return type.of.flatMap(refs);
  }
  return [];
}

// Every type the roots need, each after those it uses.
export function withDependencies(roots, types) {
  const done = new Set();
  const open = new Set();
  const visit = name => {
    if (done.has(name)) return;
    if (open.has(name)) throw new Error(`${name} contains itself`);
    open.add(name);
    for (const f of types.get(name).fields) refs(f.type).forEach(visit);
    done.add(name);
  };
  [...new Set(roots)].sort().forEach(visit);
  return [...done].map(name => types.get(name));
}

// The payloads of all webhooks as one type, which `event` tells apart.
// WebhookEvent is taken: it is what the hand-written `unwrap` returns.
export const WEBHOOK = {
  name: "WebhookPayload",
  description:
    "The payload of a webhook. Compare `event` to find out which one it is.",
  type: ({ webhooks }) => ({
    kind: "union",
    of: webhooks.map(w => w.payload),
  }),
};

// The types named in what the operations return and the webhooks send.
export const received = ({ operations, webhooks }) => [
  ...operations.flatMap(({ response: { type, item, extra = [] } }) => [
    ...(type ? [type] : []),
    ...(item ? refs(item) : []),
    ...extra.flatMap(f => refs(f.type)),
  ]),
  ...webhooks.map(w => w.payload.name),
];

// Writes each {{sdk:name}} in the model's texts as spell(name) gives it.
export function methodNames(model, spell) {
  const walk = value =>
    typeof value === "string"
      ? value.replace(/\{\{sdk:([\w.]+)\}\}/g, (_, name) => spell(name))
      : Array.isArray(value)
        ? value.map(walk)
        : value && typeof value === "object"
          ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]))
          : value;
  return walk(model);
}
