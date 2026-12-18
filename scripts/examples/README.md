# Docs examples

`run-examples.mjs` runs the code examples in these docs pages and in the
README of each SDK (and its `docs/guide.md`, where it has one) against the real Fish Audio API, the way a developer who
copies them would. The [Examples workflow](../../.github/workflows/examples.yaml)
runs it every day and on pull requests that change a page in scope, so an
example that a change in the API or an SDK breaks turns CI red that day.

## What runs

- Every fenced block in `python`, `javascript`/`js`, `typescript`/`ts` and
  `go` is an example. A `bash` block is an example when it calls
  `api.fish.audio`; install, `export` and playback commands are not.
- Any other block is **complete** (in Go: `package main`) and runs as
  written, except that the title of a voice it creates gets the run's tag.
- A block that uses a name only its page gives it (the `client` made earlier,
  the reader's own functions, an SDK import further up) **continues its
  page**: it runs after the
  [prelude](prelude/) for its language, which imports the SDK, makes the client
  (`client`, `fishAudio`, Go's `ctx` and `client`) and stands in for the
  reader's own functions (`send_to_player`, `text_chunks`, ...). A Go fragment
  runs inside a function that may `return err`; a value it declares but does
  not use is marked used, since the reader would go on to use it.
- A page that sets up another provider's client (the OpenAI or ElevenLabs
  SDK pointed at Fish Audio's compatible API) marks that block
  `example: setup` (below). Its later fragments in that language run after
  that block instead of the prelude. The runner installs those SDKs too:
  `openai`, `elevenlabs`, `groq`, `openrouter` and `langchain-openai` in
  Python, `openai`, `@elevenlabs/elevenlabs-js`, `groq-sdk`, `@openrouter/sdk`
  and `ai` with `@ai-sdk/openai` in JavaScript, `openai-go` in Go; each at
  its latest release, what a reader installs.
- Placeholders a reader replaces get a working value: `your_api_key` becomes
  the key, `YOUR_VOICE_ID` / `your_model_id` / `model-id` a public library
  voice, `path/to/your/audio/file.mp3` a sample file.
- That library voice belongs to someone, so it is never changed or deleted: a
  block that updates or deletes a voice gets an id that does not exist
  instead (and fails with a 404 unless it is marked skip), and in JavaScript,
  Python and Go a `PATCH`, `PUT` or `DELETE` on that voice is refused before
  it is sent.
- Every audio file name an example mentions (`meeting.wav`, `@speech.mp3`) is
  there when it runs: the docs' own sample clip from `samples/` when one has that
  name (pages download these with `curl`), otherwise a short clip the runner
  makes with the API at the start.
  The first command-line argument is `audio.wav`, for examples that read a path
  from it.
- Docs pages run against the released SDKs (what `pip install`, `npm install`
  and `go get` give a reader today). A README runs against its SDK's `main`.
- Voices an example creates are deleted at the end of the run, also when the
  run is cancelled or the runner itself fails. The runner adds its own tag to
  the title of every voice an example creates (`My Voice [examples 1a2b3c4d]`)
  and deletes exactly the voices with that tag; voices someone else made, and
  voices of other runs, are left alone. Tagged voices that a run left behind
  (killed, or out of delete quota) are deleted after two hours by the sweep
  (`examples-sweep.yaml`, every two hours, at most 30 a time; by hand:
  `node scripts/examples/run-examples.mjs --sweep`), never inside another
  run. A voice an example creates under a title the runner could not tag
  (not a plain string) is not deleted and fails the run, as does a voice
  that cannot be deleted for a reason other than the quota.
- The API lets a team delete 60 voices an hour. When that quota is used up
  (several full runs in one hour), the run's voices stay, tagged, for the
  sweep, and the run passes with a warning that lists them: the quota says
  nothing about the examples. A failed example still fails the run.

## What counts as passing

- The example exits 0 within 150 seconds.
- The Fish Audio API answered none of its requests with an error (4xx or
  5xx, 429 included). This catches an example that catches an API error and prints it, or
  reads an error body as data. A block written to show an API error being
  handled says so with `example: expects-api-error 400` above its fence,
  naming the status it expects; it still has to exit 0, and any other error
  status (a 429, say) still fails it. This is watched for JavaScript and TypeScript
  (`fetch`) and Python (`httpx`, which the SDK uses, `httpx2`, which the
  `openai` package uses, and `requests`); curl
  examples fail on an HTTP error by themselves. Go is watched through
  `http.DefaultTransport`, which the SDK's default client uses; in a Go
  fragment, an `err` that the block never checks is also returned.
- A complete TypeScript example also type-checks (`tsc --strict`): Node runs
  TypeScript by dropping the types, so a wrong field type would otherwise pass.
- A complete Go program builds as written; only a fragment gets its imports
  filled in.

Not checked: what the audio sounds like, or what the example prints.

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

It then runs with the block above it in front. If the block above is skipped,
skip this one too: a `continues` marker on it is an error.

A block that sets up a client every later block on the page uses, when that
client is not the Fish Audio SDK's (the prelude makes that one), says:

```mdx
{/* example: setup */}
```

It runs as an example itself, and every later fragment in its language on the
page runs with it in front instead of the prelude; a block that uses a name the
setup block defines counts as a fragment. A TypeScript fragment is type-checked
together with its setup block. JavaScript and TypeScript blocks each need a
setup block of their own language; Go and shell blocks cannot be one.

## Trying a README change

A README runs daily from its SDK's `main`. To run it from another branch,
start the Examples workflow by hand with `sdk_ref` set to that branch; the jobs
of an SDK that does not have the branch fail. A pull
request here that changes the runner runs each README from the SDK branch of
the same name as the PR's branch when one exists, so a runner change and the
README changes it needs can be tried together.

## SDK developer docs

The three SDK repositories carry the same `docs/dev/` folder: the rules all
three SDKs follow. Each daily run, and each run started by hand, compares the
three folders with `compare-dev-docs.sh` and fails with a diff when they are
not identical. To fix it, copy the right version to all three repositories.

It does not run on pull requests. A change to `docs/dev/` needs one pull
request per repository, so the folders differ until the last one is merged;
merge them together. To compare a branch that exists in all three before that,
start the workflow by hand with `sdk_ref` set to it. Locally:

```bash
scripts/examples/compare-dev-docs.sh ../fish-audio-python ../fish-audio-typescript ../fish-audio-go
```

## Cost

A full run (every docs page and the three READMEs) cost $0.13 on 2026-12-05,
before the compatibility pages were added (2026-12-17: about 55 more short
speech, transcription and Realtime requests a run),
measured as the change in the test account's balance: about 5 KB of text to
text to speech, about 65 short transcriptions of a 6-second clip, and the
sample clips on the free `s3-pro-free` model. Daily, that is about $4 a
month. A pull request that changes one page runs only that page.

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
The runner's own requests (sample clips, the voice list) are tried three
times; a delete five times, with its own rule for 429 (see Known limits).

## Who can run what

The examples run with the `FISH_API_KEY` secret. GitHub gives it to scheduled
runs and to pull requests from branches of this repository, whose authors can
already change workflows; a pull request from a fork gets no secret, and its
examples run daily after it is merged. An example's process gets the key and
what its toolchain needs, not the rest of the runner's environment, and the
key is cut out of everything the runner prints. If the key should not be
usable by every pull request from this repository before review, give the
workflow a key of a separate test account.

## Known limits

- A complete example that loses an import of a name the prelude provides
  (`FishAudio`, `client`, `os`, `asyncio`, `readFile`) reads as a fragment
  and gets the name from the prelude, so it still passes.
- An SDK call that fails with 5xx or 429 and succeeds on the SDK's own retry
  is still logged; the example is run again and reported as passing on retry.
- A shell example that handles a failed `curl` itself and exits 0 passes.
- A function an example only defines, and never calls, is not exercised.
- A run cancelled while an example is creating a voice waits 5 seconds for
  the create to finish before it cleans up; a voice whose create finishes
  later, or that a slow cleanup had no time to delete before GitHub killed
  the run, is deleted by the sweep two or more hours later.
- A delete the API refuses with 5xx is tried five times. A 429 waits once
  per run, as long as Retry-After asks (at most a minute); after a second
  429 that says "delete rate limit", or a longer Retry-After, the delete quota
  counts as spent: no more
  deletes are sent, and the run's remaining voices are left for the sweep
  with a warning. Cleanup takes at most two minutes. A voice that cannot be
  deleted for another reason (or in that time) fails the run, with the API's answer in the message; the sweep deletes it.
- The tag in a voice's title is what marks it as the runner's. Use a key of
  an account that is only for tests, and do not give a voice there a title
  ending in `[examples ` and eight hex digits.
- Errors are watched on the global `fetch` in JavaScript, not on `undici`'s
  own `fetch`; a request that never reaches the API (a refused connection)
  is not logged, so an example that catches it and exits 0 passes.
- A fence that ends where its list item or block quote ends, without a
  closing fence, and a marker inside a block quote, are not read the way
  Markdown reads them. No page has either today.
