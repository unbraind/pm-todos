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
  return { client, file, run, state };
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

test("only the headings of an export are no tags, whichever lines are read", async () => {
  const { file, run, state } = await workspace();
  writeFileSync(file, "## Open\n\n- [ ] Item open <!-- pm-open -->\n- [ ] By hand\n");
  run(["import", file, "--upsert"]);
  assert.deepEqual((await state())["pm-open"], ["open", "open"], "the author chose this heading");
  run(["export", "--output", file]);
  writeFileSync(file, readFileSync(file, "utf8").replace("## Open\n\n", "## Open\n\n- [ ] New line\n"));
  const { previews } = run(["import", file, "--upsert", "--section", "Open", "--dry-run"]) as { previews: { title: string; tags: string[] }[] };
  assert.deepEqual(previews.find(({ title }) => title === "New line")?.tags, []);
});

test("an export grouped by sprint can move on without collecting sprint names", async () => {
  const { client, file, run, state } = await workspace();
  for (const sprint of ["alpha", "beta"]) {
    await client.update("pm-running", { sprint });
    run(["export", "--group-by", "sprint", "--output", file]);
    assert.match(readFileSync(file, "utf8"), new RegExp(`grouped by sprint -->[^]*## ${sprint}\n`));
    run(["import", file, "--upsert"]);
    assert.deepEqual(await state(), STATE);
  }
  writeFileSync(file, `${readFileSync(file, "utf8")}\n## Later\n\n- [ ] New line\n`);
  const { previews } = run(["import", file, "--upsert", "--dry-run"]) as { previews: { title: string; tags: string[] }[] };
  assert.deepEqual(previews.find(({ title }) => title === "New line")?.tags, ["later"], "a heading that the author adds is a tag");
});

test("a task list for GitHub can be read back without new tags", async () => {
  const { file, run, state } = await workspace();
  run(["export", "--format", "tasklist", "--output", file]);
  const text = readFileSync(file, "utf8");
  run(["export", "--format", "tasklist", "--output", file]);
  assert.equal(readFileSync(file, "utf8"), text, "an unchanged tracker gives the same list");
  writeFileSync(file, text.replace("## Open", "## OPEN"));
  run(["import", file, "--upsert"]);
  assert.deepEqual(await state(), STATE);
});

test("a filter does not hide a line whose title fits several items", async () => {
  const { client, file, run } = await workspace();
  for (const id of ["one", "two"]) await client.create({ id, type: "Task", title: "Deploy", status: "blocked", blockedReason: "Waits" });
  writeFileSync(file, "- [ ] Deploy\n- [ ] Item open <!-- pm-open -->\n");
  assert.throws(() => run(["sync", file, "--filter", "status=open"]), /Ambiguous TODO rows/);
  assert.match(readFileSync(file, "utf8"), /^- \[ \] Deploy\n/, "the file is unchanged");
  assert.throws(() => run(["sync", file, "--status", "", "--filter", "status=open"]), /Ambiguous TODO rows/);
  assert.doesNotMatch(JSON.stringify(run(["import", file, "--upsert", "--filter", "type=Issue"])), /"(?:updated|imported)":[1-9]/, "a line that the filter leaves out anyway is no problem");
  assert.doesNotMatch(JSON.stringify(run(["import", file, "--upsert", "--status", "in_progress", "--filter", "status=open"])), /"(?:updated|imported)":[1-9]/, "nor is one whose status the call names");
});

test("a status filter looks at the status of the item, not at the check mark", async () => {
  const { file, run, state } = await workspace();
  run(["export", "--output", file]);
  const { updated } = run(["import", file, "--upsert", "--filter", "status=in_progress", "--tags", "now"]);
  assert.equal(updated, 1);
  assert.deepEqual(await state(), { ...STATE, "pm-running": ["in_progress", "app,notify,now"] });
});

test("a lowercase type filter imports and reexports the canonical type", async () => {
  const { file, run } = await workspace();
  writeFileSync(file, "- [ ] First issue\n");
  assert.equal(run(["import", file, "--type", "issue", "--filter", "type=issue"]).imported, 1);
  writeFileSync(file, "- [ ] Second issue\n");
  const result = run(["sync", file, "--type", "issue", "--filter", "type=issue"]);
  assert.deepEqual([result.imported, result.reexported], [1, 2]);
  assert.match(readFileSync(file, "utf8"), /Second issue \[Issue\]/);
});

test("combined filters refuse an ambiguous source id when a later match qualifies", async () => {
  const { client, file, run, state } = await workspace();
  const source = "<!-- external-duplicate -->";
  writeFileSync(file, `- [ ] First copy ${source}\n`);
  assert.equal(run(["import", file, "--type", "Issue", "--priority", "0"]).imported, 1);
  writeFileSync(file, `- [ ] Second copy ${source}\n`);
  assert.equal(run(["import", file, "--type", "Feature", "--priority", "4"]).imported, 1);
  const items = (await client.listAllComplete()).items;
  const feature = items.find((item) => item.title === "Second copy");
  assert.ok(feature);
  await client.update(feature.id, { status: "blocked", blockedReason: "Waits" });
  const text = `- [ ] Edited copy ${source}\n`, before = await state();
  writeFileSync(file, text);
  for (const flags of [["--dry-run"], []]) {
    assert.throws(() => run(["sync", file, "--filter", "status=blocked,type=Feature", ...flags]), /Ambiguous TODO rows/);
    assert.equal(readFileSync(file, "utf8"), text);
    assert.deepEqual(await state(), before);
  }
});

test("JSON Lines without tags or a status keep those of the item", async () => {
  const { file, run, state } = await workspace();
  writeFileSync(file, ["running", "closed"].map((name) => JSON.stringify({ id: `pm-${name}`, title: `Item ${name}`, type: "Task" })).join("\n"));
  run(["import", file, "--upsert", "--format", "jsonl", "--todotxt-mapping", "fidelity"]);
  assert.deepEqual(await state(), STATE);
});

test("a status or a tag that the call names is applied", async () => {
  const { file, run, state } = await workspace();
  run(["export", "--output", file]);
  run(["import", file, "--upsert", "--status", "in_progress", "--tags", "team"]);
  const after = await state();
  assert.deepEqual([after["pm-blocked"], after["pm-running"], after["pm-canceled"]], [["in_progress", "calendar,team"], ["in_progress", "app,notify,team"], ["canceled", "old,team"]]);
});
