---
name: fish-audio-sdk
description: Write code with the official Fish Audio SDKs, Python (`fishaudio`, PyPI `fish-audio-sdk`) and JavaScript/TypeScript (`fish-audio`). Use when the user wants text-to-speech, speech-to-text (including realtime transcription), voice cloning / voice-model management, or realtime WebSocket TTS through the installed SDK rather than raw HTTP. Covers install and auth, sync + async Python, the TypeScript client, exact method signatures and defaults, model selection (including the S2.1 typing caveat), the real exception types, and the Python↔JavaScript naming differences. For raw REST/WebSocket calls without an SDK (curl, unsupported languages, edge runtimes), use the `fish-audio-api` skill instead.
---

# Fish Audio SDK Skill

Use this skill to generate correct, runnable code with the **official Fish Audio SDKs**:

- **Python**: package `fish-audio-sdk` on PyPI, imported as `fishaudio`. (The same wheel still ships a separate legacy `fish_audio_sdk` package. Do **not** mix them; everything here is the modern `fishaudio` package.)
- **JavaScript / TypeScript**: package `fish-audio` on npm, imported as `FishAudioClient`. Node.js 20+; `import` and `require` both work.

If the user wants raw `curl` / HTTP / WebSocket without installing an SDK, use the **`fish-audio-api`** skill instead. For terminal commands, shell scripts, or CI workflows using `fa` / `fishaudio`, use the **`fish-audio-cli`** skill.

> This file is the index. Deeper, task-specific rules and full examples live in [`references/`](references/). Read the reference for the task you're doing before writing code.

## Global facts

- **Auth:** both SDKs read the API key from the `FISH_API_KEY` environment variable automatically. Get keys at `https://fish.audio/app/api-keys`. Never hardcode a key.
- **Base URL:** `https://api.fish.audio` (override with `base_url=` in Python / `baseUrl:` in JS).
- **TTS models:** the API supports `s1` (deprecated), `s2-pro`, `s2.1-pro`, `drama-3`, `s3-pro` (recommended), and `s3-pro-free` (the same model at $0 under fair-use limits, for testing and prototyping). Pass `s3-pro` explicitly: it is the default only in the current SDK releases (the `fishaudio` client in `fish-audio-sdk` 1.8.0+, `fish-audio` 0.4.0+; the legacy `fish_audio_sdk.Session` sends `speech-1.5`); older versions default to other models, some to `s1` (table: `https://docs.fish.audio/developer-guide/models-pricing/migrate-from-s1#default-model-by-sdk-version`). Do not choose `s1` for new code: S1 is deprecated and will be retired on December 31, 2026. After that date, requests that specify `s1` are served by `s3-pro` (migration: `https://docs.fish.audio/developer-guide/models-pricing/migrate-from-s1`). The Python SDK's `Model` type is the literals `s1`, `s2-pro`, `s2.1-pro`, `s2.1-pro-free`, `drama-3`, `s3-pro` and `s3-pro-free`; the TTS methods take `model: Model | str`, so passing any other string needs no `# type: ignore` (a variable annotated `Model` still only takes the listed literals). The JS SDK's `Backends` type names `s1`, `s2-pro`, `s2.1-pro`, `s2.1-pro-free`, `drama-3`, `s3-pro` and `s3-pro-free` and accepts any other string from `fish-audio` 0.2.0 (the `s3-pro` names from 0.4.0), so no cast is needed there; on 0.1.0 `"s3-pro"` needs `as Backends`. `speech-1.5` / `speech-1.6` are **deprecated**. In Python pass `model="s3-pro"` (keyword); in JS pass `"s3-pro"` as the **positional** `backend` argument.
- **ASR models:** use `transcribe-2-pro` (recommended: speaker turns, long recordings, emotion cues, key terms, and written or spoken numbers); its `text_format`, `verbatim`, and `keyterms` fields are arguments of `asr.transcribe()` (Python 1.9.0+) and fields of the `speechToText.convert()` request (JS 0.6.0+). `transcribe-1-pro` is the previous Pro model. The model is sent as the `model` HTTP header: in Python pass `model="transcribe-2-pro"` to `asr.transcribe()` (`fish-audio-sdk` 1.5.0+; older versions send the header with `RequestOptions(additional_headers=...)`), in JS pass `model: "transcribe-2-pro"` in the `convert()` request (`fish-audio` 0.2.0+). A request without it is served and billed as `transcribe-1`, the model for short recordings, which is deprecated and will be retired on December 31, 2026; both SDKs warn when no model is passed (Python 1.9.0+, JS 0.6.0+). See [references/speech-to-text.md](references/speech-to-text.md).
- **Audio formats:** `mp3` (default), `wav`, `pcm`, `opus`.
- **Playback in examples:** `play()` shells out to **ffplay** (from ffmpeg) in both SDKs; Python's `play(audio, use_ffmpeg=False)` plays with sounddevice instead (`pip install "fish-audio-sdk[utils]"`). It is for local/desktop use; in a server, `save()` to a file or stream the bytes instead. See [references/installation.md](references/installation.md).

## Quick start: Python

```python
from fishaudio import FishAudio
from fishaudio.utils import play, save

client = FishAudio()  # reads FISH_API_KEY

# Generate speech (returns the full audio as bytes)
audio = client.tts.convert(text="Hello from Fish Audio!", model="s3-pro")

save(audio, "output.mp3")   # write to a file
# play(audio)               # or play locally (needs ffmpeg)
```

Async: identical resource tree on `AsyncFishAudio`, used as a context manager:

```python
import asyncio
from fishaudio import AsyncFishAudio
from fishaudio.utils import save

async def main():
    async with AsyncFishAudio() as client:
        audio = await client.tts.convert(text="Hello from Fish Audio!", model="s3-pro")
        save(audio, "output.mp3")

asyncio.run(main())
```

## Quick start: JavaScript / TypeScript

```ts
import { FishAudioClient, play } from "fish-audio";

const client = new FishAudioClient({ apiKey: process.env.FISH_API_KEY });

// convert() returns audio you can play or pipe to a file
const audio = await client.textToSpeech.convert(
  { text: "Hello from Fish Audio!" },
  "s3-pro", // the model is the positional backend argument
);
await play(audio); // local playback (needs ffplay)
```

To pick a model in JS, pass `backend` as the **positional** argument (not a named option):

```ts
const audio = await client.textToSpeech.convert(
  { text: "Hi" },
  "s3-pro"
);
```

## Capabilities → references

| Task                                                                      | Reference                                                    |
| ------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Install, auth, playback deps, verify a key                                | [references/installation.md](references/installation.md)     |
| Text-to-Speech (convert, stream, formats, prosody, model select)          | [references/text-to-speech.md](references/text-to-speech.md) |
| Voice cloning (instant references + persistent voice models)              | [references/voice-cloning.md](references/voice-cloning.md)   |
| Speech-to-Text (models, timestamps, response fields by SDK version, realtime)       | [references/speech-to-text.md](references/speech-to-text.md) |
| Realtime WebSocket TTS (stream text → audio)                              | [references/websocket.md](references/websocket.md)           |
| Errors, retries, and timeouts (the **real** exception types)              | [references/errors.md](references/errors.md)                 |

## Python ↔ JavaScript name map

The two SDKs do **not** use the same names. Use this map when porting code between them.

| Concept               | Python (`fishaudio`)                              | JavaScript (`fish-audio`)                                  |
| --------------------- | ------------------------------------------------- | ---------------------------------------------------------- |
| Client                | `FishAudio()` / `AsyncFishAudio()`                | `new FishAudioClient({ apiKey })`                          |
| Text-to-Speech        | `client.tts.convert(text=...)` → `bytes`          | `client.textToSpeech.convert({ text })`                    |
| TTS HTTP stream       | `client.tts.stream(...)` → `AudioStream`          | (use `convert`; realtime streaming is `convertRealtime`)   |
| Realtime WebSocket    | `client.tts.stream_websocket(text_stream)`        | `client.textToSpeech.convertRealtime(request, textStream)` |
| TTS + word timestamps | `client.tts.convert_with_timestamps(text=...)`    | `client.textToSpeech.convertWithTimestamps({ text })` (0.20.0+) |
| Speech-to-Text        | `client.asr.transcribe(audio=...)`                | `client.speechToText.convert({ audio })`                   |
| Realtime STT          | `client.asr.stream_websocket(audio_chunks)`       | `client.speechToText.convertRealtime(request, audio)`      |
| List voice models     | `client.voices.list()`                            | `client.voices.search()`                                   |
| Get voice model       | `client.voices.get(id)`                           | `client.voices.get(id)`                                    |
| Create voice (clone)  | `client.voices.create(title=..., voices=[bytes])` | `client.voices.ivc.create({ title, voices: [File] })`      |
| Update / delete voice | `client.voices.update(id, ...)` / `delete(id)`    | `client.voices.update(id, ...)` / `delete(id)`             |
| Credit balance        | `client.account.get_credits()`                    | `client.user.get_api_credit()`                             |
| Subscription package  | `client.account.get_package()`                    | `client.user.get_package()`                                |
| Choose model          | `model="s3-pro"` keyword arg                      | positional `backend` arg, e.g. `convert(req, "s3-pro")`    |
| ASR model (header)    | `transcribe(audio=..., model="transcribe-2-pro")` | `convert({ audio, model: "transcribe-2-pro" })`            |

## Decision shortcuts

- **Audio from text** → `tts.convert` (Python) / `textToSpeech.convert` (JS).
- **Audio plus the time of each word (captions, highlighting)** → `tts.convert_with_timestamps` / `tts.stream_with_timestamps` (Python, `fish-audio-sdk` 1.6.0+) / `textToSpeech.convertWithTimestamps` / `streamWithTimestamps` (JS, `fish-audio` 0.20.0+). See "Word timestamps" in `references/text-to-speech.md`.
- **Reuse a saved voice** → pass `reference_id` (the voice model `id`).
- **Clone a voice instantly from a clip** → pass `references=[ReferenceAudio(audio=..., text=...)]` (Python) / `references: [{ audio, text }]` (JS). See [voice-cloning](references/voice-cloning.md).
- **Persistent custom voice to reuse** → create a voice model, then use its `id` as `reference_id`.
- **Stream tokens from an LLM and play speech as it arrives** → `tts.stream_websocket` (Python) / `textToSpeech.convertRealtime` (JS). See [websocket](references/websocket.md).
- **Transcribe audio** → `asr.transcribe` (Python) / `speechToText.convert` (JS) with `transcribe-2-pro` selected (recommended; without it, the request runs on `transcribe-1`). In Python, `model` is a keyword argument from `fish-audio-sdk` 1.5.0 and the Pro request fields from 1.9.0, and `speaker_turns`, `request_id`, and the language fields are on the result from 1.4.0. See [speech-to-text](references/speech-to-text.md).
- **Transcribe live audio turn by turn** → `asr.stream_websocket` (Python) / `speechToText.convertRealtime` (JS, Node.js only) with `transcribe-stream-2` selected, a separate model from `transcribe-2-pro` (`model="transcribe-stream-2"` / `model: "transcribe-stream-2"`; without it, SDKs before Python 1.12.0 and JS 0.9.0 use `transcribe-stream-1`); see the realtime sections of the speech-to-text reference.

## Gotchas (verified against the SDK source)

- Python `latency` accepts `"normal"`, `"balanced"` (default) and, from `fish-audio-sdk` 1.8.1, `"low"`; 1.8.0's `TTSConfig` rejects `"low"`. On `s3-pro-free`, `"low"` is accepted without error and runs at `balanced` latency.
- Retries differ per operation. Python (`fish-audio-sdk` 1.13.0+) retries only the reads of `client.agents`, `client.request("GET", ...)`, and `client.agents.calls.create()`, which sends the same `Idempotency-Key` on each of its own attempts, and from 1.14.0 also `voices.list()`, `voices.get()`, `account.get_credits()` and `account.get_package()`; text to speech, speech to text, voice writes and the other agent writes are sent once (`RequestOptions(max_retries=...)` applies only to the retried calls). JS retries `textToSpeech.convert`, `speechToText.convert`, `voices.*` and `user.*` (per-call `requestOptions.maxRetries`), and in `client.agents` and `client.request()` (0.11.0+) only reads, GET and `agents.calls.create()`; other writes are sent once. A call you repeat yourself gets a new idempotency key, so to repeat `agents.calls.create()` safely pass your own `idempotency_key` / `idempotencyKey` and reuse it with the same body within 24 hours; never repeat other agent writes blindly. See [errors](references/errors.md).
- Python defines a `ValidationError` class but **never raises it**, so don't catch it expecting validation failures. Invalid `TTSConfig` values raise pydantic's `ValidationError` before any request (not a `FishAudioError`); values the API rejects surface as `APIError` (`400` from text to speech, also for an unknown `reference_id`; `BadRequestError` from 1.10.0). From `fish-audio-sdk` 1.10.0, `except FishAudioError` catches every API and connection failure, including timeouts (`APIConnectionError`); your own text or audio source's exception, `TypeError` for a wrong text source and WebSocket decoder errors are not wrapped, and every error has `.trace_id` and `.error_code` for support. The JS SDK throws `UnprocessableEntityError` on 422.
- ASR segment `start` / `end` and `duration` are all in **seconds**. In `fish-audio-sdk` 1.3.0 and earlier, the `ASRResponse` docstring says milliseconds; that is wrong. See [speech-to-text](references/speech-to-text.md).
