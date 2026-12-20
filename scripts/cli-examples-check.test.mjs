import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

function check(markdown) {
  const dir = mkdtempSync(join(tmpdir(), "cli-examples-"));
  try {
    const file = join(dir, "fixture.md");
    writeFileSync(file, markdown);
    const script = fileURLToPath(
      new URL("./cli-examples-check.mjs", import.meta.url)
    );
    return spawnSync(process.execPath, [script, file], { encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("checks conditional commands in shell and GitHub Actions examples", () => {
  const result = check(
    [
      "```yaml",
      "steps:",
      "  - name: Check agent",
      "    run: |",
      '      if fa agent check "$ID" --invalid-check; then echo ok; fi',
      "```",
      "```bash",
      "if true; then :; elif fishaudio asr input.wav --invalid-asr; then :; fi",
      "```",
      "```yaml",
      "- run: |",
      "    if fa --version; then echo ok",
      "```",
    ].join("\n")
  );
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /yaml run.*unknown flag .*--invalid-check/);
  assert.match(result.stderr, /unknown flag .*--invalid-asr/);
  assert.match(result.stderr, /yaml run.*bash syntax error/);
});

test("rejects unsafe blocks without running their commands", () => {
  const result = check(
    [
      "```sh",
      "fa billing plan",
      "fa auth token mint --scope tts:write --json",
      "```",
      "```bash",
      "fa audit list",
      "fishaudio auth revoke-exposed --stdin --yes",
      "```",
      "```sh",
      "echo '[]' > rules.json",
      "fa dictionary version publish abc --rules rules.json",
      "```",
      "```sh",
      "fa agent push --dir agent",
      "fa agent publish abc --body publish.json",
      "```",
    ].join("\n")
  );
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stderr.match(/isolate token minting/g)?.length, 2);
  assert.match(result.stderr, /overwriting rules.json/);
  assert.match(result.stderr, /without .*set -e/);
});

test("accepts valid conditions and separate credential examples", () => {
  const result = check(
    [
      "```bash",
      'if fa agent check "$ID" --json; then fa tts "if" -o greeting.mp3; fi',
      "```",
      "```sh",
      "fa auth token mint --scope tts:write --json",
      "```",
    ].join("\n")
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Verified 3 CLI commands across 2 shell blocks/);
});

test("checks commands nested in double-quoted substitutions", () => {
  const lines = [
    'PUSH_JSON="$(fa agent push --dir ./agent --json)"',
    "fa agent publish abc --body publish.json",
  ];
  const block = prefix => ["```bash", prefix, ...lines, "```"].join("\n");
  const unsafe = check(block(""));
  assert.equal(unsafe.status, 1, unsafe.stderr);
  assert.match(unsafe.stderr, /without .*set -e/);
  const safe = check(block("set -euo pipefail"));
  assert.equal(safe.status, 0, safe.stderr);
  assert.match(safe.stdout, /Verified 2 CLI commands/);
});

test("keeps confirmations in unattended Agent examples and allows terminal prompts", () => {
  const result = check(
    [
      "```yaml",
      "- run: |",
      "    fa --json agent publish demo --summary",
      "    fa agent call start --agent demo --from-number-id line --to +12025550123",
      "    fishaudio agent delete demo",
      "    fa agent create-phone-call --help",
      "    fa agent publish demo --yes",
      "    fa agent sessions delete demo --dry-run --json",
      "    fa agent sessions delete demo",
      "    fa agent delete-agent-sessions --body ids.json --yes",
      "    fa agent sessions delete demo --dry-run --yes",
      "```",
      "```sh",
      "fa agent create-phone-call --body -",
      "fa agent delete-agent-sessions --body -",
      "fa agent sessions delete demo",
      "fa agent publish demo --body=draft.json",
      "```",
    ].join("\n")
  );
  assert.equal(result.status, 1, result.stderr);
  assert.equal(
    result.stderr.match(/requires --yes/g)?.length,
    5,
    result.stderr
  );
  assert.match(result.stderr, /requires --confirm-name/);
  assert.match(result.stderr, /mutually exclusive/);
});
