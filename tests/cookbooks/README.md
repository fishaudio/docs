# Cookbook end-to-end tests

These tests run the **exact code published in the cookbook `.mdx` files** against the live
Fish Audio API, so a recipe can't pass review while showing broken or drifted code.

How it works: for each recipe, the harness extracts the ` ```python ` block straight from
the `.mdx`, substitutes a few placeholders (`<voice-id>`, `play()`, input filenames) with
test fixtures, runs it in an isolated working directory, and asserts it produced valid
audio (magic-byte check). Any voice models a recipe creates are deleted afterward.

## Run

```bash
pip install -r tests/cookbooks/requirements.txt
export FISH_API_KEY=...        # or rely on a workspace .env / keyfile
pytest tests/cookbooks -v
```

If no key is found (env var, `.env`, or local keyfile), the whole suite **skips** rather
than fails, so it's safe in CI without secrets.

The JavaScript examples have their own runner, `tests/js/run.mjs`, with its specs in
`tests/js/specs.mjs` (page, `javascript` block index, expected output file, expected
output lines). It tests the latest `fish-audio` release; the
[Examples workflow](../../.github/workflows/examples.yaml) runs it once a day. It reads
the key from `FISH_API_KEY`, or from a `FISH_API_KEY=` line in a `.env` file in the
directory above the repository root (not the repository's own `.env`); with neither, it
prints `SKIP` and exits 0. Audio outputs are decoded with `ffprobe` (from FFmpeg), which
checks the codec and that there is at least one frame; without `ffprobe` those cases are
reported as `UNVERIFIED` and the run exits 1.

Each run works in its own directory under `tests/js/_runs/` and deletes only the voices its
examples created, recorded as JSON lines from the create responses. A voice it cannot delete is
listed at the end and stays in that run's `created-voice-ids.jsonl`, next to a `finished.json`.
On the test account the [sweep](../../.github/workflows/examples-sweep.yaml) deletes it after
two hours; on any other account delete it by hand. A line in that file that cannot be read is
reported and kept there, and the other ids are still deleted. A directory without
`finished.json` belongs to a run that is still going or was interrupted: check that it has
stopped before you delete anything it lists. Later runs only report these directories. A failed
delete fails the run, unless the team's hourly delete quota is used up, and is not counted as a
case.

```bash
cd tests/js && npm install
FISH_API_KEY=... npm test
```

## Add a recipe

Append a spec to `specs.py` (no test code changes):

```python
{
    "slug": "my-recipe",
    "path": "developer-guide/sdk-guide/cookbook/my-recipe.mdx",
    "cases": [
        {"name": "happy path", "block": 0, "file": ("out.mp3", "mp3")},
    ],
}
```

Per-case keys:
- `block`: index of the `python` code block in the page (document order).
- `subs`: `{placeholder: replacement}` string substitutions.
- `file`: `(filename, format)` the recipe should write (validated by magic bytes).
- `var`: `(variable, format)` an audio-bytes variable the recipe should define.
- `consumed`: assert the injected `consume()` drained a non-empty stream.
- `postamble`: extra code run after the block (e.g. to drive a generator the block defines).

## Tiers

- **T1 (here):** pure Fish Audio recipes, run fully live.
- **T2:** integration seams (e.g. the `fish-tts` CLI, framework plugins): test the
  Fish-facing component live; the external framework is contract-checked.
- **T3:** full external round-trips (Telegram/Discord/Twilio): staging only; see each
  tutorial's manual checklist and any credential-guarded integration test.
