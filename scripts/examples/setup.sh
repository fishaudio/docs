#!/usr/bin/env bash
# Prepares $EXAMPLES_WORKDIR with the SDKs the examples import:
#   .venv/           Python with fish-audio-sdk   (PY_SDK, default: the release on PyPI)
#   node_modules/    fish-audio                   (JS_SDK, default: the release on npm)
#   go/go.mod        github.com/fishaudio/fish-audio-go (GO_SDK: a local checkout; default: latest release)
# Set PY_SDK / JS_SDK / GO_SDK to a local checkout to run a README against
# the code next to it instead of the release.
set -euo pipefail
W="${EXAMPLES_WORKDIR:?}"
mkdir -p "$W/go"

uv venv --quiet --clear --python "${EXAMPLES_PYTHON_VERSION:-3.12}" "$W/.venv"
# The SDK, and the few general packages the examples import next to it.
# The other providers' SDKs are for the pages that point them at Fish Audio's
# compatible API (developer-guide/compat, the migration guide, the Realtime
# reference): their latest releases, what a reader who follows those pages
# installs.
VIRTUAL_ENV="$W/.venv" uv pip install --quiet "${PY_SDK:-fish-audio-sdk}" requests python-dotenv msgpack aiohttp websockets \
  openai elevenlabs groq openrouter langchain-openai

if [ -n "${JS_SDK:-}" ]; then
  (cd "$JS_SDK" && npm ci --silent && npm run build --silent)
fi
(cd "$W" && echo '{"private":true}' > package.json && npm install --silent --no-audit --no-fund "${JS_SDK:-fish-audio}" undici typescript@5 @types/node@24 \
  openai @elevenlabs/elevenlabs-js groq-sdk @openrouter/sdk ws ai @ai-sdk/openai)

cd "$W/go"
[ -f go.mod ] || go mod init examples >/dev/null
# The Realtime reference's Go example uses OpenAI's Go SDK.
printf 'package examples\n\nimport (\n\t_ "github.com/fishaudio/fish-audio-go"\n\t_ "github.com/openai/openai-go/v3"\n)\n' > keep.go
if [ -n "${GO_SDK:-}" ]; then
  go mod edit -replace=github.com/fishaudio/fish-audio-go="$GO_SDK"
else
  go mod edit -dropreplace=github.com/fishaudio/fish-audio-go
  go get github.com/fishaudio/fish-audio-go@latest
fi
go get github.com/openai/openai-go/v3@latest
go mod tidy
# Playback is the reader's device: a silent ffplay and mpv that take the audio
# and exit, so that examples which play audio run without a sound card.
mkdir -p "$W/bin"
for player in ffplay mpv; do
  printf '#!/bin/sh\ncat >/dev/null\nexit 0\n' > "$W/bin/$player"
  chmod +x "$W/bin/$player"
done

GOBIN="$W/bin" go install golang.org/x/tools/cmd/goimports@v0.39.0

echo "Python: $("$W/.venv/bin/python" -c 'import fishaudio; print(fishaudio.__version__)')"
echo "JavaScript: $(node -p "require('$W/node_modules/fish-audio/package.json').version")"
echo "Go: $(cd "$W/go" && go list -m github.com/fishaudio/fish-audio-go)"
