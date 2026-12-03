# Realtime WebSocket TTS

Stream text in and get audio out as it's generated, ideal for piping an LLM's token stream to speech.

## Python: `client.tts.stream_websocket`

The first argument is an **iterable of text chunks** (plain `str`, or `TextEvent` / `FlushEvent` for fine control). The sync method returns an `Iterator[bytes]`; the async method is an async generator: iterate it with `async for`, without `await` on the call.

### Sync

```python
from fishaudio import FishAudio

client = FishAudio()

def text_chunks():
    yield "Hello, "
    yield "this is "
    yield "streaming speech."

# Consume audio chunks as they arrive:
with open("out.mp3", "wb") as sink:
    for chunk in client.tts.stream_websocket(text_chunks(), model="s3-pro"):
        sink.write(chunk)
```

To play the stream instead of saving it, pass it to `fishaudio.utils.play()`, which starts playing after the last chunk arrives. Each `stream_websocket` call runs a new synthesis.

### Async

```python
import asyncio
from fishaudio import AsyncFishAudio

async def text_chunks():
    yield "Hello, "
    yield "streaming speech."

async def main():
    async with AsyncFishAudio() as client:
        audio_stream = client.tts.stream_websocket(text_chunks())
        with open("out.mp3", "wb") as f:
            async for chunk in audio_stream:
                f.write(chunk)

asyncio.run(main())
```

`stream_websocket` keyword params mirror `convert`: `reference_id`, `references`, `format`, `latency`, `speed`, `config`, `model` (default `"s3-pro"` from `fish-audio-sdk` 1.8.0; `"s2.1-pro"` in 1.7.x, see `https://docs.fish.audio/developer-guide/models-pricing/migrate-from-s1#default-model-by-sdk-version`), plus `ws_options` (a `WebSocketOptions` for keepalive/message-size tuning). The sync version also accepts `max_workers` (default `10`) for its background sender thread; the async version does not.

When the call gives no voice (no `reference_id` or `references`, neither as an argument nor in `config`), the default voice speaks. An unknown `reference_id` makes the server send an `error` event (`Reference not found`) and no audio, and the server does not always close the connection: `fish-audio-sdk` 1.8.1 does not raise on that event and the iterator waits for as long as the connection stays open, so check the id first with `client.voices.get(voice_id)`, or `await client.voices.get(voice_id)` on `AsyncFishAudio` (raises `NotFoundError`). The JS SDK (`fish-audio` 0.5.0) emits `RealtimeEvents.ERROR` with that message, then `CLOSE`.

For manual control, yield events instead of strings:

```python
from fishaudio.types import TextEvent, FlushEvent

def events():
    yield TextEvent(text="First sentence.")
    yield FlushEvent()                 # force synthesis of buffered text now
    yield TextEvent(text="Second sentence.")
```

The SDK sends the start/stop frames for you; you only supply text/flush.

## JavaScript: `client.textToSpeech.convertRealtime`

Returns a `RealtimeConnection`; subscribe to events with `RealtimeEvents`. Set `request.text` to `""` and stream the real text via the second argument.

```ts
import { FishAudioClient, RealtimeEvents } from "fish-audio";
import { writeFile } from "node:fs/promises";

const client = new FishAudioClient();

async function* textStream() {
  for (const chunk of [
    "Hello from Fish Audio! ",
    "Streaming over WebSocket.",
  ]) {
    yield chunk;
  }
}

const connection = await client.textToSpeech.convertRealtime(
  { text: "" },
  textStream()
  // optional positional backend, e.g. "s3-pro"
);

const chunks: Buffer[] = [];
let failed = false;
connection.on(RealtimeEvents.OPEN, () => console.log("open"));
connection.on(RealtimeEvents.AUDIO_CHUNK, audio => {
  if (audio instanceof Uint8Array || Buffer.isBuffer(audio))
    chunks.push(Buffer.from(audio));
});
// Needs fish-audio 0.5.0 or later, which also reports a text source that throws.
connection.on(RealtimeEvents.ERROR, err => {
  failed = true; // CLOSE follows
  console.error(err);
});
connection.on(RealtimeEvents.CLOSE, async () => {
  if (failed) {
    process.exitCode = 1;
    return; // write nothing for a failed stream
  }
  await writeFile("out.mp3", Buffer.concat(chunks));
});
```

`RealtimeEvents`: `OPEN`, `AUDIO_CHUNK`, `ERROR`, `CLOSE`. `textStream` may be an `Iterable<string>` or `AsyncIterable<string>`.

## Protocol notes

- The close frame's event literal is **`"stop"`**, not `"close"` (handled for you by both SDKs; relevant only if you drop to raw frames; use the `fish-audio-api` skill for that).
- Python (`fish-audio-sdk` 1.8.1): which exception a failed stream raises, and when it arrives inside an exception group, is in the cookbook tip at `https://docs.fish.audio/developer-guide/sdk-guide/cookbook/realtime-llm-to-speech`. An `error` event raises nothing and the stream waits. JS (`fish-audio` 0.5.0): an `ERROR` event, then `CLOSE`, also when the text source throws. Retry with a new call.
