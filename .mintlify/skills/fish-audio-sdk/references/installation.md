# Installation & Authentication

## Python (`fishaudio`)

```bash
pip install fish-audio-sdk          # imported as `fishaudio`
pip install "fish-audio-sdk[utils]" # adds local audio playback helpers (play)
```

- Requires Python 3.9+.
- Import name is **`fishaudio`** even though the PyPI/dist name is `fish-audio-sdk`.

## JavaScript / TypeScript (`fish-audio`)

```bash
npm install fish-audio
# or: pnpm add fish-audio  / yarn add fish-audio
```

- Requires Node.js 20+ (uses the global `fetch`, `File` and Web Streams).
- Ships ES module and CommonJS builds: `import { FishAudioClient } from "fish-audio"` and `const { FishAudioClient } = require("fish-audio")` both work (`require` needs `fish-audio` 0.2.0+).
- The WebSocket methods (`textToSpeech.convertRealtime`, `speechToText.convertRealtime`) are Node.js only.

## Authentication

Get an API key on the [API Keys page](https://fish.audio/app/api-keys?utm_source=docs&utm_medium=agent&utm_content=skill-fish-audio-sdk). Both SDKs read `FISH_API_KEY` from the environment automatically.

```bash
export FISH_API_KEY=your_api_key_here
```

```python
from fishaudio import FishAudio

client = FishAudio()                       # reads FISH_API_KEY
client = FishAudio(api_key="your_api_key") # or pass explicitly
```

```ts
import { FishAudioClient } from "fish-audio";

const client = new FishAudioClient(); // reads FISH_API_KEY
const client2 = new FishAudioClient({ apiKey: process.env.MY_KEY }); // or pass explicitly
```

Never hardcode a key in source. If neither the argument nor `FISH_API_KEY` is set, the client fails when it is made: Python raises `ValueError`, JavaScript throws `FishAudioError`.

### Other client options

| Option             | Python                              | JavaScript                                 |
| ------------------ | ----------------------------------- | ------------------------------------------ |
| API key            | `api_key=`                          | `apiKey:`                                  |
| Base URL           | `base_url="https://api.fish.audio"` | `baseUrl:` / `environment:`                |
| Request timeout    | `timeout=240.0` (seconds)           | `timeoutInSeconds:` (default 240)          |
| Retries            | per call, `request_options`         | `maxRetries:` (default 2)                  |
| Custom HTTP client | `httpx_client=`                     | (not exposed)                              |

> Python caveat: if you pass your own `httpx_client`, your `timeout` is **not** applied to it (it keeps its own; httpx defaults to 5 s), and `base_url` is used only when that client has no base URL of its own. Pre-configure the timeout on the client you inject. The SDK still adds the `Authorization` header to every request.

There is no client-level `max_retries` or `default_headers` option in Python. Per-request headers and `max_retries` go through `request_options`. See [errors.md](errors.md) for retry/timeout behavior.

## Local audio playback

The `play()` helper is for local/desktop use and shells out to a system tool:

- **Python:** plays with `ffplay` from ffmpeg by default; `play(audio, use_ffmpeg=False)` plays with sounddevice and soundfile from the `[utils]` extra instead. A missing tool or package raises `DependencyError` with the install command.
- **JavaScript:** spawns `ffplay` (from ffmpeg) and is **Node-only**.

Install ffmpeg:

```bash
# macOS
brew install ffmpeg
# Debian/Ubuntu
sudo apt-get install ffmpeg
```

On a server, don't use `play()`. Use `save()` (Python) or write/stream the bytes yourself.

## Verify a key works

```python
from fishaudio import FishAudio

client = FishAudio()
print(client.request("GET", "/apikey/self").json())  # raises AuthenticationError (401) if the key is bad
```

```ts
import { FishAudioClient } from "fish-audio";

const client = new FishAudioClient();
console.log(await client.request("GET", "/apikey/self")); // throws UnauthorizedError (401) if the key is bad
```

Any API key can make this call, whatever its scopes. `client.request` needs `fish-audio-sdk` 1.13.0 or `fish-audio` 0.11.0.
