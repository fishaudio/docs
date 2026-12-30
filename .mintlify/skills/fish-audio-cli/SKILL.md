---
name: fish-audio-cli
description: Run Fish Audio from a terminal, shell script, coding agent, or CI runner with the official CLI (`fa` / `fishaudio`). Use it to synthesize speech, compare recordings offline, diagnose playback, edit audio with infill, stream full-duplex speech, transcribe audio or live streams, search/design/clone voices, manage pronunciation dictionaries, pull/diff/push/test/publish Voice Agents, manage outbound campaigns and do-not-call lists, mint ephemeral tokens, or inspect billing and audit logs. Use `fish-audio-sdk` for Python or JavaScript application code and `fish-audio-api` for raw HTTP/WebSocket requests.
---

# Fish Audio CLI Skill

Use this skill to run and script the official **Fish Audio CLI** (`fa` and `fishaudio` are identical binaries).

- If the user wants Python (`fish-audio-sdk`) or JavaScript (`fish-audio`) application code, use **`fish-audio-sdk`**.
- If the user wants raw HTTP or WebSocket requests (`curl`, Go, Rust, edge runtimes), use **`fish-audio-api`**.
- If the user is building a browser/server demo around the Voice Agents REST API without the CLI, use **`fish-audio-agents`**.

## 1. Check or install the CLI

Do not hardcode a CLI version number; inspect the installed binary with `fa --version` and `--help`.

```bash
command -v fa >/dev/null && fa --version
```

If `fa` is not installed:

- **macOS / Linux (installer, installs to `~/.local/bin` by default):**
  ```bash
  curl -fsSL https://fish.audio/install.sh | sh
  export PATH="$HOME/.local/bin:$PATH"
  ```
  Override the install directory with `FISHAUDIO_INSTALL_ROOT=/custom/dir` or `sh -s -- --root /custom/dir`. Pin a release in CI only when required with `sh -s -- --version <VERSION>`.
- **Homebrew:** `brew install fishaudio/tap/fishaudio`
- **Debian / Ubuntu APT:** see `https://docs.fish.audio/cli/installation.md`
- **Windows PowerShell (x64):** `& ([scriptblock]::Create((irm https://fish.audio/install.ps1)))`
- Run `fa update policy --json` to inspect the channel, effective notices, and upgrade command offline. Set `FISHAUDIO_UPDATE_CHECK=0` for automation. Avoid changing the user's saved policy.
- Run `fa update --check --json` to check availability. Only run `fa update` when asked to upgrade. It replaces a standalone install without prompting. Homebrew and APT installs return exit code `2` and require their package manager.

## 2. Authentication and credential precedence

- Never hardcode, print, or log `FISH_API_KEY`. Read it from the process environment.
- **Precedence rule:** When no saved browser session exists in `~/.fishaudio` (or `FISHAUDIO_CONFIG_DIR`), supported commands use `FISH_API_KEY` automatically. When a saved browser session **does** exist, the CLI prefers that session unless `--use-api-key` is passed (so a `--read-only` login never silently escalates to an environment key).
- **Rule for scripts, CI, and coding agents:** Always pass `--use-api-key` explicitly whenever intending to bill or authenticate with `FISH_API_KEY`.
- Verify the team and scopes before running paid or mutating commands:
  ```bash
  fa auth key-info --use-api-key --json
  ```
  Read `team_id` and `effective_scopes`.

| Capability                                               | Scoped API key permission                                         |
| -------------------------------------------------------- | ----------------------------------------------------------------- |
| TTS (`fa tts`) and Audio Infill (`fa audio infill`)      | `tts:write`                                                       |
| Batch and realtime ASR (`fa asr`)                        | `stt:write`                                                       |
| Full-duplex speech (`fa duplex converse`)                | `realtime:write`                                                  |
| Voice Design (`fa voice design`)                         | `voice_design:write`                                              |
| Workspace voices                                         | `models:read` / `models:write`                                    |
| Pronunciation dictionaries                               | Read with `models:read` or `tts:write`, write with `models:write` |
| Read Agent drafts and live versions                      | `agents:read`                                                     |
| Delete session data                                      | `agents:write`                                                    |
| Create, edit or publish agents                           | `agents:write`                                                    |
| Read campaigns, contacts or the do-not-call list         | `agents:read`                                                     |
| Change campaigns, contacts or the do-not-call list       | `agents:write`                                                    |
| Start a session (`create-agent-session`)                 | `agents:session`                                                  |
| End a session or place an outbound call                  | `agents:session` or `agents:write`                                |
| Run and poll Voice Agent tests                           | `agents:write` and `agents:read`                                  |
| Balance, plan and daily usage (`fa billing ...`)         | `billing:read`                                                    |
| Mint single-use `ek-fish-` tokens (`fa auth token mint`) | `tokens:mint` + requested scopes                                  |
| Team audit logs (`fa audit list`)                        | `audit_log:read` (owner/admin key, audit logs enabled)            |

## 3. Non-interactive automation rules

1. **Structured output:** Pass `--json` on request/response commands, or `--jsonl` on streaming commands (`fa asr --live`, `fa duplex converse`).
2. **Separate `stdout` and `stderr`:**
   - `stdout` carries JSON receipts/results (or raw audio bytes when `-o -` is used **without** `--json`). Note: `fa agent check --json` still prints its JSON report to `stdout` when tests fail (exit `1`).
   - `stderr` carries progress messages and JSON error lines (for example `{"error":{"code":"api_key_required","message":"Set FISH_API_KEY to a team API key.","http_status":null,"retryable":false}}`, optionally including `error.request_id`).
   - On HTTP 400 or 422, inspect `error.errors[]` when present. Correct all reported fields before retrying.
3. **No silent file overwrites:** Commands writing `-o`, `--srt`, `--vtt`, or `fa agent pull` (without `--force`) refuse to overwrite existing files and exit with `2`. Always target a fresh filename.
4. **Headless confirmations (missing confirmation without a TTY exits `2`):**
   - For `fa agent publish`, `fa agent call start` and `fa agent create-phone-call`, confirm the team, agent and intended action with the user before passing `--yes`. For calls, also verify the caller number ID, destination, consent and cost. The flag can be supplied by software. Never treat it as evidence of human approval.
   - If `error.code` is `confirmation_required`, stop and verify authorization. Reading `--body -` reserves stdin for JSON.
   - Verify the target, user intent and any charges before passing `--yes` to `fa agent phone buy`, `fa agent purchase-or-import-phone-number`, `fa agent phone release`, `fa agent release-phone-number`, `fa agent call end`, `fa voice delete`, `fa dictionary archive`, `fa dictionary version archive`, `fa auth revoke-exposed`, and `fa api call` for `DELETE`/revocation endpoints.
   - For session data, run `fa agent sessions delete SESSION_ID --dry-run --use-api-key --json` first. The preview checks the team, not session existence. Confirm the exact team and IDs with the user. Only then replace `--dry-run` with `--team-id TEAM_ID --yes`. This permanently removes transcripts, recordings and analysis across the selected sessions in any workspace of that team. On exit `1`, inspect `results[]` and check uncertain IDs with `fa agent sessions get ID` using the same credentials. Never replay the full batch automatically.
   - Pass `--confirm-name "<EXACT_AGENT_NAME>"` to `fa agent delete <agent_id>` only after verifying the current name. A mismatch stops deletion. Never substitute `--yes`.

## 4. Exit codes and safe retries

| Exit  | Meaning                                                                                                          | Action                                                                                                                              |
| ----- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `0`   | Success                                                                                                          | Parse `stdout` or read the output file.                                                                                             |
| `1`   | Failed check or command error                                                                                    | Inspect `stdout` report (`fa agent check`) and `stderr` JSON error. `fa agent diff --exit-code` returns `1` when differences exist. |
| `2`   | Invalid input, existing output path, missing `--yes`/`--confirm-name`, or `fa update` on package-managed install | Check the error and target. Never add confirmation flags just to retry.                                                             |
| `3`   | Missing credentials or insufficient scope                                                                        | Check `FISH_API_KEY`, `--use-api-key`, and `effective_scopes`.                                                                      |
| `4`   | Insufficient API credit or incomplete top-up                                                                     | Check `fa billing balance --use-api-key --json`.                                                                                    |
| `5`   | Network failure, HTTP 429, or temporary 5xx                                                                      | Back off before retrying **reads**. Verify side effects before repeating paid or mutating calls.                                    |
| `130` | Interrupted (SIGINT)                                                                                             | Single Ctrl-C during live microphone capture requests the final transcript.                                                         |

**Paid and mutating recovery (never auto-retry blindly on `retryable: true`):**

- **TTS / ASR / Voice Design / Infill:** Check saved output and team usage before repeating a paid request. For `synthesis_unconfirmed` (exit `1`), stop even if `error.retry_after` is present. This delay or date cannot confirm the billing outcome.
- **Voice Agent test batches:** Resume polling the existing batch with `fa agent check <agent_id> --batch <batch_id> --use-api-key --json`.
- **Outbound phone calls:** Save a unique `--idempotency-key` before dialing. If the outcome is unknown, check sessions first. To recover within 24 hours, reuse the same key and identical request. Never redial automatically.
- **Top-up orders:** Use the browser session and set `REFERENCE` from the checkout receipt’s `reference`. Poll `fa billing top-up status "$REFERENCE" --wait --json` without creating another order.

## 5. Inspect commands offline

Before guessing flags or request bodies, query the installed CLI offline:

```bash
fa --help
fa tts --help
fa api list --json
fa api protocols --json
fa api show POST /v1/tts --json
fa api show PATCH '/v1/agent/agents/{agent_id}/config' --schema --json
```

`cli.command` gives the dedicated CLI subcommand; `cli.api_key_permission` gives the required scope.

### Send a request online

When `cli.api_call` is `true`, `fa api call` sends a real HTTP request. This example reads the public catalog.

```bash
fa api call GET /model --query page_size=5 --json
```

## 6. Core workflows

### Local playback and diagnostics

Use `fa doctor audio --json` for a silent offline check or `fa doctor audio take.wav --json` to test a specific file. Inspect `decoded`, `player` and `played`. Linux checks the device only with `--play`. For listening, offer the user `fa play take.wav` or `fa play a.wav --compare b.wav`. Comparison needs an interactive terminal. In CI, with redirected streams or with `--json`, it exits with code `2` (`interactive_required`).

### Text to speech, subtitles, dictionaries, infill, and duplex

```bash
# Discover TTS engines and public speakers
fa tts models --json
fa voice list --language en --page-size 5 --json
fa voice list --source pvc --source licensed --page-size 5 --json
fa voice list --licensed --tag narration --title-language en --json
```

For workspace voices, sign in first. Keep private voice details out of shared logs.

```bash
fa voice list --mine --visibility private --tag calm --json
```

Choose one paid workflow at a time. Replace `VOICE_ID` with a public speaker ID. Use a fresh directory for output files.

Save an MP3, subtitles and a JSON receipt with `timing.segments` in seconds.

```bash
fa tts --file script.txt --model s3-pro --voice VOICE_ID \
  -o narration.mp3 --srt narration.srt --use-api-key --json
```

Read `voice_source` (`service_default`, `voice_id` or `inline`), `voice_id` and `speed` to check the requested settings. A null value means the option was omitted.

Stream newline-delimited phrases over WebSocket with word timings.

```bash
printf 'First phrase.\nSecond phrase.\n' | \
  fa tts --live --stdin --model s3-pro -o live.mp3 --use-api-key --json
```

Create and publish a dictionary, then synthesize a line. Requires Bash and `jq`. Pass up to three `--dictionary ID:VERSION` flags in application order.

```bash
(
  set -euo pipefail
  dict_id=$(fa dictionary create --name "Brand terms" --use-api-key --json | jq -er '.id')
  ver_id=$(printf '%s\n' '[{"key":"FA","value":"Fish Audio","type":"alias"}]' |
    fa dictionary version publish "$dict_id" --rules - --use-api-key --json | jq -er '.id')
  printf 'Dictionary %s, version %s\n' "$dict_id" "$ver_id" >&2
  fa tts "Welcome to FA." --dictionary "$dict_id:$ver_id" -o welcome.mp3 --use-api-key --json
)
```

Edit a span in seconds with `drama-3`. Provide the full revised transcript.

```bash
fa audio infill take.wav --start 1.2 --end 2.8 \
  --transcript "Full revised sentence." -o edited.wav --use-api-key --json
```

Start a billed Duplex session with a single reply.

```bash
fa duplex converse --say "Hello from Fish Audio." -o reply.wav --use-api-key --json
```

### Speech to text (batch and realtime)

Batch timing fields (`segments[].start`, `segments[].end`, `speaker_turns`, `duration`) are in **seconds**; live streaming fields (`--live` / `--mic`: `audio_start_ms`, `audio_end_ms`, `duration_ms`) are in **milliseconds** (default batch model: `transcribe-2-pro`; default live model: `transcribe-stream-2`).

```bash
# Batch transcription (JSON to stdout)
fa asr meeting.mp3 --timestamps --use-api-key --json > meeting.json
```

Alternatively, stream a recording as JSON Lines. Add `--fast` for 8x speed. On `transcribe-stream-2`, use `--verbatim false` to omit fillers and `--diarize true` for standard speaker labels. Only add `--diarization-mode pro` with approval for the extra USD 0.06 per session hour.

```bash
fa asr --live meeting.mp3 --use-api-key --jsonl
```

### Speech models and voices

- Run `fa models --json`. Select `items[]` by `task` (`tts` or `asr`), `supported_by_cli` and ASR `mode` (`file` or `live`). Prefer `is_default` and skip entries marked `deprecated` for new work. Pass `id` to `--model`. Inspect an engine with `fa models get ID --json`. Entries from `source: "cli"` have no catalog metadata. Agent language models use `fa agent list-llm-models --json`.
- With `s3-pro-free` or `s2.1-pro-free`, omit speed and volume or pass `--speed 1 --volume 0`. Ask before choosing a paid model.
- For `--voice`, use a speaker ID from `fa voice list --json`. Filter public voices by `--author-id AUTHOR_ID` from `items[].author.id`. Use `--licensed` to find public voices for which Fish Audio has secured licensing rights. Use `--source licensed` to filter by origin. Use `--tag` and `--title-language` on either list. For workspace voices use `--mine` on list and get. Use `--visibility` only on the workspace list. Keep the same workspace and credentials throughout.
- Save a signed design with `fa voice create --from-design design.json --title "Narrator" --wait --json`, or replace `--from-design design.json` with `--audio sample.wav` for an authorized recording. Use the returned `id`.
- For raw `POST /model`, send multipart form data with one binary `voices` part per sample. On HTTP 415, correct the encoding before resubmitting.
- After a timeout or connection error, use `error.voice_id` from stderr to resume with `fa voice wait VOICE_ID --json`. If the ID is missing, check `fa voice list --mine` first. For `error.code: "training_failed"`, stop polling and check the recording and transcript. Never repeat creation automatically.
- Voices are private by default. Get approval before making a voice accessible by link with `--visibility unlist`. On `fa voice update`, `--tag` replaces all tags, `--clear-tags` removes them, and omitting both preserves them.

### Outbound campaigns

- Use `fa agent campaign list --json`, then `fa agent call list --campaign-id CAMPAIGN_ID --json` for placed calls. Treat contacts, CSV exports and do-not-call entries as private.
- Read `fa agent campaign report CAMPAIGN_ID --json` for contact counts and funnel steps. `outcomes.outdated` estimates the cost for eligible past calls across the whole campaign. Never start re-evaluation to get an estimate. Check `outcomes_judging` with `fa agent campaign get CAMPAIGN_ID --json` before treating counts as final.
- Use `--outcome` for an exact result or `--funnel-step` for that stage and later stages in the same funnel on `campaign contacts` or `campaign export`. Use IDs from the report. Combined filters intersect.
- For a multilingual draft, review `voice.speaking_language` and the full `voice.additional_voices` list. Each entry needs `language` and `voice_id`. Resolve `incompatible_languages` before publishing. For a warm transfer in confirm mode, `warm_accept_key` accepts one digit, `*` or `#`. Keep the other destinations when replacing the list.
- Create a draft with a unique `--idempotency-key`. Retry only with the same key and body within 24 hours. Confirm team, recipients, consent and charges before adding contacts, starting or resuming calls. Active campaigns can dial new contacts immediately.
- Obtain explicit approval before using `--yes`. Stopping is permanent. Removing do-not-call entries allows dialing again. Use `fa agent do-not-call list --json` to review the workspace list.
- Capture `--json` even on exit `1`. Check `rejected` or `invalid` for partially applied batches and `pause_reason` if the campaign remains paused. Never retry a batch blindly.

### Voice Agents as code and CI gating

Read the draft with `fa agent get-draft-config ID --use-api-key --json`. For new sessions, use `fa agent get-live-config ID --use-api-key --json` or `fa agent get-agent-version ID live --use-api-key --json` for the version metadata too. After rollback, the highest version may be inactive. Never feed a read response directly to `create` or reuse team-specific IDs across accounts.

For [cross-team copies](https://docs.fish.audio/cli/agents#copy-an-agent-to-another-team), use the source key with `fa agent export ID --live -o transfer.json --use-api-key` (or explicitly select `--draft`). Keep prompts and maps private. Switch to the destination key, then run `fa agent import transfer.json --dry-run --use-api-key --json`. Read `blockers` on stdout even on exit 1. Resolve `map_template` using destination resources and repeat with `--map map.json`. Confirm the team, workspace, resource choices and manual steps with the user before replacing `--dry-run` with `--confirm-team TEAM_ID --confirm-workspace WORKSPACE_ID`. Reuse the same files for retries. Test before any separately authorized publish.

For [web knowledge](https://docs.fish.audio/cli/agents#use-a-web-page-as-a-knowledge-source), confirm whether to share the source across the workspace. `fa agent create-knowledge-source --url URL --json` creates a shared source by default. Add `--agent-id ID` for a private source. On a duplicate, check `error.knowledge_source_id` before reusing it. After a timeout, list sources before retrying.

For realtime calls, set `config.mode` to `realtime` on creation or `mode` in the draft update. Tests still run on the pipeline. [Google Calendar settings](https://docs.fish.audio/cli/agents#connect-google-calendar) require a connection authorized in the console.

`fa agent pull <agent_id> --dir ./agent --use-api-key` writes `agent.json` with **exact eight top-level keys**: `agent_id`, `team_id`, `revision`, `config`, `tools`, `tests`, `test_ids`, `references`.

- Never delete existing object keys inside sections (clear values with `null`, `""`, `{}`, or `[]` as supported by the API) and add no unknown top-level keys.
- Use `{"$env":"SECRET_NAME"}` for write-only secrets resolved during `fa agent push`.
- Add new inline tools or tests under `"new:ALIAS"` and reference `"new:ALIAS"` in `config.tools.tool_ids` or `test_ids`.
- Publish only when requested. Review the diff and confirm the target team and agent first. This Bash script requires `jq`. It pushes the draft, runs the attached tests and publishes the tested configuration only on success.
  ```bash
  (
    set -euo pipefail
    agent_id=$(jq -er '.agent_id' ./agent/agent.json)
    report_dir=$(mktemp -d)
    trap 'rm -f "$report_dir/report.json" "$report_dir/publish.json" && rmdir "$report_dir"' EXIT
    fa agent diff --dir ./agent --use-api-key
    fa agent push --dir ./agent --use-api-key --json
    fa agent check "$agent_id" --use-api-key --json > "$report_dir/report.json"
    jq -e --arg id "$agent_id" '
      select(.passed == true and .batch.agent_id == $id)
      | .publish_body
      | select(.expected_config_hash | strings | length > 0)
    ' \
      "$report_dir/report.json" > "$report_dir/publish.json"
    fa agent publish "$agent_id" --body "$report_dir/publish.json" --use-api-key --yes --json --summary
  )
  ```

### Billing, ephemeral tokens, and audit logs

Keep read-only queries, secret minting, and irreversible revocation separate so automation never executes destructive commands alongside diagnostics.

Read-only billing and audit queries:

```bash
fa billing balance --use-api-key --json
fa billing plan --use-api-key --json
fa billing usage --group-by product --use-api-key --json
fa audit list --product fish_audio --limit 25 --use-api-key --json
```

In daily usage reports, `summary.cost_usd` totals available days before credits. Keep empty days and check `days[].available` before reporting a full period. Preserve decimal strings and nulls. Check `days[].is_partial` and `days[].last_changed_at` before comparing days.

Mint a single-use `ek-fish-` client token (writes the new secret to stdout; pass directly to the intended client):

```bash
fa auth token mint --scope tts:write --ttl-seconds 60 --use-api-key --json
```

Permanently revoke confirmed leaked keys without signing in (irreversible; run only when revoking exposed credentials):

```bash
fa auth revoke-exposed --stdin --yes < exposed-keys.txt
```

## 7. Documentation pages (`.md` exports)

- Quickstart: `https://docs.fish.audio/cli/quickstart.md`
- Installation & updates: `https://docs.fish.audio/cli/installation.md`
- Authentication, scopes, billing & tokens: `https://docs.fish.audio/cli/authentication.md`
- Text to speech, dictionaries, infill & duplex: `https://docs.fish.audio/cli/tts.md`
- Speech to text (batch & live): `https://docs.fish.audio/cli/asr.md`
- Voices & models: `https://docs.fish.audio/cli/voices.md`
- Voice Agents workflow & telephony: `https://docs.fish.audio/cli/agents.md`
- CI gating & batch recovery: `https://docs.fish.audio/cli/ci.md`
- Command & offline API reference: `https://docs.fish.audio/cli/reference.md`
- Exit codes & troubleshooting: `https://docs.fish.audio/cli/troubleshooting.md`
