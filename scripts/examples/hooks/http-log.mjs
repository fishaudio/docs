// Loaded with `node --import` before a JavaScript or TypeScript example. It
// writes each error answer (4xx except 429) from the Fish Audio API to
// $EXAMPLES_HTTP_LOG, so that an example which catches and prints an API
// error, or reads an error body as data, does not count as passing.
import { appendFileSync } from "node:fs";

const log = process.env.EXAMPLES_HTTP_LOG;
const realFetch = globalThis.fetch;
if (log && realFetch) {
  globalThis.fetch = async function (input, init) {
    const res = await realFetch.call(this, input, init);
    const url =
      typeof input === "string" ? input : (input?.url ?? String(input));
    if (
      /^https:\/\/api\.fish\.audio\//.test(url) &&
      res.status >= 400 &&
      res.status < 500 &&
      res.status !== 429
    ) {
      const method = init?.method ?? input?.method ?? "GET";
      appendFileSync(log, `${res.status} ${method} ${new URL(url).pathname}\n`);
    }
    return res;
  };
}
