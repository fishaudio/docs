// Prelude for a JavaScript or TypeScript example that continues its page: the
// page imported the SDK and made the client earlier. Names go on globalThis so
// that a block declaring the same name itself still runs.
Object.assign(
  globalThis,
  await import("fish-audio"),
  await import("node:fs/promises")
);
globalThis.createReadStream = (await import("node:fs")).createReadStream;
globalThis.fishAudio = new FishAudioClient({
  apiKey: process.env.FISH_API_KEY,
});
globalThis.client = globalThis.fishAudio;
globalThis.audioFile = new File([await readFile("audio.mp3")], "audio.mp3");
globalThis.request = { text: "Hello, world!" };
globalThis.textStream = (async function* () {
  yield "Hello, ";
  yield "world.";
})();
globalThis.audio = (async function* () {})();
globalThis.currentTraceparent = () => globalThis.traceparent;
globalThis.traceparent =
  "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";

// ---- example ----
