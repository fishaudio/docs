# Errors

## Shapes

- Most errors: JSON with at least `{status, message}` (for example 401, 402, 404, 429). Errors from the network edge in front of the API (some 413 and 5xx) may not be JSON.
- Errors about the request from `transcribe-1-pro` and `transcribe-2-pro` also carry `code` and `request_id`. Errors about the key, credit or rate limit (401, 402, 429) can come without them.
- `422` field validation can add `errors`, up to 20 entries of `{field, in, code, message}`. Some `422`s have none: fall back to `message`.
- `422` from `POST /v1/voice-design` has no `status` or `message`: it is `{"detail": [{type, loc, msg, input}]}`.
- Voice Agents API (`/v1/agent/*`): `https://docs.fish.audio/api-reference/agent-errors.md`.

Text to speech and speech to text responses carry an `x-fish-trace-id` header: log it, and quote it to support. Every code: `https://docs.fish.audio/api-reference/errors.md`.

## Status codes

- 401 → missing / bad `Authorization` header.
- 402 → out of API credit, or the key reached its spend limit. Check `/wallet/self/api-credit` for the credit and `/apikey/self` for the key's limit.
- 404 → bad `model/{id}` (voice model doesn't exist or isn't visible to you).
- 400 on `POST /v1/tts` → invalid parameters; `message` names the problem. Examples: an unknown `format` or `latency`; a value out of range (`top_p`, `chunk_length`, `prosody.speed`, `mp3_bitrate`, `sample_rate`); `null` for `references` or `features`; a `language` over 35 characters or with characters other than letters, digits, `-` and `_`; `references` that are not valid audio (send them as MessagePack); a `reference_id` that doesn't exist (`Reference not found`); a `text` over the model's maximum size (`text length (... bytes) exceeds maximum allowed (... bytes)`: split it into several requests); text with nothing to speak (`Text contains no speakable content`; `s1` accepts it).
- 415 → wrong `Content-Type`: `POST /model` takes only `multipart/form-data`.
- 422 → field validation on other endpoints, for example `GET /model?page_size=0` or `POST /model` without `title`; the response's `errors` array, when present (some `422`s carry only `status` and `message`), lists up to 20 invalid fields, each with `field`, `in` (where it was sent, such as `query`, `body` or `header`), `code` and `message`; `message` summarizes the first one and counts the rest.
- WebSocket `/v1/tts/live`, on an established connection: a failure arrives as an `error` event (`{event: "error", error: "<message>"}`), and no `finish` follows it. Surface `error` and stop sending; the socket may stay open for another `StartEvent`. Treat a `finish` with `reason: "error"`, or a close before `finish`, as a failure too. Before the connection opens, a refused handshake comes back as an HTTP status instead (for example 401 for an invalid key), with no WebSocket event.
- `POST /v1/asr` (`transcribe-1-pro`, `transcribe-2-pro`): branch on the HTTP status and on `code`, never on `message`. New `code` values may be added; handle unknown codes by HTTP status. With `transcribe-1`, rely only on `status` and `message`.
  - 400 → fix the request; do not retry. Codes: `invalid_request` (unreadable body, missing or repeated `audio`), `invalid_parameter` (bad or conflicting field values), `invalid_audio` (undecodable or unsupported format), `audio_too_long` (over 60 minutes), `audio_too_short` (a clip of a few hundredths of a second).
  - 413 → request too large (`request_too_large`). It may come from the network edge without a JSON body. Send compressed audio.
  - 415 → unsupported `Content-Type` (`unsupported_media_type`). Use `multipart/form-data` or `application/msgpack`.
  - 429 → usually your account is at its speech-to-text concurrency limit, shared by all its API keys (text to speech, Fish Realtime/Duplex and Voice Design each have a separate limit); each `/v1/asr` request holds a slot until its response returns, and each `/v1/asr/realtime` connection while it is open. No `Retry-After` header is sent; retry with exponential backoff.
  - 500 (`internal_error`), 502, 503 (`upstream_unavailable`, `upstream_timeout`, `excessive_repetition`, `diarization_failed`), 504 → temporary; retry with exponential backoff.
  - Any other 4xx (`upstream_rejected`, rare) → do not retry.
