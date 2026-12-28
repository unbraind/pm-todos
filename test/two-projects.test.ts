/** A TODO file that goes from one project into another, a second time, and back. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { before } from "node:test";

import { PmClient, resolveRuntimeFieldRegistry } from "@unbrained/pm-cli/sdk";
import { createExtensionTestHarness, type ExtensionTestHarness } from "@unbrained/pm-cli/sdk/testing";

import extension from "../index.ts";
import { detailOptions } from "../item-details.ts";
import { packExtension } from "./packed-fixture.ts";
import { cliWorkspace } from "./support/workspaces.ts";

const { root, env } = cliWorkspace("pm-todos-two-", "xdg");
const pmBin = join(process.cwd(), "node_modules", ".bin", "pm");
/** Run pm in the workspace of these tests. */
const pm = (...args: string[]): string => execFileSync(pmBin, args, { cwd: root, env, encoding: "utf8" });
const archive = packExtension(root);
let harness: ExtensionTestHarness;
let projects = 0;

before(async () => {
  harness = await createExtensionTestHarness(extension, { name: "pm-todos", capabilities: ["commands", "schema", "importers", "preflight"] });
});
process.on("exit", () => rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));

/** Create a project with its own prefix, and optionally with a field that only it declares. */
function project(prefix: string, ...fields: string[]): { path: string; client: PmClient } {
  const path = join(root, `${prefix}-${projects += 1}`);
  pm("init", path, "--json");
  const settings = join(path, "settings.json"), value = JSON.parse(readFileSync(settings, "utf8")) as Record<string, unknown>;
  writeFileSync(settings, JSON.stringify({ ...value, id_prefix: `${prefix}-` }, null, 2) + "\n");
  pm("--pm-path", path, "package", "install", archive, "--project", "--json");
  for (const field of fields) pm("--pm-path", path, "schema", "add-field", field, "--type", "string", "--commands", "create,update", "--json");
  return { path, client: new PmClient({ pmRoot: path, cwd: root, author: "tester" }) };
}

/** Everything that an item says, with titles in place of ids, without the times and authors of this tracker. */
async function told(client: PmClient): Promise<Record<string, Record<string, unknown>>> {
  const { items } = await client.listAllComplete({ includeBody: true });
  const title = (id: unknown): unknown => items.find((item) => item.id === id)?.title ?? id;
  return Object.fromEntries(items.map((item) => {
    const { id: _id, created_at: _created, updated_at: _updated, closed_at: _closed, author: _author, parent, blocked_by, dependencies, ...rest } = item;
    const own = Object.fromEntries(Object.entries(rest).filter(([key]) => !key.startsWith("todos_")));
    const links = ((dependencies ?? []) as Array<{ id: string; kind: string }>).map((link) => `${link.kind} ${String(title(link.id))}`).sort();
    return [item.title, { ...own, parent: title(parent), blocked_by: title(blocked_by), links }];
  }).sort(([left], [right]) => String(left).localeCompare(String(right))));
}

/** Import a file and return the receipt. The process keeps its own exit code. */
async function load(path: string, file: string, options: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  try {
    return (await harness.runImporter({ importer: "todos", args: [file], options: { format: "jsonl", upsert: true, ...options }, pmRoot: path })).result as Record<string, unknown>;
  } finally { process.exitCode = 0; }
}
/** Export a project to a file and return its name. */
async function save(path: string, name: string, options: Record<string, unknown> = {}): Promise<string> {
  const file = join(root, name);
  await harness.runExporter({ exporter: "todos", options: { format: "jsonl", output: file, ...options }, pmRoot: path });
  return file;
}
/** Write rows to a file. */
function rows(name: string, ...list: object[]): string {
  const file = join(root, name);
  writeFileSync(file, list.map((row) => JSON.stringify(row)).join("\n") + "\n");
  return file;
}
const LOG = 'x, y=1; "q" \\ regex \\"z\\"\n\n- a list, <tag> & ümlaut 🚀\n```\ncode\n```\n\\';

test("JSON Lines carries a project with its hierarchy, blockers, texts, logs and fields into another and back", async () => {
  const a = project("aa", "cost_center"), b = project("bb", "cost_center");
  const at = "2026-12-01T09:00:00.000Z";
  /** Create an item and return its id. */
  const create = async (options: Parameters<PmClient["create"]>[0]): Promise<string> => (await a.client.create(options)).item.id;
  const root_ = await create({ title: "Root", type: "Epic", body: "Text\n\n---\n\n- b", tags: "a b,c", goal: "g", release: "r1", estimatedMinutes: "90", order: "3", confidence: "high" });
  const blocker = await create({ title: "Blocker", type: "Issue", severity: "high", regression: "true", expectedResult: "works", ...{ costCenter: 'CC-07 "x", y' } });
  const child = await create({ title: "Child", type: "Task", parent: root_, status: "in_progress", assignee: "bob" });
  await create({
    title: "Grandchild", type: "Task", parent: child, status: "blocked", blockedBy: blocker, blockedReason: "waits",
    dep: [`id=${blocker},kind=blocked_by`, `id=${root_},kind=related`],
    comment: [`author=bob,created_at=${at},text="${LOG.replaceAll('"', '\\"')}"`], note: ["text=n"], learning: ["text=l"],
  });
  await create({ title: "Done", type: "Task", parent: root_, status: "closed", closeReason: "It works", completedAt: at, resolution: "r" });
  await create({ title: "Closed", type: "Task", status: "closed", closeReason: "ok" });
  await a.client.update(await create({ title: "Dropped", type: "Task" }), { status: "canceled", closeReason: "Not needed" });
  await a.client.update(root_, { blockedBy: "a decision of the board" });

  const before_ = await told(a.client), first = await save(a.path, "a.jsonl");
  assert.equal((before_.Grandchild!.comments as Array<{ text: string }>)[0]!.text, LOG);
  assert.deepEqual(await load(b.path, first), { imported: 7, updated: 0, skipped: 0 });
  const there = await told(b.client);
  assert.deepEqual(there, before_);

  const items = await b.client.listAllComplete({ includeBody: true });
  assert.deepEqual(await load(b.path, first), { imported: 0, updated: 7, skipped: 0 }, "a second import finds every item again");
  assert.deepEqual((await b.client.listAllComplete({ includeBody: true })).items.map(({ updated_at: _, ...item }) => item), items.items.map(({ updated_at: _, ...item }) => item));

  const back = await save(b.path, "b.jsonl");
  assert.deepEqual(await load(a.path, back), { imported: 0, updated: 7, skipped: 0 }, "the way back finds the first items");
  assert.deepEqual(await told(a.client), before_);
  // The times of the first items are their own. A copy of them would hide later ones from the next export.
  assert.ok(!JSON.stringify((await a.client.listAllComplete()).items).includes("todos_source_"));

  // Restored in a new tracker with the same prefix, the items still know the first project.
  const restored = project("bb", "cost_center");
  assert.deepEqual(await load(restored.path, back), { imported: 7, updated: 0, skipped: 0 });
  assert.deepEqual(await load(restored.path, first), { imported: 0, updated: 7, skipped: 0 });
});

test("a change in the file reaches the item, and what only the item has stays", async () => {
  const { path, client } = project("cc");
  const begin = await load(path, rows("c1.jsonl",
    { id: "cc-one", title: "One", status: "closed", close_reason: "first", completed_at: "2026-12-01T09:00:00.000Z", body: "old", comments: [{ text: "kept" }] },
    { id: "cc-two", title: "Two" }, { id: "cc-three", title: "Three", parent: "cc-two" },
    { title: "Four", status: "closed", closed_at: "2026-11-01T09:00:00.000Z" }, { title: "Five", status: "canceled", close_reason: "no", completed_at: "2026-11-01T09:00:00.000Z" }));
  const { Five } = await told(client);
  assert.deepEqual([Five!.status, Five!.close_reason, Five!.completed_at], ["canceled", "no", undefined], "a canceled item was not completed");
  assert.match((begin.left_out as string[]).join(), /:5: completed_at was not written: pm keeps it only for closed items/u);
  assert.equal((await told(client)).Four!.completed_at, "2026-11-01T09:00:00.000Z", "a row that does not say when the work ended says at least when the item was closed");
  await client.update("cc-one", { comment: ["text=here"], estimatedMinutes: "5" });
  // Two and Three change places: each waits for the other.
  const receipt = await load(path, rows("c2.jsonl",
    { id: "cc-one", title: "One", status: "closed", close_reason: "second", completed_at: "2026-12-02T09:00:00.000Z", body: "new", comments: [{ text: "kept" }, { text: "more", author: "bob" }] },
    { id: "cc-two", title: "Two", parent: "cc-three", dependencies: [{ id: "cc-one", kind: "related" }] }, { id: "cc-three", title: "Three", parent: "cc-one" }));
  assert.deepEqual(receipt, { imported: 0, updated: 3, skipped: 0 });
  const { One, Two, Three } = await told(client);
  assert.deepEqual([One!.close_reason, One!.completed_at, One!.body, One!.estimated_minutes], ["second", "2026-12-02T09:00:00.000Z", "new", 5]);
  assert.deepEqual((One!.comments as Array<{ text: string }>).map(({ text }) => text).sort(), ["here", "kept", "more"]);
  assert.deepEqual([Two!.parent, Two!.links, Three!.parent], ["Three", ["related One"], "One"]);
  // A name that is no row of the file means an item of the tracker, with and without --upsert.
  for (const upsert of [true, false]) await load(path, rows("c3.jsonl", { title: `Later ${upsert}`, parent: "cc-one" }), { upsert });
  const later = await told(client);
  assert.deepEqual([later["Later true"]!.parent, later["Later false"]!.parent], ["One", "One"]);
});

test("what another project cannot take is told, and sync leaves the file as it is", async () => {
  const { path, client } = project("dd");
  const row = { id: "aa-one", title: "One", status: "open", parent: "aa-gone", blocked_by: "aa-lost", dependencies: [{ id: "aa-gone", kind: "blocked_by" }, { id: "aa-one", kind: "no such kind" }], fields: { cost_center: "7" } };
  const file = rows("d.jsonl", row), location = `${file}:1`, gone = "was not written: no item here stands for it, or more than one does";
  const receipt = await load(path, file, { upsert: false });
  assert.deepEqual([receipt.imported, receipt.skipped], [1, 0]);
  const leftOut = receipt.left_out as string[];
  assert.deepEqual(leftOut.slice(0, 4), [`${location}: field cost_center was not written: this project does not declare it`,
    `${location}: parent aa-gone ${gone}`, `${location}: blocked_by aa-gone ${gone}`, `${location}: blocked_by aa-lost ${gone}`]);
  assert.match(leftOut[4]!, /no such kind aa-one was not written: ./u);
  assert.equal(leftOut.length, 5);

  const bytes = readFileSync(file, "utf8");
  try {
    const synced = (await harness.runCommand({ command: "todos sync", args: [file], options: { format: "jsonl" }, pmRoot: path })).result as Record<string, unknown>;
    assert.equal(synced.exit_code, 1);
    assert.equal((synced.left_out as string[]).length, 5);
    assert.equal(process.exitCode, 1);
  } finally { process.exitCode = 0; }
  assert.equal(readFileSync(file, "utf8"), bytes);
  assert.equal((await client.listAllComplete()).items.length, 1);
});

test("a repeated import of a markdown file from another project updates its items", async () => {
  const a = project("ee"), b = project("ff");
  await a.client.create({ title: "Same", type: "Task" });
  await a.client.create({ title: "Same", type: "Issue", status: "closed", closeReason: "ok" });
  const file = await save(a.path, "e.md", { format: "markdown" }), options = { format: "markdown" };
  assert.deepEqual(await load(b.path, file, options), { imported: 2, updated: 0, skipped: 0 });
  assert.deepEqual(await load(b.path, file, options), { imported: 0, updated: 2, skipped: 0 });
  const { items } = await b.client.listAllComplete();
  assert.equal(items.length, 2);
  // Trackers are shared and published, so no item may name a folder of this machine.
  assert.ok(!JSON.stringify(items).includes(root), JSON.stringify(items));
  assert.match(String(items.find((item) => item.status === "closed")!.close_reason), /^Imported as closed from e\.md line \d+$/u);
});

test("an id in a file never means another item by chance", async () => {
  const { path, client } = project("gg");
  await client.create({ id: "gg-notes", title: "Own notes", type: "Task" });
  // Behind the prefix, the id of the row is that of an item with another origin. Nothing is overwritten.
  const chance = await load(path, rows("g1.jsonl", { id: "notes", title: "Other notes", created_at: "2026-12-01T09:00:00.000Z" }));
  assert.deepEqual([chance.imported, chance.updated, chance.skipped], [0, 0, 1]);
  assert.match((chance.dropped as Array<{ reason: string }>)[0]!.reason, /already exists/u);
  assert.deepEqual(Object.keys(await told(client)), ["Own notes"]);
  // An older version stored the item without the id that it came with. The time of creation shows that it is the same.
  await client.create({ id: "gg-old-1", title: "Old", type: "Task" });
  const row = { id: "old-1", title: "Old, renamed", created_at: "2026-12-01T09:00:00.000Z" };
  await load(path, rows("g2.jsonl", { ...row, id: "gg-old-1" }));
  assert.deepEqual(await load(path, rows("g3.jsonl", { ...row, title: "Old again" })), { imported: 0, updated: 1, skipped: 0 });
  // From now on the item knows that id, so a later file can name it as a parent.
  assert.deepEqual(await load(path, rows("g3b.jsonl", { title: "Below", parent: "old-1" })), { imported: 1, updated: 0, skipped: 0 });
  // Two spellings of one id would become one item, so they are refused before anything is written.
  await assert.rejects(load(path, rows("g4.jsonl", { id: "1", title: "One" }, { id: "gg-1", title: "Also one" })), /resolve to the same item gg-1/u);
  // After imports without --upsert, an id means several items. None of them is chosen.
  const twice = rows("g5.md");
  writeFileSync(twice, "- [ ] Twice <!-- zz-twice -->\n");
  for (let i = 0; i < 2; i += 1) await load(path, twice, { format: "markdown", upsert: false });
  await assert.rejects(load(path, twice, { format: "markdown" }), /matches multiple existing items: gg-\w+, gg-\w+/u);
  const child = await load(path, rows("g6.jsonl", { title: "Child", parent: "zz-twice" }));
  assert.match((child.left_out as string[])[0]!, /parent zz-twice was not written: no item here stands for it, or more than one does/u);
  assert.deepEqual(Object.keys(await told(client)), ["Below", "Child", "Old again", "Own notes", "Twice"]);
});

test("an empty value clears, and sync keeps relations to items that are gone", async () => {
  const { path, client } = project("hh");
  const file = rows("h1.jsonl", { id: "hh-top", title: "Top" }, { id: "hh-one", title: "One", parent: "hh-top", blocked_by: "legal", body: "text", goal: "g", tags: ["a"], dependencies: [{ id: "hh-top", kind: "related" }] });
  assert.deepEqual(await load(path, file), { imported: 2, updated: 0, skipped: 0 });
  assert.equal((await told(client)).One!.blocked_by, "legal", "one word is a reason, no id");
  await client.delete("hh-top", { force: true });
  await save(path, "h1.jsonl");
  /** Sync the file and return the receipt. */
  const sync = async (options: Record<string, unknown> = {}): Promise<Record<string, unknown>> =>
    (await harness.runCommand({ command: "todos sync", args: [file], options: { format: "jsonl", ...options }, pmRoot: path })).result as Record<string, unknown>;
  assert.equal((await sync()).left_out, undefined);
  const row = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  assert.equal(row.parent, "hh-top");
  rows("h1.jsonl", { ...row, body: "", goal: "", parent: "", blocked_by: "", tags: [], close_reason: "" });
  assert.equal((await sync()).left_out, undefined);
  const { One } = await told(client);
  assert.deepEqual([One!.body, One!.goal, One!.parent, One!.blocked_by, One!.tags], ["", undefined, undefined, undefined, []]);
});

test("top-level values and fields clear too, and a list that cannot be read clears nothing", async () => {
  const { path, client } = project("jj", "cost_center");
  const row = { id: "jj-one", title: "One", assignee: "bob", deadline: "2027-01-01", sprint: "S1", creationDate: "2026-01-01", completionDate: "2026-01-02", tags: ["a"], fields: { cost_center: "7" } };
  await load(path, rows("j1.jsonl", row));
  const odd = await load(path, rows("j2.jsonl", { id: "jj-one", title: "One", tags: [null], fields: { cost_center: null } }));
  assert.deepEqual((odd.left_out as string[]).map((line) => line.replace(/^.*?:1: /u, "")), ["tags was not written: it has no value that pm-todos can read"]);
  assert.deepEqual([(await told(client)).One!.tags, (await told(client)).One!.cost_center], [["a"], "7"]);
  for (const tags of [42, true, "a,b", [""], ["b", ""]]) assert.equal(((await load(path, rows("j2b.jsonl", { id: "jj-one", title: "One", tags }))).left_out as string[]).length, 1, String(tags));
  assert.deepEqual((await told(client)).One!.tags, ["a"]);
  await load(path, rows("j2b.jsonl", { id: "jj-one", title: "One", tags: [null] }), { tags: "a,moved" });
  assert.deepEqual((await told(client)).One!.tags, ["a", "moved"], "tags of the command line are added");
  // A new item has no tags to protect, so it gets those that can be read.
  const fresh = await load(path, rows("j2c.jsonl", { title: "New", tags: ["b", null, ""] }));
  assert.match((fresh.left_out as string[]).join(), /:1: a part of tags was not written/u);
  assert.deepEqual((await told(client)).New!.tags, ["b"]);
  assert.deepEqual(await load(path, rows("j3.jsonl", { ...row, assignee: "", deadline: "", sprint: "", creationDate: "", completionDate: "", tags: [], fields: { cost_center: "" } })), { imported: 0, updated: 1, skipped: 0 });
  const { One } = await told(client);
  assert.deepEqual([One!.assignee, One!.deadline, One!.sprint, One!.tags, One!.cost_center], [undefined, undefined, undefined, [], undefined]);
  assert.ok(!/creationDate|completionDate/u.test(readFileSync(await save(path, "j4.jsonl"), "utf8")));
});

test("a name means a row of the file first, also by the id that the row gets here", async () => {
  const { path, client } = project("kk");
  await client.create({ id: "kk-one", title: "One", type: "Task", blockedBy: "legal" });
  assert.deepEqual(await load(path, rows("k1.jsonl", { id: "legal", title: "Legal" }, { id: "kk-one", title: "One", blocked_by: "legal" }, { title: "Two", parent: "kk-legal" })), { imported: 2, updated: 1, skipped: 0 });
  const items = await told(client);
  assert.deepEqual([items.One!.blocked_by, items.Two!.parent], ["Legal", "Legal"]);
  // A preview makes up no id for a new row that has none.
  const preview = await load(path, rows("k2.jsonl", { title: "Without an id" }, { title: "Three", parent: "kk-new" }), { dryRun: true });
  assert.match((preview.left_out as string[]).join(), /parent kk-new was not written/u);
});

test("an item with a done status of the project arrives without the day that pm refuses for it", async () => {
  const { path, client } = project("mm");
  pm("--pm-path", path, "schema", "add-status", "accepted", "--role", "terminal_done", "--json");
  const receipt = await load(path, rows("m1.jsonl", { title: "One", status: "accepted", close_reason: "fine", completed_at: "2026-12-01T09:00:00.000Z" }));
  assert.deepEqual([receipt.imported, (receipt.left_out as string[]).length], [1, 1]);
  const day = await load(path, rows("m2.jsonl", { title: "Two", status: "accepted", closed_at: "2026-11-01T09:00:00.000Z" }));
  assert.match((day.left_out as string[]).join(), /:1: closed_at was not written: pm keeps it only for closed items/u);
  const { One } = await told(client);
  assert.deepEqual([One!.status, One!.close_reason], ["accepted", "fine"]);
});

test("a comment without an author does not take the one that another entry names", async () => {
  const { path, client } = project("ll");
  await load(path, rows("l1.jsonl", { id: "ll-one", title: "One", comments: [{ text: "kept", author: "bob" }, { text: "kept", author: "alice" }] }));
  await load(path, rows("l2.jsonl", { id: "ll-one", title: "One", comments: [{ text: "kept" }, { text: "kept", author: "bob" }] }));
  assert.equal(((await told(client)).One!.comments as unknown[]).length, 2);
});

test("what cannot be read is told with its line, before and during an import", async () => {
  const { path, client } = project("ii");
  const file = join(root, "i.jsonl");
  writeFileSync(file, `\n${JSON.stringify({ id: "ii-one", title: "One", parent: "ii-gone", body: ["no text"], comments: [{ author: "bob" }, { text: "kept" }, { text: "kept" }], notes: "words", dependencies: [{ id: "ii-one" }], fields: { x: 1 } })}\n`);
  const told_ = (what: string, reason = "it has no value that pm-todos can read") => `${file}:2: ${what} was not written: ${reason}`;
  const expected = [told_("field x", "this project does not declare it"), told_("body"), told_("dependencies"), told_("1 of 3 comments"), told_("notes"),
    told_("parent ii-gone", "no item here stands for it, or more than one does")].sort();
  const preview = await load(path, file, { dryRun: true });
  assert.deepEqual((preview.left_out as string[]).sort(), expected);
  assert.equal((await client.listAllComplete()).items.length, 0);
  assert.deepEqual(((await load(path, file)).left_out as string[]).sort(), expected);
  await load(path, file);
  assert.deepEqual(((await told(client)).One!.comments as Array<{ text: string }>).map(({ text }) => text), ["kept", "kept"], "two equal comments stay two");
});

test("a field goes to the option of the project or to the package that registers it", () => {
  const fields = resolveRuntimeFieldRegistry({ fields: [{ key: "cost_center", type: "number" }, { key: "used_by", type: "string", repeatable: true }] } as Parameters<typeof resolveRuntimeFieldRegistry>[0]);
  const left: string[] = [];
  const options = detailOptions({ fields: { cost_center: 7, used_by: ["a", "b"], todos_kv: { a: "b" }, other: 1 } }, { closed: false, fields, leaveOut: (what) => left.push(what) });
  assert.deepEqual(options, { costCenter: "7", usedBy: ["a", "b"], field: ['todos_kv={"a":"b"}'] });
  assert.deepEqual(left, ["field other"]);
});
