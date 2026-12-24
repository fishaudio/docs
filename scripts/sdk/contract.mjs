// Reads the spec, the overlay and sdk.yaml, and builds the model the emitters
// use: every Agent operation and every type, with nothing language-specific.
// What is wrong with the contract is collected, not thrown, so one run of the
// check lists everything.

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { jsonpath } from "json-p3";
import YAML from "yaml";

const API = new URL("../../api-reference/", import.meta.url);
const PREFIX = "/v1/agent/";
const RETRY = ["never", "read", "idempotency"];
const MAX_LEVELS = 3;
// Headers the API declares that are no argument of a method: the browser sends
// `origin`, and the core sends the key of the idempotency class.
const KNOWN_HEADERS = ["origin", "idempotency-key"];

export function loadContract(dir = API) {
  const read = name => readFileSync(new URL(name, dir), "utf8");
  const problems = [];
  const raw = read("openapi.json");
  const spec = JSON.parse(raw);
  applyOverlay(spec, YAML.parse(read("overlay.yaml")), problems);
  const model = buildModel(spec, YAML.parse(read("sdk.yaml")), problems);
  return { spec, model, problems };
}

// Overlay 1.2, the `target` + `update` part. The standard lets an action that
// matches nothing pass; here that is a name for something the spec dropped.
export function applyOverlay(spec, overlay, problems) {
  for (const { target, update, description, ...rest } of overlay.actions) {
    if (Object.keys(rest).length) {
      problems.push(`overlay: unsupported action field ${Object.keys(rest)}`);
      continue;
    }
    const nodes = [...jsonpath.query(target, spec)];
    if (!nodes.length) problems.push(`overlay: nothing matches ${target}`);
    if (target === "$.paths") ownNames(spec.paths, update, problems);
    for (const { value } of nodes) merge(value, structuredClone(update), problems);
  }
}

// Once the API names its operations itself, the overlay must not name them too:
// it would hide a later change of the name in the API.
function ownNames(paths, update, problems) {
  let same = 0;
  for (const [path, methods] of Object.entries(update)) {
    for (const [method, { operationId: ours }] of Object.entries(methods)) {
      const theirs = paths[path]?.[method]?.operationId;
      if (!theirs || !ours) continue;
      if (theirs === ours) same += 1;
      else {
        problems.push(
          `${method.toUpperCase()} ${path}: operationId is ${theirs} in the spec and ` +
            `${ours} in overlay.yaml. The SDK name is public: correct it in the API`
        );
      }
    }
  }
  if (same) {
    problems.push(
      `overlay: the spec now has the same operationId for ${same} operations. ` +
        "Nothing is wrong with the spec: delete these operationId lines from overlay.yaml"
    );
  }
}

// A key that is new goes after the one the update names before it, so that an
// update can put a field back where it was: the SDKs send fields in this order.
// `name: {}` only marks that place, so the field has to be there.
function merge(into, from, problems) {
  let before;
  for (const [key, value] of Object.entries(from)) {
    const old = into[key];
    if (Array.isArray(old) && Array.isArray(value)) old.push(...value);
    else if (isObject(old) && isObject(value)) merge(old, value, problems);
    else if (old === undefined && isObject(value) && !Object.keys(value).length) {
      problems.push(`overlay: "${key}: {}" marks a place, and there is no ${key} in the spec`);
      continue;
    } else {
      const keys = Object.keys(into);
      const later = before in into && !(key in into) ? keys.slice(keys.indexOf(before) + 1) : [];
      into[key] = value;
      for (const k of later) {
        const moved = into[k];
        delete into[k];
        into[k] = moved;
      }
    }
    before = key;
  }
}

// What a schema may say. Anything else could change what an SDK must send, so it
// is an error until the generator knows it, and never skipped.
const NOTES =
  "title description default examples example deprecated discriminator x-sensitive x-former-names x-former-values".split(
    " "
  );
const LIMITS =
  "minLength maxLength pattern minimum maximum exclusiveMinimum exclusiveMaximum multipleOf minItems maxItems uniqueItems minProperties maxProperties propertyNames format contentMediaType".split(
    " "
  );
const SHAPE =
  "type properties required additionalProperties items enum const anyOf oneOf".split(
    " "
  );
const isObject = v => typeof v === "object" && v !== null && !Array.isArray(v);
const isList = name => /^list(_|$)/.test(name.split(".").at(-1));

export function buildModel(spec, { breaks = [], ...rows }, problems) {
  const types = new TypeTable(spec, problems);
  const operations = [];
  const seen = new Map();
  const from = new Map(); // method name -> the operation it calls

  for (const [path, methods] of Object.entries(spec.paths)) {
    if (!path.startsWith(PREFIX)) continue;
    for (const [method, op] of Object.entries(methods)) {
      const where = `${method.toUpperCase()} ${path}`;
      const name = op.operationId;
      if (!op.responses) {
        problems.push(`overlay: ${where} is named, but is not in the spec`);
      } else if (!name) {
        problems.push(
          `${where}: no operationId. Name it in overlay.yaml, under $.paths`
        );
      } else if (seen.has(name)) {
        problems.push(`${name}: names both ${seen.get(name)} and ${where}`);
      } else if (!rows[name]) {
        problems.push(`${name}: no row in sdk.yaml (${where})`);
      } else {
        const built = operation({
          name,
          method,
          path,
          op,
          row: rows[name],
          types,
          problems,
        });
        for (const one of split(built, rows[name].methods, problems)) {
          if (from.has(one.name) || (one.name !== name && rows[one.name])) {
            problems.push(`method ${one.name} is also an operation`);
          }
          operations.push(one);
          from.set(one.name, name);
        }
      }
      if (name) seen.set(name, where);
    }
  }

  for (const name of Object.keys(rows)) {
    if (!seen.has(name)) problems.push(`${name}: row points at no operation`);
    for (const other of seen.keys()) {
      if (other.startsWith(`${name}.`)) {
        problems.push(`${name}: is a method and the namespace of ${other}`);
      }
    }
  }
  // sdk.yaml groups the operations the way a reader expects them; the
  // methods of one operation keep the order of its row.
  const order = Object.keys(rows);
  const at = name => order.indexOf(from.get(name));
  operations.sort((a, b) => at(a.name) - at(b.name));

  const webhooks = Object.entries(spec.webhooks ?? {}).map(([event, item]) => ({
    event,
    payload: types.use(jsonSchema(item.post.requestBody), "response", event),
    response:
      item.post.responses &&
      types.use(jsonSchema(item.post.responses["200"]), "request", event),
  }));

  const all = types.all();
  const byName = new Map(all.map(t => [t.name, t]));
  for (const { name, response } of operations) {
    const fail = message => problems.push(`${name}: ${message}`);
    if (response.kind === "object") {
      response.sensitive = sensitivePaths(
        { kind: "ref", name: response.type },
        byName,
        fail
      );
    } else if (response.kind === "page" && response.item) {
      response.sensitive = sensitivePaths(response.item, byName, fail).map(
        p => [response.items, "*", ...p]
      );
      // A page is built anew from the response, so only its items keep a mark.
      const beside = response.extra.filter(
        f => f.sensitive || sensitivePaths(f.type, byName, fail).length
      );
      if (beside.length) {
        fail(`a credential beside the items (${beside.map(f => f.name)}) is not hidden`);
      }
    }
  }
  // A mark the SDKs do not act on would leave the credential shown, so every
  // mark has to end up in an operation's paths: not on a response itself, a
  // paging field, a webhook, a request, or an alias the field does not reach.
  problems.push(...unhonoured(spec));
  // A text names an SDK method as {{sdk:agents.knowledge.sources.refresh}};
  // each SDK writes it in its own spelling (methodNames).
  const names = new Set(operations.map(o => o.name));
  for (const [, name] of JSON.stringify([spec, rows]).matchAll(/\{\{sdk:([\w.]+)\}\}/g)) {
    if (!names.has(name)) problems.push(`{{sdk:${name}}} names no method`);
  }
  for (const entry of breaks) {
    const { sdk, name, change, reason, major, ...unknown } = entry;
    if (
      !["python", "typescript", "go"].includes(sdk) ||
      ![name, change, reason].every(text => typeof text === "string" && text.trim()) ||
      !Number.isInteger(major) ||
      Object.keys(unknown).length
    ) {
      problems.push(`sdk.yaml breaks: an entry has sdk, name, change, reason and major, not ${JSON.stringify(entry)}`);
    }
  }
  return { operations, webhooks, types: all, breaks };
}

function unhonoured(spec) {
  const found = [];
  const seen = new Set();
  const walk = (node, where) => {
    if (!node || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    const honoured = HONOURED.has(node) || HONOURED.has(TWINS.get(node));
    if ("x-sensitive" in node && typeof node["x-sensitive"] !== "boolean") {
      found.push(`${where}: x-sensitive is true or false, not ${JSON.stringify(node["x-sensitive"])}`);
    } else if (node["x-sensitive"] && !honoured) {
      found.push(`${where}: x-sensitive here is not hidden by the SDKs`);
    }
    for (const [key, value] of Object.entries(node)) walk(value, `${where}/${key}`);
  };
  for (const part of ["paths", "components", "webhooks"]) walk(spec[part], `#/${part}`);
  return found;
}

// Where the credentials are in a response: a path of field names, "*" for
// every item of a list or value of a map. A language whose objects cannot hide
// a field themselves uses it to find them.
const quiet = () => {};
const isMap = type =>
  type.kind === "map" || (type.kind === "union" && type.of.some(isMap));
// The backend's own pattern for a header that carries a credential
// (apps/agents/public/tools.py), and any field named for headers.
const CREDENTIAL_NAME =
  /auth|token|secret|passw|pwd|cookie|signature|credential|bearer|jwt|api[-_]?key|(?:^|[-_])key(?:$|[-_])|header/i;
// An object of names to strings, such as a map of headers.
function stringMap(schema, types) {
  const values = schema.additionalProperties;
  return (
    schema.type === "object" &&
    !Object.keys(schema.properties ?? {}).length &&
    typeof values === "object" &&
    types.resolve(values).type === "string"
  );
}
// Which field a mark is on, and which marks end up in an operation's paths.
const MARKS = new WeakMap();
const HONOURED = new WeakSet();
const TWINS = new WeakMap();
function sensitivePaths(type, byName, fail, seen = new Set()) {
  switch (type.kind) {
    case "ref": {
      if (seen.has(type.name)) {
        // A type within itself has no end of paths.
        if (fail !== quiet && sensitivePaths(type, byName, quiet).length) {
          fail(`a credential in ${type.name}, which holds itself, is not hidden`);
        }
        return [];
      }
      const inner = new Set([...seen, type.name]);
      return (byName.get(type.name)?.fields ?? []).flatMap(f => {
        if (!f.sensitive) {
          return sensitivePaths(f.type, byName, fail, inner).map(p => [f.name, ...p]);
        }
        if (fail !== quiet) for (const node of MARKS.get(f) ?? []) HONOURED.add(node);
        // A map of header values: each value is hidden, the names stay.
        return isMap(f.type) ? [[f.name, "*"]] : [[f.name]];
      });
    }
    case "array":
      return sensitivePaths(type.items, byName, fail, seen).map(p => ["*", ...p]);
    case "map":
      return sensitivePaths(type.values, byName, fail, seen).map(p => ["*", ...p]);
    case "union": {
      const paths = type.of.flatMap(t => sensitivePaths(t, byName, fail, seen));
      return [...new Map(paths.map(p => [p.join("."), p])).values()];
    }
    default:
      return [];
  }
}

const jsonSchema = node => node?.content?.["application/json"]?.schema;

function operation({ name, method, path, op, row, types, problems }) {
  const fail = message => problems.push(`${name}: ${message}`);
  const { retry, items, timeout, methods, query_added, ...unknown } = row;

  for (const key of Object.keys(unknown))
    fail(`unknown key ${key} in sdk.yaml`);
  if (!RETRY.includes(retry)) fail(`retry is one of ${RETRY.join(", ")}`);
  if (retry === "read" && method !== "get") {
    fail(`retry: read on a ${method.toUpperCase()}`);
  }
  if (isList(name) && (method !== "get" || retry !== "read")) {
    fail("a list is a GET with retry: read");
  }
  if (timeout !== undefined && !(timeout > 0)) fail("timeout is in seconds");
  if (timeout && isList(name)) fail("a list has no timeout of its own");

  const levels = name.split(".").slice(0, -1);
  if (levels[0] !== "agents" || levels.length > MAX_LEVELS) {
    fail(`must sit under agents, at most ${MAX_LEVELS} levels deep`);
  }
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(name)) {
    fail("names are snake_case");
  }

  const parameters = op.parameters ?? [];
  const headers = [];
  for (const p of parameters) {
    if (p.in === "path" || p.in === "query") continue;
    headers.push(p.name.toLowerCase());
    if (p.in !== "header" || !KNOWN_HEADERS.includes(p.name.toLowerCase())) {
      fail(`${p.in} parameter ${p.name} would be dropped by the SDKs`);
    }
  }
  if ((retry === "idempotency") !== headers.includes("idempotency-key")) {
    fail("retry: idempotency goes with an Idempotency-Key header, and only so");
  }

  const field = p => ({
    name: p.name,
    type: withoutNull(types.type(p.schema, "request", `${name} ${p.name}`)),
    required: Boolean(p.required),
    description: p.description || p.schema.description || "",
    deprecated: Boolean(p.deprecated),
  });
  const inPath = [...path.matchAll(/{([^}]+)}/g)].map(m => m[1]);
  const pathParams = inPath.map(id => {
    const p = parameters.find(p => p.in === "path" && p.name === id);
    if (!p) fail(`path parameter ${id} is not declared`);
    return p && field(p);
  });
  const query = parameters.filter(p => p.in === "query").map(field);
  const joined = parameters.find(
    p =>
      p.in === "query" &&
      (p.explode === false || (p.style ?? "form") !== "form")
  );
  for (const { name, type } of query) {
    const of = type.kind === "array" ? type.items : type;
    if (
      [of, ...(of.of ?? [])].some(t => ["map", "ref", "any"].includes(t.kind))
    )
      fail(`${name}: an object cannot be sent in a query`);
  }
  if (joined) fail(`the SDKs repeat ${joined.name} for each value of a list`);
  const body = requestBody(op.requestBody, name, types, fail);
  if (query_added && (!query.length || query.some(f => f.required) || body)) {
    fail("query_added is for a query with no required field, and no body");
  }

  const names = [...pathParams, ...query, ...(body?.fields ?? [])].map(
    f => f?.name
  );
  const odd = names.find(n => n && !/^[a-z_]\w*$/i.test(n));
  if (odd) fail(`${odd} cannot be the name of an argument`);
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) fail(`two arguments named ${twice}`);

  return {
    name,
    method: method.toUpperCase(),
    path,
    summary: op.summary ?? "",
    description: op.description ?? "",
    deprecated: Boolean(op.deprecated),
    pathParams,
    query,
    body,
    response: response({ name, op, items, types, fail }),
    retry,
    ...(timeout === undefined ? {} : { timeout }),
    ...(query_added ? { queryAdded: true } : {}),
  };
}

// One operation as several methods, each with a fixed set of the body's fields
// (sdk.yaml `methods`): a knowledge source is created from a file or from a
// web page address, never both. Each method states which of its fields are
// required; each has a required field no other method sends, so a call names
// one way; every field of the body is in at least one method.
function split(operation, methods, problems) {
  if (methods === undefined) return [operation];
  const { name, body } = operation;
  const fail = message => problems.push(`${name}: methods: ${message}`);
  if (!methods || typeof methods !== "object" || Object.keys(methods).length < 2) {
    fail("name two methods or more");
    return [operation];
  }
  if (!body || body.variants || body.type || body.encoding !== "multipart" || operation.query.length) {
    fail("only for a body of one unnamed object (a form), without a query");
    return [operation];
  }
  const namespace = name.slice(0, name.lastIndexOf("."));
  const byName = new Map(body.fields.map(f => [f.name, f]));
  const entries = Object.entries(methods);
  const used = new Set();
  for (const [method, row] of entries) {
    const { fields, required, description: given, ...unknown } = row ?? {};
    const description = typeof given === "string" ? given : "";
    if (!description.trim()) {
      fail(`${method}: a description of its own, naming the other methods`);
    }
    // {{name}} is another method of the operation, written in each SDK's own
    // spelling (createFromUrl, create_from_url, CreateFromURL).
    for (const [, other] of description.matchAll(/\{\{(\w+)\}\}/g)) {
      if (!entries.some(([m]) => m === `${namespace}.${other}` && m !== method)) {
        fail(`${method}: {{${other}}} is not another of its methods`);
      }
    }
    for (const key of Object.keys(unknown)) fail(`${method}: unknown key ${key}`);
    if (method.slice(0, method.lastIndexOf(".")) !== namespace) {
      fail(`${method} is not in ${namespace}`);
    }
    if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(method)) {
      fail(`${method}: names are snake_case`);
    }
    if (!Array.isArray(fields) || !Array.isArray(required)) {
      fail(`${method}: fields and required are both lists`);
      return [operation];
    }
    for (const f of fields) {
      if (!byName.has(f)) fail(`${method}: the body has no field ${f}`);
      used.add(f);
    }
    if (new Set(fields).size !== fields.length) fail(`${method}: a field twice`);
    for (const f of required) {
      if (!fields.includes(f)) fail(`${method}: ${f} is required, but not one of its fields`);
    }
    for (const f of body.fields.filter(f => f.required)) {
      if (!required.includes(f.name)) {
        fail(`${method}: ${f.name} is required by the API, so by every method`);
      }
    }
    const others = entries.filter(([m]) => m !== method).flatMap(([, r]) => r?.fields ?? []);
    if (!required.some(f => !others.includes(f))) {
      fail(`${method}: no required field of its own, so a call could mean either method`);
    }
  }
  for (const f of body.fields) {
    if (!used.has(f.name)) fail(`${f.name} is in no method`);
  }
  if (!entries.some(([m]) => m === name)) fail(`one method keeps the name ${name}`);
  return entries.map(([method, { fields, required, description }]) => ({
    ...operation,
    name: method,
    description: typeof description === "string" ? description.trim() : "",
    // Only these descriptions name a sibling as {{name}}; any other
    // description keeps its braces as written.
    siblings: true,
    body: {
      ...body,
      // In the body's order; required as the method states it.
      fields: body.fields
        .filter(f => fields.includes(f.name))
        .map(f => ({ ...f, required: required.includes(f.name) })),
      // A method added beside the operation's own keeps its promise in the
      // SDK: its required fields are not blank, and the fields only the
      // other methods send (refuse) cannot reach the request.
      ...(method === name
        ? {}
        : {
            only: {
              require: required,
              refuse: body.fields.map(f => f.name).filter(f => !fields.includes(f)),
            },
          }),
    },
  }));
}

// The fields of the body, flat. A body that is one of several objects (buy or
// import a phone number) also keeps its variants: a field is required only
// when every variant requires it.
function requestBody(node, name, types, fail) {
  if (!node) return null;
  const [[mediaType, { schema }], ...others] = Object.entries(node.content);
  const encoding = {
    "application/json": "json",
    "multipart/form-data": "multipart",
  }[mediaType];
  if (!encoding || others.length)
    fail("the body has no single known media type");

  if (!schema.$ref) types.known(schema, name);
  const options = schema.anyOf ?? schema.oneOf ?? [schema];
  const variants = options.map(s => ({
    ...(s.$ref ? { type: types.use(s, "request", name).name } : {}),
    fields: types.fields(types.resolve(s), "request", name),
  }));
  const fields = new Map();
  for (const variant of variants) {
    for (const f of variant.fields) {
      const old = fields.get(f.name);
      if (!old) fields.set(f.name, { ...f });
      else {
        old.required &&= f.required;
        old.type = union([old.type, f.type]);
      }
    }
  }
  for (const f of fields.values()) {
    if (encoding === "multipart") f.type = withoutNull(f.type);
    f.required &&= variants.every(v => v.fields.some(g => g.name === f.name));
  }
  return {
    encoding,
    required: Boolean(node.required),
    // A JSON body is a component of the spec; a form has no name there.
    ...(encoding === "json" && schema.$ref ? { type: variants[0].type } : {}),
    fields: [...fields.values()],
    ...(variants.length > 1 ? { variants } : {}),
  };
}

function response({ name, op, items, types, fail }) {
  const ok = Object.keys(op.responses).filter(code => code.startsWith("2"));
  if (ok.length !== 1) fail(`expected one 2xx response, found ${ok.length}`);
  const schema = jsonSchema(op.responses[ok[0]]);
  const list = isList(name);

  if (!schema) {
    const content = op.responses[ok[0]]?.content;
    const media = Object.entries(content ?? {});
    const text =
      media.length > 0 &&
      media.every(
        ([name, value]) =>
          name.startsWith("text/") && value.schema?.type === "string"
      );
    if (content && !text) fail("the response is not JSON");
    if (list || items) fail("a list without a JSON response");
    return { kind: text ? "text" : "none", status: Number(ok[0]) };
  }
  const object = types.resolve(schema);
  if (list !== Boolean(items)) {
    fail(list ? "a list needs `items` in sdk.yaml" : "`items` on a non-list");
  }
  if (!list && object.properties?.next_cursor) {
    fail("the response is paged, but the name is not a list");
  }
  if (list && items) {
    const array = object.properties?.[items];
    if (array?.type !== "array") {
      fail(`items: ${items} is no array in the response`);
      return { kind: "page", items };
    }
    const paging = ["has_more", "next_cursor", "total"];
    const fields = types.fields(object, "response", name);
    return {
      kind: "page",
      status: Number(ok[0]),
      items,
      item: types.type(array.items, "response", `${name} items`),
      paging: paging.filter(p => p in object.properties),
      extra: fields.filter(f => f.name !== items && !paging.includes(f.name)),
    };
  }
  if (schema.$ref && schema.title) {
    fail("the response is a component now: name that in overlay.yaml");
  }
  if (!schema.$ref && !schema.title) {
    fail("the response has no type name (title) in overlay.yaml");
    return { kind: "object" };
  }
  return {
    kind: "object",
    status: Number(ok[0]),
    type: types.use(schema, "response", name).name,
  };
}

const union = list => {
  const flat = list.flatMap(t => (t.kind === "union" ? t.of : [t]));
  const of = [...new Map(flat.map(t => [JSON.stringify(t), t])).values()];
  return of.length === 1 ? of[0] : { kind: "union", of };
};

// One anyOf that lists values apart (an enum beside a const) has one list of
// values. Not for request variants, whose values tell the variants apart.
const oneEnum = type => {
  const enums = type.of?.filter(t => t.kind === "enum") ?? [];
  if (enums.length < 2) return type;
  const values = [...new Set(enums.flatMap(t => t.values))];
  const rest = type.of.filter(t => t.kind !== "enum");
  return union([{ kind: "enum", values }, ...rest]);
};

// A query and a form have no null: leaving the field out is the only way.
const withoutNull = type =>
  type.kind === "union" ? union(type.of.filter(t => t.kind !== "null")) : type;

class TypeTable {
  constructor(spec, problems) {
    this.spec = spec;
    this.problems = problems;
    this.types = new Map(); // SDK name -> type
    this.shapes = new Map(); // SDK name -> its schema, as text
    this.firsts = new Map(); // SDK name -> the first schema read for it
    this.schemas = spec.components.schemas;
    for (const [name, schema] of Object.entries(this.schemas)) {
      if (Object.keys(schema).join() === "title") {
        problems.push(`overlay: component ${name} is not in the spec`);
      }
    }
  }

  resolve(schema) {
    let node = schema;
    while (node?.$ref || node?.allOf) {
      const { $ref, allOf, ...beside } = node;
      const adds = Object.keys(beside).filter(k => !NOTES.includes(k));
      if (adds.length || allOf?.length > 1 || ($ref && allOf)) {
        this.problems.push(
          `${$ref ?? "allOf"}: what is added to it would be lost (${adds})`
        );
        return {};
      }
      node = node.$ref ? this.pointer(node.$ref) : node.allOf[0];
    }
    return node;
  }

  pointer(ref) {
    let node = this.spec;
    for (const part of ref.slice(2).split("/")) {
      node = node?.[part.replaceAll("~1", "/").replaceAll("~0", "~")];
    }
    if (!node) this.problems.push(`${ref} points at nothing`);
    return node ?? {};
  }

  nameOf(ref) {
    return this.pointer(ref).title ?? ref.split("/").at(-1);
  }

  // Registers a named object and returns a reference to it.
  use(schema, direction, where) {
    const object = this.resolve(schema);
    const name = schema.$ref ? this.nameOf(schema.$ref) : object.title;
    if (!/^[A-Za-z]\w*$/.test(name)) {
      this.problems.push(`${where}: ${name} cannot be the name of a type`);
    }
    const shape = canonical(object);
    if (!this.shapes.has(name)) {
      this.shapes.set(name, shape);
      this.firsts.set(name, object);
    } else if (this.shapes.get(name) !== shape) {
      this.problems.push(`${where}: ${name} names two different schemas`);
    } else {
      // Another copy of the same schema, such as the same object written out
      // in several responses: its marks count as the first copy's.
      const first = this.firsts.get(name);
      for (const [key, field] of Object.entries(object.properties ?? {})) {
        const twin = first.properties?.[key];
        if (twin && field !== twin && field["x-sensitive"]) TWINS.set(field, twin);
      }
    }
    let type = this.types.get(name);
    if (!type) {
      type = {
        name,
        description: object.description ?? "",
        in: [],
        fields: [],
        ...(object["x-former-names"] && { former: object["x-former-names"] }),
      };
      this.types.set(name, type);
    }
    // A type can be sent, received or both, and then so can what it holds.
    if (!type.in.includes(direction)) {
      type.in.push(direction);
      type.fields = this.fields(object, direction, name);
    }
    return { kind: "ref", name };
  }

  fields(object, direction, where) {
    this.known(object, where);
    if (!object.properties) {
      this.problems.push(`${where}: expected an object with properties`);
    }
    if (direction === "request" && object.additionalProperties) {
      this.problems.push(`${where}: fields without a name cannot be sent`);
    }
    const odd = Object.keys(object.properties ?? {}).find(
      name => !/^[A-Za-z_]\w*$/.test(name)
    );
    if (odd) this.problems.push(`${where}: ${odd} cannot be a field`);
    return Object.entries(object.properties ?? {}).map(([name, schema]) => {
      const field = {
        name,
        type: this.type(schema, direction, `${where}.${name}`, true),
        required: object.required?.includes(name) ?? false,
        description: schema.description ?? "",
        deprecated: Boolean(schema.deprecated),
        sensitive: this.sensitive(schema, direction, `${where}.${name}`),
      };
      if (field.sensitive) MARKS.set(field, this.marks(schema));
      else this.decided(schema, direction, `${where}.${name}`, name);
      return field;
    });
  }

  // A credential in a response: kept for the caller, hidden when printed.
  // A field can also be a $ref to a marked field of another schema.
  // The mark counts wherever it is on the way: beside a $ref, on an allOf
  // wrapper, or on the schema at the end.
  sensitive(schema, direction, where) {
    const own = schema.$ref || schema.allOf ? this.resolve(schema) : schema;
    if (!this.marks(schema).length) return false;
    const options =
      own.anyOf ??
      own.oneOf ??
      (Array.isArray(own.type) ? own.type.map(type => ({ type })) : [own]);
    const strings = options.every(s => {
      const one = this.resolve(s);
      return ["string", "null"].includes(one.type) || stringMap(one, this);
    });
    // A mark on a type that only requests use is caught at the end: it ends
    // up in no operation's response.
    if (!strings) {
      this.problems.push(
        `${where}: x-sensitive is for a string or a map of strings in a response`
      );
    }
    return true;
  }

  // A response field whose name says credential or headers has to say which
  // it is, so a new one cannot reach the SDKs unmasked by being left out.
  decided(schema, direction, where, name) {
    if (direction !== "response" || !CREDENTIAL_NAME.test(name)) return;
    const own = schema.$ref || schema.allOf ? this.resolve(schema) : schema;
    const options =
      own.anyOf ??
      own.oneOf ??
      (Array.isArray(own.type) ? own.type.map(type => ({ type })) : [own]);
    // Text, a list of text, or a map: what can carry a credential.
    const text = options.some(s => {
      const one = this.resolve(s);
      return (
        one.type === "string" ||
        (one.type === "array" && one.items && this.resolve(one.items).type === "string") ||
        (one.type === "object" && one.additionalProperties && !one.properties)
      );
    });
    let said = false;
    for (let node = schema; node; ) {
      said ||= "x-sensitive" in node;
      node = node.$ref ? this.pointer(node.$ref) : node.allOf?.[0];
    }
    if (text && !said) {
      this.problems.push(
        `${where}: the name looks like a credential or headers. In overlay.yaml ` +
          "mark it x-sensitive: true, or x-sensitive: false when it is not secret"
      );
    }
  }

  // The schemas on the way from a field to its type that carry the mark.
  marks(schema) {
    const found = [];
    for (let node = schema; node; ) {
      if (node["x-sensitive"]) found.push(node);
      node = node.$ref ? this.pointer(node.$ref) : node.allOf?.[0];
    }
    return found;
  }

  known(schema, where) {
    const unknown = Object.keys(schema).filter(
      k => ![...NOTES, ...LIMITS, ...SHAPE].includes(k)
    );
    if (unknown.length) {
      this.problems.push(`${where}: the generator does not know ${unknown}`);
    }
    const beside = Object.keys(schema).filter(k => SHAPE.includes(k));
    if ((schema.anyOf || schema.oneOf) && beside.length > 1) {
      this.problems.push(`${where}: only one of ${beside} would be used`);
    }
  }

  // `field`: the schema is a field's own, where x-sensitive is read.
  type(schema, direction, where, field = false) {
    if (schema["x-sensitive"] && !field) {
      this.problems.push(
        `${where}: x-sensitive is read only on a field of an object`
      );
    }
    if (schema.$ref) {
      const target = this.resolve(schema);
      // A $ref into another schema's property is that property's type.
      if (schema.$ref.split("/").length === 4 && target.properties) {
        return this.use(schema, direction, where);
      }
      return this.type(target, direction, where, field);
    }
    if (schema.allOf) {
      this.resolve(schema);
      return this.type(schema.allOf[0], direction, where, field);
    }
    this.known(schema, where);
    const options = schema.anyOf ?? schema.oneOf;
    if (options) {
      const type = union(options.map(s => this.type(s, direction, where)));
      return schema.anyOf ? oneEnum(type) : type;
    }
    if (Array.isArray(schema.type)) {
      return union(
        schema.type.map(type =>
          this.type({ ...schema, type }, direction, where, field)
        )
      );
    }
    const listed = schema.const === undefined ? schema.enum : [schema.const];
    if (listed) {
      const former = schema["x-former-values"];
      const values = [...listed.filter(v => v !== null), ...(former ?? [])];
      return union([
        ...(values.length ? [{ kind: "enum", values, ...(former && { former }) }] : []),
        ...(values.length < listed.length ? [{ kind: "null" }] : []),
      ]);
    }
    switch (schema.type) {
      case "string":
        return { kind: schema.format === "binary" ? "file" : "string" };
      case "integer":
      case "number":
      case "boolean":
      case "null":
        return { kind: schema.type };
      case "array": {
        const items = this.type(schema.items ?? {}, direction, where);
        if ([items, ...(items.of ?? [])].some(t => t.kind === "file")) {
          this.problems.push(`${where}: the SDKs send one file per field`);
        }
        return { kind: "array", items };
      }
      case "object":
        if (schema.properties) {
          this.problems.push(`${where}: an inline object needs a name`);
        }
        return {
          kind: "map",
          values: isObject(schema.additionalProperties)
            ? this.type(schema.additionalProperties, direction, where)
            : { kind: "any" },
        };
      case undefined:
        return { kind: "any" };
    }
    this.problems.push(`${where}: unknown schema type ${schema.type}`);
    return { kind: "any" };
  }

  all() {
    return [...this.types.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
  }
}

// The shape of a schema: what it says about the data, not how it describes it.
function canonical(schema) {
  return JSON.stringify(schema, (key, value) => {
    if (["required", "enum"].includes(key) && Array.isArray(value))
      return value.toSorted();
    if (!isObject(value)) return value;
    const { title, description, ...shape } = value;
    const keys = key === "properties" ? Object.keys(value) : Object.keys(shape);
    return Object.fromEntries(keys.sort().map(k => [k, value[k]]));
  });
}

export const sha256 = text => createHash("sha256").update(text).digest("hex");

