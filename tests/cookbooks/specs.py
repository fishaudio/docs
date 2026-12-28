"""Per-recipe test specs.

Each case names a code block (by index, in document order) from a cookbook .mdx, the
placeholder substitutions that make it runnable, and what to assert. Adding coverage for
a new cookbook is ~4 lines here — no test code to touch.
"""
from harness import PUBLIC_VOICE

COOKBOOK = "developer-guide/sdk-guide/cookbook"

# Runs a realtime recipe's main() on speech.wav, capturing what it prints in `_lines`.
REALTIME_RUN = """
import asyncio, builtins
import pytest, websockets
_lines = []
def print(*args, **kwargs):
    _lines.append(" ".join(str(a) for a in args))
    builtins.print(*args, **kwargs)
try:
    asyncio.run(main("speech.wav"))
except SystemExit as e:
    if "HTTP 403" in str(e):
        pytest.skip("realtime speech to text is not enabled for this key's team")
    raise
except websockets.InvalidStatus as e:
    if e.response.status_code == 403:
        pytest.skip("realtime speech to text is not enabled for this key's team")
    raise
"""

# The same for a recipe that uses the SDK's client.asr.stream_websocket().
SDK_REALTIME_RUN = """
import builtins
import pytest
from fishaudio import APIError
_lines = []
def print(*args, **kwargs):
    _lines.append(" ".join(str(a) for a in args))
    builtins.print(*args, **kwargs)
def _run(recipe):
    try:
        recipe()
    except Exception as e:
        errors = getattr(e, "exceptions", [e])  # a recipe with a task group raises an ExceptionGroup
        if any(isinstance(error, APIError) and error.status == 403 for error in errors):
            pytest.skip("realtime speech to text is not enabled for this key's team")
        raise
"""

SPECS = [
    {
        "slug": "streaming-to-file",
        "path": f"{COOKBOOK}/streaming-to-file.mdx",
        "cases": [
            {"name": "sync stream to file", "block": 0, "file": ("output.mp3", "mp3")},
            {"name": "async stream to file", "block": 1, "file": ("output.mp3", "mp3")},
            {"name": "collect to bytes", "block": 2, "var": ("audio", "mp3")},
        ],
    },
    {
        "slug": "long-text-one-voice",
        "path": f"{COOKBOOK}/long-text-one-voice.mdx",
        "cases": [
            {
                "name": "chunks to one WAV",
                "block": 0,
                "file": ("audiobook.wav", "wav"),
                # One request per paragraph, so that the joining runs too.
                "subs": {"MAX_CHARS = 3000": "MAX_CHARS = 50"},
                "postamble": "assert len(split_text(text, MAX_CHARS)) == 3",
            }
        ],
    },
    {
        "slug": "instant-voice-cloning",
        "path": f"{COOKBOOK}/instant-voice-cloning.mdx",
        "cases": [
            {"name": "sync ReferenceAudio clone", "block": 0, "file": ("cloned.mp3", "mp3")},
            {"name": "async ReferenceAudio clone", "block": 1, "file": ("cloned.mp3", "mp3")},
            {"name": "reuse via create + reference_id", "block": 2, "var": ("audio", "mp3")},
        ],
    },
    {
        "slug": "realtime-llm-to-speech",
        "path": f"{COOKBOOK}/realtime-llm-to-speech.mdx",
        "cases": [
            {
                "name": "sync websocket + play",
                "block": 0,
                # Stand in for ffplay with a process that drains the pipe, and capture the streamed bytes.
                "subs": {
                    '["ffplay", "-nodisp", "-autoexit", "-loglevel", "error", "-i", "-"]':
                        '[__import__("sys").executable, "-c", "import sys; sys.stdin.buffer.read()"]',
                    "for chunk in audio_stream:": "for chunk in consume(audio_stream):",
                },
                "consumed": True,
            },
            {"name": "async websocket to file", "block": 1, "file": ("out.mp3", "mp3")},
            {
                "name": "FlushEvent boundary",
                "block": 2,
                "postamble": "consume(client.tts.stream_websocket(turns()))",
                "consumed": True,
            },
        ],
    },
    # ---- recipes authored by the cookbook workflow (one live-tested primary block each) ----
    # The speech-to-text recipes select transcribe-2-pro with the SDK's `model` argument.
    {
        "slug": "transcribe-to-captions",
        "path": f"{COOKBOOK}/transcribe-to-captions.mdx",
        "cases": [
            {
                "name": "SRT/VTT captions",
                "block": 0,
                "file": ("captions.srt", "srt"),
                # Cues are grouped words, each ending after it starts; the VTT file is written too.
                "postamble": (
                    "assert cues and all(c['end'] > c['start'] for c in cues), cues\n"
                    "assert open('captions.vtt', encoding='utf-8').read().startswith('WEBVTT\\n')"
                ),
            }
        ],
    },
    {
        "slug": "batch-transcribe-with-language-hint",
        "path": f"{COOKBOOK}/batch-transcribe-with-language-hint.mdx",
        "cases": [
            # The recipes record per-file errors and exit non-zero; also fail on any recorded error.
            {"name": "batch transcribe (sync)", "block": 0, "truthy": "results",
             "postamble": "assert all('error' not in r for r in results), results"},
            {"name": "batch transcribe (async)", "block": 1, "truthy": "results",
             "postamble": "assert all('error' not in r for r in results), results"},
        ],
    },
    {
        "slug": "telephony-8khz-audio",
        "path": f"{COOKBOOK}/telephony-8khz-audio.mdx",
        "cases": [
            {"name": "8 kHz wav (sync)", "block": 0, "file": ("out.wav", "wav")},
            {"name": "8 kHz wav (async)", "block": 1, "file": ("out.wav", "wav")},
            {"name": "8 kHz raw pcm", "block": 2, "var_nonempty": "audio"},
        ],
    },
    {
        "slug": "speech-with-captions",
        "path": f"{COOKBOOK}/speech-with-captions.mdx",
        "cases": [
            {
                "name": "TTS with SRT/VTT captions",
                "block": 0,
                "file": ("narration.mp3", "mp3"),
                # Cues are grouped words in order, each ending after it starts, none overlapping the
                # next, the last no later than MIN_MS past the reported duration; both caption files are written.
                "postamble": (
                    "assert cues and all(c['end'] > c['start'] for c in cues), cues\n"
                    "assert all(a['start'] <= b['start'] for a, b in zip(cues, cues[1:])), cues\n"
                    "assert all(a['end'] <= b['start'] for a, b in zip(cues, cues[1:])), cues\n"
                    "assert result.duration is None or cues[-1]['end'] <= round(result.duration * 1000) + MIN_MS, (cues[-1], result.duration)\n"
                    "assert open('narration.srt', encoding='utf-8').read().startswith('1\\n')\n"
                    "assert open('narration.vtt', encoding='utf-8').read().startswith('WEBVTT\\n')"
                ),
            }
        ],
    },
    {
        "slug": "clone-and-wait-until-ready",
        "path": f"{COOKBOOK}/clone-and-wait-until-ready.mdx",
        "cases": [
            {"name": "create + poll + synth (sync)", "block": 0, "file": ("out.mp3", "mp3"),
             "subs": {"deadline = time.time() + 300  # 5-minute timeout":
                      "deadline = time.time() + 600  # extended timeout for test"}},
            {"name": "create + poll + synth (async)", "block": 1, "file": ("out.mp3", "mp3")},
        ],
    },
    {
        "slug": "oneshot-vs-persistent-cloning",
        "path": f"{COOKBOOK}/oneshot-vs-persistent-cloning.mdx",
        "cases": [
            {"name": "one-shot ReferenceAudio (sync)", "block": 0, "file": ("oneshot.mp3", "mp3")},
            {"name": "one-shot ReferenceAudio (async)", "block": 1, "file": ("oneshot.mp3", "mp3")},
            {"name": "persistent create + reuse", "block": 2, "file": ("persistent.mp3", "mp3")},
            {"name": "reuse known id", "block": 3, "var": ("audio", "mp3"),
             "subs": {"<voice-id>": PUBLIC_VOICE}},
        ],
    },
    {
        "slug": "discover-library-voice",
        "path": f"{COOKBOOK}/discover-library-voice.mdx",
        "cases": [{"name": "library search + synth", "block": 0, "file": ("out.mp3", "mp3"),
                   "subs": {"<voice-id>": PUBLIC_VOICE}}],
    },
    {
        "slug": "voice-agent-loop",
        "path": f"{COOKBOOK}/voice-agent-loop.mdx",
        "cases": [
            # The recipe strips transcribe-2-pro speaker markers before the LLM call.
            {"name": "asr -> reply -> tts (sync)", "block": 0, "file": ("reply.mp3", "mp3"),
             "postamble": "assert '<|speaker' not in reply, reply"},
            {"name": "asr -> reply -> tts (async)", "block": 1, "file": ("reply.mp3", "mp3")},
        ],
    },
    # Realtime speech to text (WebSocket). The recipes are scripts: the postamble runs
    # main() on the fixture clip and checks the printed events. The endpoint is enabled
    # per team, so a key without access (HTTP 403) skips instead of failing.
    {
        "slug": "realtime-transcription",
        "path": f"{COOKBOOK}/realtime-transcription.mdx",
        "cases": [
            {"name": "stream a wav file (sdk, sync)", "block": 0, "postamble": SDK_REALTIME_RUN + """
_run(lambda: main("speech.wav"))
assert any(line.startswith("session ") for line in _lines), _lines
assert any(line.startswith("committed") for line in _lines), _lines
assert any(line.startswith("done: ") for line in _lines), _lines
"""},
            {"name": "stream a wav file (sdk, async)", "block": 1, "postamble": SDK_REALTIME_RUN + """
import asyncio
_run(lambda: asyncio.run(main("speech.wav")))
assert any(line.startswith("committed") for line in _lines), _lines
assert any(line.startswith("done: ") for line in _lines), _lines
"""},
            {"name": "stream a wav file (websocket)", "block": 3, "postamble": REALTIME_RUN + """
assert any(line.startswith("session ") for line in _lines), _lines
assert any(line.startswith("committed") for line in _lines), _lines
assert any(line.startswith("done: ") for line in _lines), _lines
assert any(line.startswith("closed: 1000") for line in _lines), _lines
"""},
        ],
    },
    {
        "slug": "realtime-voice-agent",
        "path": f"{COOKBOOK}/realtime-voice-agent.mdx",
        "cases": [
            # Silence after the speech, so that the turn is committed and answered before the end.
            {"name": "agent loop on a wav file", "block": 0, "postamble": SDK_REALTIME_RUN + """
import asyncio
with wave.open("speech.wav", "rb") as f:
    _params, _audio = f.getparams(), f.readframes(f.getnframes())
with wave.open("speech.wav", "wb") as f:
    f.setparams(_params._replace(nframes=0))
    f.writeframes(_audio + bytes(5 * 2 * _params.framerate))
_run(lambda: asyncio.run(main("speech.wav")))
assert any("<- committed" in line for line in _lines), _lines
_agent = [line.split("-> ")[1] for line in _lines if "-> " in line]
assert _agent[0] == "agent_speaking True" and _agent[-1] == "agent_speaking False", _lines
assert any(line.startswith("context_add") for line in _agent), _lines
assert any(line.endswith(" closed") for line in _lines), _lines
"""},
        ],
    },
]
