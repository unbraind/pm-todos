import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PmClient } from "@unbrained/pm-cli/sdk";
import { packExtension } from "./packed-fixture.ts";
import { cliWorkspace } from "./support/workspaces.ts";

const STATE: Record<string, [string, string]> = {
  "pm-blocked": ["blocked", "calendar"], "pm-canceled": ["canceled", "old"], "pm-closed": ["closed", "app"],
  "pm-open": ["open", ""], "pm-running": ["in_progress", "app,notify"],
};

const { root, tracker, env } = cliWorkspace("pm-todos-sync-", "xdg");
process.on("exit", () => { rmSync(root, { recursive: true, force: true }); });
const pm = join(import.meta.dirname, "..", "node_modules", ".bin", "pm");
/** Run pm in the shared workspace, where the packed package is installed. */
const command = (args: string[], pmRoot: string) => execFileSync(pm, ["--pm-path", pmRoot, ...args], { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
execFileSync(pm, ["init", tracker, "--json"], { cwd: root, env, encoding: "utf8" });
command(["package", "install", packExtension(root), "--project", "--json"], tracker);
let trackers = 0;

/** A copy of the tracker with one item in each state. */
async function workspace() {
  const folder = join(root, `run-${++trackers}`), pmRoot = join(folder, ".agents", "pm"), file = join(folder, "TODO.md");
  cpSync(tracker, pmRoot, { recursive: true });
  const client = new PmClient({ cwd: folder, pmRoot, author: "fixture", noExtensions: true });
  for (const [id, [status, tags]] of Object.entries(STATE)) {
    await client.create({ id, type: "Task", title: `Item ${id.slice(3)}`, status: "open", ...(tags ? { tags } : {}) });
    if (status === "closed") await client.close(id, "Done", { resolution: "Done", expectedResult: "Done", actualResult: "Done" });
    else if (status !== "open") await client.update(id, { status, ...(status === "blocked" ? { blockedReason: "Waits" } : {}) });
  }
  const run = (args: string[]) => JSON.parse(command(["todos", ...args, "--json"], pmRoot)) as Record<string, unknown>;
  const state = async () => Object.fromEntries(((await client.list({ status: "all", full: true })) as { items: { id: string; status: string; tags?: string[] }[] }).items
    .map((item): [string, [string, string]] => [item.id, [item.status, (item.tags ?? []).join(",")]]).sort(([a], [b]) => a.localeCompare(b)));
  return { file, run, state };
}

for (const format of ["markdown", "checkbox", "todojson", "todotxt", "jsonl"]) {
  test(`a sync of an unchanged ${format} file changes no status and no tag`, async () => {
    const { file, run, state } = await workspace();
    run(["export", "--format", format, "--output", file]);
    for (let round = 0; round < 2; round++) {
      const result = run(["sync", file, "--format", format]);
      assert.deepEqual([result.imported, result.skipped], [0, 0]);
      assert.deepEqual(await state(), STATE, `round ${round}`);
    }
  });
}

test("a check mark closes and opens, and a new line below Open gets no tag", async () => {
  const { file, run, state } = await workspace();
  run(["export", "--output", file]);
  writeFileSync(file, readFileSync(file, "utf8").replace("[ ] Item running", "[x] Item running").replace("[x] Item closed", "[ ] Item closed")
    .replace("## Open\n\n", "## Open\n\n- [ ] Written by hand\n").replace(/$/, "\n## Later\n\n- [ ] Item for later\n"));
  const preview = run(["sync", file, "--dry-run"]);
  assert.deepEqual((preview.previews as { title: string; status: string }[]).filter(({ title }) => title.startsWith("Item blocked")).map(({ status }) => status), ["blocked"], "the preview says the same");
  run(["sync", file]);
  const after = await state();
  assert.deepEqual([after["pm-running"], after["pm-closed"], after["pm-blocked"], after["pm-canceled"]], [["closed", "app,notify"], ["open", "app"], STATE["pm-blocked"], STATE["pm-canceled"]]);
  assert.deepEqual(Object.entries(after).filter(([id]) => !(id in STATE)).map(([, value]) => value).sort(), [["open", ""], ["open", "later"]], "a heading of the author is still a tag");
});

test("a status or a tag that the call names is applied", async () => {
  const { file, run, state } = await workspace();
  run(["export", "--output", file]);
  run(["import", file, "--upsert", "--status", "in_progress", "--tags", "team"]);
  const after = await state();
  assert.deepEqual([after["pm-blocked"], after["pm-running"], after["pm-canceled"]], [["in_progress", "calendar,team"], ["in_progress", "app,notify,team"], ["canceled", "old,team"]]);
});
