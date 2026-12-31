import { testDepth, testTime } from "./support/depth.ts";
/** Real, non-git SDK acceptance plus a seeded independent state machine. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs, { rmSync, readdirSync, readFileSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";
import { plainTracker } from "./support/workspaces.ts";
import * as core from "@unbrained/pm-cli/sdk";
import { createExtensionTestHarness } from "@unbrained/pm-cli/sdk/testing";
import extension, { applyTodoSourceSelection as apply, createTodoEditingSession, exportTodoSourceSelection as checkout, parseTodoSourceManifest, TodoSourceError, type TodoSourceFile, type TodoSourceManifest, type TodoSourceResult, serializeTodoTxtLine, type PmItem } from "../index.ts";

/** All native fields absent from todo.txt must survive every operation exactly. */
const PRESERVED = ["status", "type", "description", "assignee", "parent", "sprint", "release", "dependencies", "estimate_minutes", "acceptance_criteria", "comments", "notes", "files", "tests", "docs", "created_at", "todos_source_created_at", "todos_source_updated_at"];
/** Keep all numeric receipts inside their documented domain, including refusals. */
function numbers(result: TodoSourceResult): void {
  for (const field of ["files", "selected", "changed", "applied", "moved", "unchanged"] as const) assert.ok(Number.isSafeInteger(result[field]) && result[field] >= 0 && result[field] <= (field === "files" ? 32 : 1000));
  assert.ok(result.refusals.length <= 20);
}
/** Initialize a plain tracker; never rely on an enclosing git repository. */
async function fixture(t: test.TestContext, count = 3) {
  const { root, pmRoot } = await plainTracker(t, "todos-source-test-", "explicit-cwd");
  const client = new core.PmClient({ pmRoot, author: "selection-test" });
  const ids: string[] = [];
  for (let n = 0; n < count; n++) {
    const { item } = await client.create({ id: `source-row-${n}`, title: `Original row ${n}`, type: "Task", priority: 2, tags: "project", ...(n ? { parent: ids[0] } : {}), unset: [...(n ? [] : ["parent"]), "sprint", "release"], description: `Preserved description ${n}`, body: `Preserved body ${n}`, comment: ["text=Seeded comment"], note: ["text=Seeded note"], file: ["path=example.ts"], doc: ["path=README.md"], test: ["command=node --version"], dep: n > 1 ? [`id=${ids[n-1]},kind=blocked_by`] : [] });
    ids.push(item.id);
  }
  const selection = { sources: [{ file: "one.txt", ids: ids.slice(0, 1) }, { file: "two.txt", ids: ids.slice(1, 2) }] };
  return { root, pmRoot, client, ids, selection };
}
/** Move a line as an editor would, preserving its sole stable identity. */
function move(files: TodoSourceFile[], id: string): void {
  let found = "", previous = -1;
  for (const [index, file] of files.entries()) {
    file.text = file.text.split(/\r?\n/).filter(line => {
      if (line.endsWith(`pm-session:${id}`)) { found = line; previous = index; return false; }
      return !!line;
    }).join("\n") + "\n";
  }
  assert.ok(found); files[1 - previous].text += found + "\n";
}
/** Read item and body through the SDK, never a package normalization oracle. */
async function state(client: core.PmClient, ids: string[]) {
  return Promise.all(ids.map(async id => { const read = await client.get(id, { depth: "deep" }); return { item: read.item, body: read.item.body }; }));
}

test("moving one row updates ownership exactly once; unselected rows stay outside scope", async t => {
  const f = await fixture(t), untouched = await f.client.get(f.ids[2]);
  const exported = await checkout(f.pmRoot, f.selection, { sdk: core });
  assert.deepEqual(parseTodoSourceManifest(exported.manifest), exported.manifest);
  move(exported.files, f.ids[0]);
  const before = await state(f.client, f.ids);
  const preview = await apply(f.pmRoot, exported.manifest, exported.files, { author: "selection-test", dryRun: true });
  assert.equal(preview.ok, true); assert.deepEqual(await state(f.client, f.ids), before);
  const receipt = await apply(f.pmRoot, exported.manifest, exported.files, { author: "selection-test", sdk: core });
  assert.equal(receipt.ok, true); assert.equal(receipt.changed, 2); numbers(receipt);
  assert.equal((await f.client.get(f.ids[0])).item.todos_source_file, "two.txt");
  assert.deepEqual(await f.client.get(f.ids[2]), untouched);
  const history = readFileSync(join(f.pmRoot, "history", `${f.ids[0]}.jsonl`), "utf8");
  const replay = await apply(f.pmRoot, exported.manifest, exported.files, { author: "peer-agent" });
  assert.equal(replay.ok, true); assert.equal(replay.changed, 0); assert.equal(replay.applied, 0);
  const variants = exported.files.map(file => ({ ...file, text: file.text.replace(/ /g, "\t  ").replace(/\n/g, "\r\n") }));
  assert.equal((await apply(f.pmRoot, exported.manifest, variants, { author: "peer-agent" })).changed, 0);
  assert.equal(readFileSync(join(f.pmRoot, "history", `${f.ids[0]}.jsonl`), "utf8"), history);
  const bound = await checkout(f.pmRoot, { sources: [{ file: "one.txt", ids: [] }, { file: "two.txt", ids: f.ids.slice(0, 2) }] });
  const otherHistory = readFileSync(join(f.pmRoot, "history", `${f.ids[1]}.jsonl`), "utf8");
  const beforeMove = (await core.readHistoryEntries(core.getHistoryPath(f.pmRoot, f.ids[0]), f.ids[0])).length;
  move(bound.files, f.ids[0]);
  const moved = await apply(f.pmRoot, bound.manifest, bound.files, { author: "selection-test" });
  assert.deepEqual([moved.ok, moved.changed, moved.applied, moved.moved], [true, 1, 1, 1]);
  assert.equal((await core.readHistoryEntries(core.getHistoryPath(f.pmRoot, f.ids[0]), f.ids[0])).length, beforeMove + 1);
  assert.equal(readFileSync(join(f.pmRoot, "history", `${f.ids[1]}.jsonl`), "utf8"), otherHistory);
});

test("duplicate ownership refuses before writes, and a stale unchanged second file prevents all application", async t => {
  const f = await fixture(t);
  await assert.rejects(checkout(f.pmRoot, { sources: [{ file: "one.txt", ids: [f.ids[0]] }, { file: "two.txt", ids: [f.ids[0]] }] }), { code: "duplicate_ownership" });
  const exported = await checkout(f.pmRoot, f.selection);
  const duplicate = structuredClone(exported.files); duplicate[1].text += duplicate[0].text;
  const before = await state(f.client, f.ids);
  assert.equal((await apply(f.pmRoot, exported.manifest, duplicate, { author: "selection-test" })).refusals[0].code, "duplicate_ownership");
  assert.deepEqual(await state(f.client, f.ids), before);
  exported.files[0].text = exported.files[0].text.replace("Original", "Edited");
  await f.client.update(f.ids[1], { description: "Concurrent edit outside todo.txt" });
  const staleBefore = await state(f.client, f.ids);
  const refusal = await apply(f.pmRoot, exported.manifest, exported.files, { author: "selection-test" });
  assert.equal(refusal.ok, false); assert.equal(refusal.refusals[0].code, "stale_revision"); assert.equal(refusal.applied, 0);
  assert.deepEqual(await state(f.client, f.ids), staleBefore);
});

test("ABA revisions and a peer edit during interrupted recovery cannot replay a frozen selection", async t => {
  const f = await fixture(t), exported = await checkout(f.pmRoot, f.selection);
  const original = (await f.client.get(f.ids[1])).item.title;
  await f.client.update(f.ids[1], { title: "Temporary ABA title" });
  await f.client.update(f.ids[1], { title: original });
  assert.equal((await apply(f.pmRoot, exported.manifest, exported.files, { author: "selection-test" })).refusals[0].code, "stale_revision");
  const fresh = await checkout(f.pmRoot, f.selection);
  const interrupted = await apply(f.pmRoot, fresh.manifest, fresh.files, { author: "selection-test", onTransition(context) {
    if (context.transition === "step_recorded") throw new core.WorkspaceTransactionInterruptedError();
  } });
  assert.equal(interrupted.ok, false);
  await f.client.update(f.ids[1], { description: "Peer during crash recovery" });
  const before = await state(f.client, f.ids);
  assert.equal((await apply(f.pmRoot, fresh.manifest, fresh.files, { author: "selection-test" })).refusals[0].code, "stale_revision");
  assert.deepEqual(await state(f.client, f.ids), before);
});

test("two real agents on one tracker serialize ownership and report the peer's success truthfully", async t => {
  // The second agent waits for the first. On a loaded host the default wait ends too early, and it reports "busy" instead.
  const previousWait = process.env.PM_LOCK_WAIT_MS; process.env.PM_LOCK_WAIT_MS = "60000";
  t.after(() => { if (previousWait === undefined) delete process.env.PM_LOCK_WAIT_MS; else process.env.PM_LOCK_WAIT_MS = previousWait; });
  const f = await fixture(t), exported = await checkout(f.pmRoot, f.selection);
  move(exported.files, f.ids[0]);
  const results = await Promise.all(["agent-one", "agent-two"].map(author => apply(f.pmRoot, exported.manifest, exported.files, { author })));
  assert.ok(results.every(result => result.ok), JSON.stringify(results));
  assert.deepEqual(results.map(result => result.applied).sort(), [0, 2]);
  assert.equal((await f.client.get(f.ids[0])).item.todos_source_file, "two.txt");
  const history = await core.readHistoryEntries(core.getHistoryPath(f.pmRoot, f.ids[0]), f.ids[0]);
  assert.equal(history.filter(entry => entry.message?.startsWith("pm-todos-source-v1:")).length, 1);
});

test("one unsupported row fails alone during export, retaining all valid rows", async t => {
  const f = await fixture(t);
  await f.client.update(f.ids[1], { title: "Reserved +metadata title" });
  const exported = await checkout(f.pmRoot, f.selection);
  assert.equal(exported.skipped, 1); assert.equal(exported.refusals[0].id, f.ids[1]);
  assert.equal(exported.manifest.session.entries.length, 1);
  parseTodoSourceManifest(exported.manifest);
  assert.equal((await apply(f.pmRoot, exported.manifest, exported.files, { author: "selection-test" })).ok, true);
});

test("new unsafe metadata refuses while previously persisted source strings and ordinary keys remain readable", async t => {
  const f = await fixture(t);
  const legacy = "(C) Original row 0 __proto__:historical";
  await core.mutateItem({ pmRoot: f.pmRoot, settings: await core.readSettings(f.pmRoot), id: f.ids[0], author: "selection-test", op: "update", extensionFieldNames: ["todos_todotxt"], mutate(document) {
    document.metadata.todos_todotxt = legacy;
    return { changedFields: ["todos_todotxt"] };
  } });
  const exported = await checkout(f.pmRoot, { sources: [{ file: "constructor", ids: [f.ids[0]] }] });
  assert.equal((await apply(f.pmRoot, exported.manifest, exported.files, { author: "selection-test" })).ok, true);
  assert.equal((await f.client.get(f.ids[0])).item.todos_todotxt, legacy);
  const fresh = await checkout(f.pmRoot, { sources: [{ file: "constructor", ids: [f.ids[0]] }] });
  const bad = structuredClone(fresh.files); bad[0].text = bad[0].text.replace(" pm-session:", " __proto__:new pm-session:");
  const before = await state(f.client, f.ids);
  assert.equal((await apply(f.pmRoot, fresh.manifest, bad, { author: "selection-test" })).refusals[0].code, "session_refused");
  assert.deepEqual(await state(f.client, f.ids), before);
});

test("omissions, extra files, foreign owners, lifecycle changes and history damage refuse with remedies", async t => {
  const f = await fixture(t);
  const exported = await checkout(f.pmRoot, f.selection);
  const omitted = structuredClone(exported.files); omitted[1].text = "";
  assert.equal((await apply(f.pmRoot, exported.manifest, omitted, { author: "selection-test" })).refusals[0].code, "missing_row");
  assert.equal((await apply(f.pmRoot, exported.manifest, [...exported.files, { file: "foreign.txt", text: "" }], { author: "selection-test" })).refusals[0].code, "source_scope");
  const lifecycle = structuredClone(exported.files); lifecycle[0].text = "x " + lifecycle[0].text;
  assert.equal((await apply(f.pmRoot, exported.manifest, lifecycle, { author: "selection-test" })).refusals[0].code, "session_refused");
  assert.equal((await apply(f.pmRoot, exported.manifest, exported.files, { author: "selection-test" })).ok, true);
  await assert.rejects(checkout(f.pmRoot, { sources: [{ file: "wrong.txt", ids: [f.ids[0]] }] }), { code: "foreign_owner" });
  const fresh = await checkout(f.pmRoot, f.selection);
  const history = join(f.pmRoot, "history", `${f.ids[0]}.jsonl`);
  writeFileSync(history, "");
  const result = await apply(f.pmRoot, fresh.manifest, fresh.files, { author: "selection-test" });
  assert.equal(result.refusals[0].code, "invalid_history"); numbers(result);
});

test("every forward transaction boundary rechecks all targets; failures compensate with append-only history", async t => {
  const points = ["prepared", "step_applied", "step_recorded", "committing"] as const;
  for (const point of points) {
    const f = await fixture(t), exported = await checkout(f.pmRoot, f.selection);
    const original = (await f.client.get(f.ids[0])).item;
    exported.files[0].text = exported.files[0].text.replace("Original", "Edited");
    let injected = false;
    const result = await apply(f.pmRoot, exported.manifest, exported.files, { author: "selection-test", async onTransition(context) {
      if (context.transition === point && !injected) { injected = true; await f.client.update(f.ids[1], { description: "Peer success" }); }
    } });
    assert.equal(injected, true); assert.equal(result.ok, false);
    if (point === "committing") { assert.equal(result.refusals[0].code, "superseded"); assert.equal((await f.client.get(f.ids[1])).item.description, "Peer success"); continue; }
    assert.equal(result.applied, 0);
    const current = (await f.client.get(f.ids[0])).item;
    assert.equal(current.title, original.title); assert.equal(current.todos_source_file, undefined);
    assert.equal((await f.client.get(f.ids[1])).item.description, "Peer success");
    const log = readFileSync(join(f.pmRoot, "history", `${f.ids[0]}.jsonl`), "utf8");
    if (point !== "prepared") assert.match(log, /:compensate/);
    assert.equal((await apply(f.pmRoot, exported.manifest, exported.files, { author: "selection-test" })).ok, false);
  }
});

test("recovery inspects native revisions after every crash boundary and never trusts a frozen journal", async t => {
  for (const point of ["prepared", "step_applied", "step_recorded", "committing", "committed"] as const) {
    const f = await fixture(t), exported = await checkout(f.pmRoot, f.selection);
    exported.files[0].text = exported.files[0].text.replace("Original", "Edited");
    let crashed = false;
    const interrupted = await apply(f.pmRoot, exported.manifest, exported.files, { author: "selection-test", onTransition(context) {
      if (context.transition === point && !crashed) { crashed = true; throw new core.WorkspaceTransactionInterruptedError(); }
    } });
    assert.equal(interrupted.ok, false);
    const resumed = await apply(f.pmRoot, exported.manifest, exported.files, { author: "selection-test" });
    assert.equal(resumed.ok, true, JSON.stringify(resumed));
    assert.equal((await f.client.get(f.ids[0])).item.title, "Edited row 0");
    await f.client.update(f.ids[1], { description: "Peer changed completed target" });
    const before = await state(f.client, f.ids);
    assert.equal((await apply(f.pmRoot, exported.manifest, exported.files, { author: "selection-test" })).refusals[0].code, "stale_revision");
    assert.deepEqual(await state(f.client, f.ids), before);
  }
});

test("compensation refuses to overwrite a peer; every compensation boundary is observable and retry-safe", async t => {
  for (const point of ["compensating", "step_compensating", "step_compensated", "compensated"] as const) {
    const f = await fixture(t), exported = await checkout(f.pmRoot, f.selection);
    let failed = false, observed = false;
    const result = await apply(f.pmRoot, exported.manifest, exported.files, { author: "selection-test", async onTransition(context) {
      if (context.transition === "step_recorded" && !failed) { failed = true; throw new Error("Injected failure"); }
      if (context.transition === point) {
        observed = true;
        await f.client.update(f.ids[0], { description: `Peer at ${point}` });
      }
    } });
    assert.equal(observed, true); assert.equal(result.ok, false);
    assert.equal((await f.client.get(f.ids[0])).item.description, `Peer at ${point}`);
    if (point === "compensating" || point === "step_compensating") assert.equal(result.refusals[0].code, "superseded");
  }
});

test("a skipped foreign step cannot subtract another row's retained write from the failure receipt", async t => {
  const f = await fixture(t), exported = await checkout(f.pmRoot, f.selection);
  let injected = false;
  const result = await apply(f.pmRoot, exported.manifest, exported.files, { author: "selection-test", sdk: {
    ...core,
    async mutateItem(options) {
      if (options.id === f.ids[1] && options.message?.endsWith(":apply") && !injected) {
        injected = true;
        await f.client.update(f.ids[1], { description: "Peer before second write" });
      }
      return core.mutateItem(options);
    },
  }, async onTransition(context) {
    if (context.transition === "compensating") await f.client.update(f.ids[0], { description: "Peer after first write" });
  } });
  assert.equal(injected, true); assert.equal(result.ok, false);
  assert.equal(result.refusals[0].code, "superseded"); assert.equal(result.applied, 1);
  assert.equal((await f.client.get(f.ids[0])).item.description, "Peer after first write");
  assert.equal((await f.client.get(f.ids[1])).item.description, "Peer before second write");
  assert.equal((await core.readHistoryEntries(core.getHistoryPath(f.pmRoot, f.ids[1]), f.ids[1])).length, 2);
});

test("schema fuzz rejects dense-array, extreme-number and prototype attacks before SDK acquisition", async t => {
  const f = await fixture(t), exported = await checkout(f.pmRoot, f.selection);
  const before = await state(f.client, f.ids);
  const extremes: unknown[] = [NaN, Infinity, -Infinity, Number.MAX_VALUE, -1, null, [], Array(2), {}, "x".repeat(300), "../escape", "/absolute", "constructor", "__proto__"];
  for (const value of extremes) {
    for (const corrupt of [
      { ...exported.manifest, version: value },
      { ...exported.manifest, sources: value },
      { ...exported.manifest, digest: value },
    ]) {
      const result = await apply("unavailable-tracker", corrupt, exported.files, { author: "selection-test" });
      assert.equal(result.ok, false); numbers(result); assert.equal(result.refusals[0].code, "invalid_input");
    }
    await assert.rejects(checkout("unavailable-tracker", { sources: [{ file: value, ids: [value] }] }), TodoSourceError);
  }
  const getter = Object.defineProperty({}, "version", { enumerable: true, get() { throw new Error("Accessor executed"); } });
  assert.equal((await apply("unavailable-tracker", getter, [], { author: "selection-test" })).refusals[0].code, "invalid_input");
  assert.equal((await apply(f.pmRoot, exported.manifest, Array(2), { author: "selection-test" })).ok, false);
  assert.equal((await apply(f.pmRoot, exported.manifest, exported.files, { author: "" })).ok, false);
  const inherited = structuredClone(exported.manifest);
  Object.setPrototypeOf(inherited.sources, Object.create(Array.prototype));
  assert.equal((await apply("unavailable-tracker", inherited, exported.files, { author: "selection-test" })).refusals[0].code, "invalid_input");
  const hidden = Object.defineProperty({ ...exported.manifest }, "version", { value: 1, enumerable: false });
  assert.equal((await apply("unavailable-tracker", hidden, exported.files, { author: "selection-test" })).refusals[0].code, "invalid_input");
  const hiddenElement = structuredClone(exported.files);
  Object.defineProperty(hiddenElement, "0", { value: hiddenElement[0], enumerable: false });
  assert.equal((await apply("unavailable-tracker", exported.manifest, hiddenElement, { author: "selection-test" })).refusals[0].code, "invalid_input");
  for (const corrupt of [
    { ...exported.manifest, unexpected: true },
    { version: 1, sources: exported.manifest.sources, session: exported.manifest.session, unexpected: true },
    { ...exported.manifest, sources: Array.from({ length: 33 }, () => exported.manifest.sources[0]) },
    { ...exported.manifest, sources: [{ file: "one.txt", rows: Array.from({ length: 1001 }, () => exported.manifest.sources[0].rows[0]) }] },
  ]) { const result = await apply("unavailable-tracker", corrupt, exported.files, { author: "selection-test" }); assert.equal(result.ok, false); numbers(result); }
  const foreign = structuredClone(exported.manifest); foreign.sources[0].rows[0].owner = "foreign.txt";
  assert.equal((await apply("unavailable-tracker", foreign, exported.files, { author: "selection-test" })).refusals[0].code, "foreign_owner");
  assert.deepEqual(await state(f.client, f.ids), before);
});

/** Give a changed manifest the digest of its content, as a caller could who builds a manifest instead of exporting it. */
function seal(manifest: TodoSourceManifest): TodoSourceManifest {
  const { version, sources, session } = manifest;
  return { ...manifest, digest: createHash("sha256").update(JSON.stringify({ version, sources, session })).digest("hex") };
}

test("a selection that breaks one rule of the schema is refused with the reason and without a tracker", async () => {
  const source = (file: unknown, ids: unknown) => ({ sources: [{ file, ids }] });
  for (const [selection, code, remedy] of [
    [null, "invalid_input", /explicit selection/], ["text", "invalid_input", /explicit selection/], [[], "invalid_input", /explicit selection/],
    [Object.assign(new Date(0), source("one.txt", ["row"])), "invalid_input", /explicit selection/],
    [source("one.txt", ["two words"]), "invalid_input", /explicit selection/], [source("one.txt", [7]), "invalid_input", /explicit selection/],
    [source("one.txt", ["x".repeat(161)]), "invalid_input", /explicit selection/],
    [{ sources: [] }, "invalid_input", /explicit selection/], [source("one.txt", []), "invalid_input", /explicit selection/],
    [{ sources: [{ file: "one.txt", ids: Array.from({ length: 1000 }, (_, index) => `row-${index}`) }, { file: "two.txt", ids: ["one-more"] }] }, "invalid_input", /1\.\.1000 unique rows/],
    [{ sources: [{ file: "one.txt", ids: ["a"] }, { file: "one.txt", ids: ["b"] }] }, "duplicate_ownership", /every file and row exactly once/],
  ] as const) await assert.rejects(checkout("unavailable-tracker", selection), { code, remedy }, JSON.stringify(selection)?.slice(0, 80));
  // An id of the permitted length passes the schema and reaches the tracker, which does not have the row.
  await assert.rejects(checkout("unavailable-tracker", source("one.txt", ["x".repeat(160)])), { code: "stale_revision" });
});

test("a manifest with a matching digest is still refused when its rows, its session or its files break the schema", async t => {
  const f = await fixture(t), { manifest, files } = await checkout(f.pmRoot, f.selection), before = await state(f.client, f.ids);
  /** Change a copy of the exported manifest and renew its outer digest. */
  const changed = (change: (copy: TodoSourceManifest) => void) => { const copy = structuredClone(manifest); change(copy); return seal(copy); };
  /** The receipt must name the reason. */
  const refuses = async (input: unknown, supplied: unknown, code: string, remedy: RegExp) => {
    const refused = await apply(f.pmRoot, input, supplied, { author: "selection-test" });
    assert.equal(refused.ok, false); assert.equal(refused.refusals[0].code, code); assert.match(refused.refusals[0].remedy, remedy); numbers(refused);
  };
  assert.deepEqual(changed(() => {}), manifest, "the digest of an unchanged manifest must be the exported one");
  const long = createTodoEditingSession([{ id: f.ids[0], title: "x".repeat(65537), status: "open" }, { id: f.ids[1], title: "Original row 1", status: "open" }]).session;
  for (const [broken, code, remedy] of [
    [changed(copy => { copy.sources[0].rows[0].revision = "0".repeat(63); }), "invalid_input", /unchanged version 1 manifest/],
    [changed(copy => { copy.session = long; }), "invalid_input", /unchanged version 1 manifest/],
    [changed(copy => { copy.session.digest = "0".repeat(64); }), "invalid_input", /unchanged version 1 manifest/],
    [changed(copy => { copy.sources[1].file = "one.txt"; }), "duplicate_ownership", /one manifest entry per source file/],
    [changed(copy => { copy.sources[1].rows.push(copy.sources[0].rows[0]); }), "duplicate_ownership", /exactly one manifest source/],
  ] as const) {
    assert.throws(() => parseTodoSourceManifest(broken), { code, remedy });
    await refuses(broken, files, code, remedy);
  }
  const [first, second] = files, blank = (" ".repeat(65535) + "\n").repeat(64);
  for (const [supplied, code, remedy] of [
    [[first, { file: "two.txt", text: 7 }], "invalid_input", /unchanged version 1 manifest/],
    [[first, { file: "two.txt", text: second.text + "x".repeat(65537) }], "invalid_input", /unchanged version 1 manifest/],
    [[first], "source_scope", /exactly the selected files/],
    [[first, { file: "two.txt", text: second.text + blank }], "source_scope", /at most 4 MiB of text in total/],
  ] as const) {
    await refuses(manifest, supplied, code, remedy);
  }
  assert.deepEqual(await state(f.client, f.ids), before);
  assert.equal((await apply(f.pmRoot, manifest, files, { author: "selection-test" })).ok, true);
});

test("a short or differently cased id asks for the complete id and does not report a damaged history", async t => {
  const f = await fixture(t), short = f.ids[0].replace(/^pm-/, ""), upper = f.ids[0].toUpperCase();
  for (const id of [short, upper]) {
    assert.ok(await core.locateItem(f.pmRoot, id, "pm-"), "the SDK itself finds the item by this id");
    await assert.rejects(checkout(f.pmRoot, { sources: [{ file: "one.txt", ids: [id] }] }), { code: "invalid_input", remedy: "Select canonical complete item ids.", id });
  }
  const mixed = await checkout(f.pmRoot, { sources: [{ file: "one.txt", ids: [short, f.ids[1]] }] });
  assert.deepEqual([mixed.skipped, mixed.refusals.map(refusal => [refusal.code, refusal.id]), mixed.manifest.sources[0].rows.map(row => row.id)], [1, [["invalid_input", short]], [f.ids[1]]]);
});

test("a history that cannot be read refuses its own row and stays as it is", async t => {
  const f = await fixture(t), history = join(f.pmRoot, "history", `${f.ids[0]}.jsonl`);
  writeFileSync(history, "{broken\n");
  const exported = await checkout(f.pmRoot, f.selection);
  assert.deepEqual(exported.refusals, [{ code: "invalid_history", remedy: "Inspect this row and its native history with pm health; preserve the unreadable data before retrying.", id: f.ids[0] }]);
  assert.deepEqual(exported.manifest.session.entries.map(entry => entry.id), [f.ids[1]]);
  assert.equal(readFileSync(history, "utf8"), "{broken\n");
});

test("a held selection lease is reported as busy, and the same input works after its release", async t => {
  const f = await fixture(t), exported = await checkout(f.pmRoot, f.selection), before = await state(f.client, f.ids);
  const previousWait = process.env.PM_LOCK_WAIT_MS;
  const restore = () => { if (previousWait === undefined) delete process.env.PM_LOCK_WAIT_MS; else process.env.PM_LOCK_WAIT_MS = previousWait; };
  t.after(restore);
  const lease = await core.acquireLockLease(f.pmRoot, "pm-todos-source-selection", 120, "peer-agent");
  try {
    process.env.PM_LOCK_WAIT_MS = "1";
    const refused = await apply(f.pmRoot, exported.manifest, exported.files, { author: "selection-test" });
    assert.equal(refused.ok, false); assert.equal(refused.refusals[0].code, "busy"); assert.match(refused.refusals[0].remedy, /wait for the peer/); assert.equal(refused.applied, 0);
    assert.deepEqual(await state(f.client, f.ids), before);
  } finally { restore(); await lease.release(); }
  const applied = await apply(f.pmRoot, exported.manifest, exported.files, { author: "selection-test" });
  assert.deepEqual([applied.ok, applied.applied], [true, 2]);
});

test("the order of the supplied files does not change the transaction", async t => {
  const f = await fixture(t), exported = await checkout(f.pmRoot, f.selection), reversed = [...exported.files].reverse();
  const receipts = [];
  for (const files of [exported.files, reversed]) receipts.push(await apply(f.pmRoot, exported.manifest, files, { author: "selection-test", dryRun: true }));
  assert.ok(receipts[0].transaction); assert.deepEqual(receipts[1], receipts[0]);
  assert.equal((await apply(f.pmRoot, exported.manifest, exported.files, { author: "selection-test" })).applied, 2);
  const replay = await apply(f.pmRoot, exported.manifest, reversed, { author: "selection-test" });
  assert.deepEqual([replay.ok, replay.changed, replay.applied], [true, 0, 0]);
});

/** Paths of a review directory and the registered command, run on the tracker of a fixture. */
async function commandFixture(t: test.TestContext) {
  const f = await fixture(t), h = await createExtensionTestHarness(extension, { name: "pm-todos", capabilities: ["commands", "schema", "importers", "preflight"] });
  const directory = join(f.root, "edits"), selection = join(f.root, "selection.json"), manifest = join(f.root, "manifest.json");
  mkdirSync(directory); writeFileSync(selection, JSON.stringify(f.selection));
  const run = (action: string, options: Record<string, unknown>) => h.runCommand({ command: "todos sources", args: [action], options, pmRoot: f.pmRoot });
  t.after(() => { process.exitCode = 0; });
  return { ...f, directory, selection, manifest, run };
}

test("CLI refusals name the reason and the row, set the exit code and leave no files behind", async t => {
  const f = await commandFixture(t), { directory, manifest, selection } = f, limit = 1024 * 1024;
  /** The command must fail and give exactly one refusal. */
  const refused = async (action: string, options: Record<string, unknown>) => {
    process.exitCode = 0;
    const { result } = await f.run(action, options) as { result: { ok: boolean; refusals: { code: string; remedy: string; id?: string }[] } };
    assert.equal(process.exitCode, 1); process.exitCode = 0;
    assert.equal(result.ok, false); assert.equal(result.refusals.length, 1); assert.equal(JSON.stringify(result).includes(f.root), false);
    return result.refusals[0];
  };
  const bounds = { code: "invalid_input", remedy: "Use regular JSON and todo.txt files within the documented size bounds." };
  assert.deepEqual(await refused("export", { directory, manifest, selection: directory }), bounds);
  const file = join(f.root, "other-selection.json"), valid = JSON.stringify(f.selection);
  writeFileSync(file, valid.padEnd(limit + 1)); assert.deepEqual(await refused("export", { directory, manifest, selection: file }), bounds);
  const unreadable = { code: "invalid_input", remedy: "Check the selection, unchanged manifest, editing directory and readable regular input files." };
  assert.deepEqual(await refused("export", { directory, manifest, selection: join(f.root, "absent.json") }), unreadable);
  writeFileSync(file, "private note"); assert.deepEqual(await refused("export", { directory, manifest, selection: file }), unreadable);
  assert.deepEqual(await refused("export", { directory, manifest: join(directory, "one.txt"), selection }), { code: "source_scope", remedy: "Use a distinct manifest filename outside the selected source files." });
  assert.deepEqual(readdirSync(directory), []); assert.equal(fs.existsSync(manifest), false);

  // Another process appends to the selection after its size was checked. The text stays valid JSON.
  writeFileSync(file, valid);
  const target = fs.statSync(file), nativeStat = fs.fstatSync;
  t.mock.method(fs, "fstatSync", ((fd: number) => {
    const stat = nativeStat(fd);
    if (stat.ino === target.ino && stat.dev === target.dev) fs.appendFileSync(file, " ".repeat(limit));
    return stat;
  }) as typeof nativeStat);
  syncBuiltinESMExports();
  try { assert.deepEqual(await refused("export", { directory, manifest, selection: file }), { code: "invalid_input", remedy: "Split the selection to stay within the documented size bounds." }); }
  finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
  assert.deepEqual(readdirSync(directory), []);

  await f.run("export", { directory, manifest, selection }); assert.equal(process.exitCode, 0);
  await f.run("apply", { directory, manifest }); assert.equal(process.exitCode, 0);
  writeFileSync(file, JSON.stringify({ sources: [{ file: "other.txt", ids: [f.ids[0]] }] }));
  const foreign = await refused("export", { directory, manifest: join(f.root, "other.json"), selection: file });
  assert.deepEqual([foreign.code, foreign.id], ["foreign_owner", f.ids[0]]);
  await f.client.update(f.ids[1], { description: "Peer edit" });
  const before = await state(f.client, f.ids), stale = await refused("apply", { directory, manifest });
  assert.deepEqual([stale.code, stale.id], ["stale_revision", f.ids[1]]); assert.deepEqual(await state(f.client, f.ids), before);
});

test("CLI export, preview, apply and typed refusals reuse the SDK selection contract", async t => {
  const f = await commandFixture(t), { directory, selection, manifest, run } = f;
  writeFileSync(join(directory, "unrelated.txt"), "Unrelated input without a session identity");
  assert.ok(await run("export", { directory, selection, manifest }));
  const before = await state(f.client, f.ids);
  assert.ok(await run("preview", { directory, manifest })); assert.deepEqual(await state(f.client, f.ids), before);
  assert.ok(await run("apply", { directory, manifest }));
  assert.equal((await f.client.get(f.ids[0])).item.todos_source_file, "one.txt");
  assert.equal(readFileSync(join(directory, "unrelated.txt"), "utf8"), "Unrelated input without a session identity");
  for (const options of [{}, { directory, manifest, selection }, { directory: "", manifest }, { directory, manifest: selection }]) { await run("preview", options); assert.equal(process.exitCode, 1); process.exitCode = 0; }
  await run("export", { directory, selection, manifest }); assert.equal(process.exitCode, 1); process.exitCode = 0;
  for (const blocked of ["one.txt", "two.txt"]) {
    const partial = join(f.root, blocked + "-partial"); mkdirSync(partial);
    writeFileSync(join(partial, blocked), "Peer editing work");
    const sidecar = join(f.root, blocked + "-partial.json");
    await run("export", { directory: partial, selection, manifest: sidecar });
    assert.equal(process.exitCode, 1); process.exitCode = 0;
    assert.equal(readFileSync(join(partial, blocked), "utf8"), "Peer editing work");
    assert.ok(readFileSync(sidecar, "utf8").includes("digest"));
  }
  rmSync(join(directory, "one.txt")); symlinkSync(selection, join(directory, "one.txt"));
  await run("apply", { directory, manifest }); assert.equal(process.exitCode, 1); process.exitCode = 0;
});

test("source CLI keeps nested reads bound to their parent during ancestor ABA and replay", async t => {
  const f = await fixture(t, 1), h = await createExtensionTestHarness(extension, { name: "pm-todos", capabilities: ["commands", "schema", "importers", "preflight"] });
  const directory = join(f.root, "editing"), nested = join(directory, "nested"), held = join(f.root, "held"), outside = join(f.root, "outside"), selection = join(f.root, "nested-selection.json"), manifest = join(f.root, "nested-manifest.json");
  mkdirSync(nested, { recursive: true }); mkdirSync(outside);
  writeFileSync(selection, JSON.stringify({ sources: [{ file: "nested/source.txt", ids: f.ids }] }));
  /** Invoke the registered command in a real plain tracker, preserving host rendering behavior. */
  const run = (action: string) => h.runCommand({ command: "todos sources", args: [action], options: { directory, manifest, ...(action === "export" ? { selection } : {}) }, pmRoot: f.pmRoot });
  t.after(() => { process.exitCode = 0; });
  await run("export");
  const initial = (await f.client.get(f.ids[0], { depth: "deep" })).item;
  const originalText = readFileSync(join(nested, "source.txt"), "utf8");
  writeFileSync(join(outside, "source.txt"), originalText.replace(String(initial.title), "Injected outside title"));
  const foreign = fs.statSync(join(outside, "source.txt")), outsideText = readFileSync(join(outside, "source.txt"), "utf8");
  for (const action of ["preview", "apply", "apply"]) {
    let swaps = 0, foreignRead = false;
    const nativeOpen = fs.openSync, nativeRead = fs.readFileSync;
    t.mock.method(fs, "openSync", ((...args: Parameters<typeof nativeOpen>) => {
      if (String(args[0]).endsWith("/source.txt")) {
        fs.renameSync(nested, held); fs.symlinkSync(outside, nested, "dir"); swaps++;
        try { return nativeOpen(...args); }
        finally { fs.unlinkSync(nested); fs.renameSync(held, nested); }
      }
      return nativeOpen(...args);
    }) as typeof nativeOpen);
    t.mock.method(fs, "readFileSync", ((...args: Parameters<typeof nativeRead>) => {
      if (typeof args[0] === "number") { const stat = fs.fstatSync(args[0]); if (stat.dev === foreign.dev && stat.ino === foreign.ino) foreignRead = true; }
      return Reflect.apply(nativeRead, fs, args);
    }) as typeof nativeRead);
    syncBuiltinESMExports();
    try { await run(action); }
    finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
    assert.ok(swaps > 0); assert.equal(foreignRead, false); assert.notEqual(process.exitCode, 1);
    const current = (await f.client.get(f.ids[0], { depth: "deep" })).item;
    assert.equal(current.title, initial.title);
    for (const key of PRESERVED) assert.deepEqual(current[key], initial[key]);
    assert.equal(readFileSync(join(outside, "source.txt"), "utf8"), outsideText);
  }
});

test("500 seeded operation sequences compare every touched native field and preserved relationship through SDK read-back", { timeout: testTime(1200000) }, async t => {
  const covered = new Set<number>();
  for (let cohort = 0; cohort < Math.ceil(testDepth(500) / 50); cohort++) {
  const f = await fixture(t, 4);
  let seed = 0x1a2b3c4d + cohort;
  const random = (max: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % max; };
  const settings = await core.readSettings(f.pmRoot);
  // Random custom registry names deliberately do not encode their lifecycle meaning.
  for (let n = 0; n < 8; n++) {
    const roles = n % 4 === 0 ? ["active"] : n % 4 === 1 ? ["blocked"] : n % 4 === 2 ? ["terminal", "terminal_done"] : ["terminal", "terminal_canceled"];
    const name = `state-${random(1000000)}`;
    await f.client.schemaAddStatus(name, { role: roles });
    const id = f.ids[n % f.ids.length];
    await f.client.update(id, { status: name, ...(n % 4 > 1 ? { closeReason: "Seeded lifecycle fixture" } : {}) });
  }
  const registry = core.resolveRuntimeStatusRegistry((await core.readSettings(f.pmRoot)).schema);
  const initial = await state(f.client, f.ids);
  const model = new Map(initial.map(row => [row.item.id, structuredClone(row)]));
  const owner = new Map(f.ids.map((id, index) => [id, index % 2 === 0 ? "one.txt" : "two.txt"]));
  const claimed = new Set<string>();
  let older: Awaited<ReturnType<typeof checkout>> | undefined;
  const operations = new Set<number>();
  for (let sequence = 0; sequence < 50; sequence++) {
    const id = f.ids[random(f.ids.length)];
    const selected = sequence % 4 === 0 ? [id, f.ids[(f.ids.indexOf(id) + 1) % f.ids.length]] : [id];
    const selection = { sources: ["one.txt", "two.txt"].map(file => ({ file, ids: selected.filter(id => owner.get(id) === file) })) };
    const exported = await checkout(f.pmRoot, selection);
    parseTodoSourceManifest(JSON.parse(JSON.stringify(exported.manifest)) as unknown);
    const op = (random(13) + sequence) % 13; operations.add(op); covered.add(op);
    const expected = model.get(id)!;
    const files = structuredClone(exported.files);
    // Reference operations use exact valid values, not the implementation's parser or normalizer.
    let rendered = exported.manifest.session.entries.find(row => row.id === id)!.line;
    if (op === 0) { move(files, id); owner.set(id, owner.get(id) === "one.txt" ? "two.txt" : "one.txt"); }
    if (op === 1) expected.item.title = `Edited sequence ${sequence}`;
    if (op === 2) expected.item.priority = random(5) as 0 | 1 | 2 | 3 | 4;
    if (op === 3) expected.item.tags = [...(expected.item.tags ?? []), `tag${sequence}`].sort();
    if (op === 4) expected.item.deadline = `2026-11-${String(1 + random(28)).padStart(2, "0")}`;
    if (op === 5) { const key = ["note", "constructor", "toString"][random(3)]; expected.item.todos_kv = { ...(expected.item.todos_kv as Record<string, string> | undefined), [key]: `value${sequence}` }; }
    if (op === 6) expected.item.todos_creation_date = `2025-01-${String(1 + random(28)).padStart(2, "0")}`;
    if (op === 7 && registry.terminal_statuses.has(String(expected.item.status))) expected.item.todos_completion_date = `2026-01-${String(1 + random(28)).padStart(2, "0")}`;
    if (op === 8) await f.client.focus(f.ids[random(f.ids.length)]);
    if (op > 0 && op < 8) {
      const item = expected.item, done = registry.terminal_statuses.has(String(item.status));
      rendered = [done ? "x" : "", done ? item.todos_completion_date : "", `(${String.fromCharCode(65 + Number(item.priority))})`, item.todos_creation_date, item.title,
        ...(item.tags ?? []).map(tag => `+${tag}`), item.deadline ? `due:${String(item.deadline).slice(0, 10)}` : "",
        ...Object.entries((item.todos_kv ?? {}) as Record<string, string>).map(([key,value]) => `${key}:${value}`),
      ].filter(Boolean).join(" ");
    }
    if (op !== 0) for (const file of files) file.text = file.text.split(/\r?\n/).map(line => line.endsWith(`pm-session:${id}`) ? `${rendered} pm-session:${id}` : line).join("\n");
    if (op === 12) {
      const unsafe = structuredClone(files); unsafe.find(file => file.text.includes(`pm-session:${id}`))!.text = unsafe.find(file => file.text.includes(`pm-session:${id}`))!.text.replace(" pm-session:", " __proto__:value pm-session:");
      const before = await state(f.client, f.ids);
      assert.equal((await apply(f.pmRoot, exported.manifest, unsafe, { author: "model-agent" })).ok, false);
      assert.deepEqual(await state(f.client, f.ids), before);
    }
    // Exercise CRLF and horizontal whitespace only through the real edit path.
    if (sequence % 2 === 0) for (const file of files) file.text = file.text.replace(/ /g, "\t  ").replace(/\n/g, "\r\n");
    const preview = await apply(f.pmRoot, exported.manifest, files, { author: "model-agent", dryRun: true });
    const result = await apply(f.pmRoot, exported.manifest, files, { author: "model-agent" });
    assert.equal(result.ok, true, `cohort ${cohort} sequence ${sequence} op ${op}: ${JSON.stringify(result)}`); assert.equal(preview.ok, result.ok, `seed sequence ${sequence}`); numbers(result);
    assert.equal(preview.changed, result.changed);
    for (const selectedId of selected) claimed.add(selectedId);
    const current = await state(f.client, f.ids);
    for (const row of current) {
      const wanted = model.get(row.item.id)!;
      for (const key of PRESERVED) assert.deepEqual(row.item[key], wanted.item[key], `${sequence} preserved ${key}`);
      assert.equal(row.body, wanted.body);
      for (const key of ["title", "priority", "tags", "deadline", "todos_creation_date", "todos_completion_date", "todos_kv"]) assert.deepEqual(row.item[key], wanted.item[key], `${sequence} ${key}`);
      assert.equal(row.item.todos_source_file, claimed.has(row.item.id) ? owner.get(row.item.id) : undefined);
      if (row.item.todos_todotxt !== undefined) assert.equal(row.item.todos_todotxt, serializeTodoTxtLine(row.item as PmItem, "fidelity", registry));
    }
    const replay = await apply(f.pmRoot, exported.manifest, files, { author: "second-agent" });
    assert.equal(replay.ok, true); assert.equal(replay.changed, 0); numbers(replay);
    if (older && sequence % 7 === 0) {
      const before = await state(f.client, f.ids);
      const stale = await apply(f.pmRoot, older.manifest, older.files, { author: "replay-agent" });
      if (stale.ok) assert.equal(stale.changed, 0); assert.equal(stale.applied, 0); assert.deepEqual(await state(f.client, f.ids), before);
    }
    if (!older && result.changed) older = structuredClone(exported);

  }
  assert.equal(settings.item_format, (await core.readSettings(f.pmRoot)).item_format);
  t.diagnostic(`${(cohort + 1) * 50} seeded sequences verified`);
  }
  assert.equal(covered.size, 13);
});
