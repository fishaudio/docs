// Tests do not read GitHub: git finds the SDK repositories in a folder made here.
// `npm test` loads this first, with a TypeScript SDK that has today's names.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadContract, sha256 } from "./contract.mjs";
import { typescript } from "./typescript.mjs";

// Per SDK its commits in order: { files, tags, main }. One with main: false is
// not on the main branch.
export function fakeReleases(sdks) {
  const dir = mkdtempSync(join(tmpdir(), "sdk-remotes-"));
  process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
  for (const [language, commits] of Object.entries(sdks)) {
    const repo = join(dir, `fish-audio-${language}`);
    const git = (...args) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        cwd: repo,
        stdio: "ignore",
        // Not the settings of this machine, such as signed tags.
        env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      });
    mkdirSync(repo);
    git("init", "--initial-branch=main");
    for (const { files, tags, main = true } of commits) {
      if (!main) git("checkout", "--detach");
      for (const [path, text] of files) {
        mkdirSync(dirname(join(repo, path)), { recursive: true });
        writeFileSync(join(repo, path), text);
      }
      const manifest = [...files].map(([path, text]) => `${sha256(text)}  ${path}\n`);
      writeFileSync(join(repo, "generated.sha256"), manifest.join(""));
      git("add", "--all");
      git("commit", "--allow-empty", "--message", "release");
      for (const tag of tags) git("tag", tag);
      if (!main) git("checkout", "main");
    }
  }
  process.env.GIT_CONFIG_COUNT = "1";
  process.env.GIT_CONFIG_KEY_0 = `url.${pathToFileURL(dir)}/.insteadOf`;
  process.env.GIT_CONFIG_VALUE_0 = "https://github.com/fishaudio/";
}

if (!process.env.GIT_CONFIG_KEY_0?.includes("sdk-remotes-")) {
  fakeReleases({ typescript: [{ files: typescript(loadContract().model), tags: ["v1.0.0"] }] });
}
