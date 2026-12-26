# Voices: clone, manage, design

Confirm permission before you clone: see "Voice cloning needs permission" in `SKILL.md`.

## Voice models: `/model`

### List: `GET /model`

Query params: `page_size` (1 to 100, default 10), `page_number` (default 1), `title`, `tag` (string or array), `self` (bool; only your models), `visibility` (only with `self`), `author_id`, `language`, `title_language`, `licensed` (bool), `source` (`pvc` | `licensed` | `voice_design` | `normal`), `sort_by` (`score` | `task_count` | `created_at`, default `score`).

Returns `{total, items: ModelEntity[], has_more, ...}`. Page while `has_more` is `true`: `total` is an exact count only when `total_is_exact` is `true`.

### Create: `POST /model` (multipart/form-data)

Send each audio file in a separate `voices` part. Let the HTTP library set the boundary. If migrating from MessagePack, move each binary clip into a file part. HTTP 415 rejects the request before creation. Fix the encoding first. If the outcome is unknown, check your existing voices before retrying.

Required: `type=tts`, `title`, `train_mode=fast`, `voices` (1 to 20 audio file uploads).

Optional: `visibility` (`private` | `unlist` | `public`; the API default is `private`, and `public` is stored as `private`), `description`, `cover_image`, `texts` (transcripts matching each voice; if omitted, ASR is run on the audio), `tags` (string or array), `enhance_audio_quality` (bool, default `true`), `generate_sample` (bool), `voice_design_signatures`.

```bash
curl --fail-with-body --request POST https://api.fish.audio/model \
  --header "Authorization: Bearer $FISH_API_KEY" \
  --form "type=tts" \
  --form "train_mode=fast" \
  --form "title=My Voice" \
  --form "visibility=private" \
  --form "voices=@sample1.wav" \
  --form "voices=@sample2.wav" \
  --form "texts=Transcript of sample 1." \
  --form "texts=Transcript of sample 2." \
  --form "tags=en" \
  --form "tags=narration"
```

Returns 201 with the full `ModelEntity` including `_id`, `state` (`created` | `training` | `trained` | `failed`), `visibility`, `samples`, `author`, counts, timestamps. Use `_id` as `reference_id` in `/v1/tts`.

### Get / Update / Delete

- `GET /model/{id}` → `ModelEntity`
- `PATCH /model/{id}`: JSON, form-urlencoded, multipart, or msgpack. Send only the fields to change: `title`, `description`, `cover_image` (binary), `visibility`, `tags` (an empty list clears them). `visibility: "public"` gets a `400`: publish a voice on fish.audio. Returns 204 with no body.
- `DELETE /model/{id}` → 204 with no body. It cannot be undone: confirm with the user first.

```bash
curl --fail-with-body --request PATCH "https://api.fish.audio/model/<id>" \
  --header "Authorization: Bearer $FISH_API_KEY" \
  --header "Content-Type: application/json" \
  --data '{"title": "Renamed", "visibility": "unlist"}'
```

## Voice Design: `POST /v1/voice-design`

Required headers:

- `Authorization: Bearer <FISH_API_KEY>`
- `Content-Type: application/json`
- `model: voice-design-1` (the only Voice Design model)

Response: JSON `{ candidates: VoiceDesignCandidate[] }`. Each candidate includes `audio_base64`; decode it to write the generated audio bytes to a file. The current candidate audio payload is WAV bytes encoded as base64.

### Request body fields (VoiceDesignRequest)

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `instruction` | string | — (required) | Voice design prompt. 1 to 2000 characters. |
| `reference_text` | string \| null | null | Optional preview text to read in the generated voice. Up to 150 characters. |
| `language` | string \| null | null | Optional language hint such as `en`, `zh`, or `ja`. |
| `n` | int | 2 | Number of candidates. Range: 1 to 4. |
| `speed` | number | 1.0 | Speaking speed multiplier. Must be greater than 0 and at most 3. |
| `num_step` | int | 32 | Diffusion steps. Range: 1 to 128. |
| `guidance_scale` | number | 2.0 | Prompt guidance. Must be at least 0. |
| `instruct_guidance_scale` | number | 0.0 | Instruction guidance. Must be at least 0. |
| `seed` | int \| null | null | Optional deterministic seed for candidate generation. |

Do **not** send MessagePack, multipart form data, inline reference audio, or service-internal fields such as `features`, `features_json_file`, or `include_audio_base64`.

### curl

```bash
set -o pipefail # an API error then fails the whole command
curl --fail-with-body --request POST https://api.fish.audio/v1/voice-design \
  --header "Authorization: Bearer $FISH_API_KEY" \
  --header "Content-Type: application/json" \
  --header "model: voice-design-1" \
  --data '{
    "instruction": "Warm, confident studio narrator with a natural tone",
    "reference_text": "Welcome to Fish Audio.",
    "language": "en",
    "n": 2
  }' | jq -er '.candidates[0].audio_base64' | base64 --decode > voice.wav
```

### Python

```python
import base64
import os
import httpx

r = httpx.post(
    "https://api.fish.audio/v1/voice-design",
    headers={
        "Authorization": f"Bearer {os.environ['FISH_API_KEY']}",
        "Content-Type": "application/json",
        "model": "voice-design-1",
    },
    json={
        "instruction": "Warm, confident studio narrator with a natural tone",
        "reference_text": "Welcome to Fish Audio.",
        "language": "en",
        "n": 2,
    },
    timeout=120,
)
r.raise_for_status()
candidate = r.json()["candidates"][0]
with open("voice.wav", "wb") as f:
    f.write(base64.b64decode(candidate["audio_base64"]))
```

Billing: one successful generation request is charged once, even when it returns multiple candidates. Authentication, validation, balance, concurrency, and service errors are not billed.
