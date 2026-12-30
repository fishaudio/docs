# Text to speech: `POST /v1/tts`

Required headers:

- `Authorization: Bearer <FISH_API_KEY>`
- `Content-Type: application/json` **or** `application/msgpack`

Optional headers:

- `model`: always send it, and use `s3-pro`, the recommended model. Other values: `s3-pro-free` (the same model at $0 under fair-use limits, for testing, prototyping, and development; `latency: "low"` is accepted without error and runs at `balanced` latency), `drama-3`, `s2.1-pro`, `s2-pro`, and `s1` (deprecated: S1 will be retired on December 31, 2026, and after that date requests that specify `s1` are served by `s3-pro`; migration: `https://docs.fish.audio/developer-guide/models-pricing/migrate-from-s1`). The header is optional only for backward compatibility: a request without it, or with a value the API does not recognize, is not rejected but is served and billed as `s3-pro`. Do not rely on that.

Response: streaming audio bytes (`Transfer-Encoding: chunked`) in the format set by `format`. Write to a file or pipe to a player. There is **no JSON wrapper** on success.

## Request body fields (TTSRequest)

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `text` | string | — (required) | The text to synthesize. Use speaker tags `<\|speaker:0\|>`, `<\|speaker:1\|>` for multi-speaker. Maximum per request, in UTF-8 bytes: 65,536 on `s3-pro-free` and `s2.1-pro-free`, 262,144 on `s3-pro`, `s2.1-pro`, `drama-3` and `s2-pro`. A longer text gets a `400`: split it and send several requests. |
| `reference_id` | string \| string[] \| null | null | Voice model ID. Array = multi-speaker (every model except `s1`). |
| `references` | ReferenceAudio[] \| ReferenceAudio[][] | unset | Leave it out when you have none: `null` gets a `400`. Inline zero-shot cloning samples. Send with `application/msgpack`: `audio` is raw bytes, and a base64 string in JSON gets a `400`. 2D array for multi-speaker. |
| `temperature` | number 0–1 | 0.7 | Expressiveness. No effect on `s3-pro`. |
| `top_p` | number > 0, ≤ 1 | 0.7 | Nucleus sampling. `0` gets a `400` on every model. No effect on `s3-pro`. |
| `prosody.speed` | number 0.5–2 | 1 | Speaking speed. `s3-pro-free` and `s2.1-pro-free` accept only 1: other values get a `400`. |
| `prosody.volume` | number (dB) | 0 | Loudness offset: positive is louder, negative quieter. `s3-pro-free` and `s2.1-pro-free` accept only 0: other values get a `400`. |
| `prosody.normalize_loudness` | bool | true | Evens out the loudness of the output. No effect on `s1`. |
| `chunk_length` | int 100–300 | 300 | Text segment size. Managed by the service on `s3-pro`. |
| `min_chunk_length` | int 0–100 | 50 | Min chars before a new chunk. |
| `normalize` | bool | true | Spell out numbers, dates, units and symbols before synthesis. Uses `language` when set, otherwise detects the language per chunk. |
| `language` | string \| null | null (auto) | BCP-47 tag of the text, e.g. `en`, `es-MX`, `zh-CN`, `zh-TW`. Case-insensitive; `_` = `-`. Only affects normalization and word timestamps; never the voice, accent or audio quality. Omit, `""` or `"auto"` = detect per chunk. Tags without normalization rules skip normalization (no error); tag list: `https://docs.fish.audio/features/text-to-speech#supported-normalization-languages`. `s3-pro` normalizes a regional tag as its base language; on `s2.1-pro`, `s2-pro` and `s1`, Spanish without a region follows Spain conventions and `es-MX` gives Mexican readings. For Japanese on `s3-pro`, send `ja`: text written only in kanji is otherwise normalized as Chinese. Leave unset for mixed-language text. With `normalize: false`, only word timestamps use it. Over 35 chars or chars outside `[A-Za-z0-9_-]` → 400. Which SDKs send it: `https://docs.fish.audio/features/text-to-speech#language`. |
| `format` | `wav` \| `pcm` \| `mp3` \| `opus` | `mp3` | Output format. |
| `sample_rate` | int \| null | null (44100, or 48000 for opus) | `mp3`: 32000 or 44100. `wav` and `pcm`: 8000, 16000, 24000, 32000 or 44100. `opus`: 48000. Another value gets a `400`. |
| `mp3_bitrate` | 64 \| 128 \| 192 | 128 | Only when `format=mp3`. |
| `opus_bitrate` | -1000 \| 24000 \| 32000 \| 48000 \| 64000 | -1000 (auto) | Opus bitrate in **bps**. Only when `format=opus`. |
| `latency` | `low` \| `normal` \| `balanced` | `balanced` | `normal`: most stable output. `balanced`: earlier first audio. `low`: earliest first audio on `s3-pro`. |
| `max_new_tokens` | int | 1024 | Per-chunk audio token cap. |
| `repetition_penalty` | number | 1.2 | >1.0 reduces repeats. No effect on `s3-pro`. |
| `condition_on_previous_chunks` | bool | true | Cross-chunk voice consistency. |
| `early_stop_threshold` | number 0–1 | 1.0 | Batch early-stop. |
| `features` | string[] | `[]` | Optional feature flags, such as `["quality-guard"]`. `null` gets a `400`. |
| `pronunciation_dictionary` | array, up to 3 | null | Published dictionaries as `{id, version}`, or inline rules. Rules and limits: `https://docs.fish.audio/developer-guide/core-features/fine-grained-control/pronunciation-dictionaries.md`. |

`ReferenceAudio` = `{ audio: <raw bytes>, text: <transcript string> }`. 10–30 s of clean speech works best.

## Voice source rules

1. **Library / custom voice model** → set `reference_id` to the model `_id`. Simplest path.
2. **Zero-shot from audio** → set `references` (array of `{audio, text}`) and use a **MessagePack** body: `audio` is raw bytes, and a base64 string in JSON gets a `400`.
3. **Multi-speaker dialogue (every model except `s1`)** → `reference_id: [id0, id1, ...]` and embed `<|speaker:0|>` / `<|speaker:1|>` markers inside `text`. For zero-shot multi-speaker, `references` is an array-of-arrays, one inner array per speaker.

## Single-speaker curl

```bash
curl --fail --request POST https://api.fish.audio/v1/tts \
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

## Multi-speaker curl

```bash
curl --fail --request POST https://api.fish.audio/v1/tts \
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

## Python (no SDK, streaming to file)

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

## Python with inline references (MessagePack)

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

## Node.js (fetch, streaming)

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
