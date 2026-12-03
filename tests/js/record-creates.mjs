// Loaded into every example with `node --import`: when the example creates a voice
// (a successful POST /model), append the new voice's id to $FISH_TEST_CREATED_IDS,
// so the runner deletes exactly the voices this run created and nothing else.
// If the id cannot be recorded, the create call fails and stderr names the id, so
// the case fails and the runner can still delete that voice.
import { appendFileSync } from "node:fs";

const file = process.env.FISH_TEST_CREATED_IDS;
const realFetch = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const res = await realFetch(input, init);
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (file && res.ok && method === "POST" && url.pathname === "/model") {
    let id = null;
    try {
      id = (await res.clone().json())._id ?? null;
      if (!id) throw new Error("response has no _id");
      appendFileSync(file, `${id}\n`);
    } catch (e) {
      console.error(`FISH_TEST_UNRECORDED_VOICE ${id ?? "unknown"} (${e.message})`);
      throw new Error(`created voice ${id ?? "(id unknown)"} could not be recorded for cleanup: ${e.message}`);
    }
  }
  return res;
};
