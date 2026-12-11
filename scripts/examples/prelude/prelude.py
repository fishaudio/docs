# Prelude for a Python example that makes no client of its own: it continues
# a page that made one earlier. Names below stand in for the reader's own code.
import asyncio
import os

from fishaudio import AsyncFishAudio, FishAudio
from fishaudio.types import Prosody, ReferenceAudio, TTSConfig
from fishaudio.utils import save

client = FishAudio()

with open("audio.mp3", "rb") as _f:
    audio_bytes = _f.read()


def send_to_websocket(chunk):
    pass


def send_to_player(chunk):
    pass


def update_captions(segments):
    pass


def text_chunks():
    yield "Hello, "
    yield "world."


stream_text = llm_tokens = text_chunks


def play_audio(chunk):
    pass


with open("audio.wav", "rb") as _f:
    sample = _f.read()


traceparent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01"


def current_traceparent():
    return traceparent


# ---- example ----
