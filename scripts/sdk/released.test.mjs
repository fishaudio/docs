import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { applyOverlay, buildModel } from "./contract.mjs";
import { fakeReleases } from "./fake-releases.mjs";
import { go } from "./go.mjs";
import { python } from "./python.mjs";
import { lost, names, release } from "./released.mjs";
import { typescript } from "./typescript.mjs";

const EMITTERS = { python, typescript, go };
const LANGUAGES = Object.keys(EMITTERS);
const read = name =>
  readFileSync(new URL(`../../api-reference/${name}`, import.meta.url), "utf8");
const FILES = ["openapi.json", "overlay.yaml", "sdk.yaml"].map(read);

// Today's contract, after a change to it.
function contract(change = () => {}) {
  const [spec, overlay, rows] = FILES.map(f => YAML.parse(f));
  const problems = [];
  applyOverlay(spec, overlay, problems);
  change(spec.components.schemas, rows, spec.paths);
  const model = buildModel(spec, rows, problems);
  assert.deepEqual(problems, []);
  return model;
}
const today = contract();
const write = (language, model, released) => EMITTERS[language](model, { released });
const publish = async (language, files, tag = "v1.2.3") => ({ tag, major: 1, ...(await names(language, files)) });
const released = Object.fromEntries(LANGUAGES.map(l => [l, publish(l, write(l, today))]));
const each = check => Promise.all(LANGUAGES.map(check));

// The former names of today's overlay, as a release that had them.
const BEFORE = {
  PublicAgentLLMFallback: "AgentLLMFallbackPayload",
  PublicAgentLLMPatch: "AgentSessionLlmOverridesPayload",
};
const before = contract(schemas => {
  for (const [schema, title] of Object.entries(BEFORE)) {
    schemas[schema].title = title;
    delete schemas[schema]["x-former-names"];
  }
  // The released type had one field only.
  for (const name of ["model", "custom"]) delete schemas.PublicAgentLLMPatch.properties[name];
});

test("the last release is the highest version on main, and no pre-release", async () => {
  const files = tag => new Map([["agents_types.go", `package fishaudio\n\ntype ${tag} struct{}\n`]]);
  fakeReleases({
    go: [
      { files: files("Old"), tags: ["v1.9.0", "v1.18.0-rc.1", "v2.0.0-beta.1", "v1.17.0-hotfix"] },
      { files: files("Last"), tags: ["v1.10.0"] },
      { files: files("Side"), tags: ["v3.0.0"], main: false },
    ],
  });
  const last = await release("go");
  assert.equal(last.tag, "v1.10.0");
  assert.equal(last.major, 1);
  assert.deepEqual([...last.shapes.keys()], ["Last"]);
});

// Another way to lay out the same code.
const LAYOUT = {
  python: text => text.replace(/^( {4})+/gm, s => s.slice(s.length / 2)),
  typescript: text =>
    text.replace(/^( {4})+/gm, s => s.slice(s.length / 2)).replaceAll('"', "'").replace(/;$/gm, "").replace(/ \| /g, "\n    | "),
  go: text =>
    text.replace(/^type (\w+ struct \{[^]*?^\})$/gm, "type (\n$1\n)").replace(/^\t/gm, "    ").replace(/\{$/gm, "{\n"),
};

test("a release is read the same in another layout, and in full", () =>
  each(async language => {
    const files = write(language, today);
    const plain = await names(language, files);
    const other = new Map([...files].map(([path, text]) => [path, LAYOUT[language](text)]));
    assert.notDeepEqual(other, files);
    assert.deepEqual(new Map([...(await names(language, other)).shapes].sort()), new Map([...plain.shapes].sort()));
    const spelled = name => name.replace(/(Client|Service)?\.|[_()]/g, "").toLowerCase();
    const has = [...plain.shapes.keys()].map(spelled).join("\n");
    for (const { name } of today.operations) assert.ok(has.includes(spelled(name.replace(/^agents\./, ""))), name);
    // Not a type that Python has as a parameter type, or as the parameters of a method.
    const types = today.types.filter(type => plain.shapes.has(type.name) || has.includes(`${spelled(type.name)}\n`));
    assert.ok(types.length > today.types.length * 0.8);
    for (const type of types) {
      for (const f of type.fields) assert.ok(has.includes(spelled(`${type.name}.${f.name}`)), `${type.name}.${f.name}`);
    }
  }));

test("a release that cannot be read is a problem, not nothing lost", () =>
  each(async language => {
    const files = write(language, today);
    const none = { tag: "v1.2.3", major: 1, shapes: new Map([["One", [["class"]]]]), aliases: new Map() };
    assert.match((await lost(language, none, files)).join(), /only 1 names could be read/);
  }));

const swap = (schemas, rows, paths) => {
  const path = "/v1/agent/campaigns/{campaign_id}/contacts/{contact_id}";
  paths["/v1/agent/contacts/{contact_id}/campaigns/{campaign_id}"] = paths[path];
  delete paths[path];
};
const CHANGES = {
  "a field that goes": [
    schemas => delete schemas.AgentSessionCreatePayload.properties.timezone,
    { python: /AgentsSessionsClient\.create\(timezone\): is gone/, typescript: /CreatePayload\.timezone: is gone/, go: /CreatePayload\.Timezone: is gone/ },
  ],
  "a field of another type": [
    schemas => (schemas.AgentSessionCreatePayload.properties.tool_events = { type: "string" }),
    {
      python: /create\(tool_events\): was optional\[bool\] and is optional\[str\]/,
      typescript: /tool_events: was boolean \| undefined and is string \| undefined/,
      go: /ToolEvents: was Opt\[bool\] and is Opt\[string\]/,
    },
  ],
  "a response field that can be null": [
    schemas => (schemas.AgentAnalysisCriterion.properties.name = { type: ["string", "null"] }),
    { python: /Criterion\.name: was str and is str \| null/, typescript: /Criterion\.name: was string and is string \| null/, go: /Criterion\.Name: was string and is Opt/ },
  ],
  "a type that goes": [
    schemas => (schemas.PublicAgentLLMFallback.title = "Renamed"),
    { python: /AgentLLMFallbackParam: is gone/, typescript: /AgentLLMFallback: is gone/, go: /AgentLLMFallback: is gone/ },
  ],
  "a method that takes a query": [
    (schemas, rows) => delete rows["agents.campaigns.export"].query_added,
    { typescript: /Campaigns\.export: was/, go: /AgentsCampaignsService\.Export: was/ },
  ],
  "parameters in another order": [
    swap,
    {
      python: /AgentsCampaignsContactsClient\.get: was \(campaign_id: str, contact_id: str\)/,
      typescript: /CampaignsContacts\.get: was \(campaignId: string, contactId: string/,
      go: /ContactsService\.Get: was \(ctx: Context, campaignID: string, contactID: string/,
    },
  ],
  "a value of an enum": [
    schemas => {
      const { mode } = schemas.PublicAgentLLMFallback.properties;
      mode.enum = mode.enum.map(v => (v === "off" ? "none" : v));
    },
    { python: /AgentLLMFallbackParam\.mode: was .*"off"/, typescript: /AgentLLMFallback\.mode: was .*"off"/, go: /AgentLLMFallbackModeOff: is gone/ },
  ],
};

for (const [name, [change, expected]] of Object.entries(CHANGES)) {
  test(`each SDK reports ${name}`, () =>
    each(async language => {
      const report = (await lost(language, await released[language], write(language, contract(change)))).join("\n");
      if (expected[language]) assert.match(report, expected[language]);
      else assert.equal(report, "");
    }));
}

test("each SDK reports nothing when nothing changed", () =>
  each(async language => assert.deepEqual(await lost(language, await released[language], write(language, today)), [])));

test("each SDK reports a literal and a constant with another value", () =>
  each(async language => {
    const files = write(language, today);
    const next = new Map([...files].map(([path, text]) => [path, text.replaceAll('"twilio"', '"twilio_v2"').replaceAll('= "platform"', '= "hosted"')]));
    const expected = {
      python: /was .*"twilio".* and is .*"twilio_v2"/,
      typescript: /was "twilio".* and is "twilio_v2"/,
      go: /AgentLLMFallbackModePlatform: was const\[AgentLLMFallbackMode, "platform"\] and is .*"hosted"/,
    };
    assert.match((await lost(language, await released[language], next)).join("\n"), expected[language]);
  }));

test("a renamed type keeps its released names, and gets no others", () =>
  each(async language => {
    const last = await publish(language, write(language, before));
    const files = write(language, today, last.shapes);
    assert.deepEqual(await lost(language, last, files), []);
    const { aliases } = await names(language, files);
    for (const name of aliases.keys()) {
      // The other former names of the overlay are in no release here.
      if (language === "typescript" && !Object.values(BEFORE).includes(name)) continue;
      assert.ok(last.shapes.has(name), `${name} was in no release`);
    }
    const all = [...files.values()].join("\n");
    if (language === "go") {
      assert.match(all, /^\tAgentLLMFallbackPayloadModeOff AgentLLMFallbackPayloadMode = AgentLLMFallbackModeOff$/m);
      assert.doesNotMatch(all, /AgentSessionLLMOverridesPayloadModel/);
      // Without a type, the reference page would list them before everything.
      assert.doesNotMatch(all, /^\t[A-Z]\w* = /m);
    }
    if (language === "python") {
      // Sent and received, so released under two names.
      assert.match(all, /^AgentLLMFallbackPayloadParam = AgentLLMFallbackParam$/m);
      assert.match(all, /^AgentLLMFallbackPayload = AgentLLMFallback$/m);
    }
    // No release had them: none is written.
    const none = await names(language, write(language, today, new Map()));
    if (language !== "typescript") assert.deepEqual([...none.aliases.keys()], []);
  }));

const REMOVED = { sdk: "go", name: "AgentSessionCreatePayload.Timezone", change: "is gone", reason: "The API refuses it.", major: 2 };
const without = contract(schemas => delete schemas.AgentSessionCreatePayload.properties.timezone);

test("sdk.yaml allows exactly the breaks it lists", async () => {
  const last = await released.go;
  const files = write("go", without);
  const report = async (...breaks) => (await lost("go", last, files, breaks)).join("\n");
  assert.match(await report(), /Timezone: is gone/);
  assert.equal(await report(REMOVED), "");
  for (const major of [0, 1, 3]) {
    assert.match(
      await report({ ...REMOVED, major }),
      new RegExp(`Timezone: is gone[^]*major is ${major}\\. The last release is v1\\.2\\.3, so only version 2 may ship a break`)
    );
  }
  for (const other of [{ change: "was string and is int" }, { name: "Agent.Name" }]) {
    assert.match(await report({ ...REMOVED, ...other }), /Timezone: is gone[\s\S]*sdk\.yaml breaks: .* is no change/);
  }
  assert.match((await lost("go", last, write("go", today), [REMOVED])).join(), /delete it once it is released/);
  assert.deepEqual(await lost("go", last, write("go", today), [{ ...REMOVED, sdk: "python" }]), []);
});

test("a break of a type covers its own line, not the fields that had it", () =>
  each(async language => {
    const files = write(
      language,
      contract((schemas, rows, paths) => {
        delete schemas.CallingHours;
        const text = node => {
          if (node?.$ref === "#/components/schemas/CallingHours") {
            delete node.$ref;
            node.type = "string";
          } else if (typeof node === "object") Object.values(node ?? {}).forEach(text);
        };
        text([schemas, paths]);
      })
    );
    const last = await released[language];
    const lines = (await lost(language, last, files)).slice(0, -1).map(l => /: (\S+): (.*)$/.exec(l).slice(1));
    const breaks = lines
      .filter(([, change]) => change === "is gone")
      .map(([name, change]) => ({ sdk: language, name, change, reason: "Test.", major: 2 }));
    assert.ok(breaks.length);
    const report = (await lost(language, last, files, breaks)).join("\n");
    const fields = {
      python: ["Campaign.calling_hours", "AgentsCampaignsClient.create(calling_hours)", "AgentsCampaignsClient.update(calling_hours)"],
      typescript: ["Campaign.calling_hours", "CampaignCreatePayload.calling_hours", "CampaignUpdatePayload.calling_hours"],
      go: ["Campaign.CallingHours", "CampaignCreatePayload.CallingHours", "CampaignUpdatePayload.CallingHours"],
    };
    for (const field of fields[language]) assert.ok(report.includes(`: ${field}: was `), `${field} in ${report}`);
    assert.doesNotMatch(report, /is gone/);
  }));

test("an entry under breaks says all it has to", () => {
  const [spec, overlay, rows] = FILES.map(f => YAML.parse(f));
  applyOverlay(spec, overlay, []);
  const { reason, ...silent } = REMOVED;
  const problems = [];
  buildModel(spec, { ...rows, breaks: [REMOVED, silent] }, problems);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /sdk\.yaml breaks: an entry has sdk, name, change, reason and major/);
});

test("generate --only writes nothing when the contract loses a released name", () => {
  const more = contract(schemas => (schemas.AgentSessionCreatePayload.properties.gone_since = { type: "string" }));
  fakeReleases({ typescript: [{ files: write("typescript", more), tags: ["v1.0.0"] }] });
  const checkout = mkdtempSync(join(tmpdir(), "sdk-"));
  try {
    const { status, stderr } = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("generate.mjs", import.meta.url)), "typescript", checkout, "--only", "agents.get"],
      { encoding: "utf8" }
    );
    assert.equal(status, 1);
    assert.match(stderr, /AgentSessionCreatePayload\.gone_since: is gone/);
    assert.deepEqual(readdirSync(checkout), []);
  } finally {
    rmSync(checkout, { recursive: true });
  }
});

test("each SDK says what to use instead of a deprecated field or type", () => {
  const all = language => [...write(language, today, new Map([["fishaudio.types.agents.AgentLLMFallbackPayloadParam"], ["AgentLLMFallbackPayload"]])).values()].join("\n");
  const py = all("python");
  assert.match(py, /^    voice_id: .*\n    """Deprecated: use `voice\.voice_id`\."""/m);
  assert.match(py, /^AgentLLMFallbackPayloadParam = AgentLLMFallbackParam\n"""Deprecated: use /m);
  assert.match(py, /record_audio: Deprecated: use `overrides\.conversation\.record_audio`\./);
  // The API's own "Deprecated, read ..." is enough.
  assert.doesNotMatch(py, /Deprecated\b[^"]*\n\s*Deprecated\./);
  const js = all("typescript");
  assert.match(js, /\/\*\* @deprecated use `voice\.voice_id`\. \*\/\n    voice_id\?:/);
  assert.match(js, /\/\*\* @deprecated use `AgentLLMFallback`\. \*\/\nexport type AgentLLMFallbackPayload = /);
  const types = all("go");
  assert.match(types, /\t\/\/ Deprecated: use Voice\.VoiceID\.\n\tVoiceID Opt\[string\]/);
  assert.match(types, /\/\/ Deprecated: use AgentLLMFallback\.\ntype AgentLLMFallbackPayload = /);
});

test("the mark of a place adds no field", () => {
  for (const [schema, field] of [["AgentSessionOverridesPayload", "voice"], ["AgentSessionCreatePayload", "tool_events"]]) {
    const [spec, overlay] = FILES.map(f => YAML.parse(f));
    delete spec.components.schemas[schema].properties[field];
    const problems = [];
    applyOverlay(spec, overlay, problems);
    assert.deepEqual(problems, [`overlay: "${field}: {}" marks a place, and there is no ${field} in the spec`]);
    assert.ok(!(field in spec.components.schemas[schema].properties));
  }
});

test("the tools the check runs are fixed versions", () => {
  const { jobs } = YAML.parse(readFileSync(new URL("../../.github/workflows/sdk-contract.yaml", import.meta.url), "utf8"));
  const version = (action, key) => jobs.check.steps.find(s => s.uses?.startsWith(`actions/${action}@`))?.with[key];
  assert.match(String(version("setup-go", "go-version")), /^\d+\.\d+$/);
  assert.match(String(version("setup-python", "python-version")), /^\d+\.\d+$/);
  const { devDependencies } = JSON.parse(readFileSync(new URL("package.json", import.meta.url), "utf8"));
  assert.ok(devDependencies?.typescript);
});

test("the overlay says why each field it deprecates is deprecated", () => {
  const flags = [];
  const walk = (node, path) => {
    if (typeof node !== "object" || node === null) return;
    if (node.deprecated === true) flags.push([path, node.description]);
    for (const [key, value] of Object.entries(node)) walk(value, `${path}.${key}`);
  };
  for (const { target, update } of YAML.parse(FILES[1]).actions) walk(update, target);
  assert.ok(flags.length);
  const silent = flags.filter(([, text]) => !/^Deprecated: \S/m.test(text ?? ""));
  assert.deepEqual(silent.map(([path]) => path), [], 'a deprecated field needs a description with "Deprecated: <why, or what to use>"');
});

test("a field put back is sent where it was", () => {
  const fields = today.operations.find(o => o.name === "agents.sessions.create").body.fields.map(f => f.name);
  assert.deepEqual(
    fields,
    "agent_id name timezone client_timezone context overrides dynamic_variables end_user_id metadata llm_extra_body tool_events record_audio".split(" ")
  );
});
