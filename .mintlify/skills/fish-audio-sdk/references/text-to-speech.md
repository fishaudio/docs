# Text to speech (Python and JavaScript)

## Python: `client.tts`

`convert()` returns the **complete audio as `bytes`**. `stream()` returns an iterable of byte chunks.

```python
from fishaudio import FishAudio
from fishaudio.utils import play, save

client = FishAudio()

# Simplest: default model voice
audio = client.tts.convert(text="Hello, world!")
save(audio, "out.mp3")

# Use a specific voice model by id
audio = client.tts.convert(
    text="Using a saved voice.",
    reference_id="9a9cf47702da476aa4629e2506d4a857",
)

# Pick a model and adjust speed
audio = client.tts.convert(text="Speaking faster.", model="s3-pro", speed=1.5)
```

### `tts.convert` parameters

All keyword-only:

| Param             | Type                                | Default       | Notes                                                            |
| ----------------- | ----------------------------------- | ------------- | ---------------------------------------------------------------- |
| `text`            | `str`                               | — (required)  | Text to synthesize.                                              |
| `reference_id`    | `str \| None`                       | `None`        | Voice model id to speak with.                                    |
| `references`      | `list[ReferenceAudio] \| None`      | `None`        | Inline clone samples; see [voice-cloning.md](voice-cloning.md). |
| `format`          | `"mp3" \| "wav" \| "pcm" \| "opus"` | `None`        | Output format. `None` uses `config.format` (`TTSConfig` default `"mp3"`). |
| `latency`         | `"normal" \| "balanced" \| "low"`  | `None`        | `None` uses `config.latency` (`TTSConfig` default `"balanced"`). `normal` = higher quality, `balanced` = faster, `low` = earliest first audio on `s3-pro` (on `s3-pro-free`, accepted without error and runs at `balanced` latency). `TTSConfig` accepts `"low"` from 1.8.1. |
| `speed`           | `float`                             | —             | Shortcut for prosody speed (0.5–2.0). |
| `language`        | `str \| None`                       | `None`        | BCP-47 tag (`en`, `zh-CN`) for text normalization and word-timestamp alignment, not the voice (1.9.0+). `None` uses `config.language`, and the API then detects it. |
| `config`          | `TTSConfig`                         | `TTSConfig()` | Reusable bundle of the settings below.                           |
| `model`           | `"s3-pro" \| "s3-pro-free" \| "s2.1-pro" \| "s2.1-pro-free" \| "s2-pro" \| "drama-3" \| "s1"` or any `str` | `"s3-pro"`  | Synthesis model (default in `fish-audio-sdk` 1.8.0 and later; older versions: `https://docs.fish.audio/developer-guide/models-pricing/migrate-from-s1#default-model-by-sdk-version`). `s1` is deprecated and will be retired on December 31, 2026; after that date, requests that specify `s1` are served by `s3-pro`. `speech-1.5` / `speech-1.6` are deprecated. |
| `request_options` | `RequestOptions \| dict \| None`    | `None`        | Per-request timeout / headers; see [errors.md](errors.md).      |

Direct params (`reference_id`, `references`, `format`, `latency`, `speed`, `language`) override the matching field on `config` when set.

`s3-pro-free` and `s2.1-pro-free` accept only the default speed (1.0) and volume (0), in every SDK. Any other value gets a `400`.

### Reusable config with `TTSConfig`

```python
from fishaudio.types import TTSConfig, Prosody

config = TTSConfig(
    reference_id="933563129e564b19a115bedd57b7406a",
    format="wav",
    latency="normal",
    prosody=Prosody(speed=1.2, volume=-5),  # speed 0.5–2.0, volume dB -20..20
    temperature=0.7,                         # 0.0–1.0
    top_p=0.7,                               # above 0, up to 1.0
    chunk_length=200,                        # 100–300
)

audio1 = client.tts.convert(text="First line.", config=config)
audio2 = client.tts.convert(text="Second line.", config=config)
```

`TTSConfig` fields (with defaults): `format="mp3"`, `sample_rate=None`, `mp3_bitrate=128` (`64|128|192`), `opus_bitrate=-1000` (automatic; or kbps: `24|32|48|64`), `normalize=True`, `language=None`, `chunk_length=200`, `latency="balanced"`, `reference_id=None`, `references=[]`, `prosody=None`, `top_p=0.7`, `temperature=0.7`, `max_new_tokens=1024`, `repetition_penalty=1.2`, `min_chunk_length=50`, `condition_on_previous_chunks=True`, `early_stop_threshold=1.0`.

### Streaming the HTTP response

```python
# Iterate chunks as they arrive
for chunk in client.tts.stream(text="Long passage..."):
    sink.write(chunk)

# Or collect everything into bytes
audio = client.tts.stream(text="Hello!").collect()
```

Async: every method mirrors onto `AsyncFishAudio`; `await client.tts.convert(...)`, and `client.tts.stream(...)` must be awaited before iterating with `async for`.

### Word timestamps (`fish-audio-sdk` 1.6.0+)

`convert_with_timestamps()` / `stream_with_timestamps()` take the same keyword arguments as `convert()` / `stream()` and call `POST /v1/tts/stream/with-timestamp`.

```python
result = client.tts.convert_with_timestamps(text="Hello! Welcome to Fish Audio.")
result.audio      # bytes, complete audio
result.segments   # list[TTSTimestampSegment(text, start, end)], seconds from the start of result.audio
result.duration   # float | None, length reported by the API

with client.tts.stream_with_timestamps(text="Long passage...", format="opus") as stream:
    for event in stream:         # TTSTimestampEvent
        sink.write(event.audio)  # may be b"" on a closing event that only corrects timings
        show(stream.segments)    # timings so far on the full-audio timeline; re-read after every event
```

- Segments are words without punctuation; Chinese comes back one character per segment, Japanese in words; numbers follow the spoken reading (`$42.50` → `42`, `50`). Never match segments against the input text.
- Text that is only a tag like `[sigh]` can't be timed: audio is complete, `segments == []`, `duration is None`. Guard before formatting `duration`. Text that is only punctuation gets a `400`, except on `s1`.
- `stream.collect()` returns the same `TTSTimestampResult`; call it instead of iterating. After iteration has started it raises `RuntimeError`.
- Leaving the `with` block (e.g. `break`) closes the connection; without `with`, call `stream.close()` (`await stream.aclose()` async).
- Async: `await client.tts.convert_with_timestamps(...)`; `async with await client.tts.stream_with_timestamps(...) as stream: async for event in stream: ...`.
- Do not add `event.chunk_audio_offset_sec` to `stream.segments` or `result.segments`: they are already global. (`event.alignment` is the raw per-chunk snapshot, chunk-local times, `None` when absent.)
- No timestamps from `stream_websocket()`.
- JS (`fish-audio` 0.20.0+): `await client.textToSpeech.convertWithTimestamps(request, backend?, requestOptions?)` returns `{ audio, segments, duration }` (`audio` a `Uint8Array`); `const stream = await client.textToSpeech.streamWithTimestamps(...)` gives a stream to iterate with `for await` (`event.audio` per event, `stream.segments` so far), or call `stream.collect()` instead of iterating. An error event, a malformed event or a stream that ends mid-event throws `TTSStreamError` with `kind`; a lost connection throws `FishAudioConnectionError`. Same arguments as `convert()`.

## JavaScript: `client.textToSpeech`

`convert(request, backend?, requestOptions?)` resolves to a `ReadableStream<Uint8Array>` you can `play()` or pipe to a file. `backend` is the **second positional** argument, **not** a named option. It defaults to `"s3-pro"` in `fish-audio` 0.4.0 and later; older versions default to other models, some to the deprecated `"s1"` (see the table linked under Model & expression notes), so pass it explicitly.

```ts
import { FishAudioClient, play } from "fish-audio";
import { writeFile } from "node:fs/promises";

const client = new FishAudioClient();

// model only
const audio = await client.textToSpeech.convert(
  { text: "Hello, world!" },
  "s3-pro"
);
await play(audio);

// specific voice + model
const audio2 = await client.textToSpeech.convert(
  {
    text: "Using a saved voice.",
    reference_id: "9a9cf47702da476aa4629e2506d4a857",
  },
  "s3-pro" // <-- positional backend, not { backend: "s3-pro" }
);

// write to a file instead of playing (writeFile consumes the stream chunk by chunk)
await writeFile("out.mp3", audio2);
```

`TTSRequest` (the first argument) fields: `text` (required), `reference_id?` (a voice ID, or an array of IDs for multi-speaker text with `<|speaker:N|>` tags, on `s3-pro`, the S2 models, and `drama-3`), `references?`, `format?`, `latency?` (`"low" | "normal" | "balanced"`), `prosody?: { speed?; volume?; normalize_loudness? }`, `temperature?`, `top_p?`, `chunk_length?`, `mp3_bitrate?`, `opus_bitrate?` (bits per second: `-1000 | 24000 | 32000 | 48000 | 64000`), `sample_rate?`, `normalize?`, `language?` (a BCP-47 tag such as `en` or `zh-CN`), plus the advanced generation knobs (`max_new_tokens`, `repetition_penalty`, `min_chunk_length`, `condition_on_previous_chunks`, `early_stop_threshold`, `features`). Field names are `snake_case`, matching the API.

> The JS `Backends` type is `'s1' | 's2-pro' | 's2.1-pro' | 's2.1-pro-free' | 'drama-3' | 's3-pro' | 's3-pro-free'` plus any other string, so do not cast. Prefer `s3-pro`, the recommended model. Do not choose `s1`. On 0.1.0 and earlier the type has no `s3-pro`, so `"s3-pro"` needs `as Backends` there; from 0.2.0 the type accepts any string, so such casts are harmless but unnecessary.

## Model & expression notes

- `s3-pro` is the recommended model; pass it explicitly. `s3-pro` is the default of the current SDKs; for older versions see `https://docs.fish.audio/developer-guide/models-pricing/migrate-from-s1#default-model-by-sdk-version`. `s1` is the previous generation: S1 is deprecated and will be retired on December 31, 2026. After that date, requests that specify `s1` are served by `s3-pro`. Migration: `https://docs.fish.audio/developer-guide/models-pricing/migrate-from-s1`.
- Emotion and delivery are written inside `text`: `[bracket]` cues, and on `s3-pro` and `drama-3` also paired tags such as `<whisper>...</whisper>`. Rules per model: "Expression" in `SKILL.md`. Cue list: `https://docs.fish.audio/developer-guide/core-features/emotions.md`.
- On `s3-pro` the service manages sampling and chunking: `temperature`, `top_p` and `repetition_penalty` are accepted but do not change the audio. Change the delivery with cues instead.
- `s3-pro` removes this Markdown before it reads the text: bold, italics, inline code, headings, `-`/`*`/`+` list markers, quotes, images, and links that start with `http://`, `https://`, `www.` or `mailto:` (the link text is spoken). It leaves numbered lists, tables, code blocks and bare URLs as written, so rewrite or remove those first. Do the same with other links, such as `[text](/path)`: their `[text]` is taken as a `[bracket]` cue and is not spoken.
