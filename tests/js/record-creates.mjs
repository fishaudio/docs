// Loaded into every example with `node --import`: when the example creates a voice
// (a successful POST /model), append one JSON line {"id": "<complete id>"} to
// $FISH_TEST_CREATED_IDS, so the runner deletes exactly the voices this run created.
// If that fails, the create call fails and stderr carries one JSON line after
// FISH_TEST_UNRECORDED_VOICE, with the id, or null when the response had none.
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
      const body = await res.clone().json();
      if (typeof body?._id !== "string" || !body._id) throw new Error("response has no _id");
      id = body._id;
      // The leading newline keeps this record on its own line after a partial earlier one.
      appendFileSync(file, "\n" + JSON.stringify({ id }) + "\n");
    } catch (e) {
      console.error(`FISH_TEST_UNRECORDED_VOICE ${JSON.stringify({ id, reason: e.message })}`);
      throw new Error(`created voice ${id ?? "(id unknown)"} could not be recorded for cleanup: ${e.message}`);
    }
  }
  return res;
};
