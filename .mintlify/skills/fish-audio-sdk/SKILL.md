---
name: fish-audio-sdk
description: Write Python, JavaScript/TypeScript (Node.js) or Go code with the official Fish Audio SDKs for text to speech, streaming speech from an LLM, speech to text (recordings and live audio), voice cloning, and choosing a voice or model. Use when an app, script or server in one of these languages needs Fish Audio, or when code imports `fishaudio`, `fish-audio` or `fish-audio-go`. For curl, other languages, raw HTTP/WebSocket requests, or designing a new voice from a text description (no SDK has a method for it) use `fish-audio-api` instead.
---

# Fish Audio SDKs

| Language | Install | Import | Needs |
| --- | --- | --- | --- |
| Python | `pip install fish-audio-sdk` | `from fishaudio import FishAudio` | Python 3.9+ |
| JavaScript / TypeScript | `npm install fish-audio` | `import { FishAudioClient } from "fish-audio"` | Node.js 20+ |
| Go | `go get github.com/fishaudio/fish-audio-go` | `fishaudio "github.com/fishaudio/fish-audio-go"` | Go 1.22+ |

This skill describes `fish-audio-sdk` 1.23, `fish-audio` 0.23 and `fish-audio-go` 1.18. If a project pins an older version, upgrade it, or read the version notes in the references. The Python package also ships an older `fish_audio_sdk` module: use only `fishaudio`.

## References

Read the reference for your task before you write code. **For Go, read [references/go.md](references/go.md)**; the others cover Python and JavaScript.

| Task | Read |
| --- | --- |
| Go: speech, streaming, transcription, voices, errors | [references/go.md](references/go.md) |
| Install, API key, playback, checking a key | [references/installation.md](references/installation.md) |
| Speech from text: parameters, formats, HTTP streaming, word timestamps | [references/text-to-speech.md](references/text-to-speech.md) |
| Speech while the text is still arriving, such as an LLM stream | [references/websocket.md](references/websocket.md) |
| Transcribe a recording or live audio | [references/speech-to-text.md](references/speech-to-text.md) |
| Clone, find, update or delete a voice | [references/voice-cloning.md](references/voice-cloning.md) |
| Exceptions, retries, timeouts | [references/errors.md](references/errors.md) |
| Design a voice from a text description | No SDK method: call `POST /v1/voice-design` over HTTP, as in "Voice Design" of the `fish-audio-api` skill: `https://raw.githubusercontent.com/fishaudio/docs/main/.mintlify/skills/fish-audio-api/references/voices.md` |

If a reference file is not installed next to this one, fetch it from `https://raw.githubusercontent.com/fishaudio/docs/main/.mintlify/skills/fish-audio-sdk/` plus its path, for example `https://raw.githubusercontent.com/fishaudio/docs/main/.mintlify/skills/fish-audio-sdk/references/errors.md`.

For anything not covered here, start at `https://docs.fish.audio/llms.txt` and add `.md` to a docs page URL to read it as Markdown. Shell scripts and CI can use the `fa` command: `https://docs.fish.audio/cli/quickstart.md`.

## MCP servers

When a Fish Audio MCP server is connected, prefer its tools for work that is not code:

- **Account server** (`search_voices`, `text_to_speech`, `speech_to_text`, `create_voice_clone` after the permission step below): choose a voice with `search_voices` and put its ID in the code. When the user wants one audio file or transcript and no code, call the tool instead of writing a script; `text_to_speech` with `dry_run: true` returns a quote first.
- **Docs server** (`search_fish_audio`, `query_docs_filesystem_fish_audio`): look up what this skill does not cover.

When none is connected, carry on without it: list voices with the SDK and read the docs by URL.

## Quick start

All three clients read the key from `FISH_API_KEY`. Get one at `https://fish.audio/app/api-keys` and never write it into source.

```python
from fishaudio import FishAudio
from fishaudio.utils import save

client = FishAudio()
audio = client.tts.convert(text="Hello from Fish Audio!", model="s3-pro")  # bytes
save(audio, "output.mp3")
```

Async Python has the same methods on `AsyncFishAudio`: `async with AsyncFishAudio() as client: audio = await client.tts.convert(...)`.

```ts
import { writeFile } from "node:fs/promises";
import { FishAudioClient } from "fish-audio";

const client = new FishAudioClient();
const audio = await client.textToSpeech.convert(
  { text: "Hello from Fish Audio!" },
  "s3-pro" // the model is the second positional argument, not an option
);
await writeFile("output.mp3", audio); // a ReadableStream
```

```go
package main

import (
	"context"
	"log"
	"os"

	fishaudio "github.com/fishaudio/fish-audio-go"
)

func main() {
	client := fishaudio.NewClient()
	defer client.Close()

	audio, err := client.TTS.Convert(context.Background(), &fishaudio.ConvertParams{
		Text:  "Hello from Fish Audio!",
		Model: fishaudio.ModelS3Pro,
	})
	if err != nil {
		log.Fatal(err)
	}
	if err := os.WriteFile("output.mp3", audio, 0o644); err != nil {
		log.Fatal(err)
	}
}
```

## Models and cost

| Use | Model |
| --- | --- |
| Speech, default choice | `s3-pro` |
| Speech while testing or prototyping | `s3-pro-free`: the same model at $0 under fair-use limits. Accepts only the default speed and volume, and runs `"low"` latency as `"balanced"` |
| Speech you direct like an actor | `drama-3` |
| Transcribe a recording | `transcribe-2-pro` |
| Transcribe live audio | `transcribe-stream-2` |

- Pass the model on every speech and transcription call: older SDK releases default to other models. A recording sent without one runs on `transcribe-1`, which is deprecated and retires on December 31, 2026; those requests are then served by `transcribe-2-pro`.
- `s2.1-pro` and `s2-pro` are earlier models. `s1` is deprecated: it retires on December 31, 2026, and is then served by `s3-pro` (`https://docs.fish.audio/developer-guide/models-pricing/migrate-from-s1.md`).
- Speech is billed per UTF-8 byte of text, tags included: an English letter is 1 byte, a Chinese, Japanese or Korean character 3. A pronunciation alias is billed as the text that replaces the word. `s3-pro` is $15 and `drama-3` $50 per million bytes. Current prices, transcription prices and limits: `https://docs.fish.audio/developer-guide/models-pricing/pricing-and-rate-limits.md`. State the expected cost before you generate a large amount of speech.

## Voices

Any public voice, or a trained voice of the user's own, works as `reference_id` (Go: `ReferenceID`). Without one, a default voice speaks. Search the public library in code:

```python
page = client.voices.list(title="narration", language=["en"], page_size=10)
for voice in page.items:
    print(voice.id, voice.title, voice.languages, voice.tags)
```

## Expression

Control delivery inside the text; there is no separate parameter.

- **`[bracket]` cues** on `s3-pro`, `s3-pro-free`, `drama-3`, `s2.1-pro` and `s2-pro`: a direction in your own words, placed where the delivery should change. `[whispering nervously] Is anyone there?`
- **Paired tags** on `s3-pro`, `s3-pro-free` and `drama-3` change only the words they wrap: `<whisper>`, `<emphasis>`, `<soft>`, `<fast>`, `<slow>`, `<stress>`, `<forceful>`. `I'm fine. <whisper>Go on without me.</whisper>`
- `(parentheses)` are the old `s1` syntax. The API does not convert them: rewrite `(happy)` as `[happy]`.

Cue list: `https://docs.fish.audio/developer-guide/core-features/emotions.md`.

## Voice cloning needs permission

Only clone a voice the user has permission to use: their own, or that of someone who gave written permission. Never clone a voice from the internet, a celebrity or a public figure without permission (`https://docs.fish.audio/features/voice-cloning/record-a-sample.md`).

Before you run code that clones (`voices.create`, `voices.ivc.create`, `Voices.Create`, or `references` / `References` on any speech call, realtime included) or call the MCP tool `create_voice_clone`, ask the user whose voice it is and whether they have that permission. Until they confirm, you can write the code, but do not run it and do not call the tool, and say what you are waiting for.

## Name map

The SDKs do not use the same names.

| Task | Python | JavaScript | Go |
| --- | --- | --- | --- |
| Client | `FishAudio()`, `AsyncFishAudio()` | `new FishAudioClient()` | `fishaudio.NewClient()` |
| Speech | `client.tts.convert(text=...)` → `bytes` | `client.textToSpeech.convert({ text }, model)` → stream | `client.TTS.Convert(ctx, &fishaudio.ConvertParams{})` → `[]byte` |
| Speech in chunks over HTTP | `client.tts.stream(...)` | the stream from `convert` | `client.TTS.Stream(ctx, &fishaudio.StreamParams{})` |
| Speech from arriving text | `client.tts.stream_websocket(chunks)` | `client.textToSpeech.convertRealtime(request, chunks, model)` | `client.TTS.StreamWebSocket(ctx, textChan, &fishaudio.StreamParams{}, nil)` |
| Speech with word times | `client.tts.convert_with_timestamps(...)` | `client.textToSpeech.convertWithTimestamps({ text }, model)` | `client.TTS.ConvertWithTimestamps(ctx, ...)` |
| Transcribe a recording | `client.asr.transcribe(audio=..., model=...)` | `client.speechToText.convert({ audio, model })` | `client.ASR.Transcribe(ctx, audio, &fishaudio.TranscribeParams{})` |
| Transcribe live audio | `client.asr.stream_websocket(chunks)` | `client.speechToText.convertRealtime(request, chunks)` | `client.ASR.StreamWebSocket(ctx, audioChan, ...)` |
| List voices | `client.voices.list()` | `client.voices.search()` | `client.Voices.List(ctx, ...)` |
| Create a voice (clone) | `client.voices.create(title=..., voices=[bytes])` | `client.voices.ivc.create({ title, voices: [File] })` | `client.Voices.Create(ctx, &fishaudio.CreateVoiceParams{Title: ..., Voices: ...})` |
| Get, update, delete a voice | `client.voices.get(id)`, `.update(id, ...)`, `.delete(id)` | the same | `client.Voices.Get(ctx, id)`, `.Update`, `.Delete` |
| Voice ID on the result | `voice.id` | `voice._id` | `voice.ID` |
| Credit balance | `client.account.get_credits()` | `client.user.get_api_credit()` | `client.Account.GetCredits(ctx, nil)` |
| Subscription package | `client.account.get_package()` | `client.user.get_package()` | `client.Account.GetPackage(ctx)` |

Also in the SDKs, documented on the site: voice agents (`https://docs.fish.audio/agents/sdk-quickstart.md`), one-time tokens for browsers and apps (`https://docs.fish.audio/developer-guide/getting-started/ephemeral-tokens.md`), and the Duplex API for voice conversations with your own LLM (`https://docs.fish.audio/features/duplex-api.md`). For names that are misread, use a pronunciation dictionary: `https://docs.fish.audio/developer-guide/core-features/fine-grained-control/pronunciation-dictionaries.md`.

## Gotchas

- **Retries differ.** Python and Go send speech and transcription once: add your own backoff for 429 and 5xx, and accept that a repeat can be billed twice. JavaScript already retries `textToSpeech.convert` and `speechToText.convert`. Details for every call: [references/errors.md](references/errors.md) and [references/go.md](references/go.md).
- **Python never raises `fishaudio.exceptions.ValidationError`.** A bad `TTSConfig` value raises pydantic's error before the request; a value the API refuses raises `BadRequestError`.
- **Unknown voice.** Text to speech answers an unknown `reference_id` with 400 `Reference not found`, not 404.
- **Times are seconds** in recording transcripts, speech timestamps and the `start` and `end` of realtime speaker turns. Realtime transcription fields that end in `_ms` are milliseconds: `start_ms` and `end_ms` of a word, `audio_start_ms` and `audio_end_ms` of a turn (Go: `StartMS`, `EndMS`, ...).
- **`play()` is for a desktop** (it needs ffplay). On a server, save or stream the bytes.
- **`transcribe-2-pro` marks speakers and sounds in the text** (`<|speaker:0|>`, `[laughter]`). For plain text, turn off `diarize` and `tag_audio_events`.
