/** A TODO file that goes from one project into another, a second time, and back. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { before } from "node:test";

import { PmClient } from "@unbrained/pm-cli/sdk";
import { createExtensionTestHarness, type ExtensionTestHarness } from "@unbrained/pm-cli/sdk/testing";

import extension from "../index.ts";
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

  assert.deepEqual(await load(a.path, await save(b.path, "b.jsonl")), { imported: 0, updated: 7, skipped: 0 }, "the way back finds the first items");
  assert.deepEqual(await told(a.client), before_);
});

test("a change in the file reaches the item, and what only the item has stays", async () => {
  const { path, client } = project("cc");
  await load(path, rows("c1.jsonl",
    { id: "cc-one", title: "One", status: "closed", close_reason: "first", completed_at: "2026-12-01T09:00:00.000Z", body: "old", comments: [{ text: "kept" }] },
    { id: "cc-two", title: "Two" }, { id: "cc-three", title: "Three", parent: "cc-two" },
    { title: "Four", status: "closed", closed_at: "2026-11-01T09:00:00.000Z" }));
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
  const file = rows("d.jsonl", row), location = `${file}:1`, gone = "was not written: there is no such item here";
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
