---
name: fish-audio-api
description: Call the Fish Audio HTTP and WebSocket API directly, without an SDK, for text to speech, realtime streaming speech, speech to text, voice cloning, voice search and management, voice design, and account balance. Use for curl, for languages other than Python, JavaScript/TypeScript and Go, for runtimes that cannot install a package, or when the user asks for raw REST, WebSocket, MessagePack or multipart requests. For Python, Node.js or Go applications use `fish-audio-sdk` instead, except for voice design, which no SDK has.
---

# Fish Audio Raw API

Python, JavaScript/TypeScript and Go have official SDKs: use the `fish-audio-sdk` skill for those unless the user asks for raw requests. Voice Design is the exception: no SDK has a method for it, so call it over HTTP in every language ([references/voices.md](references/voices.md)).

## References

Read the reference for your task before you write code.

| Task | Read |
| --- | --- |
| Speech from text: every request field, multi-speaker, inline cloning, Python and Node.js code | [references/text-to-speech.md](references/text-to-speech.md) |
| Speech while the text is still arriving, such as an LLM stream | [references/realtime-tts.md](references/realtime-tts.md) |
| Transcribe a recording: models, fields, response, limits | [references/speech-to-text.md](references/speech-to-text.md) |
| Clone, find, update or delete a voice; design a voice from a description | [references/voices.md](references/voices.md) |
| Error handling: what each status means, what to retry | [references/errors.md](references/errors.md) |

If a reference file is not installed next to this one, fetch it from `https://raw.githubusercontent.com/fishaudio/docs/main/.mintlify/skills/fish-audio-api/` plus its path, for example `https://raw.githubusercontent.com/fishaudio/docs/main/.mintlify/skills/fish-audio-api/references/text-to-speech.md`.

For anything not covered here, the sources of truth are the REST schema `https://docs.fish.audio/api-reference/openapi.json` and the docs index `https://docs.fish.audio/llms.txt`. Add `.md` to a docs page URL to read it as Markdown. Shell scripts and CI can use the `fa` command instead of raw HTTP: `https://docs.fish.audio/cli/quickstart.md`.

## MCP servers

When a Fish Audio MCP server is connected, prefer its tools for work that is not code:

- **Account server** (`search_voices`, `text_to_speech`, `speech_to_text`, `create_voice_clone` after the permission step below): choose a voice with `search_voices` and put its ID in the code as `reference_id`. When the user wants one audio file or transcript and no code, call the tool instead of writing a script; `text_to_speech` with `dry_run: true` returns a quote first.
- **Docs server** (`search_fish_audio`, `query_docs_filesystem_fish_audio`): look up what this skill does not cover.

When none is connected, carry on without it: find voices with `GET /model` and read the docs by URL.

## Global facts

- Base URL `https://api.fish.audio`, WebSocket base `wss://api.fish.audio`.
- Every request from a server: `Authorization: Bearer <FISH_API_KEY>`. Read the key from the environment. Keys: `https://fish.audio/app/api-keys`.
- A browser or mobile app must not hold the key. Mint a one-time token on your server; a browser WebSocket, which cannot send headers, passes it as the subprotocol list `["bearer", token]` and the model as `?model=`: `https://docs.fish.audio/developer-guide/getting-started/ephemeral-tokens.md`.
- The model goes in the `model` **HTTP header**, not in the body. Send it on every speech, transcription and Voice Design request.
- A successful `POST /v1/tts` returns audio bytes, not JSON. Check the status before you write the file (`curl --fail`), or an error body is saved as audio.
- Errors are JSON with `status` and `message`; other shapes are in [references/errors.md](references/errors.md).

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/v1/tts` | Text to speech; streams audio bytes |
| WSS | `/v1/tts/live` | Realtime text to speech (MessagePack frames) |
| POST | `/v1/tts/stream/with-timestamp` | Text to speech with word times: `https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech-stream-with-timestamps.md` |
| WSS | `/v1/tts/live/with-timestamp` | The same over WebSocket: `https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech-live-with-timestamps.md` |
| POST | `/v1/asr` | Transcribe a recording |
| WSS | `/v1/asr/realtime` | Transcribe live audio: `https://docs.fish.audio/api-reference/endpoint/websocket/asr-realtime.md` |
| POST | `/v1/voice-design` | Generate voice candidates from a description |
| GET, POST | `/model` | List voices; create (clone) a voice |
| GET, PATCH, DELETE | `/model/{id}` | Get, update, delete a voice |
| GET | `/wallet/self/api-credit` | API credit. `available_credit` is what can be spent, a decimal string in USD; `has_credit` says whether calls can be paid. `has_free_credit` is `null` unless you pass `?check_free_credit=true` |
| GET | `/wallet/self/package` | Subscription package, with `type`, `total`, `balance` and `finished_at` |
| GET | `/v1/billing/usage` | Cost per day and model: `https://docs.fish.audio/api-reference/endpoint/billing/get-billing-usage.md` |

In `/wallet/self/...`, replace `self` with a `user_id` only if you have permission for it.

Conversations that listen and speak at once: `https://docs.fish.audio/features/fish-realtime.md` (one model does it all) or `https://docs.fish.audio/features/duplex-api.md` (your own LLM). Request tracing: `https://docs.fish.audio/api-reference/observability.md`.

## Models and cost

| Use | `model` header |
| --- | --- |
| Speech, default choice | `s3-pro` |
| Speech while testing or prototyping | `s3-pro-free`: the same model at $0 under fair-use limits. Accepts only the default speed and volume, and runs `"low"` latency as `"balanced"` |
| Speech you direct like an actor | `drama-3` |
| Transcribe a recording | `transcribe-2-pro` |
| Transcribe live audio | `transcribe-stream-2` |

- `s2.1-pro` and `s2-pro` are earlier models. `s1` is deprecated: it retires on December 31, 2026, and is then served by `s3-pro` (`https://docs.fish.audio/developer-guide/models-pricing/migrate-from-s1.md`).
- A missing or misspelled `model` is not an error. Speech falls back to `s3-pro`; a recording falls back to `transcribe-1` through December 31, 2026, and to `transcribe-2-pro` after that; live transcription falls back to `transcribe-stream-1`. Each is billed as the model that served it.
- Speech is billed per UTF-8 byte of `text`, tags included: an English letter is 1 byte, a Chinese, Japanese or Korean character 3. A pronunciation alias is billed as the text that replaces the word. `s3-pro` is $15 and `drama-3` $50 per million bytes. Current prices, transcription prices and limits: `https://docs.fish.audio/developer-guide/models-pricing/pricing-and-rate-limits.md`. State the expected cost before you generate a large amount of speech.

## Expression

Control delivery inside `text`; there is no separate parameter.

- **`[bracket]` cues** on `s3-pro`, `s3-pro-free`, `drama-3`, `s2.1-pro` and `s2-pro`: a direction in your own words, placed where the delivery should change. `[whispering nervously] Is anyone there?`
- **Paired tags** on `s3-pro`, `s3-pro-free` and `drama-3` change only the words they wrap: `<whisper>`, `<emphasis>`, `<soft>`, `<fast>`, `<slow>`, `<stress>`, `<forceful>`. `I'm fine. <whisper>Go on without me.</whisper>`
- `(parentheses)` are the old `s1` syntax. The API does not convert them: rewrite `(happy)` as `[happy]`.

Cue list: `https://docs.fish.audio/developer-guide/core-features/emotions.md`.

## Voice cloning needs permission

Only clone a voice the user has permission to use: their own, or that of someone who gave written permission. Never clone a voice from the internet, a celebrity or a public figure without permission (`https://docs.fish.audio/features/voice-cloning/record-a-sample.md`).

Before you send a cloning request (`POST /model`, or `references` in any speech request, `/v1/tts/live` included) or call the MCP tool `create_voice_clone`, ask the user whose voice it is and whether they have that permission. Until they confirm, you can write the code, but do not run it and do not call the tool, and say what you are waiting for.

## Quick start

```bash
curl --fail --request POST https://api.fish.audio/v1/tts \
  --header "Authorization: Bearer $FISH_API_KEY" \
  --header "Content-Type: application/json" \
  --header "model: s3-pro" \
  --data '{"text": "Hello! Welcome to Fish Audio."}' \
  --output out.mp3
```

Add `"reference_id": "<voice id>"` to choose a voice. Find one with `GET /model?title=narration&language=en`.

## Which request

- Audio from text → `POST /v1/tts` with JSON.
- Text that arrives in pieces → WebSocket `/v1/tts/live`.
- A voice from a clip, once → `POST /v1/tts` with a **MessagePack** body and `references`: the audio is raw bytes, and a base64 string in JSON gets a `400`.
- A voice to reuse → `POST /model` with `multipart/form-data`, then its `_id` as `reference_id`.
- A voice from a description, with no clip → `POST /v1/voice-design`.
- Dialogue → `reference_id` as an array, and `<|speaker:0|>`, `<|speaker:1|>` in `text`. Not on `s1`.
- A transcript → `POST /v1/asr` with `multipart/form-data` (or MessagePack; no base64 JSON).
- Live transcription → `/v1/asr/realtime`, with the `model` header from a server or `?model=transcribe-stream-2` in the URL from a browser.
- Every frame of `/v1/tts/live` is binary MessagePack. The closing event is `stop`, not `close`.
