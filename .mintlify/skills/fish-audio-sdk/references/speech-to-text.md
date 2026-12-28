# Speech-to-Text (ASR)

Both SDKs wrap `POST /v1/asr`: one audio file per request, and the response arrives when the whole file has been transcribed. Use `transcribe-2-pro`, the recommended model, selected by the `model` HTTP header on every request. Both SDKs also stream live audio over a WebSocket (Python `fish-audio-sdk` 1.5.0+, JS `fish-audio` 0.2.0+), by default to `transcribe-stream-2` (Python 1.12.0+, JS 0.9.0+); see [Python realtime](#python-realtime-asrstream_websocket) and [JavaScript realtime](#javascript-realtime-speechtotextconvertrealtime). Full guide: `https://docs.fish.audio/features/speech-to-text`.

## Choose a model

- `transcribe-2-pro` (recommended): recordings up to 60 minutes, including multi-speaker conversations. `text` contains inline `<|speaker:N|>` markers and bracketed emotion or vocal-event cues such as `[laughter]` or `[高兴]`, and the API returns structured `speaker_turns` when you request timestamps. It adds the request fields `text_format` (written or spoken numbers), `verbatim`, and `keyterms`, and the `language` hint is passed to the model. Both SDKs send those three fields: Python `asr.transcribe()` from `fish-audio-sdk` 1.9.0, JS `speechToText.convert()` from `fish-audio` 0.6.0.
- `transcribe-1-pro`: the previous Pro model, with the same response format. It ignores `text_format`, `verbatim`, and `keyterms`, and its language hint does not steer the transcript.
- `transcribe-1`: general transcription of short recordings. It serves every request whose `model` header is missing or not an exact match. It is deprecated and will be retired on December 31, 2026; after that date, those requests are served by `transcribe-2-pro`. Both SDKs warn when a transcription names no model (Python `fish-audio-sdk` 1.9.0+, JS `fish-audio` 0.6.0+).

Select `transcribe-2-pro` with the `model` header (select `transcribe-1-pro` the same way):

- Python: `model="transcribe-2-pro"` in `asr.transcribe()` (`fish-audio-sdk` 1.5.0+; on older versions, `request_options=RequestOptions(additional_headers={"model": "transcribe-2-pro"})`, with `from fishaudio.core import RequestOptions`).
- JavaScript: pass `model: "transcribe-2-pro"` in the `convert` request (`fish-audio` 0.2.0+; on 0.1.0, pass `{ headers: { model: "transcribe-2-pro" } }` as the second argument).
- Write the value exactly, in lowercase. A missing or unrecognized value (for example `Transcribe-1-Pro`, `transcribe-1pro`, or `transcribe-2`) is served and billed as `transcribe-1`, and no error is returned. If you expected a Pro model but the transcript has no speaker markers and you did not send `diarize=false`, check the header.

## Python: `client.asr.transcribe`

```python
from fishaudio import FishAudio
from fishaudio.core import RequestOptions

client = FishAudio()  # reads FISH_API_KEY

with open("audio.wav", "rb") as f:
    result = client.asr.transcribe(
        audio=f.read(),
        model="transcribe-2-pro",  # without a model: transcribe-1, and a FutureWarning
        language="en",  # optional hint; omit to auto-detect
        # long Pro recordings can take several minutes
        request_options=RequestOptions(timeout=900),
    )

print(result.text)

for seg in result.segments:
    print(f"[{seg.start:.2f}s - {seg.end:.2f}s] {seg.text}")
```

Keyword params:

| Param                | Type                     | Default      | Notes                                                                                                                                          |
| -------------------- | ------------------------ | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `audio`              | `bytes`                  | — (required) | Raw file bytes; the format is detected from the content. The SDK sends them as MessagePack.                                                    |
| `language`           | `str`                    | auto-detect  | Optional hint (`"en"`, `"zh"`, `"ja"`). `transcribe-2-pro` passes it to the model and also takes ISO 639-3 codes, English names, and locales; on `transcribe-1-pro`, use a lowercase ISO 639-1 code; detection still runs, and the hint does not force the transcript language. |
| `include_timestamps` | `bool`                   | `True`       | `True` (default) requests word-level timestamps, which adds processing time; pass `False` when you only need text (`segments` is then empty).  |
| `model`              | `str \| None`            | `None`       | Sent as the `model` header (1.5.0+). With `None`, a `model` header from `request_options` or from your own `httpx_client` is sent as it is; with none at all, the request runs on `transcribe-1` and emits a `FutureWarning`.                                                 |
| `tag_audio_events`, `diarize`, `num_speakers`, `min_speakers`, `max_speakers` | `bool`, `bool \| "auto"`, `int` | `None` | Pro model options (1.9.0+). `None` is not sent. `diarize=False, tag_audio_events=False` gives a plain transcript. |
| `text_format`, `verbatim`, `keyterms` | `"written" \| "spoken"`, `bool`, `list[str]` | `None` | `transcribe-2-pro` options (1.9.0+). `None` is not sent. With `keyterms`, `text_format="spoken"` is not always followed. |
| `request_options`    | `RequestOptions \| None` | `None`       | Per-request `timeout` and headers.                                                                                                             |

### Response shape (`ASRResponse`)

```python
result.text            # str: full transcript (Pro: with <|speaker:N|> markers and [cues])
result.duration        # float: total audio duration in seconds, including silence
result.segments        # list[ASRSegment]; [] when timestamps are off or no speech was found
# each segment:
seg.text               # str: usually one word (one or a few characters in Chinese/Japanese)
seg.start              # float: seconds
seg.end                # float: seconds (can equal start)
```

`duration`, `start`, and `end` are all in **seconds**. In `fish-audio-sdk` 1.3.0 and earlier, the `ASRResponse` docstring says milliseconds; that is wrong, so do not divide by 1000.

Segment text has no punctuation, speaker markers, or cues, and can be normalized (for example `35` for `3.5`), so it does not always match `text` character for character. Segments are not speaker turns.

### Fields the Python SDK exposes from 1.4.0

`fish-audio-sdk` 1.4.0 and later return these response fields on `ASRResponse`, each `None` when the API does not send it. In 1.3.0 and earlier, `ASRResponse` keeps only `text`, `duration`, and `segments` and silently drops them:

- `speaker_turns` (the Pro models, when timestamps are requested);
- `request_id` (the Pro models), also sent as the `x-request-id` header;
- `language` (English name, such as `English`) and `language_code` (ISO 639-1, such as `en`), returned when the language is known.

From `fish-audio-sdk` 1.9.0, `asr.transcribe()` also sends the Pro model fields `tag_audio_events`, `diarize`, `num_speakers`, `min_speakers`, and `max_speakers`, and the `transcribe-2-pro` fields `text_format`, `verbatim`, and `keyterms`, as keyword arguments. Options left as `None` are not sent; the API ignores those a model does not use. What each field does: `https://docs.fish.audio/api-reference/endpoint/openapi-v1/speech-to-text.md`.

```python
with open("meeting.mp3", "rb") as f:
    result = client.asr.transcribe(
        audio=f.read(),
        model="transcribe-2-pro",
        keyterms=["Fish Audio"],  # terms to spell as listed
        request_options=RequestOptions(timeout=900),
    )
print(result.language_code, result.request_id)
for turn in result.speaker_turns or []:  # with timestamps, unless diarize=False
    print(f"{turn.speaker} [{turn.start:.2f}-{turn.end:.2f}] {turn.text}")
```

### Errors (Python)

`asr.transcribe()` raises `APIError` (`RateLimitError` for 429, `ServerError` for 5xx) with `.status`, `.message`, and `.body` (the raw response text). On the Pro models, error bodies can also carry `code` and `request_id` (from 1.13.0 parsed for you as `e.reason` and `e.request_id`, `None` when absent):

```python
from fishaudio.exceptions import APIError

try:
    result = client.asr.transcribe(
        audio=audio_bytes,
        model="transcribe-2-pro",
    )
except APIError as e:
    print(e.status, e.reason, e.request_id)  # reason: the body's code, e.g. invalid_audio
    raise
```

Branch on `code` or the HTTP status, never on `message`. Retry 429 and 5xx with exponential backoff (the Python SDK sends `asr.transcribe()` once); do not retry other 4xx responses. The status and `code` list: `https://docs.fish.audio/api-reference/endpoint/openapi-v1/speech-to-text.md`. If you use `transcribe-1`, rely only on `status` and `message`.

## JavaScript: `client.speechToText.convert`

```ts
import { FishAudioClient } from "fish-audio";
import { readFile } from "node:fs/promises";

const client = new FishAudioClient();

const buf = await readFile("audio.wav");
const result = await client.speechToText.convert(
  {
    audio: new File([buf], "audio.wav"),
    language: "en", // optional hint; omit to auto-detect
    model: "transcribe-2-pro", // sent as the model header
  },
  { timeoutInSeconds: 900 }
);

console.log(result.text);
for (const seg of result.segments) {
  console.log(`[${seg.start}-${seg.end}] ${seg.text}`);
}
```

`STTRequest` = `{ audio: File; model?: string; language?: string; ignore_timestamps?: boolean }` plus, from `fish-audio` 0.6.0, the Pro options `tag_audio_events`, `diarize` (`true`, `false` or `"auto"`), `num_speakers`, `min_speakers`, `max_speakers` and the `transcribe-2-pro` options `text_format`, `verbatim`, `keyterms`, sent as multipart (`model` goes in the header and wins over a `model` header in `requestOptions`). JS uses `ignore_timestamps` (the inverse of Python's `include_timestamps`). From `fish-audio` 0.10.0 the SDK sends `false` by default, so the result has word-level `segments` (and `speaker_turns` on the Pro models unless `diarize` is `false`); pass `true` to leave them out. The server default, which older SDK versions get, is `true`.

In Node.js, the built-in `fetch` that the SDK uses stops waiting for response headers after 300 s, whatever `timeoutInSeconds` says (the call fails with `FishAudioTimeoutError`). For long Pro recordings, raise that limit once at startup with the `undici` package (`undici@7` runs on Node.js 20.18.1+; `undici@8` needs Node.js 22.19+ and fails at import on older versions):

```ts
import { Agent, setGlobalDispatcher } from "undici"; // npm install undici@7

setGlobalDispatcher(
  new Agent({ headersTimeout: 900_000, bodyTimeout: 900_000 })
);
```

`STTResponse` types `{ text, duration, segments }`, from `fish-audio` 0.4.0 `request_id?` (on Pro), and from 0.6.0 `speaker_turns?` (on Pro). `language?` and `language_code?` are typed from 0.18.0; on an older version the body has them too, but the type does not.

```ts
for (const turn of result.speaker_turns ?? []) {
  console.log(`${turn.speaker} [${turn.start}-${turn.end}] ${turn.text}`);
}
console.log(result.language_code);
```

## Python realtime: `asr.stream_websocket`

`client.asr.stream_websocket(audio_stream, **options)` (`fish-audio-sdk` 1.5.0+) streams live 16-bit mono PCM over a WebSocket and yields events as they arrive. Send 20–40 ms chunks as you capture them. Guide: `https://docs.fish.audio/features/speech-to-text/realtime`.

```python
import wave

from fishaudio import FishAudio


def audio_chunks():
    with wave.open("speech.wav", "rb") as wav:  # 16-bit mono PCM, 16 kHz
        while chunk := wav.readframes(640):  # 40 ms
            yield chunk


client = FishAudio()
transcript, complete = [], False
# diarize=False leaves out the speaker labels; by default text starts with "<|speaker:0|>"
for event in client.asr.stream_websocket(
    audio_chunks(),
    model="transcribe-stream-2",
    sample_rate=16000,
    drafts=True,
    diarize=False,
):
    if event.type == "draft":  # live text of the open turn, not final
        print("...", event.text)
    elif event.type == "committed":  # final text of the turn
        transcript.append(event.text)
    elif event.type == "session_done":  # the server finished: nothing is missing
        complete = True
print(" ".join(transcript), "(complete)" if complete else "(partial)")
```

Async, with `AsyncFishAudio`: the audio source is an async iterable, the stream is opened with `async with`, read with `async for`, and its control methods are awaited:

```python
import asyncio
import wave

from fishaudio import AsyncFishAudio


async def audio_chunks():
    with wave.open("speech.wav", "rb") as wav:  # 16-bit mono PCM, 16 kHz
        while chunk := wav.readframes(640):  # 40 ms
            yield chunk
            await asyncio.sleep(0.04)  # a microphone yields in real time


async def main():
    transcript, complete = [], False
    async with AsyncFishAudio() as client:
        async with client.asr.stream_websocket(
            audio_chunks(),
            model="transcribe-stream-2",
            sample_rate=16000,
            diarize=False,
        ) as stream:
            async for event in stream:  # the connection opens on the first read
                if event.type == "session_started":
                    await stream.agent_speaking(False)  # control methods are coroutines
                elif event.type == "committed":
                    transcript.append(event.text)
                elif event.type == "session_done":
                    complete = True
            # to stop early instead: await stream.aclose() (leaving async with does it too)
    print(" ".join(transcript), "(complete)" if complete else "(partial)")


asyncio.run(main())
```

- Keyword options: `sample_rate`, `turn_detection`, `eager`, `drafts`, `diarize`, `terms`, `text_format`, `primary_speaker`, `language_hints` (these three 1.11.0+), `verbatim`, `diarization_mode` (these two 1.20.0+), `config` (an `ASRRealtimeConfig`), `model` (default `"transcribe-stream-2"` from 1.12.0; `"transcribe-stream-1"` before), `ws_options`. `text_format`, `primary_speaker`, `verbatim`, `diarization_mode` and `language_hints` are `transcribe-stream-2` only. `diarization_mode="pro"` (better separation of several speakers) costs $0.06 more per session hour from when it is on, with `diarize` not `False`, to the end of the session. The audio settings (`pcm_s16le`, `sample_rate`, 1 channel) are always sent; an optional field you do not pass is not sent.
- Control methods: open the stream as a context manager (`with client.asr.stream_websocket(...) as stream:`) and call `finalize()`, `agent_speaking()`, `add_context()`, `configure()`, `keepalive()`, `send()`, `close()`. They work once the session is open (after the first event; before that they raise `WebSocketError`). On `AsyncFishAudio` they are coroutines (`await stream.finalize()`), and `close()` is `await stream.aclose()`.
- Errors: a recoverable problem is an `error` event and the session goes on, except after `server_restarting`: the connection then closes, so open a new session. A session that fails raises `ASRRealtimeError` (`.error_type`, `.code`, `.request_id`, `.close_code`), a lost connection `WebSocketConnectionError`, a refused handshake the status class (`AuthenticationError`, ...). A connection closed before `session_done` raises `ASRRealtimeError` with `close_code`. A loop you stop yourself (leaving it, `close()`/`aclose()`, a time limit) ends without an error and keeps only what arrived: treat the transcript as complete only when `session_done` arrived.

## JavaScript realtime: `speechToText.convertRealtime`

`client.speechToText.convertRealtime(request, audioStream, requestOptions?)` (`fish-audio` 0.2.0+, **Node.js only**) streams live 16-bit little-endian mono PCM to `transcribe-stream-2` (the default from `fish-audio` 0.9.0; `transcribe-stream-1` before) over a WebSocket and returns a `RealtimeSTTStream` **synchronously** (no `await`). Iterate it with `for await`; events are narrowed by `type`, and their fields are the protocol's snake_case names. Guide: `https://docs.fish.audio/features/speech-to-text/realtime`.

```ts
import { createReadStream } from "node:fs";
import { FishAudioClient } from "fish-audio";

const client = new FishAudioClient();

// 16 kHz PCM, 40 ms (1280 bytes) per chunk. A microphone yields chunks as it captures them.
async function* audioChunks() {
  yield* createReadStream("speech.pcm", { highWaterMark: 1280 });
}

const stream = client.speechToText.convertRealtime(
  { model: "transcribe-stream-2", sample_rate: 16000, drafts: true, diarize: false },
  audioChunks()
);
for await (const event of stream) {
  if (event.type === "draft")
    console.log("...", event.text); // not final
  else if (event.type === "committed") console.log(event.text); // final text of the turn
}
```

- `request` (`{}` is valid): `sample_rate` (8000, 12000, 16000 default, 22050, 24000, 32000, 44100, 48000), `turn_detection` (`"auto"` default, `"vad"`, `"manual"`, or `{ mode, eager, silence_timeout_ms }`), `eager`, `drafts`, `diarize` (server default `true`: text starts with `<|speaker:0|>`), `terms`, `text_format`, `primary_speaker`, `language_hints` (these three `transcribe-stream-2` only, 0.8.0+), `verbatim`, `diarization_mode` (`"standard"` or `"pro"`, which with `diarize` not `false` costs $0.06 more per session hour, from when it is on to the end of the session; these two `transcribe-stream-2` only, 0.19.0+), `results`, `context`, `client_reference_id`, `model` (`transcribe-stream-2` or `transcribe-stream-1`). Top-level `eager`/`drafts`/`diarize`/`terms` win over the nested objects.
- `audioStream`: `Iterable` or `AsyncIterable` of `Buffer` / typed array / `ArrayBuffer` chunks (20–40 ms each). A control message object in it is sent at that position. The session ends with `session_done` once the source is exhausted.
- `requestOptions`: `abortSignal` (ends the session; the loop throws the signal's reason), `timeoutInSeconds` (opening the connection, default 30), and from 0.4.0 `headers` (sent on the WebSocket handshake). See `https://docs.fish.audio/api-reference/sdk/javascript/api-reference#request-options`.
- Events: `session_started`, `speech_start`, `user_turn_taken`, `draft`, `eager_end_of_turn`, `turn_resumed`, `user_backchannel`, `committed` (`text`, `user_turn`, `reason`, `audio_start_ms`, `audio_end_ms`; exactly one per turn), `vad`, `eot_prob`, `configured`, `progress`, `error` (recoverable only; after `server_restarting` the connection closes, so open a new session), `session_done`.
- Control methods: `finalize()`, `agentSpeaking(boolean)`, `addContext(items, { resetHistory? })`, `configure(update)`, `keepalive()` (the SDK sends none; a session closes after 30 s without client messages), `send(message)`, `close()`.
- Errors thrown from the loop: `RealtimeSTTError` (session failed or connection lost; `errorType`, `statusCode`, `requestId`, `closeCode`, `recoverable`), the status class (`UnauthorizedError`, and from 0.10.0 `PaymentRequiredError`, `TooManyRequestsError`, ...; before, a plain `FishAudioError`) with `statusCode` when the handshake is refused, or the audio source's own error.
- Stopping: a loop you stop yourself ends without an error and keeps only what arrived, so treat the transcript as complete only when `session_done` arrived. Leaving the loop or `close()` closes the connection and calls `return()` on the source's iterator without awaiting it. An async generator blocked on a read is not interrupted by that, so race its read against an `AbortSignal`, release the device in its `finally`, and abort the signal in a `finally` around the loop. Full pattern: `https://docs.fish.audio/api-reference/sdk/javascript/api-reference#close-the-session-and-stop-the-audio-source`.

## Limits and formats (both SDKs)

- The Pro models (`transcribe-2-pro`, `transcribe-1-pro`) accept recordings up to 60 minutes (longer returns 400 `audio_too_long`). Send long recordings as compressed audio (MP3, Opus, or AAC); a request that is too large returns 413. Send a whole conversation as one file: speaker labels are consistent within one response, not across requests.
- Processing time grows with the length of the recording, and long Pro model requests can take several minutes. Raise the SDK timeout for long recordings (the examples use 900 s; the defaults are in [errors](errors.md)), and in Node.js also raise the `fetch` header limit shown above.
- The Pro models accept WAV, MP3, AAC (including M4A/MP4), FLAC, Ogg (Opus or Vorbis), WebM/Matroska, and MOV, including browser recordings, and use the first audio track of a video file. AIFF, CAF, WMA, AMR, AC-3, and raw (headerless) PCM return 400.
- If you use `transcribe-1`: it is designed for short recordings, up to 50 MiB per request; keep MP3 and Opus files under 25 MiB. For recordings longer than a few minutes, use `transcribe-2-pro`. It accepts WAV, MP3, AAC (including M4A/MP4), FLAC, and Ogg (Opus or Vorbis); for other formats, such as a browser's WebM recording, use `transcribe-2-pro`.
