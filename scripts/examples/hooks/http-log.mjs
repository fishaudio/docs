// Loaded with `node --import` before a JavaScript or TypeScript example. It
// writes each error answer (4xx and 5xx; not 429, rate limiting) from the Fish Audio API to
// $EXAMPLES_HTTP_LOG, so that an example which catches and prints an API
// error, or reads an error body as data, does not count as passing.
import { appendFileSync } from "node:fs";

const log = process.env.EXAMPLES_HTTP_LOG;
const realFetch = globalThis.fetch;
if (log && realFetch) {
  const protectedVoices = (process.env.EXAMPLES_PROTECTED_VOICES || "")
    .split(",")
    .filter(Boolean);
  globalThis.fetch = async function (input, init) {
    const url =
      typeof input === "string" ? input : (input?.url ?? String(input));
    const method = (init?.method ?? input?.method ?? "GET").toUpperCase();
    // The shared voice the examples speak with is never changed or deleted.
    if (
      method !== "GET" &&
      method !== "POST" &&
      protectedVoices.some(v => url.includes(`/model/${v}`))
    )
      throw new Error(
        `The examples check refused ${method} ${url}: it would change a shared voice.`
      );
    const res = await realFetch.call(this, input, init);
    if (
      /^https:\/\/api\.fish\.audio\//.test(url) &&
      res.status >= 400 &&
      res.status !== 429
    ) {
      appendFileSync(log, `${res.status} ${method} ${new URL(url).pathname}\n`);
    }
    return res;
  };
}
