/** An import with --upsert, or a sync, of a list that changes nothing. */
import extension, { updateChangesNothing, type PmItem } from "../index.ts";
import { PmClient } from "@unbrained/pm-cli/sdk";
import { createExtensionTestHarness } from "@unbrained/pm-cli/sdk/testing";
import { test, type TestContext } from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

/** A tracker with items that use every field of a list, and the import, export and sync of the package. */
async function project(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "todos-unchanged-")), pmRoot = join(root, ".agents", "pm"), file = join(root, "list.txt");
  const client = new PmClient({ cwd: root, pmRoot, author: "fixture", noExtensions: true });
  await client.init("demo", { defaults: true, agentGuidance: "skip", mergeFence: false });
  const create = async (options: Record<string, unknown>) => (await client.create({ type: "Task", description: "Text", ...options } as Parameters<typeof client.create>[0])).item.id;
  const shed = await create({ title: "Build a shed", type: "Feature", priority: "1", tags: "garden,wood", deadline: "2027-05-01T17:30:00.000Z" });
  const roof = await create({ title: "Cover the roof", parent: shed, assignee: "kim", sprint: "spring", body: "Use tar", acceptanceCriteria: "It is dry" });
  const wall = await create({ title: "Paint the wall", type: "Issue" });
  await client.close(wall, "Painted twice");
  const harness = await createExtensionTestHarness(extension, { name: "pm-todos", capabilities: ["commands", "schema", "importers", "preflight"] });
  const said: string[] = [];
  t.mock.method(console, "error", (line: string) => { said.push(line); });
  t.after(async () => { await harness.deactivate(); rmSync(root, { recursive: true, force: true }); });
  return {
    client, file, said, shed, roof, wall,
    items: async () => (await client.listAllComplete({ includeBody: true })).items,
    save: (format: string) => harness.runExporter({ exporter: "todos", options: { output: file, format, metadata: true }, pmRoot }),
    load: async (format: string) => (await harness.runImporter({ importer: "todos", args: [file], options: { format, upsert: true }, pmRoot })).result,
  };
}

/** Change rows of a JSON Lines file by the id of their item. */
function editRows(file: string, edits: Record<string, object>) {
  const rows = readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { id: string });
  writeFileSync(file, rows.map((row) => JSON.stringify({ ...row, ...edits[row.id] })).join("\n"));
}

for (const format of ["markdown", "checkbox", "jsonl"]) test(`--upsert of an unchanged ${format} list writes nothing`, async (t) => {
  const { file, said, items, save, load, shed, roof } = await project(t);
  await save(format);
  const before = await items();
  const updates = t.mock.method(PmClient.prototype, "update");
  assert.deepEqual(await load(format), { imported: 0, updated: 3, skipped: 0 });
  assert.equal(updates.mock.callCount(), 0);
  // Every write changes `updated_at`.
  assert.deepEqual(await items(), before);
  assert.ok(said.some((line) => line.includes("updated 3 (3 already up to date)")), said.join("\n"));

  // One edited line is one update.
  writeFileSync(file, readFileSync(file, "utf8").replace("Cover the roof", "Cover the new roof"));
  await load(format);
  assert.deepEqual(updates.mock.calls.map(({ arguments: [id] }) => id), [roof]);
  assert.equal((await items()).find(({ id }) => id === roof)?.title, "Cover the new roof");
  assert.ok(said.some((line) => line.includes("updated 3 (2 already up to date)")), said.join("\n"));

  // Another day is a change, and the same day keeps the time.
  const deadline = async () => (await items()).find(({ id }) => id === shed)?.deadline;
  assert.equal(await deadline(), "2027-05-01T17:30:00.000Z");
  writeFileSync(file, readFileSync(file, "utf8").replace("2027-05-01", "2027-05-02"));
  await load(format);
  assert.equal((await deadline())?.slice(0, 10), "2027-05-02");
});

test("a day in a JSON Lines row is an edit of a deadline with a time", async (t) => {
  const { file, items, save, load, shed } = await project(t);
  await save("jsonl");
  writeFileSync(file, readFileSync(file, "utf8").replace("2027-05-01T17:30:00.000Z", "2027-05-01"));
  await load("jsonl");
  assert.equal((await items()).find(({ id }) => id === shed)?.deadline, "2027-05-01T00:00:00.000Z");
  // That day is stored as its midnight, so the same file changes nothing any more.
  const updates = t.mock.method(PmClient.prototype, "update");
  await load("jsonl");
  assert.equal(updates.mock.callCount(), 0);
});

test("a row of which something was left out is not counted as up to date", async (t) => {
  const { file, said, save, load, roof, wall } = await project(t);
  await save("jsonl");
  // A parent that no item stands for, and a value that is no text.
  editRows(file, { [wall]: { parent: "demo-nowhere" }, [roof]: { goal: {} } });
  const result = await load("jsonl") as { updated: number; left_out?: string[] };
  assert.equal(result.updated, 3);
  assert.equal(result.left_out?.length, 2, JSON.stringify(result.left_out));
  assert.ok(said.some((line) => line.includes("updated 3 (1 already up to date)")), said.join("\n"));
});

test("an item that only gets another parent is not counted as up to date", async (t) => {
  const { file, said, items, save, load, shed, roof, wall } = await project(t);
  await save("jsonl");
  editRows(file, { [wall]: { parent: shed } });
  await load("jsonl");
  const parents = new Map((await items()).map(({ id, parent }) => [id, parent]));
  assert.deepEqual([parents.get(wall), parents.get(roof)], [shed, shed]);
  assert.ok(said.some((line) => line.includes("updated 3 (2 already up to date)")), said.join("\n"));
});

test("an update changes nothing only when every option is known and its value is there already", () => {
  const item = { id: "demo-1", title: "Wall", type: "Issue", status: "open", priority: 1, tags: ["path", "garden"], sprint: "spring", todos_kv: { rec: "1w" }, todos_creation_date: "2027-01-01" } as PmItem;
  for (const update of [
    {}, { title: "Wall", type: "issue", priority: "1", deadline: undefined }, { tags: "garden,path" }, { addTags: ["garden"] }, { description: "" },
    { unset: ["deadline", "todos_todotxt"] }, { field: ['todos_kv={"rec":"1w"}', "todos_creation_date=2027-01-01"] },
  ]) assert.ok(updateChangesNothing(update, item), JSON.stringify(update));
  for (const update of [
    { title: "wall" }, { type: "Task" }, { priority: "2" }, { tags: "garden" }, { addTags: ["wood"] }, { description: "New" }, { status: "open" }, { closeReason: "Done" }, { deadline: "2027-05-01" }, { deadline: "+3d" },
    { unset: ["sprint"] }, { unset: ["goal"] }, { field: ["todos_kv={}"] }, { field: ["todos_source_id=x-1"] }, { body: "Text" },
  ]) assert.ok(!updateChangesNothing(update, item), JSON.stringify(update));
  const due = { ...item, deadline: "2027-05-01T00:00:00.000Z" };
  for (const deadline of ["2027-05-01", "2027-05-01T00:00:00.000Z"]) assert.ok(updateChangesNothing({ deadline }, due), deadline);
  for (const deadline of ["2027-05-01 ", "2027-05-02", "2027-05-01T02:00:00+02:00"]) assert.ok(!updateChangesNothing({ deadline }, due), deadline);
  const bare = { id: "demo-2", title: "Bare", status: "open" } as PmItem;
  assert.ok(updateChangesNothing({ tags: "" }, bare));
  assert.ok(!updateChangesNothing({ tags: "" }, item));
  assert.ok(!updateChangesNothing({ tags: "garden" }, bare));
  assert.ok(!updateChangesNothing({ addTags: ["garden"] }, bare));
  assert.ok(!updateChangesNothing({ type: "Task" }, bare));
  assert.ok(!updateChangesNothing({}, undefined));
});
