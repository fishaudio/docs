import assert from "node:assert/strict";
import { test } from "node:test";
import { loadContract } from "./contract.mjs";
import { entry, python, startsEntry, wrap } from "./python.mjs";

// The patterns of pydoc-markdown 4.8.2's Google processor (`_param_res` in
// pydoc_markdown/contrib/processors/google.py), copied here so the test does
// not trust the generator's own list.
const PYDOC = [
  /^(?<param>\S+):\s+(?<desc>.+)$/,
  /^(?<param>\S+)\s+\((?<type>[^)]+)\):\s+(?<desc>.+)$/,
  /^(?<param>\S+)\s+--\s+(?<desc>.+)$/,
  /^(?<param>\S+)\s+\{\[(?<type>\S+)\]\}\s+--\s+(?<desc>.+)$/,
  /^(?<param>\S+)\s+\{(?<type>\S+)\}\s+--\s+(?<desc>.+)$/,
];
// The entries pydoc-markdown finds in an `Args:` section made of these lines.
const entries = text =>
  text
    .split("\n")
    .map(line => line.trim())
    .map(line => PYDOC.map(form => line.match(form)).find(Boolean))
    .filter(Boolean)
    .map(match => match.groups.param);

const word = n => "w".repeat(n);

test("the generator knows every form pydoc-markdown reads", () => {
  for (const line of [
    "a: b",
    "a (int): b",
    "a -- b",
    "a {[int]} -- b",
    "a {int} -- b",
  ]) {
    assert.ok(startsEntry(line), line);
    assert.equal(entries(line).length, 1, line);
  }
});

test("an entry is read as exactly that one argument", () => {
  const cases = [
    // A continuation line that would read as `existed): no check`.
    "How. `legacy` (the default for tools created with `arguments`, and " +
      "every tool from before this field existed): no check, the model's " +
      "arguments run as sent.",
    // A long first word: moving it down would leave the name alone.
    `${word(63)} status: pending or complete, and more words to wrap here.`,
    `https://example.org/specifications/voice-tool-schema/v4 Note: Applies to all tools.`,
    // The two forms with a type in braces.
    `${"x ".repeat(33)}param {str} -- default value and some more words`,
    `${"x ".repeat(33)}param {[str]} -- default value and some more words`,
    // A later paragraph that starts like an entry.
    "First paragraph.\n\nExample: live calls only.",
    // Several in a row.
    `${"a: b ".repeat(40)}`,
    "https://example.org/specifications/voice-tool-schema/v4/reference Note: default: pending",
    `${"https://example.org/a/very/long/path/segment ".repeat(3)}Note: default: pending x: y`,
  ];
  for (const text of cases)
    for (let shift = 0; shift < 12; shift++) {
      const body = entry("mode", `${"y ".repeat(shift)}${text}`);
      assert.deepEqual(entries(body), ["mode"], body);
    }
});

test("lines stay within the width unless a word has to move up", () => {
  const text =
    "The console adds a few rules of its own when it creates an agent from a " +
    "template: it sets the speaking language and the summary language.";
  const lines = wrap(text, 80).split("\n");
  assert.ok(lines.every(line => line.length <= 80));
  assert.ok(lines.slice(1).every(line => !startsEntry(line)));
  assert.equal(lines.join(" "), text);
});

test("wrapping keeps every word in order", () => {
  for (let n = 0; n < 300; n++) {
    const words = Array.from({ length: 40 }, (_, i) =>
      (n * 7 + i * 13) % 5 === 0 ? `k${i}:` : word(((n + i) * 11) % 17 + 1)
    );
    const text = words.join(" ");
    const body = entry("name", text);
    assert.equal(body.split(/\s+/).join(" "), `name: ${text}`);
    assert.deepEqual(entries(body), ["name"], body);
  }
});

test("wrapping ends on long words followed by entry-like words", () => {
  for (let n = 0; n < 300; n++) {
    const words = Array.from({ length: 30 }, (_, i) =>
      (n + i) % 3 === 0 ? `k${i}:` : (n * i) % 4 === 0 ? "w".repeat(60 + (i % 20)) : word(((n + i) * 7) % 9 + 1)
    );
    const body = entry("name", words.join(" "));
    assert.deepEqual(entries(body), ["name"], body);
  }
});

test("sync and async campaign export return the response text", () => {
  const source = python(loadContract().model).get(
    "src/fishaudio/resources/agents/campaigns.py"
  );
  assert.equal(source.match(/def export\(.*\) -> str:/g)?.length, 2);
  assert.equal(source.match(/return response\.text/g)?.length, 2);
});
