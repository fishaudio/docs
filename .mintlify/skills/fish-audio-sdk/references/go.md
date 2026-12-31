# Go: `github.com/fishaudio/fish-audio-go`

```bash
go get github.com/fishaudio/fish-audio-go   # in a new directory, run `go mod init example.com/app` first
```

Fragments below assume `client := fishaudio.NewClient()` (it reads `FISH_API_KEY`), a `ctx`, and a function that returns an `error`. For a field of type `*bool`, write `fishaudio.Bool(false)`.

Full guide: `https://github.com/fishaudio/fish-audio-go/blob/main/docs/guide.md`. Every type: `https://pkg.go.dev/github.com/fishaudio/fish-audio-go`.

## Text to speech

`SKILL.md` has a complete program. `ConvertParams` and `StreamParams` have the same fields: `Text`, `Model`, `ReferenceID`, `References`, `Format`, `Latency`, `Language`, `Speed`, `Config`.

```go
audio, err := client.TTS.Convert(ctx, &fishaudio.ConvertParams{
	Text:        "[cheerful] Your order has shipped.",
	Model:       fishaudio.ModelS3Pro,
	ReferenceID: "802e3bc2b27e49c2995d23ef70e6ac89",
	Format:      fishaudio.AudioFormatWAV, // MP3 (default), WAV, PCM, Opus
	Config:      &fishaudio.TTSConfig{Prosody: &fishaudio.Prosody{Speed: 1.2, Volume: -5}},
})
if err != nil {
	return err
}
if err := os.WriteFile("order.wav", audio, 0o644); err != nil {
	return err
}
```

- Models: `ModelS3Pro` (default), `ModelS3ProFree`, `ModelDrama3`, `ModelS21Pro`, `ModelS2Pro`, `ModelS1` (S1 is retired; served by `s3-pro`).
- `ReferenceID` is one voice. For a dialogue with several voices, send the request yourself (`fish-audio-api` skill).

Write chunks as they arrive:

```go
stream, err := client.TTS.Stream(ctx, &fishaudio.StreamParams{
	Text:  "A long passage.",
	Model: fishaudio.ModelS3Pro,
})
if err != nil {
	return err
}
defer stream.Close()

out, err := os.Create("passage.mp3")
if err != nil {
	return err
}
defer out.Close()
for stream.Next() {
	if _, err := out.Write(stream.Bytes()); err != nil {
		return err
	}
}
if err := stream.Err(); err != nil { // always check: passage.mp3 is then incomplete
	return err
}
```

For captions, `client.TTS.ConvertWithTimestamps` takes `&fishaudio.ConvertParams{Text: ...}` and returns `Audio` and `Segments` (`Text`, `Start`, `End` in seconds).

## Speech from an LLM stream

Send text on a channel as it arrives and close the channel after the last piece.

```go
text := make(chan string)
speech, err := client.TTS.StreamWebSocket(ctx, text, &fishaudio.StreamParams{Model: fishaudio.ModelS3Pro}, nil)
if err != nil {
	return err
}
defer speech.Close()
// Once connected, ctx no longer ends the stream by itself: tie them together.
stop := context.AfterFunc(ctx, func() { speech.CloseWithError(context.Cause(ctx)) })
defer stop()

go func() {
	defer close(text)
	for _, token := range []string{"Hello, ", "this is ", "streaming."} { // your LLM's tokens
		select {
		case text <- token:
		case <-speech.Done(): // the stream ended first
			return
		}
	}
	// If the LLM fails, call speech.CloseWithError(err) so a partial reply is not taken as whole.
}()

reply, err := os.Create("reply.mp3") // or your audio player
if err != nil {
	return err
}
defer reply.Close()
for speech.Next() {
	if _, err := reply.Write(speech.Bytes()); err != nil {
		return err
	}
}
if err := speech.Err(); err != nil {
	return err
}
```

A sentence followed by a pause is spoken without waiting for more text; a period straight after a digit (`3.`) does not count as the end of one. To force out any other text, send `fishaudio.Flush` on the channel.

## Speech to text

```go
recording, err := os.ReadFile("meeting.mp3")
if err != nil {
	return err
}
result, err := client.ASR.Transcribe(ctx, recording, &fishaudio.TranscribeParams{
	Model: fishaudio.ASRModelTranscribe2Pro, // set it: the SDK sends no model otherwise
	Pro:   &fishaudio.ASRProOptions{Keyterms: []string{"Fish Audio"}},
})
if err != nil {
	return err
}
fmt.Println(result.Text)
for _, turn := range result.SpeakerTurns {
	fmt.Printf("[%.2f-%.2f] %s: %s\n", turn.Start, turn.End, turn.Speaker, turn.Text)
}
```

- `result.Segments` has word times. `Language: "en"` is an optional hint.
- Plain text without speaker markers and sound cues: `Pro: &fishaudio.ASRProOptions{Diarize: fishaudio.Bool(false), TagAudioEvents: fishaudio.Bool(false)}`.
- `ASRProOptions` also has `NumSpeakers`, `MinSpeakers`, `MaxSpeakers`, `TextFormat` and `Verbatim`.
- A request is limited to 240 s. For long recordings, create the client with `fishaudio.WithTimeout(15 * time.Minute)`.
- Live audio: `client.ASR.StreamWebSocket` with `ASRModelTranscribeStream2`. Example: `https://github.com/fishaudio/fish-audio-go/blob/main/docs/guide.md#realtime-speech-to-text`.

## Voices

```go
voices, err := client.Voices.List(ctx, &fishaudio.ListVoicesParams{
	Title:    "narration", // search the public library; SelfOnly: true lists your own
	Language: []string{"en"},
	PageSize: 10,
})
if err != nil {
	return err
}
for _, v := range voices.Items {
	fmt.Println(v.ID, v.Title, v.Languages, v.Tags)
}
```

`Voices.Get`, `Voices.Update` and `Voices.Delete` take the voice ID. A delete cannot be undone: confirm with the user first.

### Clone a voice

For one request, pass the clip and its exact transcript as `References`. 10 to 30 seconds of clean speech works best.

```go
sample, err := os.ReadFile("sample.wav")
if err != nil {
	return err
}
cloned, err := client.TTS.Convert(ctx, &fishaudio.ConvertParams{
	Text:       "This is spoken in the cloned voice.",
	Model:      fishaudio.ModelS3Pro,
	References: []fishaudio.ReferenceAudio{{Audio: sample, Text: "Exact transcript of sample.wav."}},
})
if err != nil {
	return err
}
if err := os.WriteFile("cloned.mp3", cloned, 0o644); err != nil {
	return err
}
```

To reuse the voice, create it once, wait until it is trained, and pass its ID as `ReferenceID`:

```go
clip, err := os.ReadFile("sample.wav")
if err != nil {
	return err
}
voice, err := client.Voices.Create(ctx, &fishaudio.CreateVoiceParams{
	Title:  "My Voice", // private by default
	Voices: [][]byte{clip},
})
if err != nil {
	return err
}
for voice.State == fishaudio.ModelStateCreated || voice.State == fishaudio.ModelStateTraining {
	time.Sleep(2 * time.Second)
	if voice, err = client.Voices.Get(ctx, voice.ID); err != nil {
		return err
	}
}
if voice.State != fishaudio.ModelStateTrained {
	return fmt.Errorf("voice training ended in state %q", voice.State)
}
fmt.Println(voice.ID)
```

## Errors

Match with `errors.As`. Every HTTP error status is an `*fishaudio.APIError` (`StatusCode`, `Message`, `ErrorCode`, `TraceID`). These also have their own type; any other status, such as 413 or 415, is a plain `*APIError`:

| Status | Type |
| --- | --- |
| 400 | `*BadRequestError` (also an unknown `ReferenceID`) |
| 401 | `*AuthenticationError` |
| 402 | `*PaymentRequiredError` (no API credit, or the key's spend limit) |
| 403 | `*PermissionDeniedError` (v1.19.0+; before: `*PermissionError`, still the same type) |
| 404, 409 | `*NotFoundError`, `*ConflictError` |
| 422 | `*UnprocessableEntityError` (v1.19.0+; before: `*ValidationError`, still the same type) |
| 429 | `*RateLimitError` |
| 5xx | `*ServerError` |
| no answer | `*APIConnectionError`; `Timeout()` tells a timeout apart |

```go
_, err := client.TTS.Convert(ctx, &fishaudio.ConvertParams{Text: "Hello!", Model: fishaudio.ModelS3Pro})
var limited *fishaudio.RateLimitError
var apiErr *fishaudio.APIError
switch {
case errors.As(err, &limited):
	// The wait the API asks for, or your own backoff when it names none.
	return fmt.Errorf("retry after %v: %w", limited.RetryAfter.Or(time.Second), err)
case errors.As(err, &apiErr):
	return fmt.Errorf("status %d, trace %s: %w", apiErr.StatusCode, apiErr.TraceID, err)
case err != nil:
	return err // no answer, or ctx ended
}
```

- Reads (`Voices.List`, `Voices.Get`, `Account.*`) are retried up to twice on 408, 429, 5xx and a failed connection, but not after a timeout or when the API asks for a wait of more than 60 s. `fishaudio.WithMaxRetries(0)` turns this off. Text to speech, transcription and voice writes are sent once.
- Limit a whole call with a deadline on `ctx`. A failed realtime stream reports through `Err()`.
