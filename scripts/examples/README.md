# Docs examples

`run-examples.mjs` runs the code examples in these docs pages and in the
README of each SDK against the real Fish Audio API, the way a developer who
copies them would. The [Examples workflow](../../.github/workflows/examples.yaml)
runs it every day and on pull requests that change a page in scope, so an
example that a change in the API or an SDK breaks turns CI red that day.

## What runs

- Every fenced block in `python`, `javascript`/`js`, `typescript`/`ts` and
  `go` is an example. A `bash` block is an example when it calls
  `api.fish.audio`; install, `export` and playback commands are not.
- A **complete** example (Python and JavaScript: it imports the SDK and makes
  its own client; Go: `package main`) runs exactly as written.
- Any other block **continues its page**: it runs after the
  [prelude](prelude/) for its language, which imports the SDK, makes the client
  (`client`, `fishAudio`, Go's `ctx` and `client`) and stands in for the
  reader's own functions (`send_to_player`, `text_chunks`, ...). A Go fragment
  runs inside a function that may `return err`; a value it declares but does
  not use is marked used, since the reader would go on to use it.
- Placeholders a reader replaces get a working value: `your_api_key` becomes
  the key, `YOUR_VOICE_ID` / `your_model_id` / `model-id` a public library
  voice, `path/to/your/audio/file.mp3` a sample file.
- Every audio file name an example mentions (`meeting.wav`, `@speech.mp3`) is
  there when it runs: a short clip the runner makes with the API at the start.
  The first command-line argument is `audio.wav`, for examples that read a path
  from it.
- Docs pages run against the released SDKs (what `pip install`, `npm install`
  and `go get` give a reader today). A README runs against its SDK's `main`.
- Voices an example creates are deleted at the end of the run.

## When an example cannot run

Put a marker above the fence (blank lines between are fine), with the reason. In `.mdx` it is an
MDX comment, in `.md` an HTML comment; neither is shown to readers.

````mdx
{/* example: skip needs a microphone */}

```python
...
```
````

````md
<!-- example: skip deletes the voice you name -->

```python
...
```
````

Use it for what the runner cannot provide: a microphone or browser, a third-
party package or service, an account permission the test key does not have,
or a call that changes or deletes something in the account. Skipped examples
are listed with their reason in every run's summary; a marker without a reason
fails the run.

A block that uses what the block above it (same language) made, such as a
`voice` created there, can say so instead of being skipped:

```mdx
{/* example: continues */}
```

It then runs with the block above it in front.

## Trying a README change

A README runs daily from its SDK's `main`. To run it from another branch,
start the Examples workflow by hand with `sdk_ref` set to that branch. A pull
request here that changes the runner runs each README from the SDK branch of
the same name as the PR's branch when one exists, so a runner change and the
README changes it needs can be tried together.

## Cost

A full run sends about 5 KB of text to text to speech and about 65 short
transcriptions (a 6-second clip): about $0.25 at list prices.

## Run it locally

```bash
export EXAMPLES_WORKDIR=/tmp/fish-examples
scripts/examples/setup.sh            # released SDKs; PY_SDK / JS_SDK / GO_SDK=<checkout> for a local SDK
export EXAMPLES_PYTHON=$EXAMPLES_WORKDIR/.venv/bin/python EXAMPLES_GOIMPORTS=$EXAMPLES_WORKDIR/bin/goimports
FISH_API_KEY=... node scripts/examples/run-examples.mjs features/text-to-speech.mdx
node scripts/examples/run-examples.mjs --list features   # what would run or be skipped, no API calls
```

Needs Node 24, Go, `uv` and `curl` 7.76 or later.

## Flaky network

A failing example is run once more after 15 seconds. One that passes then is
reported as a warning, not a failure; one that is really broken fails twice.
