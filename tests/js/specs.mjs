// Per-page JS test specs. `stdout`: regular expressions the example's output must match;
// `forbid`: ones it must not match; `audio`: ffprobe properties the output file must have.
export const SPECS = [
  // The quick start on the Text to Speech page, the Quick Start and the SDK Quickstart is this shared snippet.
  { slug: "first-request", mdx: "snippets/first-request/javascript.mdx", cases: [{ name: "quick start", block: 0, file: ["welcome.mp3", "mp3"] }] },
  { slug: "features/text-to-speech", mdx: "features/text-to-speech.mdx", cases: [{ name: "language", block: 0, file: ["out.mp3", "mp3"] }] },
  { slug: "features/speech-to-text", mdx: "features/speech-to-text.mdx", cases: [{ name: "primary", block: 0 }] },
  { slug: "features/voice-cloning", mdx: "features/voice-cloning.mdx", cases: [{ name: "primary", block: 0 }] },
  { slug: "manage-voices", mdx: "features/manage-voices.mdx", cases: [{ name: "primary", block: 0 }] },
  { slug: "features/text-to-speech/realtime", mdx: "features/text-to-speech/realtime.mdx", cases: [{ name: "primary", block: 0, file: ["out.mp3", "mp3"] }] },
  { slug: "streaming-to-file", mdx: "developer-guide/sdk-guide/cookbook/streaming-to-file.mdx", cases: [{ name: "primary", block: 0, file: ["output.mp3", "mp3"] }] },
  { slug: "long-text-one-voice", mdx: "developer-guide/sdk-guide/cookbook/long-text-one-voice.mdx", cases: [{ name: "primary", block: 0, file: ["audiobook.wav", "wav"], subs: { "MAX_CHARS = 3000": "MAX_CHARS = 50" }, audio: { sample_rate: 44100, channels: 1 } }] },
  { slug: "instant-voice-cloning", mdx: "developer-guide/sdk-guide/cookbook/instant-voice-cloning.mdx", cases: [{ name: "primary", block: 0, file: ["cloned.mp3", "mp3"] }] },
  { slug: "transcribe-to-captions", mdx: "developer-guide/sdk-guide/cookbook/transcribe-to-captions.mdx", cases: [{ name: "primary", block: 0, file: ["captions.srt", "srt"] }, { name: "vtt", block: 0, file: ["captions.vtt", "srt"] }] },
  { slug: "batch-transcribe-with-language-hint", mdx: "developer-guide/sdk-guide/cookbook/batch-transcribe-with-language-hint.mdx", cases: [{ name: "primary", block: 0 }] },
  { slug: "telephony-8khz-audio", mdx: "developer-guide/sdk-guide/cookbook/telephony-8khz-audio.mdx", cases: [{ name: "primary", block: 0, file: ["out.wav", "wav"], audio: { sample_rate: 8000, channels: 1 } }] },
  { slug: "developer-guide/sdk-guide/cookbook/clone-and-wait-until-ready", mdx: "developer-guide/sdk-guide/cookbook/clone-and-wait-until-ready.mdx", cases: [{ name: "primary", block: 0, file: ["out.mp3", "mp3"] }] },
  { slug: "oneshot-vs-persistent-cloning", mdx: "developer-guide/sdk-guide/cookbook/oneshot-vs-persistent-cloning.mdx", cases: [{ name: "primary", block: 0, file: ["oneshot.mp3", "mp3"] }] },
  { slug: "discover-library-voice", mdx: "developer-guide/sdk-guide/cookbook/discover-library-voice.mdx", cases: [{ name: "primary", block: 0, file: ["out.mp3", "mp3"], subs: { "<voice-id>": "<PUBLIC_VOICE>" } }] },
  { slug: "voice-agent-loop", mdx: "developer-guide/sdk-guide/cookbook/voice-agent-loop.mdx", cases: [{ name: "primary", block: 0, file: ["reply.mp3", "mp3"] }] },
  { slug: "realtime-transcription", mdx: "developer-guide/sdk-guide/cookbook/realtime-transcription.mdx", cases: [{ name: "stream a wav file", block: 0, subs: { "process.argv[2]": '"speech.wav"' },
      // committed text with the fixture's phrase, no error event, the session's end, a normal close
      transcript: true, forbid: ["^error "],
      stdout: ["^committed ", "^done: ", "^closed: 1000\\b"] }] },
];
