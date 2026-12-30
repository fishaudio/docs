import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { applyOverlay, buildModel, loadContract, sha256 } from "./contract.mjs";
import { go as goFiles } from "./go.mjs";
import { python } from "./python.mjs";
import { typescript } from "./typescript.mjs";

const read = name =>
  readFileSync(new URL(`../../api-reference/${name}`, import.meta.url), "utf8");
const FILES = ["openapi.json", "overlay.yaml", "sdk.yaml"].map(read);

// The problems after one change to today's contract.
function problems(change) {
  const [spec, overlay, rows] = [
    JSON.parse(FILES[0]),
    ...FILES.slice(1).map(f => YAML.parse(f)),
  ];
  // The cases change names in the overlay, also once the spec has its own.
  let action = overlay.actions.find(a => a.target === "$.paths");
  if (!action) {
    action = { target: "$.paths", update: {} };
    overlay.actions.unshift(action);
  }
  const names = action.update;
  for (const [path, methods] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(methods)) {
      if (!path.startsWith("/v1/agent/") || !op.operationId) continue;
      names[path] = {
        ...names[path],
        [method]: { operationId: op.operationId },
      };
      delete op.operationId;
    }
  }
  change({ spec, names, rows });
  const found = [];
  applyOverlay(spec, overlay, found);
  buildModel(spec, rows, found);
  return found;
}

const CASES = {
  "a binary response": [
    ({ spec }) =>
      (spec.paths["/v1/agent/campaigns/{campaign_id}/export"].get.responses[
        "200"
      ].content = {
        "application/octet-stream": { schema: { type: "string", format: "binary" } },
      }),
    /agents\.campaigns\.export: the response is not JSON/,
  ],
  "a non-string CSV response": [
    ({ spec }) =>
      (spec.paths["/v1/agent/campaigns/{campaign_id}/export"].get.responses[
        "200"
      ].content["text/csv"].schema.type = "object"),
    /agents\.campaigns\.export: the response is not JSON/,
  ],
  "an operation without a name": [
    ({ spec }) =>
      (spec.paths["/v1/agent/new"] = structuredClone(
        spec.paths["/v1/agent/sessions"]
      )),
    /(GET|POST) \/v1\/agent\/new: no operationId/,
  ],
  "a credential marked in a request": [
    ({ spec }) =>
      (spec.components.schemas.PublicSipNumberImportPayload.properties.inbound_auth_password[
        "x-sensitive"
      ] = true),
    /inbound_auth_password: x-sensitive here is not hidden/,
  ],
  "a credential mark on a map of objects": [
    ({ spec }) =>
      (spec.paths["/v1/agent/background-sounds/{asset_id}/preview"].get.responses[
        "200"
      ].content["application/json"].schema.properties.mirrors = {
        type: "object",
        additionalProperties: { type: "object" },
        "x-sensitive": true,
      }),
    /mirrors: x-sensitive is for a string or a map of strings/,
  ],
  "a map of headers in a response with no decision": [
    ({ spec }) =>
      (spec.paths["/v1/agent/background-sounds/{asset_id}/preview"].get.responses[
        "200"
      ].content["application/json"].schema.properties.cdn_headers = {
        type: "object",
        additionalProperties: { type: "string" },
      }),
    /AgentBackgroundSoundPreview\.cdn_headers: the name looks like a credential or headers/,
  ],
  "a list of tokens in a response with no decision": [
    ({ spec }) =>
      (spec.paths["/v1/agent/background-sounds/{asset_id}/preview"].get.responses[
        "200"
      ].content["application/json"].schema.properties.backup_tokens = {
        type: "array",
        items: { type: "string" },
      }),
    /AgentBackgroundSoundPreview\.backup_tokens: the name looks like a credential/,
  ],
  "a mark that is not true or false": [
    ({ spec }) =>
      (spec.paths["/v1/agent/background-sounds/{asset_id}/preview"].get.responses[
        "200"
      ].content["application/json"].schema.properties.secret_value = {
        type: "string",
        "x-sensitive": null,
      }),
    /secret_value: x-sensitive is true or false, not null/,
  ],
  "a credential name in a response with no decision": [
    ({ spec }) =>
      (spec.paths["/v1/agent/background-sounds/{asset_id}/preview"].get.responses[
        "200"
      ].content["application/json"].schema.properties.download_token = {
        anyOf: [{ type: "string" }, { type: "null" }],
      }),
    /AgentBackgroundSoundPreview\.download_token: the name looks like a credential/,
  ],
  "a credential marked inside a field": [
    ({ spec }) =>
      (spec.components.schemas.AgentSessionRecordingTrackEntity.properties.url.anyOf[0][
        "x-sensitive"
      ] = true),
    /x-sensitive is read only on a field of an object/,
  ],
  "a credential beside the items of a list": [
    ({ spec }) =>
      (spec.paths["/v1/agent/sessions"].get.responses["200"].content[
        "application/json"
      ].schema.properties.download_link = { type: "string", "x-sensitive": true }),
    /agents\.sessions\.list: a credential beside the items \(download_link\)/,
  ],
  "a credential mark on a whole response": [
    ({ spec }) =>
      (spec.paths["/v1/agent/background-sounds/{asset_id}/preview"].get.responses[
        "200"
      ].content["application/json"].schema["x-sensitive"] = true),
    /preview\/get\/responses\/200\/content\/application\/json\/schema: x-sensitive here is not hidden/,
  ],
  "a credential mark on a paging field": [
    ({ spec }) =>
      (spec.paths["/v1/agent/sessions"].get.responses["200"].content[
        "application/json"
      ].schema.properties.next_cursor["x-sensitive"] = true),
    /next_cursor: x-sensitive here is not hidden/,
  ],
  "a credential mark on an alias inside a list": [
    ({ spec }) => {
      spec.components.schemas.PlainLink = { type: "string" };
      spec.components.schemas.SecretLink = {
        $ref: "#/components/schemas/PlainLink",
        "x-sensitive": true,
      };
      spec.paths["/v1/agent/background-sounds/{asset_id}/preview"].get.responses[
        "200"
      ].content["application/json"].schema.properties.mirrors = {
        type: "array",
        items: { $ref: "#/components/schemas/SecretLink" },
      };
    },
    /SecretLink: x-sensitive here is not hidden/,
  ],
  "a credential in a type that holds itself": [
    ({ spec }) =>
      (spec.components.schemas.AgentSessionRecordingTrackEntity.properties.next = {
        $ref: "#/components/schemas/AgentSessionRecordingTrackEntity",
      }),
    /a credential in AgentSessionRecordingTrack, which holds itself/,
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
  "a name the spec has now as well": [
    ({ spec }) =>
      (spec.paths["/v1/agent/sessions"].post.operationId =
        "agents.sessions.create"),
    /same operationId for 1 operations.*delete these/,
  ],
  "another name in the spec": [
    ({ spec }) =>
      (spec.paths["/v1/agent/sessions"].post.operationId =
        "create_session_v1_agent_sessions_post"),
    /POST \/v1\/agent\/sessions: operationId is create_session\w+ in the spec and agents\.sessions\.create/,
  ],
  "a write that would be sent twice": [
    ({ rows }) => (rows["agents.sessions.create"].retry = "read"),
    /agents\.sessions\.create: retry: read on a POST/,
  ],
  "a write resent without an idempotency key": [
    ({ rows }) => (rows["agents.sessions.create"].retry = "idempotency"),
    /agents\.sessions\.create: retry: idempotency goes with/,
  ],
  "methods that share every required field": [
    ({ rows }) => {
      rows["agents.knowledge.sources.create"].methods["agents.knowledge.sources.create_from_url"].fields.push("source");
      rows["agents.knowledge.sources.create"].methods["agents.knowledge.sources.create_from_url"].required = ["source"];
    },
    /create_from_url: no required field of its own, so a call could mean either method/,
  ],
  "a field in no method": [
    ({ rows }) => {
      rows["agents.knowledge.sources.create"].methods["agents.knowledge.sources.create_from_url"].fields = ["url", "name", "description", "folder_id", "agent_id"];
    },
    /methods: refresh_frequency is in no method/,
  ],
  "a method without its required list": [
    ({ rows }) => {
      delete rows["agents.knowledge.sources.create"].methods["agents.knowledge.sources.create"].required;
    },
    /create: fields and required are both lists/,
  ],
  "a required field a method does not send": [
    ({ rows }) => {
      rows["agents.knowledge.sources.create"].methods["agents.knowledge.sources.create"].required.push("url");
    },
    /create: url is required, but not one of its fields/,
  ],
  "a field the body does not have": [
    ({ rows }) => {
      rows["agents.knowledge.sources.create"].methods["agents.knowledge.sources.create"].fields.push("path");
    },
    /create: the body has no field path/,
  ],
  "a field the API requires, optional in a method": [
    ({ spec }) => {
      spec.paths["/v1/agent/knowledge-sources"].post.requestBody.content[
        "multipart/form-data"
      ].schema.required = ["name"];
    },
    /create: name is required by the API, so by every method/,
  ],
  "a method outside the operation's namespace": [
    ({ rows }) => {
      const m = rows["agents.knowledge.sources.create"].methods;
      m["agents.knowledge.create_from_url"] = m["agents.knowledge.sources.create_from_url"];
      delete m["agents.knowledge.sources.create_from_url"];
    },
    /agents.knowledge.create_from_url is not in agents.knowledge.sources/,
  ],
  "a method named as another operation": [
    ({ rows }) => {
      const m = rows["agents.knowledge.sources.create"].methods;
      m["agents.knowledge.sources.get"] = m["agents.knowledge.sources.create_from_url"];
      delete m["agents.knowledge.sources.create_from_url"];
    },
    /method agents.knowledge.sources.get is also an operation/,
  ],
  "methods without the operation's own name": [
    ({ rows }) => {
      const m = rows["agents.knowledge.sources.create"].methods;
      m["agents.knowledge.sources.upload"] = m["agents.knowledge.sources.create"];
      delete m["agents.knowledge.sources.create"];
    },
    /one method keeps the name agents.knowledge.sources.create/,
  ],
  "one method only": [
    ({ rows }) => {
      delete rows["agents.knowledge.sources.create"].methods["agents.knowledge.sources.create_from_url"];
    },
    /methods: name two methods or more/,
  ],
  "methods on an operation without a body": [
    ({ rows }) => {
      rows["agents.knowledge.sources.list"].methods = rows["agents.knowledge.sources.create"].methods;
    },
    /agents.knowledge.sources.list: methods: only for a body of one unnamed object \(a form\), without a query/,
  ],
  "methods on a form with a query": [
    ({ spec }) => {
      spec.paths["/v1/agent/knowledge-sources"].post.parameters = [
        { name: "dry_run", in: "query", required: false, schema: { type: "boolean" } },
      ];
    },
    /agents.knowledge.sources.create: methods: only for a body of one unnamed object \(a form\), without a query/,
  ],
  "a method name that is not snake_case": [
    ({ rows }) => {
      const { methods } = rows["agents.knowledge.sources.create"];
      methods["agents.knowledge.sources.createFromUrl"] = methods["agents.knowledge.sources.create_from_url"];
      delete methods["agents.knowledge.sources.create_from_url"];
      methods["agents.knowledge.sources.create"].description = "Upload a file; or use {{createFromUrl}}.";
    },
    /agents.knowledge.sources.createFromUrl: names are snake_case/,
  ],
  "a field twice in a method": [
    ({ rows }) => {
      rows["agents.knowledge.sources.create"].methods["agents.knowledge.sources.create_from_url"].fields.push("url");
    },
    /create_from_url: a field twice/,
  ],
  "an unknown key in a method": [
    ({ rows }) => {
      rows["agents.knowledge.sources.create"].methods["agents.knowledge.sources.create_from_url"].retry = "never";
    },
    /create_from_url: unknown key retry/,
  ],
  "a method name in a text that is no method": [
    ({ rows }) => {
      const { methods } = rows["agents.knowledge.sources.create"];
      methods["agents.knowledge.sources.create"].description += " See {{sdk:agents.knowledge.sources.reload}}.";
    },
    /\{\{sdk:agents.knowledge.sources.reload\}\} names no method/,
  ],
  "methods on a named JSON body": [
    ({ rows }) => {
      rows["agents.data_retention.update"].methods = {
        "agents.data_retention.update": { fields: ["hours"], required: ["hours"], description: "Set it." },
        "agents.data_retention.reset": { fields: [], required: [], description: "Reset it." },
      };
    },
    /agents.data_retention.update: methods: only for a body of one unnamed object \(a form\), without a query/,
  ],
  "a description naming a method that is not a sibling": [
    ({ rows }) => {
      rows["agents.knowledge.sources.create"].methods["agents.knowledge.sources.create"].description = "Or use {{upload}}.";
    },
    /create: \{\{upload\}\} is not another of its methods/,
  ],
  "methods on an unnamed JSON body": [
    ({ spec }) => {
      const post = spec.paths["/v1/agent/knowledge-sources"].post;
      const { schema } = post.requestBody.content["multipart/form-data"];
      post.requestBody.content = { "application/json": { schema } };
    },
    /agents.knowledge.sources.create: methods: only for a body of one unnamed object \(a form\), without a query/,
  ],
  "a description that is not text": [
    ({ rows }) => {
      rows["agents.knowledge.sources.create"].methods["agents.knowledge.sources.create_from_url"].description = 123;
    },
    /create_from_url: a description of its own, naming the other methods/,
  ],
  "a method without a description of its own": [
    ({ rows }) => {
      delete rows["agents.knowledge.sources.create"].methods["agents.knowledge.sources.create_from_url"].description;
    },
    /create_from_url: a description of its own, naming the other methods/,
  ],
  "a list that is no GET": [
    ({ spec, names }) => {
      const path = spec.paths["/v1/agent/templates"];
      path.post = path.get;
      delete path.get;
      names["/v1/agent/templates"] = {
        post: { operationId: "agents.templates.list" },
      };
    },
    /agents\.templates\.list: a list is a GET/,
  ],
  "fields that only an allOf adds": [
    ({ spec }) => {
      const { schemas } = spec.components;
      const { properties, ...rest } = schemas.PhoneCallCreatePayload;
      schemas.Base = { ...rest, properties };
      schemas.PhoneCallCreatePayload = {
        allOf: [{ $ref: "#/components/schemas/Base" }],
        properties: { note: { type: "string" } },
      };
    },
    /allOf: what is added to it would be lost \(properties\)/,
  ],
  "a part of a schema the generator does not know": [
    ({ spec }) =>
      (spec.components.schemas.PhoneCallCreatePayload.properties.pair = {
        type: "array",
        prefixItems: [{ type: "integer" }, { type: "string" }],
      }),
    /pair: the generator does not know prefixItems/,
  ],
  "a field that only the whole of several bodies requires": [
    ({ spec }) => {
      const { post } = spec.paths["/v1/agent/phone-numbers"];
      post.requestBody.content["application/json"].schema.required = ["label"];
    },
    /agents\.phone_numbers\.create: only one of (anyOf|oneOf),required/,
  ],
  "several files in one field": [
    ({ spec }) =>
      (spec.components.schemas.PhoneCallCreatePayload.properties.files = {
        type: "array",
        items: { type: "string", format: "binary" },
      }),
    /files: the SDKs send one file per field/,
  ],
  "a timeout on a list": [
    ({ rows }) => (rows["agents.sessions.list"].timeout = 60),
    /agents\.sessions\.list: a list has no timeout/,
  ],
  "a path parameter that cannot be an argument": [
    ({ spec, names }) => {
      const [old, path] = ["{tool_id}", "{tool-id}"].map(
        id => `/v1/agent/tools/${id}`
      );
      spec.paths[path] = spec.paths[old];
      names[path] = names[old];
      delete spec.paths[old];
      delete names[old];
      for (const { parameters } of Object.values(spec.paths[path])) {
        parameters.find(p => p.name === "tool_id").name = "tool-id";
      }
    },
    /agents\.tools\.get: tool-id cannot be the name of an argument/,
  ],
  "query_added on a method without a query": [
    ({ rows }) => (rows["agents.campaigns.get_report"].query_added = true),
    /agents\.campaigns\.get_report: query_added is for a query/,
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

for (const [name, [change, expected]] of Object.entries(CASES)) {
  test(`the check fails on ${name}`, () => {
    assert.match(problems(change).join("\n"), expected);
  });
}

test("each credential is found where the response holds it", () => {
  const spec = JSON.parse(FILES[0]);
  const found = [];
  applyOverlay(spec, YAML.parse(FILES[1]), found);
  const model = buildModel(spec, YAML.parse(FILES[2]), found);
  assert.deepEqual(found, []);
  const paths = Object.fromEntries(
    model.operations
      .filter(o => o.response.sensitive?.length)
      .map(o => [o.name, o.response.sensitive.map(p => p.join("."))])
  );
  const headers = [
    "conversation.transfer_destinations.*.headers.*",
    "llm.custom.headers.*",
    "llm.fallback.models.*.custom.headers.*",
  ];
  const template = [
    "conversation.transfer_destinations.*.headers.*",
    "conversation.transfer_destinations.*.auth_password",
    "webhooks.conversation_init.secret",
    "webhooks.post_call.*.secret",
    "llm.custom.api_key",
    "llm.custom.headers.*",
    "llm.fallback.models.*.custom.api_key",
    "llm.fallback.models.*.custom.headers.*",
  ];
  assert.deepEqual(paths, {
    "agents.publish": headers.map(p => `config.${p}`),
    "agents.config.get": headers,
    "agents.config.update": headers,
    "agents.versions.get": headers.map(p => `config.${p}`),
    "agents.tools.create": ["headers.*.value"],
    "agents.tools.get": ["headers.*.value"],
    "agents.tools.update": ["headers.*.value"],
    "agents.tools.test": ["response_headers.*"],
    "agents.tools.rotate_signing_secret": ["secret"],
    "agents.phone_numbers.list": ["phone_numbers.*.termination_headers.*"],
    "agents.phone_numbers.create": ["termination_headers.*"],
    "agents.phone_numbers.get": ["termination_headers.*"],
    "agents.phone_numbers.update": ["termination_headers.*"],
    "agents.phone_numbers.update_sip_config": ["termination_headers.*"],
    "agents.whatsapp_accounts.list": [
      "accounts.*.webhook_verify_token",
      "accounts.*.phone_numbers.*.termination_headers.*",
    ],
    "agents.whatsapp_accounts.create": [
      "webhook_verify_token",
      "phone_numbers.*.termination_headers.*",
    ],
    "agents.whatsapp_accounts.get": [
      "webhook_verify_token",
      "phone_numbers.*.termination_headers.*",
    ],
    "agents.sessions.create": ["token"],
    "agents.sessions.listen": ["token"],
    "agents.sessions.get_recording": ["tracks.*.url", "transfers.*.tracks.*.url"],
    "agents.background_sounds.get_preview": ["url"],
    "agents.templates.get": template.map(p => `content.*.config.${p}`),
  });
});

test("a credential can be any nullable string, a $ref to a marked field, or a marked $ref", () => {
  const spec = JSON.parse(FILES[0]);
  const preview =
    spec.paths["/v1/agent/background-sounds/{asset_id}/preview"].get.responses["200"]
      .content["application/json"].schema;
  preview.properties.url.type = ["string", "null"];
  preview.properties.mirror = {
    $ref: "#/components/schemas/AgentSessionRecordingTrackEntity/properties/url",
  };
  preview.properties.other = {
    oneOf: [{ type: "string" }, { type: "null" }],
    "x-sensitive": true,
  };
  spec.components.schemas.PlainLink = { type: "string" };
  preview.properties.beside = {
    $ref: "#/components/schemas/PlainLink",
    "x-sensitive": true,
  };
  preview.properties.wrapped = {
    allOf: [{ $ref: "#/components/schemas/PlainLink" }],
    "x-sensitive": true,
  };
  const found = [];
  applyOverlay(spec, YAML.parse(FILES[1]), found);
  const model = buildModel(spec, YAML.parse(FILES[2]), found);
  assert.deepEqual(found, []);
  const op = model.operations.find(o => o.name === "agents.background_sounds.get_preview");
  assert.deepEqual(op.response.sensitive, [
    ["url"],
    ["mirror"],
    ["other"],
    ["beside"],
    ["wrapped"],
  ]);
});

// A new operation is named in the overlay first, and in the API later.
test("some names can be in the spec and the others in the overlay", () => {
  const found = problems(({ spec, names }) => {
    for (const path of Object.keys(names).filter((_, i) => i % 2)) {
      for (const [method, { operationId }] of Object.entries(names[path])) {
        spec.paths[path][method].operationId = operationId;
      }
      delete names[path];
    }
  });
  assert.deepEqual(found, []);
});

function today() {
  const spec = JSON.parse(FILES[0]);
  applyOverlay(spec, YAML.parse(FILES[1]), []);
  return buildModel(spec, YAML.parse(FILES[2]), []);
}

test("campaign export accepts text/csv as text", () => {
  const op = today().operations.find(o => o.name === "agents.campaigns.export");
  assert.deepEqual(op.response, { kind: "text", status: 200 });
});

test("TypeScript requests campaign export as a string", () => {
  const source = typescript(today()).get("src/agents/Campaigns.ts");
  // The export takes a query, so its signature is on several lines.
  assert.match(source, /export\([^)]*\): ResponsePromise<string>/);
  assert.match(source, /\/export",[^)]*text: true/);
});

// The spec can list a value apart, as `anyOf: [{enum}, {const}]`: one enum,
// so that a released enum type keeps its name and its values.
test("an enum and a const beside it are one enum", () => {
  const engine = today()
    .types.find(t => t.name === "AgentSessionEngineRef")
    .fields.find(f => f.name === "engine");
  assert.deepEqual(engine.type, {
    kind: "enum",
    values: ["fish_tts", "live3", "realtime"],
  });
});

// Request variants keep their own values: they tell the variants apart.
test("the values of request variants are not merged", () => {
  const create = today().operations.find(
    o => o.name === "agents.phone_numbers.create"
  );
  const provider = create.body.fields.find(f => f.name === "provider");
  assert.deepEqual(provider.type, {
    kind: "union",
    of: [
      { kind: "enum", values: ["twilio"] },
      { kind: "enum", values: ["sip"] },
    ],
  });
});

// A released Python name must not move to another type because the API grew.
test("a new type cannot take the name of an existing one", () => {
  const model = today();
  const type = { name: "AgentSessionOverrides", in: ["request"], fields: [] };
  model.types.push(type);
  model.operations[0].query.push({
    name: "new",
    type: { kind: "ref", name: type.name },
  });
  assert.throws(
    () => python(model),
    /two things named AgentSessionOverridesParam/
  );
});

test("two names cannot become one method", () => {
  const model = today();
  const get = model.operations.find(o => o.name === "agents.get");
  for (const name of ["agents.get_v2", "agents.get_v_2"]) {
    model.operations.push({ ...get, name });
  }
  assert.throws(() => typescript(model), /agents: two things named getV2/);
});

test("the generator leaves a file alone that it did not write", () => {
  const checkout = mkdtempSync(join(tmpdir(), "sdk-"));
  const file = join(checkout, "src/agents/Calls.ts");
  const generate = only =>
    spawnSync(process.execPath, [
      fileURLToPath(new URL("generate.mjs", import.meta.url)),
      ...["typescript", checkout, "--only", only],
    ]).status;

  assert.equal(generate("agents.get,agents.calls.create"), 0);
  assert.equal(generate("agents.get"), 1, "agents.calls.create would be lost");
  assert(existsSync(file));

  const old = join(checkout, "src/agents/Old.ts");
  writeFileSync(old, "");
  appendFileSync(
    join(checkout, "generated.sha256"),
    `${sha256("")}  src/agents/Old.ts\n`
  );
  assert.equal(generate("agents.get,agents.calls.create"), 0);
  assert(!existsSync(old), "no longer generated, so deleted");

  writeFileSync(file, "by hand");
  assert.equal(generate("agents.get,agents.calls.create"), 1);
  assert.equal(readFileSync(file, "utf8"), "by hand");
});

test("data retention and refresh are named, sent and retried as the API says", () => {
  const spec = JSON.parse(FILES[0]);
  const found = [];
  applyOverlay(spec, YAML.parse(FILES[1]), found);
  const model = buildModel(spec, YAML.parse(FILES[2]), found);
  const ops = Object.fromEntries(model.operations.map(o => [o.name, o]));
  const pick = ({ method, path, retry, response }) => ({
    method,
    path,
    retry,
    type: response?.type,
  });
  assert.deepEqual(pick(ops["agents.data_retention.get"]), {
    method: "GET",
    path: "/v1/agent/agents/{agent_id}/data-retention",
    retry: "read",
    type: "AgentDataRetention",
  });
  assert.deepEqual(pick(ops["agents.data_retention.update"]), {
    method: "PUT",
    path: "/v1/agent/agents/{agent_id}/data-retention",
    retry: "never",
    type: "AgentDataRetentionUpdateResult",
  });
  assert.deepEqual(pick(ops["agents.knowledge.sources.refresh"]), {
    method: "POST",
    path: "/v1/agent/knowledge-sources/{source_id}/refresh",
    retry: "never",
    type: "KnowledgeSource",
  });
});

test("the data retention update takes a body of one required, nullable integer", () => {
  const spec = JSON.parse(FILES[0]);
  const found = [];
  applyOverlay(spec, YAML.parse(FILES[1]), found);
  const model = buildModel(spec, YAML.parse(FILES[2]), found);
  const { body } = model.operations.find(o => o.name === "agents.data_retention.update");
  assert.deepEqual(
    {
      encoding: body?.encoding,
      required: body?.required,
      type: body?.type,
      fields: body?.fields.map(({ name, type, required }) => ({ name, type, required })),
    },
    {
      encoding: "json",
      required: true,
      type: "AgentDataRetentionUpdatePayload",
      fields: [
        {
          name: "hours",
          type: { kind: "union", of: [{ kind: "integer" }, { kind: "null" }] },
          required: true,
        },
      ],
    }
  );
});

test("a knowledge source is created from a file as released, or from a web page", () => {
  const { model } = loadContract();
  const ops = Object.fromEntries(model.operations.map(o => [o.name, o]));
  const fields = name =>
    ops[name].body.fields.map(f => `${f.name}${f.required ? "" : "?"}`);
  assert.deepEqual(fields("agents.knowledge.sources.create"), [
    "source", "name?", "description?", "folder_id?", "agent_id?",
  ]);
  assert.deepEqual(fields("agents.knowledge.sources.create_from_url"), [
    "url", "refresh_frequency?", "name?", "description?", "folder_id?", "agent_id?",
  ]);
  for (const name of ["agents.knowledge.sources.create", "agents.knowledge.sources.create_from_url"]) {
    assert.equal(ops[name].method, "POST");
    assert.equal(ops[name].path, "/v1/agent/knowledge-sources");
    assert.equal(ops[name].body.encoding, "multipart");
    assert.equal(ops[name].retry, "never");
  }
  const names = model.operations.map(o => o.name);
  assert.equal(names.indexOf("agents.knowledge.sources.create_from_url"), names.indexOf("agents.knowledge.sources.create") + 1);
});

test("TypeScript: create as released, createFromUrl with its own type and rule", () => {
  const files = typescript(today());
  const types = files.get("src/agents/types.ts");
  const body = name =>
    types.match(new RegExp(`^export interface ${name} \\{\\n([\\s\\S]*?)^\\}`, "m"))[1];
  const fields = name => [...body(name).matchAll(/^ {4}(\w+\??): ([^;]+);$/gm)].map(m => `${m[1]}: ${m[2]}`);
  assert.deepEqual(fields("KnowledgeSourcesCreateParams"), [
    "source: File",
    "name?: string | undefined",
    "description?: string | undefined",
    "folder_id?: string | undefined",
    "agent_id?: string | undefined",
  ]);
  assert.deepEqual(fields("KnowledgeSourcesCreateFromUrlParams"), [
    "url: string",
    "refresh_frequency?: string | undefined",
    "name?: string | undefined",
    "description?: string | undefined",
    "folder_id?: string | undefined",
    "agent_id?: string | undefined",
    "source?: never | undefined",
  ]);
  const method = files.get("src/agents/KnowledgeSources.ts");
  assert.match(method, /^ {4}create\(\n {8}request: types\.KnowledgeSourcesCreateParams,\n {8}options\?: RequestOptions,\n {4}\): ResponsePromise<types\.KnowledgeSource> \{$/m);
  assert.match(method, /^ {4}createFromUrl\(\n {8}request: types\.KnowledgeSourcesCreateFromUrlParams,\n {8}options\?: RequestOptions,\n {4}\): ResponsePromise<types\.KnowledgeSource> \{$/m);
  const call = name => method.slice(method.indexOf(`    ${name}(`)).split("\n    }\n")[0];
  assert.doesNotMatch(call("create"), /only:/);
  assert.match(call("createFromUrl"), /only: \{ require: \["url"\], refuse: \["source"\] \},/);
  // Each names the other in TypeScript's spelling, and neither asks for
  // what its own signature refuses.
  const doc = name => method.slice(0, method.indexOf(`    ${name}(`)).split("/**").at(-1);
  assert.match(doc("create"), /use\s+(\* )?createFromUrl\./);
  assert.doesNotMatch(doc("create"), /`url`/);
  assert.match(doc("createFromUrl"), /use\s+(\* )?create\./);
  assert.doesNotMatch(doc("createFromUrl"), /`source`/);
});

test("Python: create as released, create_from_url sync and async with its rule", () => {
  const file = python(today()).get("src/fishaudio/resources/agents/knowledge_sources.py");
  for (const prefix of ["    def", "    async def"]) {
    const start = prefix === "    def" ? 0 : file.indexOf("class AsyncAgentsKnowledgeSourcesClient");
    assert.ok(start >= 0);
    const at = name => file.indexOf(`${prefix} ${name}(`, start);
    const call = name => file.slice(at(name), file.indexOf("return parse(", at(name)));
    // Before ruff lays it out: one line per signature.
    const params = name =>
      file.slice(at(name), file.indexOf(") -> KnowledgeSource", at(name))).split("(self, *, ")[1].replace(/,$/, "").split(", ");
    assert.deepEqual(params("create"), [
      "source: FileInput", "name: str = OMIT", "description: str = OMIT", "folder_id: str = OMIT", "agent_id: str = OMIT", "request_options: Optional[RequestOptions] = None",
    ]);
    assert.deepEqual(params("create_from_url"), [
      "url: str", "refresh_frequency: str = OMIT", "name: str = OMIT", "description: str = OMIT", "folder_id: str = OMIT", "agent_id: str = OMIT", "request_options: Optional[RequestOptions] = None",
    ]);
    assert.doesNotMatch(call("create"), /only=/);
    assert.match(call("create_from_url"), /only=\{"require": \["url"\], "refuse": \["source"\]\},/);
    assert.doesNotMatch(call("create_from_url"), /"source"\s*:/);
    assert.match(call("create"), /use\s+create_from_url\./);
    assert.match(call("create_from_url"), /use\s+create\./);
  }
});

test("TypeScript names each query-only operation's own query fields for the client to keep", () => {
  // The client sends only queryFields (tests/agents-fixtures.test.ts in the
  // SDK runs every such method with an undeclared property).
  const model = today();
  const files = [...typescript(model).values()];
  const ops = model.operations.filter(o => o.query.length && !o.body);
  assert.equal(ops.length, 22);
  for (const op of ops) {
    const file = files.find(f => f.includes(`path: "${op.path}"`) && f.includes(`method: "${op.method}"`));
    const at = file.indexOf(`method: "${op.method}",\n${" ".repeat(16)}path: "${op.path}",`);
    assert.ok(at >= 0, op.name);
    const call = file.slice(at, file.indexOf("\n            }", at));
    assert.match(call, /^ +query: request,$/m, op.name);
    assert.deepEqual(
      JSON.parse(call.match(/^ +queryFields: (\[.*\]),$/m)[1]),
      op.query.map(f => f.name),
      `${op.name}: all its query fields, and nothing else`
    );
  }
});

test("TypeScript splits a query-and-body request as main does", () => {
  // doNotCall.add, doNotCall.remove and tests.settings.update: the same
  // method text as the released SDK, so the same bytes and the same errors.
  const model = today();
  const files = [...typescript(model).values()];
  const ops = model.operations.filter(o => o.query.length && o.body);
  assert.deepEqual(ops.map(o => o.name).sort(), ["agents.do_not_call.add", "agents.do_not_call.remove", "agents.tests.settings.update"]);
  for (const op of ops) {
    const file = files.find(f => f.includes(`path: "${op.path}"`) && f.includes(`method: "${op.method}"`));
    const at = file.indexOf(`method: "${op.method}",\n${" ".repeat(16)}path: "${op.path}",`);
    assert.ok(at >= 0, op.name);
    const before = file.slice(file.lastIndexOf("{\n", at - 40), at);
    assert.match(before, /^ {8}const \{ workspace_id, \.\.\.body \} = request;\n {8}return this\._client\.request\($/m, op.name);
    const call = file.slice(at, file.indexOf("\n            }", at));
    assert.match(call, /^ +query: \{ workspace_id \},\n +body,$/m, op.name);
    assert.doesNotMatch(call, /queryFields/, op.name);
  }
});

test("only the methods' own descriptions name a sibling; other braces stay as written", () => {
  const model = today();
  const ts = typescript(model);
  const py = python(model);
  const go = goFiles(model);
  // Method docs of agents.create and agents.tools.test, as main has them.
  assert.match(ts.get("src/agents/Agents.ts"), /`\{\{placeholder\}\}` renders/);
  assert.match(ts.get("src/agents/Tools.ts"), /`\{\{name\}\}` placeholders/);
  const pyAgents = py.get("src/fishaudio/resources/agents/agents.py");
  const pyTools = py.get("src/fishaudio/resources/agents/tools.py");
  assert.equal(pyAgents.match(/`\{\{placeholder\}\}` renders/g)?.length, 2);
  assert.equal(pyTools.match(/`\{\{name\}\}` placeholders/g)?.length, 2);
  assert.match(go.get("agents_agents.go"), /\{\{placeholder\}\}/);
  assert.match(go.get("agents_tools.go"), /\{\{name\}\} placeholders/);
  for (const out of [ts, py, go]) {
    assert.doesNotMatch([...out.values()].join("\n"), /\{\{create(_from_url)?\}\}/);
  }
});

test("a method named in a text is written in each SDK's spelling", () => {
  const model = today();
  const ts = typescript(model).get("src/agents/types.ts");
  const py = [...python(model).values()].join("\n");
  const go = [...goFiles(model).values()].join("\n");
  assert.match(ts, /only when agents\.knowledge\.sources\.refresh is called/);
  assert.match(py, /only when\s+agents\.knowledge\.sources\.refresh is called/);
  assert.match(go, /only when\s+(\/\/ )?Agents\.Knowledge\.Sources\.Refresh is called/);
  for (const out of [ts, py, go]) {
    assert.doesNotMatch(out, /\{\{sdk:|Refresh Knowledge Source (is|reads)/);
  }
});

// overlay.yaml writes these two bodies out, so what the API changes in them
// would not reach the SDKs, without a word.
test("the single-token integration bodies are the API's, without the form of several fields", () => {
  const api = JSON.parse(FILES[0]);
  const sdk = structuredClone(api);
  const found = [];
  applyOverlay(sdk, YAML.parse(FILES[1]), found);
  assert.deepEqual(found, []);
  const at = (spec, ref) => ref.slice(2).split("/").reduce((node, key) => node[key], spec);
  // The texts may differ.
  const bare = ({ title, description, default: _, ...schema }) => schema;
  const connections = "/v1/agent/integration-connections";
  for (const [path, method, form] of [
    [connections, "post", ["credentials", "auth_kind"]],
    [`${connections}/{connection_id}/credentials`, "put", ["credentials"]],
  ]) {
    const [theirs, ours] = [api, sdk].map(spec => {
      const { $ref } = spec.paths[path][method].requestBody.content["application/json"].schema;
      const { properties, required = [], ...body } = bare(at(spec, $ref));
      const fields = Object.entries(properties).map(([name, field]) => [
        name,
        bare(field.$ref ? at(spec, field.$ref) : field),
      ]);
      return { ...body, required: new Set(required), fields: Object.fromEntries(fields) };
    });
    for (const name of form) delete theirs.fields[name];
    // The token is optional in the API only because the form can take its place.
    theirs.required.add("credential");
    theirs.fields.credential = theirs.fields.credential.anyOf.find(s => s.type !== "null");
    assert.deepEqual(ours, theirs, `${method.toUpperCase()} ${path}: bring its body in overlay.yaml in line with the API`);
  }
});
