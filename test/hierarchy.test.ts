import { testDepth, testTime } from "./support/depth.ts";
/** Real tracker acceptance for reviewed checklist relationships, including replay and races. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs, { rmSync, readFileSync, writeFileSync, mkdirSync, symlinkSync, cpSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { plainTracker } from "./support/workspaces.ts";
import * as core from "@unbrained/pm-cli/sdk";
import { createExtensionTestHarness } from "@unbrained/pm-cli/sdk/testing";
import extension, { applyTodoHierarchy as apply, exportTodoHierarchy as checkout, parseTodoHierarchySession, type TodoHierarchyResult, type TodoHierarchyRelation } from "../index.ts";

/** Seed relationships and native fields outside git, with explicit relationship/scope values. */
async function fixture(t: test.TestContext, count = 5) {
  const { root, pmRoot } = await plainTracker(t, "todos-hierarchy-", "explicit-cwd");
  const client = new core.PmClient({ pmRoot, cwd: root, author: "hierarchy-test" }), ids: string[] = [];
  for (let index = 0; index < count; index++) {
    const result = await client.create({ id: `hierarchy-${index}`, title: index === 2 ? "Same title" : `Row ${index}`, type: "Task", unset: ["parent", "sprint", "release", "blocked_by"], dep: [], priority: 2, tags: "fixture", description: "Retained description", body: "Retained body", comment: ["text=Original comment"], note: ["text=Original note"], file: ["path=example.ts"], doc: ["path=README.md"], test: ["command=node --version"], acceptanceCriteria: "Preserve relationships" });
    ids.push(result.item.id);
  }
  return { root, pmRoot, client, ids };
}
/** Build editor text independently from any package parser or normalization. */
function markdown(ids: string[], parents: (string | null)[], crlf = false): string {
  const lines: string[] = [];
  const walk = (id: string, depth: number) => {
    lines.push(`${"  ".repeat(depth)}- [ ] Same title <!-- pm-session:${id} -->`);
    for (const [i, child] of ids.entries()) if (parents[i] === id) walk(child, depth + 1);
  };
  for (const [i, id] of ids.entries()) if (parents[i] === null) walk(id, 0);
  return lines.join(crlf ? "\r\n" : "\n") + (crlf ? "\r\n" : "\n");
}
/** Full native model comparison comes from SDK get, including body and native fields. */
async function state(pmRoot: string, ids: string[]) {
  const settings = await core.readSettings(pmRoot);
  return Promise.all(ids.map(async id => {
    const located = await core.locateItem(pmRoot, id, settings.id_prefix, settings.item_format, core.resolveItemTypeRegistry(settings).type_to_folder);
    assert.ok(located);
    const { document } = await core.readLocatedItem(located, { schema: settings.schema });
    return { ...document.metadata, body: document.body };
  }));
}
/** Enforce the documented numeric output domains for every successful/refused operation. */
function counts(result: TodoHierarchyResult): void {
  for (const key of ["selected", "changed", "applied", "unchanged", "omittedChanges", "omittedAffected"] as const) assert.ok(Number.isSafeInteger(result[key]) && result[key] >= 0 && result[key] <= 1000, key);
  assert.ok(result.changes.length <= 40 && result.affected.length <= 40 && result.refusals.length <= 40);
}

/** Snapshot the affected scope and validate a successful preview's receipt. */
async function previewHierarchy(f: Awaited<ReturnType<typeof fixture>>, session: unknown, text: string) {
  const before = await state(f.pmRoot, f.ids);
  const preview = await apply(f.pmRoot, session, text, { author: "hierarchy-test", dryRun: true });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  counts(preview);
  return { before, preview };
}

test("reindenting a marked child proposes one parent change, with affected ancestors/children only and idempotent read-back", async t => {
  const f = await fixture(t);
  await f.client.update(f.ids[1], { parent: f.ids[0] });
  await f.client.update(f.ids[3], { parent: f.ids[1] });
  const exported = await checkout(f.pmRoot, f.ids.slice(0, 3));
  assert.deepEqual(parseTodoHierarchySession(JSON.parse(JSON.stringify(exported.session))), exported.session);
  const text = markdown(f.ids.slice(0, 3), [null, f.ids[2], null]);
  const { before, preview } = await previewHierarchy(f, exported.session, text);
  assert.equal(preview.changed, 1); assert.deepEqual(preview.changes, [{ id: f.ids[1], relation: "parent", before: f.ids[0], after: f.ids[2] }]);
  assert.deepEqual(preview.affected, f.ids.slice(0, 4).sort()); assert.deepEqual(await state(f.pmRoot, f.ids), before);
  const result = await apply(f.pmRoot, exported.session, text, { author: "hierarchy-test" });
  assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(result.applied, 1);
  assert.equal((await f.client.get(f.ids[1])).item.parent, f.ids[2]);
  const after = await state(f.pmRoot, f.ids), history = readFileSync(core.getHistoryPath(f.pmRoot, f.ids[1]), "utf8");
  const replay = await apply(f.pmRoot, exported.session, text.replaceAll("Same title", "Entirely different label").replaceAll("\n", "\r\n"), { author: "another-agent" });
  assert.equal(replay.ok, true, JSON.stringify(replay)); assert.equal(replay.changed, 0); assert.equal(replay.applied, 0);
  assert.deepEqual(await state(f.pmRoot, f.ids), after); assert.equal(readFileSync(core.getHistoryPath(f.pmRoot, f.ids[1]), "utf8"), history);
});

test("marked dependencies reuse native blocker updates; cycles and deleted parents refuse without writes", async t => {
  const f = await fixture(t);
  const exported = await checkout(f.pmRoot, f.ids.slice(0, 3), "blocked_by");
  const text = markdown(f.ids.slice(0, 3), [null, f.ids[0], null]);
  const applied = await apply(f.pmRoot, exported.session, text, { author: "hierarchy-test" });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  const child = (await state(f.pmRoot, [f.ids[1]]))[0];
  assert.equal(child.blocked_by, f.ids[0]); assert.equal(child.dependencies?.[0].author_source, "asserted"); assert.ok(child.dependencies?.some(dep => dep.id === f.ids[0] && core.canonicalizeRelationshipKind(dep.kind) === "blocked_by"));
  assert.equal((await apply(f.pmRoot, exported.session, text, { author: "peer" })).changed, 0);
  const moveSession = await checkout(f.pmRoot, f.ids.slice(0, 3), "blocked_by");
  const moved = await apply(f.pmRoot, moveSession.session, markdown(f.ids.slice(0, 3), [null, f.ids[2], null]), { author: "hierarchy-test" });
  assert.equal(moved.ok, true, JSON.stringify(moved)); assert.equal(moved.changed, 1);
  const nativeChild = (await state(f.pmRoot, [f.ids[1]]))[0];
  assert.equal(nativeChild.blocked_by, f.ids[2]); assert.equal(nativeChild.dependencies?.length, 1); assert.equal(nativeChild.dependencies?.[0].id, f.ids[2]);
  // Restore this fixture's first blocker through a fresh reviewed repair.
  const restore = await checkout(f.pmRoot, f.ids.slice(0, 3), "blocked_by");
  assert.equal((await apply(f.pmRoot, restore.session, text, { author: "hierarchy-test" })).ok, true);

  const fresh = await checkout(f.pmRoot, f.ids.slice(0, 3), "blocked_by");
  await f.client.update(f.ids[2], { dep: [`id=${f.ids[0]},kind=blocks`] });
  const cycleSession = await checkout(f.pmRoot, f.ids.slice(0, 3), "blocked_by");
  const beforeCycle = await state(f.pmRoot, f.ids);
  const cycle = await apply(f.pmRoot, cycleSession.session, markdown(f.ids.slice(0, 3), [null, f.ids[0], f.ids[1]]), { author: "hierarchy-test" });
  assert.equal(cycle.refusals[0]?.code, "cycle", JSON.stringify(cycle)); assert.deepEqual(await state(f.pmRoot, f.ids), beforeCycle);
  const missing = await checkout(f.pmRoot, [f.ids[3], f.ids[4]]);
  await f.client.delete(f.ids[3], { reason: "Delete fixture parent" });
  const history = readFileSync(core.getHistoryPath(f.pmRoot, f.ids[4]), "utf8");
  const deleted = await apply(f.pmRoot, missing.session, markdown([f.ids[3], f.ids[4]], [null, f.ids[3]]), { author: "hierarchy-test" });
  assert.equal(deleted.refusals[0]?.code, "missing_item"); assert.equal(deleted.applied, 0); assert.equal(readFileSync(core.getHistoryPath(f.pmRoot, f.ids[4]), "utf8"), history);
  assert.equal((await apply(f.pmRoot, fresh.session, fresh.text, { author: "peer" })).refusals[0].code, "stale_revision");
});

/** Assert every durable prefix against public SDK validators using native read-back. */
async function validTopology(pmRoot: string, ids: string[]): Promise<void> {
  const items = await state(pmRoot, ids), registry = core.resolveRuntimeStatusRegistry((await core.readSettings(pmRoot)).schema);
  for (const id of ids) {
    core.assertHierarchyMutationAllowed([], items, id, status => core.statusIsTerminal(status, registry));
    assert.deepEqual(core.collectNewOrderingCycleWarnings([], items, id), [], `persisted cycle at ${id}`);
  }
}

test("every persisted hierarchy prefix stays valid before a later ownership refusal or interruption", async t => {
  for (const stop of ["none", "ownership", "interrupt-1", "interrupt-2"] as const) {
    const f = await fixture(t, 3), [x, z, y] = f.ids;
    // X -> Z -> Y is stored partly as inverse ordering edges. The edited
    // checklist lists Y, then child X, then root Z: applying text order cycles.
    await f.client.update(z, { blockedBy: x, dep: [`id=${x},kind=blocked_by`, `id=${y},kind=blocks`] });
    if (stop === "ownership") {
      await f.client.config("project", "set", "governance-ownership-enforcement", "strict");
      await f.client.claim(z, { author: "peer-owner" });
    }
    const exported = await checkout(f.pmRoot, f.ids, "blocked_by"), text = markdown([y, x, z], [null, y, null]);
    const before = await state(f.pmRoot, f.ids), histories = f.ids.map(id => readFileSync(core.getHistoryPath(f.pmRoot, id), "utf8"));
    const preview = await apply(f.pmRoot, exported.session, text, { author: "hierarchy-test", dryRun: true });
    assert.equal(preview.ok, true, JSON.stringify(preview)); assert.equal(preview.changed, 2);
    assert.deepEqual(await state(f.pmRoot, f.ids), before);
    const writes: string[] = [];
    const result = await apply(f.pmRoot, exported.session, text, { author: "hierarchy-test", async onBoundary(at, id) {
      await validTopology(f.pmRoot, f.ids);
      if (at === "after_write") {
        writes.push(id!);
        if (stop === `interrupt-${writes.length}`) throw new Error("Stop at durable prefix");
      }
    } });
    await validTopology(f.pmRoot, f.ids);
    assert.deepEqual(writes, stop === "ownership" ? [] : stop === "interrupt-1" ? [z] : [z, x]);
    assert.equal(result.ok, stop === "none"); assert.equal(result.applied, writes.length);
    if (stop === "ownership") {
      assert.equal(result.refusals[0].code, "native_refusal"); assert.deepEqual(await state(f.pmRoot, f.ids), before);
      assert.deepEqual(f.ids.map(id => readFileSync(core.getHistoryPath(f.pmRoot, id), "utf8")), histories);
    } else {
      const retry = await apply(f.pmRoot, exported.session, text, { author: "hierarchy-test" });
      assert.equal(retry.ok, true, JSON.stringify(retry)); assert.equal(retry.applied, 2 - writes.length);
      await validTopology(f.pmRoot, f.ids);
      assert.equal((await state(f.pmRoot, [x]))[0].blocked_by, y);
      assert.equal((await state(f.pmRoot, [z]))[0].blocked_by, undefined);
    }
  }
});

test("orphans, ambiguous indentation, duplicate/unknown markers and native parent cycles are typed non-writing refusals", async t => {
  const f = await fixture(t), exported = await checkout(f.pmRoot, f.ids.slice(0, 3)), before = await state(f.pmRoot, f.ids);
  for (const [text, code] of [
    [exported.text.replace(`pm-session:${f.ids[1]}`, "pm-session:unknown"), "unknown_id"],
    [exported.text + exported.text.split("\n")[0] + "\n", "duplicate_id"],
    ["      " + exported.text, "ambiguous_indent"],
    [" " + exported.text, "ambiguous_indent"],
    ["\t" + exported.text, "orphan_row"],
    [exported.text.replace(/<!-- pm-session:[^>]+ -->/, ""), "orphan_row"],
    [exported.text.split("\n").slice(1).join("\n"), "orphan_row"],
  ]) {
    const preview = await apply(f.pmRoot, exported.session, text, { author: "hierarchy-test", dryRun: true });
    const result = await apply(f.pmRoot, exported.session, text, { author: "hierarchy-test" });
    assert.equal(result.refusals[0]?.code, code); assert.equal(preview.refusals[0]?.code, code); counts(result); assert.deepEqual(await state(f.pmRoot, f.ids), before);
  }
  await f.client.update(f.ids[2], { dep: [`id=${f.ids[1]},kind=child`] });
  const cycle = await checkout(f.pmRoot, f.ids.slice(0, 3));
  const result = await apply(f.pmRoot, cycle.session, markdown(f.ids.slice(0, 3), [null, null, f.ids[1]]), { author: "hierarchy-test" });
  assert.equal(result.ok, false); assert.equal(result.refusals[0].code, "cycle");
});

test("every apply boundary detects competing ordinary writers, including ABA and partial retry dependencies", async t => {
  for (const [boundary, occurrence] of [["planned", 1], ["before_write", 1], ["locked", 1], ["after_write", 1], ["before_write", 2], ["after_write", 2]] as const) {
    const f = await fixture(t), ids = f.ids.slice(0, 3), exported = await checkout(f.pmRoot, ids);
    const text = markdown(ids, [null, ids[0], ids[1]]);
    const peer = new core.PmClient({ pmRoot: f.pmRoot, author: "hierarchy-peer" });
    const originalTitle = (await f.client.get(ids[2])).item.title;
    let injected = false, occurrences = 0;
    const result = await apply(f.pmRoot, exported.session, text, { author: "hierarchy-test", async onBoundary(at) {
      if (at !== boundary || ++occurrences !== occurrence || injected) return; injected = true;
      if (boundary === "planned") {
        await assert.rejects(f.client.update(ids[2], { title: "Outside the active cwd" }), (error: unknown) => {
          assert.ok(core.isPmCliExpectedError(error));
          assert.equal(error.exitCode, 2);
          assert.equal(error.context.code, "invalid_argument_value");
          assert.equal(error.context.reason, "nested_cwd_unavailable");
          assert.equal(error.context.changed, false);
          return true;
        });
      }
      await peer.update(ids[2], { title: "Peer temporary" });
      await peer.update(ids[2], { title: originalTitle });
    } });
    assert.ok(injected); assert.equal(result.ok, false, boundary); assert.equal(result.refusals[0].code, "stale_revision");
    const observed = (await f.client.get(ids[2])).item;
    assert.equal(observed.title, originalTitle);
    assert.equal(observed.parent, boundary === "after_write" && occurrence === 2 ? ids[1] : undefined);
    assert.equal(result.applied, boundary === "after_write" ? occurrence : occurrence - 1);
    const before = await state(f.pmRoot, f.ids);
    const retry = await apply(f.pmRoot, exported.session, text, { author: "hierarchy-test" });
    assert.equal(retry.refusals[0].code, "stale_revision"); assert.equal(retry.applied, 0); assert.deepEqual(await state(f.pmRoot, f.ids), before);
  }
});

test("extreme untrusted inputs refuse before SDK use; old titles and invalid records stay readable", async t => {
  const f = await fixture(t), exported = await checkout(f.pmRoot, f.ids);
  const bad = [null, Infinity, -Infinity, NaN, 1e300, -1, [], Array(2), [1], {}, "", "x".repeat(1024 * 1024 + 1)];
  for (const value of bad) {
    const result = await apply("unavailable", value, exported.text, { author: "test" }); assert.equal(result.ok, false); counts(result);
    const text = await apply("unavailable", exported.session, value, { author: "test" }); assert.equal(text.ok, false); counts(text);
  }
  const corrupt = { ...exported.session, digest: "a".repeat(64) };
  assert.equal((await apply(f.pmRoot, corrupt, exported.text, { author: "test" })).refusals[0].code, "invalid_session");
  const hidden = Object.defineProperty({ ...exported.session }, "rows", { enumerable: false, value: exported.session.rows });
  const accessor = Object.defineProperty({}, "version", { enumerable: true, get() { throw new Error("Executed accessor"); } });
  for (const value of [hidden, accessor, { ...exported.session, rows: Array(4) }, { ...exported.session, rows: Object.assign([...exported.session.rows], { extra: true }) }]) assert.equal((await apply("unavailable", value, "", { author: "test" })).ok, false);
  assert.equal((await apply(f.pmRoot, exported.session, exported.text, { author: "" })).ok, false);
  assert.equal((await apply(f.pmRoot, exported.session, exported.text, { author: "test", dryRun: 1 as unknown as boolean })).ok, false);
  await assert.rejects(checkout("unavailable", Array(2)));
  await assert.rejects(checkout("unavailable", [f.ids[0], f.ids[0]]));
  await assert.rejects(checkout("unavailable", [f.ids[0]], "unknown" as TodoHierarchyRelation));
  await f.client.update(f.ids[0], { title: "Legacy: title +tag @context [Feature]" });
  assert.ok((await checkout(f.pmRoot, f.ids)).text.includes("Legacy: title"));
  await f.client.update(f.ids[0], { title: "Multi\nline" });
  await f.client.update(f.ids[1], { parent: f.ids[0] });
  const partial = await checkout(f.pmRoot, f.ids);
  assert.equal(partial.skipped, 2); assert.equal(partial.session.rows.length, 3);
  assert.ok(partial.refusals.some(row => row.code === "orphan_row" && row.id === f.ids[1]));
});

test("500 seeded operation sequences compare SDK state with an independent relationship model under random status registries and ambient focus", { timeout: testTime(1200000) }, async t => {
  let seed = 0x48594552;
  const random = (max: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % max; };
  const operations = new Set<number>();
  for (let cohort = 0; cohort < Math.ceil(testDepth(500) / 50); cohort++) {
    const f = await fixture(t, 4), ids = f.ids.slice(0, 3), relation: TodoHierarchyRelation = cohort % 2 ? "blocked_by" : "parent";
    for (let index = 0; index < 4; index++) {
      const name = `state-${random(100000000)}`;
      const role = index === 0 ? ["active"] : index === 1 ? ["blocked"] : index === 2 ? ["terminal", "terminal_done"] : ["terminal", "terminal_canceled"];
      await f.client.schemaAddStatus(name, { role });
      await f.client.update(f.ids[index], { status: name, ...(index > 1 ? { closeReason: "Model lifecycle fixture" } : {}) });
    }
    // Full native snapshots define the independent preservation model. Only these
    // exact valid relationship values change; no package parser normalizes expectations.
    const statusExport = await checkout(f.pmRoot, f.ids, relation);
    for (const index of [2, 3]) assert.ok(statusExport.text.split("\n").some(line => line.includes(`pm-session:${f.ids[index]}`) && line.includes("[x]")));
    const expected = new Map((await state(f.pmRoot, f.ids)).map(item => [item.id, structuredClone(item)]));
    let targets: (string | null)[] = [null, null, null];
    let older: Awaited<ReturnType<typeof checkout>> | undefined;
    for (let sequence = 0; sequence < 50; sequence++) {
      const exported = await checkout(f.pmRoot, ids, relation);
      parseTodoHierarchySession(JSON.parse(JSON.stringify(exported.session)));
      const op = (random(9) + sequence) % 9; operations.add(op);
      const proposed = [...targets];
      if (op < 3) {
        const order = [...ids];
        for (let index = order.length - 1; index > 0; index--) { const other = random(index + 1); [order[index], order[other]] = [order[other], order[index]]; }
        for (const [index, id] of order.entries()) proposed[ids.indexOf(id)] = index && random(2) ? order[random(index)] : null;
      }
      const text = markdown(ids, proposed, sequence % 2 === 0).replaceAll("Same title", sequence % 3 ? "  Similar  titles  " : "__proto__ constructor: old title");
      await f.client.focus(f.ids[random(f.ids.length)]);
      const snapshotBefore = await state(f.pmRoot, f.ids);
      const preview = await apply(f.pmRoot, exported.session, text, { author: "model-agent", dryRun: true });
      assert.equal(preview.ok, true, JSON.stringify(preview)); counts(preview);
      assert.deepEqual(await state(f.pmRoot, f.ids), snapshotBefore);
      const result = await apply(f.pmRoot, exported.session, text, { author: "model-agent", async onBoundary(boundary) { if (boundary === "after_write") await validTopology(f.pmRoot, f.ids); } });
      assert.equal(result.ok, true, `${cohort}/${sequence}/${op}: ${JSON.stringify(result)}`); assert.equal(result.changed, preview.changed); counts(result);
      const readBack = await state(f.pmRoot, f.ids);
      for (const item of readBack) {
        const wanted = expected.get(item.id)!;
        const index = ids.indexOf(item.id), desired = index >= 0 ? proposed[index] : null;
        if (index >= 0) {
          if (desired) wanted[relation] = desired; else delete wanted[relation];
        }
        for (const key of new Set([...Object.keys(wanted), ...Object.keys(item)])) {
          if (key === "updated_at") {
            const history = await core.readHistoryEntries(core.getHistoryPath(f.pmRoot, item.id), item.id);
            assert.equal(item.updated_at, history.at(-1)?.ts);
            continue;
          }
          if (relation === "blocked_by" && key === "dependencies" && index >= 0) {
            const edges = item.dependencies ?? [];
            assert.equal(edges.length, desired ? 1 : 0);
            if (desired) { assert.equal(edges[0].id, desired); assert.equal(edges[0].kind, "blocked_by"); assert.equal(edges[0].author, "model-agent"); assert.equal(edges[0].source_kind, "pm-todos:hierarchy"); assert.equal(edges[0].author_source, "asserted"); assert.deepEqual(Object.keys(edges[0]).sort(), ["author", "author_source", "created_at", "id", "kind", "source_kind"]); assert.ok(Number.isFinite(Date.parse(edges[0].created_at!))); }
            continue;
          }
          assert.deepEqual((item as unknown as Record<string, unknown>)[key], (wanted as unknown as Record<string, unknown>)[key], `${cohort}/${sequence}: ${key}`);
        }
      }
      targets = proposed;
      const after = await state(f.pmRoot, f.ids);
      const replay = await apply(f.pmRoot, exported.session, text, { author: "other-agent" });
      assert.equal(replay.ok, true, JSON.stringify(replay)); assert.equal(replay.changed, 0); assert.equal(replay.applied, 0); counts(replay); assert.deepEqual(await state(f.pmRoot, f.ids), after);
      if (older && op === 4) {
        const old = await apply(f.pmRoot, older.session, older.text, { author: "replay-agent" });
        assert.equal(old.applied, 0); counts(old); assert.deepEqual(await state(f.pmRoot, f.ids), after);
      }
      if (op === 5) {
        const malformed = await apply(f.pmRoot, exported.session, "    " + text, { author: "model-agent" });
        assert.equal(malformed.ok, false); assert.deepEqual(await state(f.pmRoot, f.ids), after);
      }
      if (op === 6) {
        const reordered = text.split(/\r?\n/).filter(Boolean);
        if (targets.every(value => value === null)) {
          const reorderedResult = await apply(f.pmRoot, exported.session, reordered.reverse().join("\n") + "\n", { author: "model-agent" });
          assert.equal(reorderedResult.ok, true); assert.equal(reorderedResult.changed, 0);
        }
      }
      if (op === 7) {
        // New history with equal content must invalidate the old revision (ABA).
        await f.client.update(ids[0], { title: "Transient peer edit" });
        await f.client.update(ids[0], { title: String(expected.get(ids[0])!.title) });
        const stale = await apply(f.pmRoot, exported.session, text, { author: "model-agent" });
        assert.equal(stale.refusals[0].code, "stale_revision"); assert.equal(stale.applied, 0);
      }
      if (!older && result.changed) older = structuredClone(exported);
    }
    t.diagnostic(`${(cohort + 1) * 50} seeded sequences verified`);
  }
  assert.equal(operations.size, 9);
});

test("CLI transport uses the same planner and redacts invalid inputs; files never overwrite peer edits", async t => {
  const f = await fixture(t), h = await createExtensionTestHarness(extension, { name: "pm-todos", capabilities: ["commands", "schema", "importers", "preflight"] });
  t.after(() => { process.exitCode = 0; });
  const file = join(f.root, "checklist.md"), session = join(f.root, "hierarchy.json"), selection = join(f.root, "ids.json");
  writeFileSync(selection, JSON.stringify(f.ids.slice(0, 3)));
  const run = (action: string, options: Record<string, unknown>) => h.runCommand({ command: "todos hierarchy", args: [action], options, pmRoot: f.pmRoot });
  await run("export", { file, session, selection });
  writeFileSync(file, markdown(f.ids.slice(0, 3), [null, f.ids[0], null]));
  const before = await state(f.pmRoot, f.ids);
  assert.ok(await run("preview", { file, session })); assert.deepEqual(await state(f.pmRoot, f.ids), before);
  assert.ok(await run("apply", { file, session })); assert.equal((await f.client.get(f.ids[1])).item.parent, f.ids[0]);
  for (const options of [{}, { file, session: file }, { file, session, selection }, { file, session, relation: "bad" }, { file: " ", session }, { file: selection, session }]) {
    await run("preview", options); assert.equal(process.exitCode, 1); process.exitCode = 0;
  }
  await run("export", { file, session, selection }); assert.equal(process.exitCode, 1); process.exitCode = 0;
  const partial = join(f.root, "partial.json");
  await run("export", { file, session: partial, selection }); assert.equal(process.exitCode, 1); process.exitCode = 0; assert.ok(readFileSync(partial, "utf8").includes("digest"));
  rmSync(file); symlinkSync(selection, file);
  await run("preview", { file, session }); assert.equal(process.exitCode, 1); process.exitCode = 0;
});

test("peer completion at every boundary is reported truthfully; unrelated native dependency annotations survive parent edits", async t => {
  for (const boundary of ["planned", "before_write", "after_write"] as const) {
    const f = await fixture(t), ids = f.ids.slice(0, 3);
    await f.client.update(ids[1], { dep: [`id=${f.ids[4]},kind=related`] });
    const retained = (await state(f.pmRoot, [ids[1]]))[0].dependencies;
    const exported = await checkout(f.pmRoot, ids), text = markdown(ids, [null, ids[0], null]);
    const peerReceipts: TodoHierarchyResult[] = [];
    const receipt = await apply(f.pmRoot, exported.session, text, { author: "first-agent", async onBoundary(at) {
      if (at === boundary && peerReceipts.length === 0) {
        peerReceipts.push(await apply(f.pmRoot, exported.session, text, { author: "peer-agent" }));
      }
    } });
    const [peer] = peerReceipts;
    assert.equal(receipt.ok, true, JSON.stringify(receipt)); assert.equal(peer?.ok, true); assert.equal(receipt.applied + peer!.applied, 1);
    assert.deepEqual((await state(f.pmRoot, [ids[1]]))[0].dependencies, retained);
  }
});

test("built CLI works without git and detects an ordinary OS-process writer before applying", async t => {
  const f = await fixture(t, 2), bin = join(f.root, "bin"), repo = resolve(import.meta.dirname, "..");
  mkdirSync(bin); symlinkSync(process.execPath, join(bin, "node"));
  symlinkSync(join(repo, "node_modules"), join(f.root, "node_modules"), "dir");
  const extensionPath = join(f.pmRoot, "extensions", "pm-todos"); mkdirSync(extensionPath, { recursive: true });
  cpSync(join(repo, "dist"), join(extensionPath, "dist"), { recursive: true }); cpSync(join(repo, "manifest.json"), join(extensionPath, "manifest.json"));
  const childEnvironment: NodeJS.ProcessEnv = { ...process.env, PATH: bin, HOME: f.root, GIT_CEILING_DIRECTORIES: dirname(f.root), PM_AUTHOR: "process-peer" };
  for (const key of Object.keys(childEnvironment)) if (/token|secret|password|credential|api.?key|private.?key|access.?key|^NPM_MEDIA_SERVER$/i.test(key)) delete childEnvironment[key];
  const pm = (args: string[]) => spawnSync(process.execPath, [join(repo, "node_modules/@unbrained/pm-cli/dist/cli.js"), "--pm-path", f.pmRoot, ...args], { cwd: f.root, env: childEnvironment, encoding: "utf8", timeout: testTime(60000) });
  const selection = join(f.root, "ids.json"), file = join(f.root, "checklist.md"), session = join(f.root, "baseline.json");
  writeFileSync(selection, JSON.stringify(f.ids));
  const exported = pm(["todos", "hierarchy", "export", "--selection", selection, "--file", file, "--session", session, "--json"]);
  assert.equal(exported.status, 0, exported.stderr + exported.stdout); assert.equal(JSON.parse(exported.stdout).selected, 2);
  writeFileSync(file, markdown(f.ids, [null, f.ids[0]]));
  const args = ["--file", file, "--session", session];
  const preview = pm(["todos", "hierarchy", "preview", ...args, "--json"]); assert.equal(preview.status, 0, preview.stderr + preview.stdout); assert.equal(JSON.parse(preview.stdout).changed, 1);
  const input = JSON.parse(readFileSync(session, "utf8")) as unknown;
  const refused = await apply(f.pmRoot, input, readFileSync(file, "utf8"), { author: "hierarchy-test", onBoundary(boundary) {
    if (boundary === "before_write") {
      const peer = pm(["update", f.ids[0], "--description", "Peer before relation write", "--json"]);
      assert.equal(peer.status, 0, peer.stderr + peer.stdout);
    }
  } });
  assert.equal(refused.refusals[0].code, "stale_revision"); assert.equal(refused.applied, 0);
  const freshSession = join(f.root, "fresh.json"), freshFile = join(f.root, "fresh.md");
  assert.equal(pm(["todos", "hierarchy", "export", "--selection", selection, "--file", freshFile, "--session", freshSession, "--json"]).status, 0);
  writeFileSync(freshFile, markdown(f.ids, [null, f.ids[0]]));
  const applied = pm(["todos", "hierarchy", "apply", "--file", freshFile, "--session", freshSession]);
  assert.equal(applied.status, 0, applied.stderr + applied.stdout); assert.match(applied.stdout, /applied: 1/);
  assert.equal((await f.client.get(f.ids[1])).item.parent, f.ids[0]);
});

test("large previews bound changes and affected output while excluding unrelated rows", async t => {
  const f = await fixture(t, 53), ids = f.ids.slice(0, 51);
  const exported = await checkout(f.pmRoot, ids);
  const text = markdown(ids, ids.map((_,index) => index ? ids[0] : null));
  const { before, preview } = await previewHierarchy(f, exported.session, text);
  assert.equal(preview.changed, 50); assert.equal(preview.changes.length, 40); assert.equal(preview.omittedChanges, 10);
  assert.equal(preview.affected.length, 40); assert.equal(preview.omittedAffected, 11); assert.deepEqual(await state(f.pmRoot, f.ids), before);
});

test("native corruption skips only its export row and denies application without rewriting history", async t => {
  const f = await fixture(t, 3), exported = await checkout(f.pmRoot, f.ids);
  const path = core.getHistoryPath(f.pmRoot, f.ids[1]), original = readFileSync(path, "utf8");
  writeFileSync(path, original.replace(/"record_hash":"[a-f0-9]+"/, '"record_hash":"' + "0".repeat(64) + '"'));
  const damaged = readFileSync(path, "utf8");
  const result = await apply(f.pmRoot, exported.session, markdown(f.ids, [null, f.ids[0], null]), { author: "hierarchy-test" });
  assert.equal(result.refusals[0].code, "invalid_history"); assert.equal(result.applied, 0); assert.equal(readFileSync(path, "utf8"), damaged);
  const partial = await checkout(f.pmRoot, f.ids); assert.equal(partial.skipped, 1); assert.equal(partial.session.rows.length, 2);
  writeFileSync(path, "Unreadable native history\n");
  const unreadable = await checkout(f.pmRoot, f.ids); assert.equal(unreadable.skipped, 1); assert.equal(unreadable.session.rows.length, 2);
});

test("retry after interruption revalidates every current target and finishes only remaining relations", async t => {
  for (const stopAfter of [1, 2]) {
    const f = await fixture(t, 3), exported = await checkout(f.pmRoot, f.ids), text = markdown(f.ids, [null, f.ids[0], f.ids[1]]);
    let writes = 0;
    const interrupted = await apply(f.pmRoot, exported.session, text, { author: "hierarchy-test", onBoundary(boundary) {
      if (boundary === "after_write" && ++writes === stopAfter) throw new Error("Injected interruption");
    } });
    assert.equal(interrupted.ok, false); assert.equal(interrupted.applied, stopAfter);
    const retry = await apply(f.pmRoot, exported.session, text, { author: "recovery-agent" });
    assert.equal(retry.ok, true, JSON.stringify(retry)); assert.equal(retry.applied, 2 - stopAfter);
    const beforeReplay = await state(f.pmRoot, f.ids);
    const replay = await apply(f.pmRoot, exported.session, text, { author: "recovery-agent" });
    assert.equal(replay.ok, true); assert.equal(replay.changed, 0); assert.deepEqual(await state(f.pmRoot, f.ids), beforeReplay);
  }
});

test("multiple blockers are skipped individually and never flattened by export", async t => {
  const f = await fixture(t, 3);
  await f.client.update(f.ids[1], { dep: [`id=${f.ids[0]},kind=blocked_by`, `id=${f.ids[2]},kind=blocked_by`] });
  const before = await state(f.pmRoot, f.ids), exported = await checkout(f.pmRoot, f.ids, "blocked_by");
  assert.equal(exported.skipped, 1); assert.equal(exported.refusals[0].id, f.ids[1]); assert.equal(exported.session.rows.length, 2);
  assert.deepEqual(await state(f.pmRoot, f.ids), before);
});

test("native ownership still refuses a relation edit held by a peer", async t => {
  const f = await fixture(t, 2);
  await f.client.config("project", "set", "governance-ownership-enforcement", "strict");
  await f.client.claim(f.ids[1], { author: "peer-owner" });
  const exported = await checkout(f.pmRoot, f.ids), before = await state(f.pmRoot, f.ids);
  const result = await apply(f.pmRoot, exported.session, markdown(f.ids, [null, f.ids[0]]), { author: "hierarchy-test" });
  assert.equal(result.ok, false); assert.equal(result.applied, 0); assert.equal(result.refusals[0].code, "native_refusal");
  assert.deepEqual(await state(f.pmRoot, f.ids), before);
});


test("hierarchy row parsing refuses a million-space adversarial row in bounded time", async t => {
  const f = await fixture(t, 1), exported = await checkout(f.pmRoot, f.ids);
  const module = pathToFileURL(resolve(import.meta.dirname, "../hierarchy.ts")).href;
  const script = `import {applyTodoHierarchy} from ${JSON.stringify(module)};
const receipt = await applyTodoHierarchy(process.argv[1], JSON.parse(process.argv[2]), '- [ ] a' + ' '.repeat(1000000) + '!', {author:'parser-test',dryRun:true});
process.stdout.write(JSON.stringify(receipt));`;
  const childEnvironment: NodeJS.ProcessEnv = { ...process.env, GIT_CEILING_DIRECTORIES: dirname(f.root) };
  for (const key of Object.keys(childEnvironment)) if (/token|secret|password|credential|api.?key|private.?key|access.?key|^NPM_MEDIA_SERVER$/i.test(key)) delete childEnvironment[key];
  const result = spawnSync(process.execPath, ["--no-enable-experimental-regexp-engine-on-excessive-backtracks", "--input-type=module", "-e", script, f.pmRoot, JSON.stringify(exported.session)], { cwd: f.root, env: childEnvironment, encoding: "utf8", timeout: testTime(15000) });
  assert.equal(result.error, undefined); assert.equal(result.status, 0, result.stderr);
  const receipt = JSON.parse(result.stdout) as TodoHierarchyResult;
  assert.equal(receipt.ok, false); assert.equal(receipt.refusals[0].code, "orphan_row"); assert.equal(receipt.applied, 0);
});

test("hierarchy export limits selection bytes and retains typed refusals", async t => {
  const f = await fixture(t, 1);
  const h = await createExtensionTestHarness(extension, { name: "pm-todos", capabilities: ["commands", "schema", "importers", "preflight"] });
  const file = join(f.root, "limited.md"), session = join(f.root, "limited.json"), selection = join(f.root, "selection.json");
  const original = JSON.stringify(f.ids), padding = " ".repeat(256 * 1024);
  const nativeFstat = fs.fstatSync, nativeRead = fs.readSync;
  writeFileSync(selection, original + padding);
  const inode = fs.statSync(selection).ino;
  let readSelection = 0, grow = false;
  t.mock.method(fs, "fstatSync", ((fd: number) => {
    const stat = nativeFstat(fd);
    if (grow && stat.ino === inode) {
      grow = false;
      fs.appendFileSync(selection, padding.repeat(2));
    }
    return stat;
  }) as typeof nativeFstat);
  t.mock.method(fs, "readSync", ((...args: Parameters<typeof nativeRead>) => {
    const count = nativeRead(...args);
    if (nativeFstat(args[0]).ino === inode) readSelection += count;
    return count;
  }) as typeof nativeRead);
  syncBuiltinESMExports();
  const exitCode = process.exitCode;
  /** Dispatch the public command through the real extension harness and scratch tracker. */
  async function run(relation?: string) {
    return await h.runCommand({ command: "todos hierarchy", args: ["export"], options: { file, session, selection, ...(relation ? { relation } : {}) }, pmRoot: f.pmRoot });
  }
  try {
    assert.match(JSON.stringify(await run()), /Use todos hierarchy export/);
    assert.equal(readSelection, 0);
    assert.equal(process.exitCode, 1);
    writeFileSync(selection, original);
    grow = true;
    assert.match(JSON.stringify(await run()), /Use todos hierarchy export/);
    assert.equal(readSelection, 256 * 1024 + 1);
    assert.equal(fs.existsSync(file), false);
    assert.equal(fs.existsSync(session), false);
    writeFileSync(selection, original);
    assert.deepEqual((await run("invalid")).result, { ok: false, refusals: [{ code: "invalid_input", remedy: "Use 1..1000 unique marked rows, a version 1 sidecar, dense arrays and at most 1 MiB of Markdown." }] });
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); process.exitCode = exitCode; }
});

test("sidecar parsing rejects extra fields, hidden positions, invalid headers and invalid revisions", async t => {
  const f = await fixture(t, 2), { session } = await checkout(f.pmRoot, f.ids);
  for (const invalidId of [42, "invalid id", "x".repeat(161)]) {
    await assert.rejects(checkout(f.pmRoot, [invalidId]), { detail: {
      code: "invalid_input",
      remedy: "Use 1..1000 unique marked rows, a version 1 sidecar, dense arrays and at most 1 MiB of Markdown.",
    } });
  }
  const hidden = Object.defineProperty([...session.rows], "0", { enumerable: false });
  const concealed = Object.defineProperty({ ...session }, "rows", { enumerable: false });
  const row = { ...session.rows[0], revision: "invalid" };
  const duplicate = [session.rows[0], session.rows[0]];
  for (const bad of [
    { ...session, extra: true }, Object.setPrototypeOf({ ...session }, { legacy: true }), concealed, { ...session, rows: hidden },
    { ...session, version: 2 }, { ...session, relation: "foreign" },
    { ...session, rows: [row] }, { ...session, rows: duplicate },
  ]) {
    const digest = createHash("sha256").update(JSON.stringify([bad.version, bad.relation, bad.rows])).digest("hex");
    Object.defineProperty(bad, "digest", { value: digest });
    assert.throws(() => parseTodoHierarchySession(bad), { message: "invalid_input" });
  }
});

test("clearing the only blocker deletes the dependency field", async t => {
  const f = await fixture(t, 2), [parent, child] = f.ids;
  await f.client.update(child, { blockedBy: parent, dep: [`id=${parent},kind=blocked_by`] });
  const exported = await checkout(f.pmRoot, f.ids, "blocked_by");
  const result = await apply(f.pmRoot, exported.session, markdown(f.ids, [null, null]), { author: "hierarchy-test" });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.applied, 1);
  const [document] = await state(f.pmRoot, [child]);
  assert.equal(Object.hasOwn(document, "dependencies"), false);
  assert.equal(Object.hasOwn(document, "blocked_by"), false);
});

/** Seed preserved legacy relations through core history writes, without command topology validation. */
async function seedLegacyHierarchy(f: Awaited<ReturnType<typeof fixture>>, parents: readonly (string | null)[], dependencies?: core.ItemDocument["metadata"]["dependencies"][]) {
  const settings = await core.readSettings(f.pmRoot);
  for (const [index, id] of f.ids.entries()) {
    await core.mutateItem({ pmRoot: f.pmRoot, settings, id, op: "update", author: "hierarchy-test", mutate(document) {
      const parent = parents[index];
      if (parent) document.metadata.parent = parent;
      if (dependencies) document.metadata.dependencies = dependencies[index];
      return { changedFields: dependencies ? ["parent", "dependencies"] : ["parent"] };
    } });
  }
}

test("hierarchy export refuses an empty readable selection and an existing legacy cycle", async t => {
  const f = await fixture(t, 2);
  await assert.rejects(checkout(f.pmRoot, ["missing-row"]), { detail: { code: "invalid_input", remedy: "Select at least one readable native item with a single-line title." } });
  await seedLegacyHierarchy(f, [f.ids[1], f.ids[0]]);
  await assert.rejects(checkout(f.pmRoot, f.ids), { message: "cycle" });
});

test("export reports the first selected row beyond the indentation limit", async t => {
  const f = await fixture(t, 1);
  for (let index = 1; index <= 101; index++) {
    const { item } = await f.client.create({ id: `deep-${index}`, title: `Depth ${index}`, type: "Task", parent: f.ids[index - 1] });
    f.ids.push(item.id);
  }
  await assert.rejects(checkout(f.pmRoot, f.ids), { detail: {
    code: "ambiguous_indent", id: f.ids[101], remedy: "Export a shallower selection with at most 100 hierarchy levels.",
  } });
});

test("preview distinguishes a truncated traversal from an oversized union", async t => {
  const f = await fixture(t, 2), [parent, child] = f.ids;
  const settings = await core.readSettings(f.pmRoot);
  const registry = core.resolveItemTypeRegistry(settings);
  const located = await core.locateItem(f.pmRoot, child, settings.id_prefix, settings.item_format, registry.type_to_folder);
  assert.ok(located);
  const { document } = await core.readLocatedItem(located, { schema: settings.schema });
  const dir = dirname(located.itemPath);
  const exported = await checkout(f.pmRoot, f.ids);
  for (let index = 0; index <= 1000; index++) {
    const id = core.normalizeItemId(`descendant-${index}`, settings.id_prefix);
    const path = join(dir, id + ".toon");
    writeFileSync(path, core.serializeItemDocument({ ...document, metadata: { ...document.metadata, id, parent: child } }, { format: settings.item_format }));
    if (index !== 999 && index !== 1000) continue;
    const complete = await core.listAllComplete({}, { pmRoot: f.pmRoot });
    assert.equal(complete.items.length, index + 3);
    const result = await apply(f.pmRoot, exported.session, markdown(f.ids, [null, parent]), { author: "hierarchy-test", dryRun: true });
    if (index === 999) {
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.equal(result.applied, 0);
      assert.deepEqual(result.refusals[0], { code: "invalid_input", remedy: "Narrow the affected topology to at most 1000 nodes." });
    } else {
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.equal(result.applied, 0);
      assert.deepEqual(result.refusals[0], { code: "invalid_input", id: child, remedy: "Narrow the affected topology to at most 1000 nodes." });
    }
  }
});

test("apply refuses when the locked item differs from an independently verified revision", async t => {
  const f = await fixture(t, 2), [parent, child] = f.ids;
  const exported = await checkout(f.pmRoot, f.ids), text = markdown(f.ids, [null, parent]);
  const replica = join(f.root, "replica");
  cpSync(f.pmRoot, replica, { recursive: true });
  const result = await apply(replica, exported.session, text, { author: "hierarchy-test" });
  assert.equal(result.applied, 1, JSON.stringify(result));
  const located = await core.locateItem(replica, child);
  const local = await core.locateItem(f.pmRoot, child);
  assert.ok(located && local);
  const history = readFileSync(core.getHistoryPath(replica, child));
  const refusal = await apply(f.pmRoot, exported.session, text, { author: "hierarchy-test", onBoundary(at) {
    if (at !== "locked") return;
    // Simulate recovery replacing the verified file/history pair outside the native lease.
    writeFileSync(local.itemPath, readFileSync(located.itemPath));
    writeFileSync(core.getHistoryPath(f.pmRoot, child), history);
  } });
  assert.deepEqual(refusal.refusals[0], { code: "stale_revision", id: child, remedy: "The native locked document differs from the verified SDK revision. Preview again." });
  assert.equal(refusal.applied, 0);
  assert.deepEqual(readFileSync(core.getHistoryPath(f.pmRoot, child)), history);
});

test("an admissible final hierarchy can still have no validated sequence of writes", async t => {
  const f = await fixture(t);
  const [a, b, c, d, e] = f.ids;
  const previous = [d, c, null, null, d];
  const dependencies = [[], [{ id: d, kind: "child" }, { id: d, kind: "blocks" }], [{ id: b, kind: "blocked_by" }, { id: e, kind: "parent" }], [], [{ id: a, kind: "related_to" }]];
  await seedLegacyHierarchy(f, previous, dependencies);
  const histories = f.ids.map(id => readFileSync(core.getHistoryPath(f.pmRoot, id), "utf8"));
  const { session } = await checkout(f.pmRoot, f.ids);
  const result = await apply(f.pmRoot, session, markdown(f.ids, [d, null, null, null, c]), { author: "hierarchy-test" });
  assert.equal(result.applied, 0);
  assert.match(result.refusals[0]?.remedy ?? "", /No fully validated sequence of native item writes/);
  assert.deepEqual(f.ids.map(id => readFileSync(core.getHistoryPath(f.pmRoot, id), "utf8")), histories);
});
