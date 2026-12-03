// Loaded into every example with `node --import`: when the example creates a voice
// (a successful POST /model), append the new voice's id to $FISH_TEST_CREATED_IDS,
// so the runner deletes exactly the voices this run created and nothing else.
import { appendFileSync } from "node:fs";

const file = process.env.FISH_TEST_CREATED_IDS;
const realFetch = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const res = await realFetch(input, init);
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (file && res.ok && method === "POST" && url.pathname === "/model") {
    try {
      const id = (await res.clone().json())._id;
      if (id) appendFileSync(file, `${id}\n`);
    } catch {}
  }
  return res;
};
