// Which pages get audio: those that show the page player,
// `<AudioTranscript page="…" />` (snippets/audio-transcript.jsx). Other pages
// have nowhere to play audio, so none is generated for them.

// Removes what is shown as text rather than rendered: fenced code blocks
// (``` or ~~~, closed by a fence of the same character at least as long, or
// running to the end of the file), inline code, and MDX and HTML comments.
export function stripNonRendered(content) {
  const kept = [];
  let fence = null;
  for (const line of content.split("\n")) {
    const match = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (
        match &&
        match[1][0] === fence[0] &&
        match[1].length >= fence.length &&
        line.trim() === match[1]
      ) {
        fence = null;
      }
      continue;
    }
    if (match) {
      fence = match[1];
      continue;
    }
    kept.push(line);
  }
  return kept
    .join("\n")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/`[^`\n]*`/g, "");
}

// The page's player, or null when it has none. `page` is the literal value of
// a `page="…"` attribute, or null when the attribute is missing or not a
// plain string.
export function findPlayer(content) {
  const rendered = stripNonRendered(content);
  const tag = /<AudioTranscript\b([^>]*)>/.exec(rendered);
  if (!tag) return null;
  const page = /\bpage\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(tag[1]);
  return { page: page ? (page[1] ?? page[2]) : null };
}
