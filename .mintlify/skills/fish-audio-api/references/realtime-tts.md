# Realtime text to speech: `wss://api.fish.audio/v1/tts/live`

For low-latency / streaming TTS (e.g. LLM token stream → speech). All frames are **MessagePack-encoded** binary messages. AsyncAPI schema: at the end of `https://docs.fish.audio/api-reference/endpoint/websocket/tts-live.md`.

## Connection headers

- `Authorization: Bearer <FISH_API_KEY>`
- `model`: send `s3-pro` (recommended). `s3-pro-free`: the same model at $0 under fair-use limits, for testing and prototyping. Other values: `drama-3`, `s2.1-pro`, `s2-pro`, `s1` (deprecated, retires December 31, 2026, then served by `s3-pro`). A request without the header, or with an unrecognized value, is served as `s3-pro`.

A browser `WebSocket` cannot send headers: use a one-time token, as in "Global facts" of `SKILL.md`.

## Event sequence

Client → server:

1. `StartEvent` (once, first message): `{event: "start", request: <TTSRequest>}`. The `request` object is the same schema as `POST /v1/tts` ([text-to-speech.md](text-to-speech.md)). Usually `request.text = ""` and the real text streams in `TextEvent`s. `request.language`, if set, applies to the whole session.
2. `TextEvent` (one per text chunk): `{event: "text", text: "..."}`. Send as many as needed.
3. `FlushEvent` (optional): `{event: "flush"}`. Forces the server to synthesize buffered text immediately (use for turn-taking / low-latency flushes).
4. `CloseEvent` (final): `{event: "stop"}`. **Note the literal is `stop`, not `close`.**

Server → client:

- `AudioEvent`: `{event: "audio", audio: <bytes>}`. Many of these; concatenate in order to reconstruct the audio stream in the format set by `request.format`.
- `FinishEvent`: `{event: "finish", reason: "stop" | "error"}`. A session ends with one of: `finish` with `reason: "stop"` (success), `finish` with `reason: "error"`, an `ErrorEvent`, or the server closing the socket; the last three are failures. After `reason: "stop"`, the socket stays open: send another `StartEvent` for a new session, or close it with code 1000 when you're done. An open socket between sessions does not count against your concurrency limit. Ignore unknown events for forward compatibility.
- `ErrorEvent`: `{event: "error", error: "<message>"}`, plus `max_concurrency` when the account is over its concurrency limit. Sent instead of `FinishEvent` when the server cannot start or continue synthesis, for example `Reference not found` for an unknown `reference_id`, or the same out-of-range messages as the HTTP 400s (`Invalid chunk_length 50. chunk_length must be in [100, 300].`). No `FinishEvent` follows it, so a client that waits only for `finish` waits forever. After an error in what you sent (such as these two), the session ends and the socket stays open: send another `StartEvent` or close it. A `StartEvent` that cannot be parsed (an unsupported `request.format` or `request.latency`, no `request.text`, or a field of the wrong type) gets an `error` that starts with `Invalid start event:` and names the reason, and then the socket closes. A custom speed or volume on `s3-pro-free` or `s2.1-pro-free` also closes the socket, with code 1008. After a concurrency refusal the socket closes, and a server-side failure can close it too.
- The socket can also close without any event. Treat a close before `finish` as a failed session.

These events arrive only on an established connection. A connection the server refuses at the handshake, for example with an invalid API key (HTTP 401), gets an HTTP error response instead of a WebSocket, so no event arrives: `websockets` raises `InvalidStatus` from `connect()`, and `ws` emits `error` with `Unexpected server response: 401`.

## Python example (`websockets>=14` + `msgpack`)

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

## Node.js example (`ws` + `@msgpack/msgpack`)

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
