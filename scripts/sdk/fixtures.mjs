// One call per operation with made-up values: what a caller passes, the request
// that must leave the SDK, and what the API answers. Both SDKs get the same
// file, and one test there runs all of it, so a method that puts an argument in
// the wrong place fails in the language that does it.

export const PATH = "tests/fixtures/agents.json";

export function fixtures(model) {
  const types = new Map(model.types.map(t => [t.name, t]));
  const calls = model.operations.map(op => {
    const path = values(op.pathParams, types);
    const query = values(op.query, types);
    // For a body that is one of several objects, the first of them.
    const body =
      op.body && values(op.body.variants?.[0].fields ?? op.body.fields, types);
    return {
      name: op.name,
      path_params: Object.values(path),
      arguments: { ...query, ...body },
      request: {
        method: op.method,
        path: op.path.replace(/{(\w+)}/g, (_, id) =>
          encodeURIComponent(path[id])
        ),
        query: Object.fromEntries(
          Object.entries(query).map(([k, v]) => [k, String(v)])
        ),
        ...(op.body
          ? { [op.body.encoding === "json" ? "json" : "form"]: body }
          : {}),
      },
      response: answer(op.response, types),
    };
  });
  return `${JSON.stringify(calls, null, 2)}\n`;
}

const PAGING = { has_more: false, next_cursor: null, total: 1 };

function answer({ kind, status, type, items, item, paging, extra }, types) {
  if (kind === "none") return { status };
  if (kind === "text") return { status, body: "id,status\n1,pending\n" };
  if (kind === "object")
    return { status, body: values(types.get(type).fields, types) };
  return {
    status,
    items,
    body: {
      [items]: [value("item", item, types)],
      ...Object.fromEntries(paging.map(p => [p, PAGING[p]])),
      ...values(extra, types),
    },
  };
}

const values = (fields, types) =>
  Object.fromEntries(fields.map(f => [f.name, value(f.name, f.type, types)]));

function value(name, type, types) {
  switch (type.kind) {
    case "string":
      // Not safe in a path or a query as it is.
      return `${name} /?&é`;
    case "file":
      return `content of ${name}`;
    case "integer":
      return 7;
    case "number":
      return 0.5;
    case "boolean":
      return true;
    case "enum":
      return type.values[0];
    case "array":
      return [value(name, type.items, types)];
    case "map":
      return { key: value(name, type.values, types) };
    case "union":
      return value(name, type.of[0], types);
    case "ref": {
      // Below the top level the required fields are enough, and the tag that
      // says which object of a union it is.
      const fields = types.get(type.name).fields;
      return values(
        fields.filter(
          f =>
            f.required || (f.type.kind === "enum" && f.type.values.length === 1)
        ),
        types
      );
    }
  }
  return null;
}
