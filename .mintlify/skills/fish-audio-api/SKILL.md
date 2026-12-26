---
name: fish-audio-api
description: Write direct HTTP / WebSocket calls to the Fish Audio platform (TTS, ASR, voice design, voice models, wallet, real-time TTS streaming) without depending on the Python or JavaScript SDK. Use when the user asks to call Fish Audio from curl, a language without an official SDK, an edge/runtime environment that cannot install the SDK, or when they explicitly want raw REST / WebSocket code. Covers authentication, endpoint URLs, required headers, request / response schemas, MessagePack vs JSON vs multipart encoding rules, multi-speaker dialogue, voice-design candidate generation, and the WebSocket streaming protocol.
---

# Fish Audio Raw API Skill

Use this skill to generate correct, runnable Fish Audio API calls without any SDK. The canonical machine-readable sources are:

- REST: `https://docs.fish.audio/api-reference/openapi.json`
- WebSocket: `https://docs.fish.audio/api-reference/endpoint/websocket/tts-live.md` (the page ends with its AsyncAPI schema)

This file condenses those into rules an agent can apply directly. For terminal commands, shell scripts, or CI workflows using the `fa` / `fishaudio` binary instead of raw HTTP, use the **`fish-audio-cli`** skill.

## Global facts

- Base URL: `https://api.fish.audio`
- WebSocket base: `wss://api.fish.audio`
- Auth (all endpoints): `Authorization: Bearer <FISH_API_KEY>`
- Optional distributed tracing for inference APIs: see `https://docs.fish.audio/api-reference/observability`.
- Get API keys: `https://fish.audio/app/api-keys`
- Never hardcode keys. Read from an env var like `FISH_API_KEY`.
- Errors are JSON with at least `{status, message}` (for example 401 / 402 / 404 / 429). Speech-to-text errors from `transcribe-1-pro` and `transcribe-2-pro` also carry `code` and `request_id`. Errors from the network edge in front of the API (some 413 and 5xx responses) may not be JSON. A `422` from `POST /v1/voice-design` has no `status` or `message`: it is `{"detail": [{type, loc, msg, input}]}`. Other `422` validation errors from the endpoints in this skill can add an `errors` array (up to 20 entries) of `{field, in, code, message}` to `status` and `message`; some `422`s have no `errors`, so check for it and fall back to `message`. The Voice Agents API (`/v1/agent/*`) uses the same shape: a `422` from field validation is `{status, message, errors}`, each `errors` entry `{field, in, code, message}` (up to 20); other `422`s, such as a refused phone call (`{status, reason, message}`), have no `errors`; see `https://docs.fish.audio/api-reference/agent-errors`.

## Endpoint map

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/v1/tts` | Text-to-Speech (streams audio bytes) |
| POST | `/v1/asr` | Speech-to-Text (returns JSON transcript) |
| POST | `/v1/voice-design` | Voice Design (returns generated voice candidates) |
| GET | `/model` | List voice models |
| POST | `/model` | Create voice model (voice cloning) |
| GET | `/model/{id}` | Get voice model metadata |
| PATCH | `/model/{id}` | Update voice model |
| DELETE | `/model/{id}` | Delete voice model |
| GET | `/wallet/{user_id}/package` | Subscription package info (`user_id` defaults to `self`) |
| GET | `/wallet/{user_id}/api-credit` | API credit balance (`user_id` defaults to `self`) |
| WSS | `/v1/tts/live` | Real-time TTS streaming (MessagePack frames) |

## Text-to-Speech: `POST /v1/tts`

Required headers:

- `Authorization: Bearer <FISH_API_KEY>`
- `Content-Type: application/json` **or** `application/msgpack`

Optional headers:

- `model`: always send it, and use `s3-pro`, the recommended model. Other values: `s3-pro-free` (the same model at $0 under fair-use limits, for testing, prototyping, and development; `latency: "low"` is accepted without error and runs at `balanced` latency), `drama-3`, `s2.1-pro`, `s2-pro`, and `s1` (deprecated: S1 will be retired on December 31, 2026, and after that date requests that specify `s1` are served by `s3-pro`; migration: `https://docs.fish.audio/developer-guide/models-pricing/migrate-from-s1`). The header is optional only for backward compatibility: a request without it, or with a value the API does not recognize, is not rejected but is served and billed as `s3-pro`. Do not rely on that.

Response: streaming audio bytes (`Transfer-Encoding: chunked`) in the format set by `format`. Write to a file or pipe to a player. There is **no JSON wrapper** on success.

### Request body fields (TTSRequest)

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `text` | string | — (required) | The text to synthesize. Use speaker tags `<\|speaker:0\|>`, `<\|speaker:1\|>` for multi-speaker. |
| `reference_id` | string \| string[] \| null | null | Voice model ID. Array = multi-speaker (`s3-pro`, `s2-pro`, the S2.1-Pro family, and `drama-3`). |
| `references` | ReferenceAudio[] \| ReferenceAudio[][] \| null | null | Inline zero-shot cloning samples. Send with `application/msgpack`: `audio` is raw bytes, and a base64 string in JSON gets a `400`. 2D array for multi-speaker. |
| `temperature` | number 0–1 | 0.7 | Expressiveness. |
| `top_p` | number 0–1 | 0.7 | Nucleus sampling. |
| `prosody.speed` | number 0.5–2 | 1 | Playback speed. `s3-pro-free` and `s2.1-pro-free` accept only 1: other values get a `400`. |
| `prosody.volume` | number (dB) | 0 | Loudness offset. `s3-pro-free` and `s2.1-pro-free` accept only 0: other values get a `400`. |
| `prosody.normalize_loudness` | bool | true | **`s2-pro` and the S2.1-Pro family.** |
| `chunk_length` | int 100–300 | 300 | Text segment size. |
| `min_chunk_length` | int 0–100 | 50 | Min chars before a new chunk. |
| `normalize` | bool | true | Spell out numbers, dates, units and symbols before synthesis. Uses `language` when set, otherwise detects the language per chunk. |
| `language` | string \| null | null (auto) | BCP-47 tag of the text, e.g. `en`, `es-MX`, `zh-CN`, `zh-TW`. Case-insensitive; `_` = `-`. Only affects normalization and word timestamps; never the voice, accent or audio quality. Omit, `""` or `"auto"` = detect per chunk. Tags without normalization rules skip normalization (no error); tag list: `https://docs.fish.audio/features/text-to-speech#supported-normalization-languages`. Spanish without a region uses Spain conventions; `es-MX` for Mexican readings. Leave unset for mixed-language text. With `normalize: false`, only word timestamps use it. Over 35 chars or chars outside `[A-Za-z0-9_-]` → 400. Which SDKs send it: `https://docs.fish.audio/features/text-to-speech#language`. |
| `format` | `wav` \| `pcm` \| `mp3` \| `opus` | `mp3` | Output format. |
| `sample_rate` | int \| null | null (44100, or 48000 for opus) | Output sample rate. |
| `mp3_bitrate` | 64 \| 128 \| 192 | 128 | Only when `format=mp3`. |
| `opus_bitrate` | -1000 \| 24000 \| 32000 \| 48000 \| 64000 | -1000 (auto) | Opus bitrate in **bps**. Only when `format=opus`. |
| `latency` | `low` \| `normal` \| `balanced` | `balanced` | Quality vs latency. |
| `max_new_tokens` | int | 1024 | Per-chunk audio token cap. |
| `repetition_penalty` | number | 1.2 | >1.0 reduces repeats. |
| `condition_on_previous_chunks` | bool | true | Cross-chunk voice consistency. |
| `early_stop_threshold` | number 0–1 | 1.0 | Batch early-stop. |

`ReferenceAudio` = `{ audio: <raw bytes>, text: <transcript string> }`. 10–30 s of clean speech works best.

### Voice source rules

1. **Library / custom voice model** → set `reference_id` to the model `_id`. Simplest path.
2. **Zero-shot from audio** → set `references` (array of `{audio, text}`) and use a **MessagePack** body: `audio` is raw bytes, and a base64 string in JSON gets a `400`.
3. **Multi-speaker dialogue (`s3-pro`, `s2-pro`, the S2.1-Pro family, and `drama-3`)** → `reference_id: [id0, id1, ...]` and embed `<|speaker:0|>` / `<|speaker:1|>` markers inside `text`. For zero-shot multi-speaker, `references` is an array-of-arrays, one inner array per speaker.

### Single-speaker curl

```bash
curl --request POST https://api.fish.audio/v1/tts \
  --header "Authorization: Bearer $FISH_API_KEY" \
  --header "Content-Type: application/json" \
  --header "model: s3-pro" \
  --data '{
    "text": "Hello! Welcome to Fish Audio.",
    "reference_id": "<voice-model-id>",
    "format": "mp3",
    "mp3_bitrate": 128,
    "latency": "normal"
  }' \
  --output out.mp3
```

### Multi-speaker curl

```bash
curl --request POST https://api.fish.audio/v1/tts \
  --header "Authorization: Bearer $FISH_API_KEY" \
  --header "Content-Type: application/json" \
  --header "model: s3-pro" \
  --data '{
    "text": "<|speaker:0|>Good morning!<|speaker:1|>Good morning! How are you?",
    "reference_id": ["<speaker-0-id>", "<speaker-1-id>"],
    "format": "mp3"
  }' \
  --output dialogue.mp3
```

### Python (no SDK, streaming to file)

```python
import os, httpx

payload = {
    "text": "Hello from Fish Audio.",
    "reference_id": "<voice-model-id>",
    "format": "mp3",
    "latency": "normal",
}

headers = {
    "Authorization": f"Bearer {os.environ['FISH_API_KEY']}",
    "Content-Type": "application/json",
    "model": "s3-pro",
}

with httpx.stream("POST", "https://api.fish.audio/v1/tts",
                  headers=headers, json=payload, timeout=None) as r:
    r.raise_for_status()
    with open("out.mp3", "wb") as f:
        for chunk in r.iter_bytes():
            f.write(chunk)
```

### Python with inline references (MessagePack)

```python
import os, httpx, msgpack

with open("sample.wav", "rb") as f:
    ref_audio = f.read()

payload = {
    "text": "Clone this voice and say this line.",
    "references": [{"audio": ref_audio, "text": "Transcript of sample.wav."}],
    "format": "mp3",
}

headers = {
    "Authorization": f"Bearer {os.environ['FISH_API_KEY']}",
    "Content-Type": "application/msgpack",
    "model": "s3-pro",
}

body = msgpack.packb(payload, use_bin_type=True)
with httpx.stream("POST", "https://api.fish.audio/v1/tts",
                  headers=headers, content=body, timeout=None) as r:
    r.raise_for_status()
    with open("out.mp3", "wb") as f:
        for chunk in r.iter_bytes():
            f.write(chunk)
```

### Node.js (fetch, streaming)

```js
import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const res = await fetch("https://api.fish.audio/v1/tts", {
  method: "POST",
  headers: {
    Authorization: `Bearer ${process.env.FISH_API_KEY}`,
    "Content-Type": "application/json",
    model: "s3-pro",
  },
  body: JSON.stringify({
    text: "Hello from Fish Audio.",
    reference_id: "<voice-model-id>",
    format: "mp3",
    latency: "normal",
  }),
});

if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
await pipeline(Readable.fromWeb(res.body), createWriteStream("out.mp3"));
```

## Speech-to-Text: `POST /v1/asr`

Synchronous: one audio file per request, and the JSON response arrives when the whole file has been transcribed.

Use `transcribe-2-pro`, the recommended model, and select it with the `model` header on every request. This section describes the Pro models, `transcribe-2-pro` and `transcribe-1-pro`, which take the same fields and return the same response format; `transcribe-2-pro` adds `text_format`, `verbatim`, and `keyterms` and passes the `language` hint to the model; see "If you use `transcribe-2-pro`". For the differences on `transcribe-1`, see "If you use `transcribe-1`" at the end of this section.

Guide: `https://docs.fish.audio/features/speech-to-text`.

Headers:

- `Authorization: Bearer <FISH_API_KEY>` (required).
- `model: transcribe-2-pro` (recommended): the same kinds of recordings and the same response format as `transcribe-1-pro`, plus `text_format`, `verbatim`, and `keyterms`, and the `language` hint is passed to the model. Write it exactly, in lowercase: a misspelled value such as `transcribe-2` or `transcribe-2pro` is served and billed as `transcribe-1` through December 31, 2026, which ignores `text_format`, `verbatim`, and `keyterms`; from January 1, 2027, it is served and billed as `transcribe-2-pro`.
- `model: transcribe-1-pro`: the previous Pro model. Recordings up to 60 minutes, including multi-speaker conversations, with speaker markers, `speaker_turns`, and emotion and vocal-event cues. Write the value exactly, in lowercase. The header is optional, but a missing or unrecognized value (for example `Transcribe-1-Pro` or `transcribe-1pro`) is served and billed as `transcribe-1` through December 31, 2026, and as `transcribe-2-pro` from January 1, 2027; no error is returned. If you expected Pro but `text` has no speaker markers and you did not send `diarize=false`, check the header. `model` is a header only; a `model` form field is ignored.
- Body encoding: `multipart/form-data` (let the HTTP client set `Content-Type` and the boundary) or `Content-Type: application/msgpack`. Base64-encoded audio in a JSON body is not supported: such a request returns 400 `invalid_audio`.

Request fields (the same names in multipart and MessagePack):

| Field                          | Default      | Notes                                                                                                                                                                                                                                                                                         |
| ------------------------------ | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `audio`                        | — (required) | Exactly one audio file: a multipart file part, or MessagePack `bin`. The format is read from the bytes, not the file name.                                                                                                                                                                    |
| `language`                     | unset        | Optional hint, such as `en`, `zh`, or `ja`. On `transcribe-1-pro`, a lowercase ISO 639-1 code; detection still runs, and the hint does not force the transcript language. On `transcribe-2-pro`, see "If you use `transcribe-2-pro`".                                                         |
| `ignore_timestamps`            | `true`       | `false` returns word-level `segments` and, unless `diarize=false`, `speaker_turns`; it adds processing time. Multipart: any value other than `true` (case-insensitive), including `1` or an empty value, means `false`. MessagePack: a boolean.                                               |
| `tag_audio_events`             | `true`       | `false` removes bracketed cues such as `[laughter]` or `[高兴]` from `text` and `speaker_turns`. Timestamps, `duration`, and billing do not change.                                                                                                                                           |
| `diarize`                      | `auto`       | `auto` or `true`: return `speaker_turns` when timestamps are requested. `false`: omit `speaker_turns` and the speaker markers in `text`; the rest of the transcript does not change.                                                                                                          |
| `num_speakers`                 | unset        | Expected number of speakers, an integer ≥ 1. A best-effort hint that may have no effect on short recordings. Cannot be combined with `min_speakers` or `max_speakers`.                                                                                                                        |
| `min_speakers`, `max_speakers` | unset        | Bounds on the number of speakers, integers ≥ 1, with `min_speakers` ≤ `max_speakers`. Same best-effort rule.                                                                                                                                                                                  |
| `text_format`                  | `written`    | `transcribe-2-pro` only. `written`: numbers, dates, times, and amounts in digits and symbols (`3:30`, `20%`). `spoken`: in words, as said (`twenty-five dollars`).                                                                                                                            |
| `verbatim`                     | `true`       | `transcribe-2-pro` only. `true` keeps filler words, stutters, repetitions, and false starts. `false` leaves out filler sounds, stutters, accidental repetitions, and short false starts; it only removes words, never rewords, and keeps meaningful words and short replies such as `Mm-hmm`. |
| `keyterms`                     | unset        | `transcribe-2-pro` only. Up to 128 words or short phrases for the transcript to spell as listed. Multipart: repeat the field once per term. MessagePack: an array of strings. Rules under "If you use `transcribe-2-pro`".                                                                     |

Multipart values: `tag_audio_events` and `verbatim` are `true` or `false`, `diarize` is `auto`, `true`, or `false`, and `text_format` is `written` or `spoken` (all case-insensitive); speaker counts are digits. MessagePack values: `tag_audio_events` and `verbatim` are booleans, `diarize` is a boolean or `"auto"`/`"true"`/`"false"`, `text_format` is `"written"` or `"spoken"`, speaker counts are integers, and `keyterms` is an array of strings. An invalid value, any of these fields except `keyterms` sent twice in a multipart form, or a speaker count with `diarize=false` returns 400 `invalid_parameter`. `transcribe-1-pro` ignores `text_format`, `verbatim`, and `keyterms`.

Limits and formats:

- The Pro models accept recordings up to 60 minutes; longer audio returns 400 `audio_too_long`. Send long recordings as compressed audio (MP3, Opus, or AAC); an hour of 128 kbps MP3 is about 55 MiB. A request that is too large returns 413. Send a whole conversation as one file: speaker labels are consistent within one response, not across requests.
- Processing time grows with the length of the recording, and long Pro model requests can take several minutes. Set a generous client timeout (the examples use 15 minutes); many HTTP libraries default to much less (httpx: 5 s). If a long request fails with a 5xx error or the connection drops, retry it.
- The Pro models accept WAV, MP3, AAC (including M4A/MP4), FLAC, Ogg (Opus or Vorbis), WebM/Matroska, and MOV, including browser recordings, and use the first audio track of a video file; send the original file bytes. AIFF, CAF, WMA, AMR, AC-3, and raw (headerless) PCM return 400.

Response (200), an illustrative Pro model response with `ignore_timestamps=false`:

```json
{
  "text": "<|speaker:0|> Thanks for joining. <|speaker:1|> [laughter] Happy to be here.",
  "duration": 4.2,
  "segments": [
    { "text": "Thanks", "start": 0.16, "end": 0.48 },
    { "text": "for", "start": 0.48, "end": 0.64 },
    { "text": "joining", "start": 0.64, "end": 1.12 },
    { "text": "Happy", "start": 2.24, "end": 2.56 },
    { "text": "to", "start": 2.56, "end": 2.68 },
    { "text": "be", "start": 2.68, "end": 2.8 },
    { "text": "here", "start": 2.8, "end": 3.2 }
  ],
  "language": "English",
  "language_code": "en",
  "request_id": "3f6c2a1e-8b4d-4c7a-9e21-5d0b7f9a6c13",
  "speaker_turns": [
    {
      "speaker": "speaker:0",
      "text": "Thanks for joining.",
      "start": 0.16,
      "end": 1.12
    },
    {
      "speaker": "speaker:1",
      "text": "[laughter] Happy to be here.",
      "start": 2.24,
      "end": 3.2
    }
  ]
}
```

Response fields:

- `text`: The full transcript, with inline `<|speaker:N|>` markers (none with `diarize=false`), usually with a space on each side, and, unless `tag_audio_events=false`, bracketed cues. Text before the first marker belongs to the first turn; unless `diarize=false` was sent, a transcript with no marker is a single speaker (speaker 0).
- `duration`: Audio length in seconds, including silence.
- `segments`: Word-level timestamps `{ text, start, end }` in seconds. Usually one word (one or a few characters in Chinese and Japanese), with no punctuation, markers, or cues; it can be normalized (`35` for `3.5`), so it does not always match `text`. `start` can equal `end`. `[]` (never omitted) when `ignore_timestamps=true`, when no speech was found, or when timing is temporarily unavailable. Segments are not speaker turns.
- `language`: The detected language's English name, such as `English` or `Chinese`. Omitted when it cannot be determined.
- `language_code`: ISO 639-1 code for `language`, such as `en`. Omitted when unknown. If the language cannot be determined and you sent a `language` hint, it reports your hint, unchecked. Responses report one language, even for recordings that switch languages.
- `request_id`: Unique ID for the request, also in error bodies and in the `x-request-id` response header. Include it when you contact support.
- `speaker_turns`: Present only when `ignore_timestamps=false` and `diarize` is not `false`. Turns in the order they occur (`[]` when no speech was found), each `{ speaker: "speaker:N", text, start, end }`. `N` matches the `<|speaker:N|>` marker in `text`; labels identify speakers within one response only. Turn `text` has no markers and keeps cues unless `tag_audio_events=false`. If `segments` is empty, turn times are approximate and can cover the whole recording. Consecutive turns can have the same speaker; do not assume turns are contiguous or non-overlapping. Prefer `speaker_turns` over parsing `text`.

`language` and `language_code` are omitted, never `null`. Do not depend on the order of keys in the JSON.

### curl

```bash
curl --request POST https://api.fish.audio/v1/asr \
  --header "Authorization: Bearer $FISH_API_KEY" \
  --header "model: transcribe-2-pro" \
  --form "audio=@input.wav" \
  --form "ignore_timestamps=false"
```

### Python

```python
import os, httpx

with open("input.wav", "rb") as f:
    r = httpx.post(
        "https://api.fish.audio/v1/asr",
        headers={
            "Authorization": f"Bearer {os.environ['FISH_API_KEY']}",
            "model": "transcribe-2-pro",
        },
        files={"audio": f},
        data={"ignore_timestamps": "false"},
        # Long Pro recordings can take several minutes; httpx defaults to 5 s.
        timeout=httpx.Timeout(900.0, connect=10.0),
    )
if r.is_error:
    try:
        err = r.json()  # {status, message}; the Pro models add code, request_id
    except ValueError:
        err = {"status": r.status_code, "message": r.text}  # edge errors may not be JSON
    raise RuntimeError(f"ASR failed: {err}")
result = r.json()
print(result["text"])
for turn in result.get("speaker_turns", []):
    print(f"{turn['speaker']} [{turn['start']:.2f}-{turn['end']:.2f}] {turn['text']}")
```

### Node.js (fetch)

```js
import { readFile } from "node:fs/promises";
// npm install undici@7 (Node.js 20.18.1+; undici 8 needs Node.js 22.19+)
import { Agent, setGlobalDispatcher } from "undici";

// Node's fetch waits only 300 s for response headers; long Pro requests can take longer.
setGlobalDispatcher(
  new Agent({ headersTimeout: 900_000, bodyTimeout: 900_000 })
);

const form = new FormData();
form.append("audio", new Blob([await readFile("input.wav")]), "input.wav");
form.append("ignore_timestamps", "false");

const res = await fetch("https://api.fish.audio/v1/asr", {
  method: "POST",
  headers: {
    Authorization: `Bearer ${process.env.FISH_API_KEY}`,
    model: "transcribe-2-pro",
  },
  body: form,
  signal: AbortSignal.timeout(900_000),
});
if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
const result = await res.json();
console.log(result.text);
for (const turn of result.speaker_turns ?? []) {
  console.log(`${turn.speaker} [${turn.start}-${turn.end}] ${turn.text}`);
}
```

MessagePack instead of multipart: send `msgpack.packb({"audio": audio_bytes, "ignore_timestamps": False}, use_bin_type=True)` with `Content-Type: application/msgpack` and the same `model: transcribe-2-pro` header; values are typed (booleans, integers), and `audio` must be raw bytes (`bin`).

### If you use `transcribe-2-pro`

Send `model: transcribe-2-pro`. Everything above applies, including the response, limits, formats, and errors, with these additions:

- `text_format`, `verbatim`, and `keyterms` (see the fields table) apply to the whole recording and do not change the price.
- `verbatim=false`: the model decides what counts as a filler or a false start, so it can occasionally leave one in or remove a short word that was meant.
- `text_format=spoken` is not always followed when `keyterms` is also sent: numbers can come back in digits. For spoken numbers, send no key terms.
- `keyterms` rules, each a 400 `invalid_parameter` whose `message` names the rule and the term's index (`keyterms[3]`, from 0), never the term: at most 128 terms, repeats counted; each term at most 50 characters and 8 space-separated words after trimming and collapsing whitespace, and not empty; no ASCII comma, none of `\ < > [ ] { }`, no control or invisible formatting characters (tabs, line breaks; U+200C and U+200D are accepted); not starting with `style:`, `format:`, `verbatim:`, `tags:`, `language hint:`, or `glossary:` in any case; a repeated term is used once, but two that differ only in case or width are refused; all the terms together must fit in 1024 tokens: long Chinese or Japanese terms reach that well before 128 terms (at about 32 to 37 terms of 32 characters each), and the refusal then says the terms are too long in total for the 1024-token limit, with the token count; send fewer or shorter terms. List only terms likely to be spoken: an unsaid term can occasionally appear in the transcript. Key terms have been tested on short Chinese, Japanese, and English clips.
- In curl, send each term with `--form-string "keyterms=..."` so a term starting with `@` is not read as a file.
- `language`: the hint is passed to the model and guides the transcription; send it when you know the language. It can be an ISO 639-1 or 639-3 code, an English name, or a locale such as `pt-BR`, in any case. An unrecognized hint (for example `auto`) is ignored, never an error. The model recognizes hints for Albanian, Arabic, Armenian, Assamese, Azerbaijani, Bengali, Bosnian/Croatian/Serbian, Chinese, Czech, Danish, Dutch, English, French, German, Greek, Gujarati, Hebrew, Hindi, Indonesian, Italian, Japanese, Kannada, Korean, Malayalam, Marathi, Odia, Persian, Polish, Portuguese, Punjabi, Russian, Sinhala, Spanish, Tagalog (Filipino), Tamil, Telugu, Thai, Turkish, Urdu, Uzbek, and Vietnamese. A recognized hint is reported as the response's `language` and `language_code` (`pt` for `pt-BR`) when the transcript agrees with it (no language detected, the hint's language detected, or, for a language detection cannot identify, the transcript mostly in that language's script); otherwise the detected language is reported (Chinese speech sent `ja` returns `Chinese` / `zh`). A wrong hint can still change the transcript, and one in the same script as the speech is not always caught (English sent `az` can return `Azerbaijani`), so send the language actually spoken. For `bs`, `hr`, and `sr`, `language` is `Bosnian/Croatian/Serbian` and `language_code` is the code sent.

### If you use `transcribe-1`

`transcribe-1` is for general transcription of short recordings, and through December 31, 2026 it serves every request whose `model` header is missing or not an exact match; from January 1, 2027, `transcribe-2-pro` serves those requests. It differs from `transcribe-1-pro` as follows:

- Fields: send only `audio`, `language`, and `ignore_timestamps`. The other fields apply to the Pro models; send them only with `model: transcribe-1-pro` or `model: transcribe-2-pro`.
- Response: `text`, `duration`, `segments`, and, when the language is known, `language` and `language_code`. Speaker markers, `speaker_turns`, and `request_id` are Pro model features.
- Errors: rely only on `status` and `message`.
- Limits: up to 50 MiB per request; keep MP3 and Opus files under 25 MiB. A request over the size limit returns 413 or 400. For recordings longer than a few minutes, use `transcribe-2-pro`. A long request can fail with 503 when it exceeds the processing-time limit; retry, and if it keeps failing, use `transcribe-2-pro` or split the audio.
- Formats: WAV, MP3, AAC (including M4A/MP4), FLAC, and Ogg (Opus or Vorbis). Convert WebM recordings (for example, from a browser's MediaRecorder) to Ogg/Opus, MP3, or WAV first, or use `transcribe-2-pro`.

## Voice Design: `POST /v1/voice-design`

Required headers:

- `Authorization: Bearer <FISH_API_KEY>`
- `Content-Type: application/json`
- `model: voice-design-1` (required; currently the only public Voice Design model)

Response: JSON `{ candidates: VoiceDesignCandidate[] }`. Each candidate includes `audio_base64`; decode it to write the generated audio bytes to a file. The current candidate audio payload is WAV bytes encoded as base64.

### Request body fields (VoiceDesignRequest)

| Field                     | Type           | Default      | Notes                                                                       |
| ------------------------- | -------------- | ------------ | --------------------------------------------------------------------------- |
| `instruction`             | string         | — (required) | Voice design prompt. 1 to 2000 characters.                                  |
| `reference_text`          | string \| null | null         | Optional preview text to read in the generated voice. Up to 150 characters. |
| `language`                | string \| null | null         | Optional language hint such as `en`, `zh`, or `ja`.                         |
| `n`                       | int            | 2            | Number of candidates. Range: 1 to 4.                                        |
| `speed`                   | number         | 1.0          | Speaking speed multiplier. Must be greater than 0 and at most 3.             |
| `num_step`                | int            | 32           | Diffusion steps. Range: 1 to 128.                                           |
| `guidance_scale`          | number         | 2.0          | Prompt guidance. Must be at least 0.                                        |
| `instruct_guidance_scale` | number         | 0.0          | Instruction guidance. Must be at least 0.                                   |
| `seed`                    | int \| null    | null         | Optional deterministic seed for candidate generation.                       |

Do **not** send MessagePack, multipart form data, inline reference audio, or service-internal fields such as `features`, `features_json_file`, or `include_audio_base64`.

### curl

```bash
curl --request POST https://api.fish.audio/v1/voice-design \
  --header "Authorization: Bearer $FISH_API_KEY" \
  --header "Content-Type: application/json" \
  --header "model: voice-design-1" \
  --data '{
    "instruction": "Warm, confident studio narrator with a natural tone",
    "reference_text": "Welcome to Fish Audio.",
    "language": "en",
    "n": 2
  }' | jq -r '.candidates[0].audio_base64' | base64 --decode > voice.wav
```

### Python

```python
import base64
import os
import httpx

r = httpx.post(
    "https://api.fish.audio/v1/voice-design",
    headers={
        "Authorization": f"Bearer {os.environ['FISH_API_KEY']}",
        "Content-Type": "application/json",
        "model": "voice-design-1",
    },
    json={
        "instruction": "Warm, confident studio narrator with a natural tone",
        "reference_text": "Welcome to Fish Audio.",
        "language": "en",
        "n": 2,
    },
    timeout=120,
)
r.raise_for_status()
candidate = r.json()["candidates"][0]
with open("voice.wav", "wb") as f:
    f.write(base64.b64decode(candidate["audio_base64"]))
```

Billing: one successful generation request is charged once, even when it returns multiple candidates. Authentication, validation, balance, concurrency, and service errors are not billed.

## Voice models: `/model`

### List: `GET /model`

Query params: `page_size` (default 10), `page_number` (default 1), `title`, `tag` (string or array), `self` (bool; only your models), `author_id`, `language`, `title_language`, `sort_by` (`score` | `task_count` | `created_at`, default `score`).

Returns `{total, items: ModelEntity[]}`.

### Create: `POST /model` (multipart/form-data)

Send each audio file in a separate `voices` part. Let the HTTP library set the boundary. If migrating from MessagePack, move each binary clip into a file part. HTTP 415 rejects the request before creation. Fix the encoding first. If the outcome is unknown, check your existing voices before retrying.

Required: `type=tts`, `title`, `train_mode=fast`, `voices` (one or more audio file uploads).

Optional: `visibility` (`private` | `unlist` | `public`; the API default is `private`, and `public` is stored as `private`), `description`, `cover_image`, `texts` (transcripts matching each voice; if omitted, ASR is run on the audio), `tags` (string or array), `enhance_audio_quality` (bool, default `true`).

```bash
curl --request POST https://api.fish.audio/model \
  --header "Authorization: Bearer $FISH_API_KEY" \
  --form "type=tts" \
  --form "train_mode=fast" \
  --form "title=My Voice" \
  --form "visibility=private" \
  --form "voices=@sample1.wav" \
  --form "voices=@sample2.wav" \
  --form "texts=Transcript of sample 1." \
  --form "texts=Transcript of sample 2." \
  --form "tags=en" \
  --form "tags=narration"
```

Returns 201 with the full `ModelEntity` including `_id`, `state` (`created` | `training` | `trained` | `failed`), `visibility`, `samples`, `author`, counts, timestamps. Use `_id` as `reference_id` in `/v1/tts`.

### Get / Update / Delete

- `GET /model/{id}` → `ModelEntity`
- `PATCH /model/{id}`: JSON, form-urlencoded, multipart, or msgpack. Nullable fields: `title`, `description`, `cover_image` (binary), `visibility`, `tags`.
- `DELETE /model/{id}` → 200 on success.

```bash
curl --request PATCH https://api.fish.audio/model/<id> \
  --header "Authorization: Bearer $FISH_API_KEY" \
  --header "Content-Type: application/json" \
  --data '{"title": "Renamed", "visibility": "unlist"}'
```

## Wallet

- `GET /wallet/self/package` → `{user_id, type, total, balance, created_at, updated_at, finished_at}`
- `GET /wallet/self/api-credit` → `{_id, user_id, credit, created_at, updated_at, has_phone_sha256, has_free_credit}`. Pass `?check_free_credit=true` to also populate `has_free_credit` (default `false`; the field is `null` when not checked).

Replace `self` with a specific `user_id` if you have permission; otherwise always use `self`.

## WebSocket TTS: `wss://api.fish.audio/v1/tts/live`

For low-latency / streaming TTS (e.g. LLM token stream → speech). All frames are **MessagePack-encoded** binary messages.

### Connection headers

- `Authorization: Bearer <FISH_API_KEY>`
- `model`: send `s3-pro` (recommended). `s3-pro-free` is the free tier. Other values: `drama-3`, `s2.1-pro`, `s2-pro`, `s1` (deprecated, retires December 31, 2026, then served by `s3-pro`). A request without the header, or with an unrecognized value, is served as `s3-pro`.

### Event sequence

Client → server:

1. `StartEvent` (once, first message): `{event: "start", request: <TTSRequest>}`. The `request` object is the same schema as `POST /v1/tts` above. Usually `request.text = ""` and the real text streams in `TextEvent`s. `request.language`, if set, applies to the whole session.
2. `TextEvent` (one per text chunk): `{event: "text", text: "..."}`. Send as many as needed.
3. `FlushEvent` (optional): `{event: "flush"}`. Forces the server to synthesize buffered text immediately (use for turn-taking / low-latency flushes).
4. `CloseEvent` (final): `{event: "stop"}`. **Note the literal is `stop`, not `close`.**

Server → client:

- `AudioEvent`: `{event: "audio", audio: <bytes>}`. Many of these; concatenate in order to reconstruct the audio stream in the format set by `request.format`.
- `FinishEvent`: `{event: "finish", reason: "stop" | "error"}`. A session ends with one of: `finish` with `reason: "stop"` (success), `finish` with `reason: "error"`, an `ErrorEvent`, or the server closing the socket; the last three are failures. After `reason: "stop"`, the socket stays open: send another `StartEvent` for a new session, or close it with code 1000 when you're done. An open socket between sessions does not count against your concurrency limit. Ignore unknown events for forward compatibility.
- `ErrorEvent`: `{event: "error", error: "<message>"}`, plus `max_concurrency` when the account is over its concurrency limit. Sent instead of `FinishEvent` when the server cannot start or continue synthesis, for example `Reference not found` for an unknown `reference_id`, or the same out-of-range messages as the HTTP 400s (`Invalid chunk_length 50. chunk_length must be in [100, 300].`). No `FinishEvent` follows it, so a client that waits only for `finish` waits forever. After an error in what you sent (such as these two), the session ends and the socket stays open: send another `StartEvent` or close it. A `StartEvent` that cannot be parsed (an unsupported `request.format` or `request.latency`, no `request.text`, or a field of the wrong type) gets an `error` that starts with `Invalid start event:` and names the reason, and then the socket closes. A custom speed or volume on `s3-pro-free` or `s2.1-pro-free` also closes the socket, with code 1008. After a concurrency refusal the socket closes, and a server-side failure can close it too.
- The socket can also close without any event. Treat a close before `finish` as a failed session.

These events arrive only on an established connection. A connection the server refuses at the handshake, for example with an invalid API key (HTTP 401), gets an HTTP error response instead of a WebSocket, so no event arrives: `websockets` raises `InvalidStatus` from `connect()`, and `ws` emits `error` with `Unexpected server response: 401`.

### Python example (`websockets>=14` + `msgpack`)

`additional_headers` is the parameter name in `websockets` v14+. On older
releases use `extra_headers=` or import from `websockets.legacy.client`.

This example sends all of its text before it reads. For text that arrives while
audio is playing, such as an LLM stream, use the SDK:
`https://docs.fish.audio/features/text-to-speech/realtime`. The Python SDK raises
`WebSocketError` on a standalone `error` event from `fish-audio-sdk` 1.9.0; 1.8.1
and earlier keep waiting.

```python
import asyncio, os, msgpack, websockets

URL = "wss://api.fish.audio/v1/tts/live"
HEADERS = {"Authorization": f"Bearer {os.environ['FISH_API_KEY']}", "model": "s3-pro"}

async def main():
    async with websockets.connect(URL, additional_headers=HEADERS, max_size=None) as ws:
        # add "reference_id": "<voice id>" to request for a specific voice
        await ws.send(msgpack.packb({"event": "start", "request": {"text": "", "format": "mp3"}}))
        for chunk in ["Hello ", "from ", "Fish Audio."]:
            await ws.send(msgpack.packb({"event": "text", "text": chunk}))
        await ws.send(msgpack.packb({"event": "stop"}))

        audio = []
        async for raw in ws:  # unknown events are ignored
            msg = msgpack.unpackb(raw)
            if msg["event"] == "audio":
                audio.append(msg["audio"])
            elif msg["event"] == "finish" and msg["reason"] == "stop":
                with open("out.mp3", "wb") as f:
                    f.write(b"".join(audio))
                return  # leaving the block closes the socket with code 1000
            elif msg["event"] == "error":
                raise RuntimeError(f"TTS failed: {msg.get('error') or 'error event'}")
            elif msg["event"] == "finish":
                raise RuntimeError(f"TTS failed: {msg.get('message') or 'finish with reason ' + str(msg.get('reason'))}")
        raise RuntimeError(f"TTS failed: the connection closed before finish ({ws.close_code} {ws.close_reason})")

asyncio.run(main())
```

### Node.js example (`ws` + `@msgpack/msgpack`)

Like the Python example, it sends all of its text before it reads; for an LLM
stream, use the SDK: `https://docs.fish.audio/features/text-to-speech/realtime`.

```js
import WebSocket from "ws";
import { encode, decode } from "@msgpack/msgpack";
import { writeFileSync } from "node:fs";

const ws = new WebSocket("wss://api.fish.audio/v1/tts/live", {
  headers: { Authorization: `Bearer ${process.env.FISH_API_KEY}`, model: "s3-pro" },
});
const audio = [];
let finished = false;

function fail(reason) {
  ws.close(1000);
  throw new Error(`TTS failed: ${reason}`);
}

ws.on("open", () => {
  // add reference_id: "<voice id>" to request for a specific voice
  ws.send(encode({ event: "start", request: { text: "", format: "mp3" } }));
  for (const text of ["Hello ", "from ", "Fish Audio."]) ws.send(encode({ event: "text", text }));
  ws.send(encode({ event: "stop" }));
});

ws.on("message", (buf) => {
  const msg = decode(buf); // unknown events are ignored
  if (msg.event === "audio") audio.push(msg.audio);
  else if (msg.event === "finish" && msg.reason === "stop") {
    finished = true;
    writeFileSync("out.mp3", Buffer.concat(audio));
    ws.close(1000);
  } else if (msg.event === "error") {
    fail(msg.error || "error event");
  } else if (msg.event === "finish") {
    fail(msg.message || `finish with reason ${msg.reason}`);
  }
});

// "error" also fires when the handshake is refused, for example "Unexpected server response: 401".
ws.on("error", (err) => fail(err.message));
ws.on("close", (code, reason) => {
  if (!finished) fail(`the connection closed before finish (${code} ${reason})`);
});
```

## Emotion / expression control

S2-Pro and the S2.1-Pro models use free-form `[bracket]` natural-language tags inside `text`, e.g. `[slightly sarcastic, rising tone]`; there is no separate parameter. The deprecated S1 model uses legacy `(parenthesis)` tags, e.g. `(happy) What a day!`. The API does not convert between the two, so write new code with `[bracket]` tags (S1 retires December 31, 2026). Full list: `https://docs.fish.audio/api-reference/emotion-reference.md`.

## Encoding and content-type rules

- Use `application/json` for normal TTS requests. It's the simplest and works for `reference_id` flows.
- Use `application/msgpack` when you need to send raw audio bytes inline (inline `references`, or the WebSocket protocol).
- Use `multipart/form-data` for `/v1/asr` and `POST /model` because they upload files. `/v1/asr` also accepts `application/msgpack`; it does not accept base64 audio in JSON.
- All WebSocket frames are MessagePack binary, regardless of inner payload.

## Error handling checklist

- 400 on `POST /v1/tts` → `language` is longer than 35 characters or contains characters other than letters, digits, `-` and `_`.
- 401 → missing / bad `Authorization` header.
- 402 → out of credit. Check `/wallet/self/api-credit`.
- 404 → bad `model/{id}` (voice model doesn't exist or isn't visible to you).
- 400 on `POST /v1/tts` → also invalid parameters; `message` names the problem. Seen: an unknown `format` or `latency`, a value out of range (`top_p`, `chunk_length`, `prosody.speed`, `mp3_bitrate`), `references` that are not valid audio (send them as msgpack), a `reference_id` that doesn't exist (`Reference not found`).
- 422 → field validation on other endpoints, for example `GET /model?page_size=0` or `POST /model` without `title`; the response's `errors` array, when present (some `422`s carry only `status` and `message`), lists up to 20 invalid fields, each with `field`, `in` (where it was sent, such as `query`, `body` or `header`), `code` and `message`; `message` summarizes the first one and counts the rest.
- WebSocket `/v1/tts/live`, on an established connection: a failure arrives as an `error` event (`{event: "error", error: "<message>"}`), and no `finish` follows it. Surface `error` and stop sending; the socket may stay open for another `StartEvent`. Treat a `finish` with `reason: "error"`, or a close before `finish`, as a failure too. Before the connection opens, a refused handshake comes back as an HTTP status instead (for example 401 for an invalid key), with no WebSocket event.
- `POST /v1/asr` (`transcribe-1-pro`, `transcribe-2-pro`): branch on the HTTP status and on `code`, never on `message`. New `code` values may be added; handle unknown codes by HTTP status. With `transcribe-1`, rely only on `status` and `message`.
  - 400 → fix the request; do not retry. Codes: `invalid_request` (unreadable body, missing or repeated `audio`), `invalid_parameter` (bad or conflicting field values), `invalid_audio` (undecodable or unsupported format), `audio_too_long` (over 60 minutes), `audio_too_short` (a clip of a few hundredths of a second).
  - 413 → request too large (`request_too_large`). It may come from the network edge without a JSON body. Send compressed audio.
  - 415 → unsupported `Content-Type` (`unsupported_media_type`). Use `multipart/form-data` or `application/msgpack`.
  - 429 → usually your account is at its speech-to-text concurrency limit, shared by all its API keys (text to speech, Fish Realtime/Duplex and Voice Design each have a separate limit); each `/v1/asr` request holds a slot until its response returns, and each `/v1/asr/realtime` connection while it is open. No `Retry-After` header is sent; retry with exponential backoff.
  - 500 (`internal_error`), 502, 503 (`upstream_unavailable`, `upstream_timeout`, `excessive_repetition`, `diarization_failed`), 504 → temporary; retry with exponential backoff.
  - Any other 4xx (`upstream_rejected`, rare) → do not retry.

## Decision shortcuts

- User just wants audio from text → `POST /v1/tts` with JSON + `reference_id`.
- User has a raw voice clip and wants instant cloning → `POST /v1/tts` with MessagePack + `references`.
- User wants dialogue between multiple speakers → `POST /v1/tts` on `s3-pro` with `reference_id` array and `<|speaker:N|>` tags.
- User is streaming tokens from an LLM and wants speech to play as it arrives → WebSocket `/v1/tts/live`.
- User wants a persistent custom voice they can reuse → `POST /model` first, then reuse the returned `_id` as `reference_id`.
- User wants a transcript of a recording → `POST /v1/asr` with the `model: transcribe-2-pro` header (send it on every request; without it, the request runs on `transcribe-1` through December 31, 2026, and on `transcribe-2-pro` after that).
- User wants live transcription (microphone, call, voice agent) → a different model on a different endpoint: `wss://api.fish.audio/v1/asr/realtime` with the `model: transcribe-stream-2` header from a server, or `?model=transcribe-stream-2` in the URL from a browser (with no model selected, the session runs on `transcribe-stream-1`). Protocol: `https://docs.fish.audio/api-reference/endpoint/websocket/asr-realtime`.
