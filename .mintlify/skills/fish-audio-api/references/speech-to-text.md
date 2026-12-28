# Speech to text: `POST /v1/asr`

Synchronous: one audio file per request, and the JSON response arrives when the whole file has been transcribed.

Use `transcribe-2-pro`, the recommended model, and select it with the `model` header on every request. This page describes the Pro models, `transcribe-2-pro` and `transcribe-1-pro`, which take the same fields and return the same response format; `transcribe-2-pro` adds `text_format`, `verbatim`, and `keyterms` and passes the `language` hint to the model; see "If you use `transcribe-2-pro`". For the differences on `transcribe-1`, see "If you use `transcribe-1`" at the end of this page.

Guide: `https://docs.fish.audio/features/speech-to-text`.

Headers:

- `Authorization: Bearer <FISH_API_KEY>` (required).
- `model: transcribe-2-pro` (recommended): the same kinds of recordings and the same response format as `transcribe-1-pro`, plus `text_format`, `verbatim`, and `keyterms`, and the `language` hint is passed to the model. Write it exactly, in lowercase: a misspelled value such as `transcribe-2` or `transcribe-2pro` is served and billed as `transcribe-1` through December 31, 2026, which ignores `text_format`, `verbatim`, and `keyterms`; from January 1, 2027, it is served and billed as `transcribe-2-pro`.
- `model: transcribe-1-pro`: the previous Pro model. Recordings up to 60 minutes, including multi-speaker conversations, with speaker markers, `speaker_turns`, and emotion and vocal-event cues. Write the value exactly, in lowercase. The header is optional, but a missing or unrecognized value (for example `Transcribe-1-Pro` or `transcribe-1pro`) is served and billed as `transcribe-1` through December 31, 2026, and as `transcribe-2-pro` from January 1, 2027; no error is returned. If you expected Pro but `text` has no speaker markers and you did not send `diarize=false`, check the header. `model` is a header only; a `model` form field is ignored.
- Body encoding: `multipart/form-data` (let the HTTP client set `Content-Type` and the boundary) or `Content-Type: application/msgpack`. Base64-encoded audio in a JSON body is not supported: such a request returns 400 `invalid_audio`.

Request fields (the same names in multipart and MessagePack):

| Field | Default | Notes |
| --- | --- | --- |
| `audio` | — (required) | Exactly one audio file: a multipart file part, or MessagePack `bin`. The format is read from the bytes, not the file name. |
| `language` | unset | Optional hint, such as `en`, `zh`, or `ja`. On `transcribe-1-pro`, a lowercase ISO 639-1 code; detection still runs, and the hint does not force the transcript language. On `transcribe-2-pro`, see "If you use `transcribe-2-pro`". |
| `ignore_timestamps` | `true` | `false` returns word-level `segments` and, unless `diarize=false`, `speaker_turns`; it adds processing time. Multipart: any value other than `true` (case-insensitive), including `1` or an empty value, means `false`. MessagePack: a boolean. |
| `tag_audio_events` | `true` | `false` removes bracketed cues such as `[laughter]` or `[高兴]` from `text` and `speaker_turns`. Timestamps, `duration`, and billing do not change. |
| `diarize` | `auto` | `auto` or `true`: return `speaker_turns` when timestamps are requested. `false`: omit `speaker_turns` and the speaker markers in `text`; the rest of the transcript does not change. |
| `num_speakers` | unset | Expected number of speakers, an integer ≥ 1. A best-effort hint that may have no effect on short recordings. Cannot be combined with `min_speakers` or `max_speakers`. |
| `min_speakers`, `max_speakers` | unset | Bounds on the number of speakers, integers ≥ 1, with `min_speakers` ≤ `max_speakers`. Same best-effort rule. |
| `text_format` | `written` | `transcribe-2-pro` only. `written`: numbers, dates, times, and amounts in digits and symbols (`3:30`, `20%`). `spoken`: in words, as said (`twenty-five dollars`). |
| `verbatim` | `true` | `transcribe-2-pro` only. `true` keeps filler words, stutters, repetitions, and false starts. `false` leaves out filler sounds, stutters, accidental repetitions, and short false starts; it only removes words, never rewords, and keeps meaningful words and short replies such as `Mm-hmm`. |
| `keyterms` | unset | `transcribe-2-pro` only. Up to 128 words or short phrases for the transcript to spell as listed. Multipart: repeat the field once per term. MessagePack: an array of strings. Rules under "If you use `transcribe-2-pro`". |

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
- `request_id`: Unique ID for the request, also in the Pro models' error bodies and in the `x-request-id` response header. Include it when you contact support.
- `speaker_turns`: Present only when `ignore_timestamps=false` and `diarize` is not `false`. Turns in the order they occur (when no speech was found, `[]` or turns with only cues such as `[noise]`), each `{ speaker: "speaker:N", text, start, end }`. `N` matches the `<|speaker:N|>` marker in `text`; labels identify speakers within one response only. Turn `text` has no markers and keeps cues unless `tag_audio_events=false`. If `segments` is empty, turn times are approximate and can cover the whole recording. Consecutive turns can have the same speaker; do not assume turns are contiguous or non-overlapping. Prefer `speaker_turns` over parsing `text`.

`language` and `language_code` are omitted, never `null`. Do not depend on the order of keys in the JSON.

## curl

```bash
curl --fail-with-body --request POST https://api.fish.audio/v1/asr \
  --header "Authorization: Bearer $FISH_API_KEY" \
  --header "model: transcribe-2-pro" \
  --form "audio=@input.wav" \
  --form "ignore_timestamps=false"
```

## Python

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

## Node.js (fetch)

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

## If you use `transcribe-2-pro`

Send `model: transcribe-2-pro`. Everything above applies, including the response, limits, formats, and errors, with these additions:

- `text_format`, `verbatim`, and `keyterms` (see the fields table) apply to the whole recording and do not change the price.
- `verbatim=false`: the model decides what counts as a filler or a false start, so it can occasionally leave one in or remove a short word that was meant.
- `text_format=spoken` is not always followed when `keyterms` is also sent: numbers can come back in digits. For spoken numbers, send no key terms.
- `keyterms` rules, each a 400 `invalid_parameter` whose `message` names the rule and, when a single term breaks it, that term's index (`keyterms[3]`, from 0), never the term: at most 128 terms, repeats counted; each term at most 50 characters and 8 space-separated words after trimming and collapsing whitespace, and not empty; no ASCII comma, none of `\ < > [ ] { }`, no control or invisible formatting characters (tabs, line breaks; U+200C and U+200D are accepted); not starting with `style:`, `format:`, `verbatim:`, `tags:`, `language hint:`, or `glossary:` in any case; a repeated term is used once, but two that differ only in case or width are refused; all the terms together must fit in 1024 tokens: long Chinese or Japanese terms reach that well before 128 terms (at about 32 to 37 terms of 32 characters each), and the refusal then says the terms are too long in total for the 1024-token limit, with the token count; send fewer or shorter terms. List only terms likely to be spoken: an unsaid term can occasionally appear in the transcript. Use key terms with speech in Chinese, Japanese, English, Korean, Spanish, French, German, Portuguese, or Italian.
- In curl, send each term with `--form-string "keyterms=..."` so a term starting with `@` is not read as a file.
- `language`: the hint is passed to the model and guides the transcription; send it when you know the language. It can be an ISO 639-1 or 639-3 code, an English name, or a locale such as `pt-BR`, in any case. An unrecognized hint (for example `auto`) is ignored, never an error. The model recognizes hints for Albanian, Arabic, Armenian, Assamese, Azerbaijani, Bengali, Bosnian/Croatian/Serbian, Chinese, Czech, Danish, Dutch, English, French, German, Greek, Gujarati, Hebrew, Hindi, Indonesian, Italian, Japanese, Kannada, Korean, Malayalam, Marathi, Odia, Persian, Polish, Portuguese, Punjabi, Russian, Sinhala, Spanish, Tagalog (Filipino), Tamil, Telugu, Thai, Turkish, Urdu, Uzbek, and Vietnamese. A recognized hint is reported as the response's `language` and `language_code` (`pt` for `pt-BR`) when the transcript agrees with it (no language detected, the hint's language detected, or, for a language detection cannot identify, the transcript mostly in that language's script); otherwise the detected language is reported (Chinese speech sent `ja` returns `Chinese` / `zh`). A wrong hint can still change the transcript, and one in the same script as the speech is not always caught (English sent `az` can return `Azerbaijani`), so send the language actually spoken. For `bs`, `hr`, and `sr`, `language` is `Bosnian/Croatian/Serbian` and `language_code` is the code sent.

## If you use `transcribe-1`

`transcribe-1` is for general transcription of short recordings, and through December 31, 2026 it serves every request whose `model` header is missing or not an exact match; from January 1, 2027, `transcribe-2-pro` serves those requests. It differs from `transcribe-1-pro` as follows:

- Fields: send only `audio`, `language`, and `ignore_timestamps`. The other fields apply to the Pro models; send them only with `model: transcribe-1-pro` or `model: transcribe-2-pro`.
- Response: rely only on `text`, `duration`, `segments`, and, when the language is known, `language` and `language_code`.
- Errors: rely only on `status` and `message`.
- Limits: up to 50 MiB per request; keep MP3 and Opus files under 25 MiB. A request over the size limit returns 413 or 400. For recordings longer than a few minutes, use `transcribe-2-pro`. A long request can fail with 503 when it exceeds the processing-time limit; retry, and if it keeps failing, use `transcribe-2-pro` or split the audio.
- Formats: WAV, MP3, AAC (including M4A/MP4), FLAC, and Ogg (Opus or Vorbis). For other formats, such as a browser's WebM recording, use `transcribe-2-pro`.
