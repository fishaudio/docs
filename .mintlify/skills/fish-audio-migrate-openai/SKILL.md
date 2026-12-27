---
name: fish-audio-migrate-openai
description: Move an app's OpenAI text to speech to Fish Audio, keeping the OpenAI SDK. Use when the user wants to replace OpenAI TTS or keep an app speaking after `tts-1`, `tts-1-hd` and `gpt-4o-mini-tts` shut down on January 6, 2027. Covers `audio.speech.create`, `POST /v1/audio/speech` and frameworks that call them. For new Fish Audio code use `fish-audio-sdk` or `fish-audio-api` instead.
---

# Migrate OpenAI text to speech to Fish Audio

Fish Audio serves the OpenAI speech endpoint at `https://api.fish.audio/compat/v1`. The app keeps the `openai` package, its functions and its result handling; only the client and the options of each speech call change.

This skill holds what the edits need. The guide has the rest, such as errors and frameworks: `https://docs.fish.audio/developer-guide/compat/migrate-from-openai.md`.

## 1. Find every speech call

Search the whole project, tests and config included, for `audio.speech`, `audio/speech`, `tts-1`, `gpt-4o-mini-tts`, `OPENAI_BASE_URL`, and the project's own wrappers around them. Trace where each model, voice, format and speed value comes from: a literal, an environment variable, a config file, a database or a user's choice.

Done when each speech call is on a list with its file, line and option values, and every other OpenAI call (chat, embeddings, images, transcription, Realtime) is on a second list that stays as it is.

## 2. Point speech at Fish Audio

Give speech its own client. The existing OpenAI client, its key and any `OPENAI_BASE_URL` keep serving the second list; drop the old client only when nothing uses it any more. The samples show the client and the options: keep the app's own way of building the request and reading the audio, streamed or not.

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

Add `FISH_API_KEY` by name, without a value, wherever the project documents or passes its environment (`.env.example`, README, deployment config). The user creates the key at `https://fish.audio/app/api-keys` and sets it.

## 3. Set the options of each call

| In the call | Write |
| --- | --- |
| `model`, any OpenAI name | `fish-audio/s3-pro` |
| `voice`, any OpenAI name, `alloy` included, or empty | `FISH_VOICE_ID`, defined once. Every OpenAI voice becomes this one; the user picks others later |
| no `response_format` | `mp3`: OpenAI's default, but raw PCM here |
| `mp3`, `wav`, `opus` | Keep |
| `pcm` | Keep, and add `sample_rate` 24000 to match OpenAI: in Python `extra_body={"sample_rate": 24000}`, in Node and JSON an ordinary field (in TypeScript, with `// @ts-expect-error` on the line above) |
| `instructions` | Remove. Carry a tone over as a short cue at the start of `input`, such as `[cheerful] Your order shipped today!` |
| `speed` from 0.5 to 2.0 | Keep |
| `aac`, `flac`, `stream_format: "sse"`, or `speed` outside that range | Refused with a 400. Leave the call on OpenAI and report it |
| anything not in this table | Look it up in the guide. If the guide does not settle it, leave the call on OpenAI and report it |

Where a setting supplies the voice (an environment variable, a config file, a user's saved choice), keep the setting and let it hold a Fish voice ID. An empty value or an OpenAI name in it becomes `FISH_VOICE_ID`: `alloy`, `ash`, `ballad`, `cedar`, `coral`, `echo`, `fable`, `marin`, `nova`, `onyx`, `sage`, `shimmer`, `verse`.

Done when every speech call on the list is either changed by this table or marked as staying on OpenAI with its reason.

## 4. Check

1. Run the project's own type check and tests.
2. Ask the user before making a real clip: `fish-audio/s3-pro` is billed to their API credit, and it needs `FISH_API_KEY` set. On a yes, run each kind of migrated call once with its real code path and a short text.
3. Check each file, not only the exit code. `file` or `ffprobe` must report the format its extension names, and the length must fit the text: about 3 to 5 seconds for ten words.

Without a key or a yes, say in the report that no clip was made.

## 5. Report

- **Moved:** each call, by file and line.
- **Changed or dropped:** each voice that became Hannah, each `instructions` text and the cue that replaced it, and any other option that changed.
- **Still on OpenAI:** each speech call with its reason, and that it stops working on January 6, 2027. Name the non-speech calls in one line.
- **For the user:** set `FISH_API_KEY` where the app runs, and choose voices at `https://fish.audio/discovery/`.
