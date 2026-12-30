---
name: fish-audio-migrate-openai
description: Move an app's OpenAI text to speech to Fish Audio, keeping the OpenAI SDK. Use when the user wants to replace OpenAI TTS or keep an app speaking after `tts-1`, `tts-1-hd` and `gpt-4o-mini-tts` shut down on January 6, 2027. Covers `audio.speech.create`, `POST /v1/audio/speech` and frameworks that call them. For new Fish Audio code use `fish-audio-sdk` or `fish-audio-api` instead.
---

# Migrate OpenAI text to speech to Fish Audio

Fish Audio serves the OpenAI speech endpoint at `https://api.fish.audio/compat/v1`. The app keeps the `openai` package and its functions; the client and the options of each speech call change.

This skill holds what the edits need. The guide has the rest, such as errors and frameworks: `https://docs.fish.audio/developer-guide/compat/migrate-from-openai.md`.

## 1. Find every speech call

Search the whole project, tests and config included, for `audio.speech`, `audio/speech`, `tts-1`, `gpt-4o-mini-tts`, `OPENAI_BASE_URL`, framework speech calls (`openai.speech(`, `generateSpeech`, `openai.TTS(`, `OpenAITTS`, an `openai` TTS provider in config), and the project's own wrappers around them. Keep only calls that reach OpenAI: the same SDK can point at another provider, and that branch stays as it is. Trace where each model, voice, format and speed value comes from: a literal, an environment variable, a config file, a database or a user's choice.

Done when each speech call is on a list with its file, line and option values, and every other OpenAI call (chat, embeddings, images, transcription, Realtime) is on a second list that stays as it is.

## 2. Point speech at Fish Audio

Give speech its own client. The existing OpenAI client, its key and any `OPENAI_BASE_URL` keep serving the second list; drop the old client only when nothing uses it any more. The samples show the client and the options: keep the app's own way of building the request and reading the audio, streamed or not, except where section 3 changes it (`sse` events, a new format, `wav` length).

Four rules:

- `FISH_API_KEY` stays on a server. If speech is called from a browser or mobile app, move the call behind the app's own backend.
- Create the speech client on first use, so that a missing `FISH_API_KEY` stops only the calls that moved. A script whose every run makes a moved call can create it at the top, as below.
- Add no automatic fallback to OpenAI around a moved call. If the app already has one, leave it and name it in the report.
- A framework (Vercel AI SDK, LiveKit, Pipecat, LangChain) builds the request itself. Set the base URL, key and options through its OpenAI provider under its own names, and stop with an error when `FISH_API_KEY` is missing: many providers fall back to `OPENAI_API_KEY`. Then read the installed provider's code and confirm that the request carries every option in the table below and no `stream_format: "sse"`. If it cannot, make that call with the `openai` package instead, or leave it on OpenAI and report it.

```python
import os

from openai import OpenAI

# Hannah, a public English voice. More voices: https://fish.audio/discovery/
FISH_VOICE_ID = "9a9cf47702da476aa4629e2506d4a857"

speech_client = OpenAI(
    base_url="https://api.fish.audio/compat/v1",
    api_key=os.environ["FISH_API_KEY"],
)

with speech_client.audio.speech.with_streaming_response.create(
    model="fish-audio/s3-pro",
    voice=FISH_VOICE_ID,
    response_format="mp3",
    input="Hello from Fish Audio!",
) as response:
    response.stream_to_file("speech.mp3")
```

```js
import OpenAI from "openai";

// Hannah, a public English voice. More voices: https://fish.audio/discovery/
const FISH_VOICE_ID = "9a9cf47702da476aa4629e2506d4a857";

// Without this check, the SDK would send OPENAI_API_KEY to Fish Audio.
if (!process.env.FISH_API_KEY) throw new Error("Set FISH_API_KEY.");
const speechClient = new OpenAI({
  baseURL: "https://api.fish.audio/compat/v1",
  apiKey: process.env.FISH_API_KEY,
});

const speech = await speechClient.audio.speech.create({
  model: "fish-audio/s3-pro",
  voice: FISH_VOICE_ID,
  response_format: "mp3",
  input: "Hello from Fish Audio!",
});
```

```bash
# Hannah, a public English voice. More voices: https://fish.audio/discovery/
FISH_VOICE_ID="9a9cf47702da476aa4629e2506d4a857"

# --fail: an error is not saved as speech.mp3
curl --fail https://api.fish.audio/compat/v1/audio/speech \
  -H "Authorization: Bearer $FISH_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model": "fish-audio/s3-pro", "voice": "'"$FISH_VOICE_ID"'", "response_format": "mp3", "input": "Hello from Fish Audio!"}' \
  --output speech.mp3
```

Add `FISH_API_KEY` by name, without a value, wherever the project documents or passes its environment (`.env.example`, README, deployment config). The user creates the key on the [API Keys page](https://fish.audio/app/api-keys?utm_source=docs&utm_medium=agent&utm_content=skill-fish-audio-migrate-openai) and sets it.

## 3. Set the options of each call

| In the call | Write |
| --- | --- |
| `model`, any OpenAI name | `fish-audio/s3-pro` |
| `voice`, any OpenAI name, `alloy` included, or empty | `FISH_VOICE_ID`, defined once. Every OpenAI voice becomes this one; the user picks others later |
| no `response_format` | `mp3`: OpenAI's default, but raw PCM here |
| `mp3`, `wav`, `opus`, `stream_format: "audio"` | Keep |
| `pcm` | Keep, and with `pcm` (or `wav` whose samples go to a fixed 24 kHz player), add `sample_rate` 24000 to match OpenAI: in Python `extra_body={"sample_rate": 24000}`, in Node and JSON an ordinary field (if TypeScript refuses it, with `// @ts-expect-error` on the line above) |
| `instructions` | Remove. Carry a tone over as a short cue at the start of `input`, such as `[cheerful] Your order shipped today!` |
| `speed` from 0.5 to 2.0 | Keep |
| `speed` outside that range | Refused with a 400. The nearest limit, 0.5 or 2.0 |
| `aac`, `flac` | Refused with a 400. `mp3` for `aac`, `wav` for `flac`; change the file name, content type and any decoder setting with it |
| `stream_format: "sse"` | Refused with a 400. `"audio"`, and read the raw audio bytes where the app parsed events |
| anything not in this table | Look it up in the guide. If the guide does not settle it, leave the call on OpenAI and report it |

When a value is chosen at runtime (an environment variable, a config file, a user's saved choice), check every value it can take:

- **Voice:** resolve it where the Fish request is built and leave the stored setting as it is, since other OpenAI calls may read it. A Fish voice ID, 32 hexadecimal characters, passes through; any other value, such as `coral` or an empty one, gives `FISH_VOICE_ID`.
- **Format or speed:** apply the table to the value where the Fish request is built. Every such request goes to Fish, never back to OpenAI.

If the app uses different voices to tell speakers apart, ask the user for a voice ID for each. Without an answer, use `FISH_VOICE_ID` for each speaker that has no Fish voice ID yet, and put that first in the report.

`wav` responses carry a placeholder length in the header. Code that reads the duration from the header must use the byte count, or remux the file (`ffmpeg -i in.wav -c copy out.wav`).

Text in `[square brackets]` is read as a cue and not spoken. Clean every `input` where the Fish request is built, fixed texts and a language model's reply included: turn a Markdown link `[text](address)` into `text`, then remove any other square brackets and keep the words. Skip the call when no letters or digits are left. A cue of your own goes on after that.

Done when every speech call on the list is either changed by this table or marked as staying on OpenAI with its reason.

## 4. Check

1. Mock the new client in tests too, beside the mocks for calls that stay on OpenAI. Then run the project's type check and the tests that call no live API, with `FISH_API_KEY` and `OPENAI_API_KEY` set to dummy values.
2. Ask the user before anything makes a real clip, live tests included: `fish-audio/s3-pro` is billed to their API credit, and it needs `FISH_API_KEY` set. On a yes, run each kind of migrated call once with its real code path and a short text, with any speech cache and any existing fallback off, so that only Fish can answer. If the app caches speech, tell the user that old clips stay as long as its cache keeps them.
3. Check the audio, not only the exit code; if the app streams it, save the bytes of one run. For every format but `pcm`, `file` or `ffprobe` must report the format its extension names. The length must fit the text: about 3 to 5 seconds for ten English words at normal speed. `pcm` has no header: its length is bytes / 48,000 seconds at 24 kHz, and the player must be set to the rate that the request asks for.

Say in the report which of these ran, which failed and which were skipped.

## 5. Report

- **Moved:** each call, by file and line.
- **Changed or dropped:** each voice that became Hannah, each `instructions` text and the cue that replaced it, and any other option that changed, such as a limited `speed` or a new format.
- **Still on OpenAI:** each speech call with its reason. Those on `tts-1`, `tts-1-hd` or `gpt-4o-mini-tts` stop working on January 6, 2027. Name any existing fallback to OpenAI here: it hides failed Fish calls until that date, and fails itself after it. Name the non-speech calls in one line.
- **For the user:** set `FISH_API_KEY` where the app runs, with the `tts:write` scope if the key is scoped and API credit in the account (without them the call fails with 403 or 402), and choose voices at `https://fish.audio/discovery/`.
