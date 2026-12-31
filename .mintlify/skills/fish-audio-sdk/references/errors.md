# Errors, Retries & Timeouts

The two SDKs have **different** exception models. The tables below reflect what the SDK source actually raises; not every exported class is thrown.

## Python exceptions

From `fish-audio-sdk` 1.10.0, every API or connection failure raises a `FishAudioError`, including refused WebSocket handshakes, connection failures and timeouts. Not wrapped: your own text/audio source's exception, `TypeError` for a wrong text source, and WebSocket decoder errors (`httpx_ws.WebSocketInvalidTypeReceived` for a text frame on TTS); an unreadable `tts.stream_with_timestamps()` event raises `FishAudioError`. Every one has `.trace_id` and `.error_code` (either can be `None`): quote both to support. `.error_code` is the `x-fish-error-code` header, else (1.22.0+) the body's `reason`, else its `code`, such as `invalid_audio`.

| Exception                  | When                                                    | Attributes / notes                                     |
| -------------------------- | ------------------------------------------------------- | ------------------------------------------------------ |
| `APIError`                 | base for error responses and refused handshakes         | `.status`, `.message`, `.body`, `.headers`             |
| `BadRequestError`          | 400 (bad parameter, unknown `reference_id`); 1.10.0+    | (APIError)                                             |
| `AuthenticationError`      | 401 (bad key; a missing key raises `ValueError` when the client is made) | (APIError)                                             |
| `PaymentRequiredError`     | 402 (no API credit, or the key's spend limit); 1.10.0+  | (APIError)                                             |
| `PermissionDeniedError`    | 403; 1.24.0+ (before: `PermissionError`, still the same class; import it, or you catch Python's builtin) | (APIError)            |
| `NotFoundError`            | 404 (e.g. `voices.get()` with an unknown id)            | (APIError)                                             |
| `ConflictError`            | 409; 1.13.0+                                            | (APIError)                                             |
| `UnprocessableEntityError` | 422 (e.g. `voices.list(page_size=0)`); 1.10.0+          | (APIError)                                             |
| `RateLimitError`           | 429                                                     | (APIError)                                             |
| `ServerError`              | 5xx                                                     | (APIError)                                             |
| `APIConnectionError`       | no response: refused, DNS, broken; 1.10.0+              | also the httpx class raised before                     |
| `APITimeoutError`          | HTTP request or handshake timed out; 1.10.0+            | subclass of `APIConnectionError`                       |
| `WebSocketError`           | the server ended or closed a realtime TTS stream early  | —                                                      |
| `WebSocketConnectionError` | a realtime stream lost its connection; 1.10.0+          | subclass of `WebSocketError` and `APIConnectionError`  |
| `ASRRealtimeError`         | a realtime STT session ended with an error              | `.error_type`, `.code`, `.request_id`, `.close_code`   |
| `TTSStreamError`           | a timestamps TTS stream failed after its headers; 1.21.0+ | `.kind`: `server_error`, `malformed_event`, `incomplete`, `closed` |
| `DependencyError`          | missing system tool (e.g. ffmpeg for `play()`)          | `.dependency`, `.install_command`                      |
| `PlaybackError`            | `fishaudio.stream()`: mpv cannot start or fails; raised once the audio has ended; 1.24.0+ | `.audio`: the complete audio, so save it |

Before 1.10.0: 400/402/422 were plain `APIError`; connection failures and timeouts raised httpx errors (`httpx.ConnectError`, `httpx.ReadTimeout`, ...); a refused `tts.stream_websocket` handshake raised `httpx_ws.WebSocketUpgradeError`. Those catches still work on 1.10.0 but are deprecated. A recoverable realtime STT error is not raised: it is an `error` event and the session continues, except after `server_restarting`: the connection then closes, so open a new session.

```python
from fishaudio import FishAudio
from fishaudio.exceptions import (
    APIConnectionError,
    APIError,
    AuthenticationError,
    FishAudioError,
    RateLimitError,
)

client = FishAudio()
try:
    audio = client.tts.convert(text="Hello!", reference_id="maybe-missing")
except AuthenticationError:
    ...  # bad API key
except RateLimitError:
    ...  # too many requests: back off, then try again
except APIError as e:
    print(e.status, e.message)  # any other error response; 400 for an unknown reference_id
except APIConnectionError as e:
    print("no response:", e)    # connection failed, broke or timed out (1.10.0+)
except FishAudioError as e:
    print("SDK error:", e, e.trace_id, e.error_code)  # e.g. WebSocketError, DependencyError
```

> **Do not catch `fishaudio.exceptions.ValidationError`.** The class exists and is exported, but the SDK **never raises it**. Invalid `TTSConfig` values raise pydantic's `ValidationError` before any request is sent (not a `FishAudioError`); a `speed=` outside 0.5 to 2.0 raises a plain `ValueError` (1.22.0+). `except ValueError` catches both. Values the API rejects come back as an `APIError`: `400` from text to speech (an unknown `format`, an out-of-range value, an unknown `reference_id`), `422` for an invalid query parameter such as `voices.list(page_size=0)`.

### Retries & timeouts (Python)

- **Most calls are sent once.** Text to speech, speech to text, voice writes, the writes of `client.agents` other than `calls.create()` and `campaigns.create()`, and `client.request()` with any method but `GET` make a single request and raise on failure. For text to speech and speech to text, implement your own retry loop if you need one and accept that a repeat may be billed twice (e.g. back off on `RateLimitError`, `ServerError` and, from 1.10.0, `APIConnectionError`). Do not resend an agent write blindly: after `APITimeoutError` or `APIConnectionError` it may have been done, so look first (the `list` beside the `create`).
- **Some calls retry by themselves (1.13.0+):** the reads of `client.agents` (every get and list), `client.request("GET", ...)`, and `client.agents.calls.create()` (from 1.18.0 also `campaigns.create()`), which sends the same `Idempotency-Key` on each of its own attempts; from 1.14.0 also `voices.list()`, `voices.get()`, `account.get_credits()` and `account.get_package()`, from 1.20.0 `account.get_billing_usage()`. Each new `calls.create()` call makes a new key unless you pass one, so a call you repeat yourself can place a second phone call: pass your own `idempotency_key` and reuse it, with the same request body, when you repeat the call within 24 hours. They are sent again after a failed connection, a 408, a 429 or a 5xx (the two creates also after a `409` with `idempotency_key_conflict`), up to `RequestOptions(max_retries=...)` times (2 by default; `0` turns it off) with exponential backoff, and wait for a `Retry-After` of up to 60 s; a longer one, or a timeout, is not retried. Before 1.13.0, `max_retries` was a no-op.
- **Timeout** is set on the client: `FishAudio(timeout=240.0)` (seconds, default 240). A few slow `client.agents` calls wait longer than a shorter client value; a timeout in `RequestOptions` always applies.
- `RequestOptions(timeout=..., additional_headers=...)` works per request:

```python
from fishaudio.core.request_options import RequestOptions

audio = client.tts.convert(
    text="Hello!",
    request_options=RequestOptions(timeout=30.0, additional_headers={"X-Trace": "abc"}),
)
```

## JavaScript exceptions

```ts
import {
  APIConnectionError, // 0.24.0+; before, FishAudioConnectionError
  APIError,
  FishAudioClient,
  FishAudioError,
  FishAudioTimeoutError,
  UnprocessableEntityError,
} from "fish-audio";

const client = new FishAudioClient();
try {
  const audio = await client.textToSpeech.convert({
    text: "Hello!",
    reference_id: "maybe-missing",
  });
} catch (err) {
  if (err instanceof UnprocessableEntityError) {
    type Body = { message?: string; errors?: { field: string; in: string; code: string; message: string }[] };
    const body = typeof err.body === "object" && err.body !== null ? (err.body as Body) : undefined;
    // errors, when present: e.g. [{ field: "page_size", in: "query", code: "out_of_range", ... }]
    console.error("422 validation:", body?.errors || body?.message || err.body || err.message);
  } else if (err instanceof FishAudioTimeoutError) {
    console.error("timeout:", err.message); // timeoutInSeconds ran out; for convert, before the audio stream started
  } else if (err instanceof APIError) {
    // the API answered (0.21.0+); or instanceof UnauthorizedError, NotFoundError, ...
    console.error(err.statusCode, err.errorCode, err.traceId); // quote both to support
  } else if (err instanceof APIConnectionError) {
    console.error("no answer:", err.message); // the connection failed before convert() returned
  } else if (err instanceof FishAudioError) {
    console.error(err.message); // for example, your abortSignal aborted the request
  } else {
    throw err;
  }
}
```

What the JS client actually throws for ordinary HTTP requests (`convert`, `voices.*`, `user.*`, ...):

| Error                                                 | When                                                                                        |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `BadRequestError` / `UnauthorizedError` / `PaymentRequiredError` / `ForbiddenError` / `NotFoundError` | 400 / 401 / 402 / 403 / 404 (0.6.0+)                                    |
| `UnprocessableEntityError`                            | 422; for a JSON response `.body` is `{ status, message, errors?: [{ field, in, code, message }] }`, and `errors` is not always present; a response that is not JSON leaves `.body` a string. Read it with the guarded fallback in the example above |
| `ConflictError`                                       | 409 (0.11.0+)                                                                                |
| `TooEarlyError`                                       | 425, not retried (0.6.0+)                                                                    |
| `RateLimitError` / `ServerError`                      | 429 / 500–599, after the SDK's own retries (0.6.0+). `RateLimitError` is 0.24.0+; before: `TooManyRequestsError`, still the same class |
| `APIError` (0.21.0+; before, a plain `FishAudioError`) | any other non-2xx status, also a redirect the SDK does not follow; base of the status classes above; read `.statusCode` (always a number), `.errorCode`, `.traceId`, `.body`, `.rawResponse` |
| `FishAudioTimeoutError` (extends `FishAudioError`)    | `timeoutInSeconds` ran out before the response arrived; no `statusCode` (0.6.0+). Not an `APIConnectionError`, unlike in Python and Go: catch both. From 0.11.0 it also covers reading a body that is read whole (`voices.*`, `speechToText.convert`, `user.*`); for `textToSpeech.convert`, which returns a stream, it ends at the response headers. An error response whose body stalls still throws the error for its status, with the timeout as `cause` |
| `APIConnectionError` (extends `FishAudioError`)       | the name is 0.24.0+; before: `FishAudioConnectionError`, still the same class. The connection failed or broke before the call returned; no `statusCode`, `.cause` has the reason (thrown by `client.agents` and `client.request()` from 0.11.0, by the reads of `voices` and `user` from 0.13.0, by `convert` and voice writes from 0.14.0; before, a plain `FishAudioError`). If it breaks while you read the stream of `textToSpeech.convert`, the read throws the runtime's own error (in Node, a `TypeError`), not a `FishAudioError` |
| `PlaybackError` (extends `FishAudioError`; 0.24.0+)   | `play()`: `ffplay` failed or stopped early; thrown once the audio has ended, with the complete audio in `.audio`, so save it. A missing `ffplay` throws a plain `FishAudioError` and leaves the stream unread |
| `FishAudioError` with no `statusCode`                 | your `abortSignal` aborted the request, or the client was made without an API key           |

> Every class above extends `FishAudioError`. `.errorCode` is the `x-fish-error-code` header, else the body's `reason`, else its `code`; `.traceId` is the `x-fish-trace-id` header, also on `RealtimeTTSError` and `TTSStreamError` (0.21.0+). `instanceof` does not hold between the package's CommonJS and ES module builds, so check `err.statusCode` when an error can cross that boundary.

Realtime speech-to-text (`speechToText.convertRealtime`) throws from the `for await` loop:

| Error                                                                        | When                                                                                                                           |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `BadRequestError` / `UnauthorizedError` / `ForbiddenError` / `NotFoundError` | the WebSocket handshake was refused with 400 / 401 / 403 / 404 (an invalid API key gives `UnauthorizedError`)                  |
| `PaymentRequiredError` / `RateLimitError` / `ServerError` / ...              | the handshake was refused with 402 / 429 / 5xx (0.10.0+; before, a plain `FishAudioError`); read `.statusCode` and `.body`     |
| `RealtimeSTTError` (extends `FishAudioError`)                                | the session failed or the connection was lost; read `.errorType`, `.closeCode`, `.requestId`, and `.statusCode` when it is set |

All of these extend `FishAudioError`. `err.statusCode` is set when the handshake is refused. On a `RealtimeSTTError` it can be `undefined`: a lost connection has a `closeCode` but no HTTP status, so handle connection errors without relying on a status.

### Retries & timeouts (JavaScript)

- **Automatic retries are built in** for `textToSpeech.convert`, `speechToText.convert`, `voices.*` and `user.*`: the client sends the call again after `408`, `429` and `>= 500`, up to `maxRetries` times (2 by default), with exponential backoff from about 0.5 s, and waits for a `Retry-After` of up to 60 s; it does not retry a longer one, or a timeout. Reads (`voices.search`, `voices.get`, `user.*`) are also sent again after a failed connection. You don't need to hand-roll a 429 loop there. A repeated synthesis, transcription or voice creation can be done and billed twice: pass `maxRetries: 0` to send it once.
- **One-time `ek-fish-` tokens (0.17.1+):** a request made with one is sent once, whatever `maxRetries` says. Mint a new token to try again.
- **Agents:** `client.agents` and `client.request()` (0.11.0+) retry only reads (`client.request("GET", ...)` included), `agents.calls.create()` and, from 0.17.0, `agents.campaigns.create()`; each create sends one `Idempotency-Key` on all of its own attempts. Their other writes are sent once. To repeat one of these creates yourself, pass your own `idempotencyKey` and reuse it, with the same request body, when you repeat the call within 24 hours; otherwise a second phone call or campaign can be started.
- Tune per call via `requestOptions` (the trailing argument on every HTTP method; `speechToText.convertRealtime` takes `abortSignal`, `timeoutInSeconds` and `headers`, and `textToSpeech.convertRealtime` takes `headers`, `timeoutInSeconds` (0.10.0+, opening the connection) and `autoFlush` (0.8.0+); headers are sent on the WebSocket handshake; see `https://docs.fish.audio/api-reference/sdk/javascript/api-reference#request-options`):

```ts
const audio = await client.textToSpeech.convert({ text: "Hello!" }, "s3-pro", {
  maxRetries: 5,
  timeoutInSeconds: 30,
  abortSignal: controller.signal,
});
```

- Default request timeout is **240 s**; override it per call with `requestOptions.timeoutInSeconds`, or set the default with `new FishAudioClient({ timeoutInSeconds, maxRetries })`. A few slow `client.agents` calls wait longer than a shorter client value.
- `requestOptions` also accepts per-request `apiKey`, `headers`, and `queryParams`.

## Inspecting raw responses (JS)

Every HTTP method returns an awaitable that also exposes the raw response (the realtime WebSocket methods do not):

```ts
const { data, rawResponse } = await client.textToSpeech
  .convert({ text: "Hi" })
  .withRawResponse();
console.log(rawResponse.headers);
```
