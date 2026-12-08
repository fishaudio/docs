import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import YAML from "yaml";
import { applyOverlay, buildModel } from "./contract.mjs";
import { slice } from "./emit.mjs";
import { python } from "./python.mjs";

const read = name =>
  readFileSync(new URL(`../../api-reference/${name}`, import.meta.url), "utf8");
const FILES = ["openapi.json", "overlay.yaml", "sdk.yaml"].map(read);

// The problems after one change to today's contract.
function problems(change) {
  const [spec, overlay, rows] = [
    JSON.parse(FILES[0]),
    ...FILES.slice(1).map(f => YAML.parse(f)),
  ];
  const names = overlay.actions[0].update;
  change({ spec, names, rows });
  const found = [];
  applyOverlay(spec, overlay, found);
  buildModel(spec, rows, found);
  return found;
}

const CASES = {
  "an operation without a name": [
    ({ spec }) =>
      (spec.paths["/v1/agent/new"] = structuredClone(
        spec.paths["/v1/agent/sessions"]
      )),
    /(GET|POST) \/v1\/agent\/new: no operationId/,
  ],
  "an operation without a row": [
    ({ rows }) => delete rows["agents.sessions.end"],
    /agents\.sessions\.end: no row/,
  ],
  "a row without an operation": [
    ({ rows }) => (rows["agents.sessions.gone"] = { retry: "never" }),
    /agents\.sessions\.gone: row points at no operation/,
  ],
  "an operation the spec dropped": [
    ({ spec }) => delete spec.paths["/v1/agent/phone-calls"],
    /POST \/v1\/agent\/phone-calls is named, but is not in the spec/,
  ],
  "one name for two operations": [
    ({ names }) =>
      (names["/v1/agent/sessions"].post.operationId = "agents.sessions.list"),
    /agents\.sessions\.list: names both/,
  ],
  "a write that would be sent twice": [
    ({ rows }) => (rows["agents.sessions.create"].retry = "read"),
    /agents\.sessions\.create: retry: read on a POST/,
  ],
  "a write resent without an idempotency key": [
    ({ rows }) => (rows["agents.sessions.create"].retry = "idempotency"),
    /agents\.sessions\.create: retry: idempotency goes with/,
  ],
  "a list without its items": [
    ({ rows }) => delete rows["agents.sessions.list"].items,
    /agents\.sessions\.list: a list needs `items`/,
  ],
  "a required header the SDKs would not send": [
    ({ spec }) =>
      (spec.paths["/v1/agent/sessions"].post.parameters = [
        {
          in: "header",
          name: "x-new",
          required: true,
          schema: { type: "string" },
        },
      ]),
    /agents\.sessions\.create: header parameter x-new/,
  ],
  "a type whose meaning differs between operations": [
    ({ spec }) => {
      const { responses } = spec.paths["/v1/agent/tools/{tool_id}"].get;
      delete responses["200"].content["application/json"].schema.properties
        .name;
    },
    /AgentTool names two different schemas/,
  ],
};

test("today's contract has no problem", () => {
  assert.deepEqual(
    problems(() => {}),
    []
  );
});

for (const [name, [change, expected]] of Object.entries(CASES)) {
  test(`the check fails on ${name}`, () => {
    assert.match(problems(change).join("\n"), expected);
  });
}

// A public type must not change its name because more operations are generated.
test("a slice names its types as the whole does", () => {
  const spec = JSON.parse(FILES[0]);
  applyOverlay(spec, YAML.parse(FILES[1]), []);
  const model = buildModel(spec, YAML.parse(FILES[2]), []);
  const exported = m =>
    python(m)
      .get("src/fishaudio/types/agents/__init__.py")
      .match(/(?<=")\w+(?=")/g);
  const all = new Set(exported(model));
  for (const { name } of model.operations) {
    for (const type of exported(slice(model, [name])) ?? [])
      assert(all.has(type), type);
  }
});
