/** Inspect the committed input of a public-corpus validation script. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";

/** Check the public remote before resolving the main ref used for the archive. */
export function publicFleetRef(repo: string): { remote: string; head: string } {
  const remote = execFileSync("git", ["-C", repo, "remote", "get-url", "origin"], { encoding: "utf8" }).trim();
  assert.match(remote, /^https:\/\/github\.com\/unbraind\/pm-[a-z-]+(?:\.git)?$/);
  const head = execFileSync("git", ["-C", repo, "rev-parse", "origin/main"], { encoding: "utf8" }).trim();
  return { remote, head };
}

/** Extract committed inputs only, outside the mutable checkout. */
export function archiveGitFiles(repo: string, ref: string, destination: string, paths: string[] = []): void {
  mkdirSync(destination, { recursive: true });
  const tar = execFileSync("git", ["-C", repo, "archive", "--format=tar", ref, ...paths], { maxBuffer: 64 * 1024 * 1024 });
  execFileSync("tar", ["-xf", "-", "-C", destination], { input: tar });
}
