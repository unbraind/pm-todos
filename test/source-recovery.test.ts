/** Native-history recovery properties, independent of git and serialized output format. */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { plainTracker } from "./support/workspaces.ts";
import * as core from "@unbrained/pm-cli/sdk";
import { applyTodoSourceSelection as apply, exportTodoSourceSelection as checkout } from "../index.ts";
import { interruptSourceRollback, type SourceRollbackBoundary } from "../scripts/source-recovery-fixture.ts";

/** A real tracker with an unselected related row and no git executable on PATH. */
async function fixture(t: test.TestContext, count: number) {
  const { pmRoot } = await plainTracker(t, "todos-rollback-", "node-only");
  const client = new core.PmClient({ pmRoot, author: "selection-test" });
  const statuses = ["recovery-review", "recovery-wait", "recovery-accepted", "recovery-retired"];
  if (count === 3) for (const [index, role] of [["active"], ["blocked"], ["terminal", "terminal_done"], ["terminal", "terminal_canceled"]].entries()) await client.schemaAddStatus(statuses[index], { role });
  const ids: string[] = [];
  for (let index = 0; index <= count; index++) {
    const created = await client.create({ id: `rollback-row-${index}`, title: `Original ${index}`, type: "Task", priority: index % 5,
      description: "Preserved native description", body: "Preserved native body", tags: "baseline", ...(index ? { parent: ids[0] } : {}),
      unset: [...(index ? [] : ["parent"]), "sprint", "release"], dep: index ? [`id=${ids[index - 1]},kind=related`] : [],
      ...(count === 3 ? { status: statuses[index], ...(index > 1 ? { closeReason: "Seeded lifecycle evidence" } : {}) } : {}) });
    ids.push(created.item.id);
  }
  const selected = ids.slice(0, count);
  const exported = await checkout(pmRoot, { sources: ["one.txt", "two.txt"].map((file, index) => ({ file, ids: selected.filter((_, n) => n % 2 === index) })) });
  for (const file of exported.files) file.text = file.text.replaceAll("Original", "Edited");
  const bound = core.createExtensionCommandSdk(pmRoot, client, "selection-test");
  const commit = count === 3 ? (options: Parameters<NonNullable<Parameters<typeof apply>[3]["commit"]>>[0]) => bound.commitWorkspaceTransaction(options) : undefined;
  return { pmRoot, client, ids, selected, exported, commit };
}

const fieldAttacks = [
  ["title", "Peer title"], ["priority", 4], ["tags", ["peer-only"]], ["deadline", "2029-12-31"],
  ["todos_creation_date", "2025-08-11"], ["todos_completion_date", "2026-08-12"],
  ["todos_kv", { peer: "changed" }], ["todos_todotxt", "Peer raw tokens"], ["todos_source_file", "peer.txt"],
] as const;

/** Read a selected row's native history via the installed host. */
function historyFor(f: Awaited<ReturnType<typeof fixture>>, index: number) {
  const id = f.ids[index];
  return core.readHistoryEntries(core.getHistoryPath(f.pmRoot, id), id);
}

/** Seed the rollback state common to tests that edit a compensated row. */
async function compensatedFixture(t: test.TestContext) {
  const f = await fixture(t, 2);
  await interruptSourceRollback(apply, f.pmRoot, f.exported.manifest, f.exported.files, { sdk: core, point: "step_compensated" });
  return f;
}

/** Submit reviewed files through the same author context for preview and replay. */
function attemptRecovery(f: Awaited<ReturnType<typeof fixture>>, options: Partial<Parameters<typeof apply>[3]> = {}) {
  return apply(f.pmRoot, f.exported.manifest, f.exported.files, { author: "selection-test", ...options });
}

/** Read the persisted history bytes, including all intervening revisions. */
function historyStreams(f: Awaited<ReturnType<typeof fixture>>): string[] {
  return f.ids.map(id => readFileSync(core.getHistoryPath(f.pmRoot, id), "utf8"));
}

/** Compare persisted state and history with an independent before snapshot. */
async function assertUnchanged(f: Awaited<ReturnType<typeof fixture>>, before: Awaited<ReturnType<typeof values>>, streams: string[]): Promise<void> {
  assert.deepEqual(historyStreams(f), streams);
  assert.deepEqual(await values(f), before);
}

/** A foreign revision must be refused and left intact. */
async function assertStaleRecovery(f: Awaited<ReturnType<typeof fixture>>, before: Awaited<ReturnType<typeof values>>) {
  const refused = await attemptRecovery(f);
  assert.equal(refused.ok, false);
  assert.equal(refused.refusals[0].code, "stale_revision");
  assert.deepEqual(await values(f), before);
  return refused;
}

/** A peer can copy a genuine transaction marker; native state and history remain the evidence. */
async function forgedForward(f: Awaited<ReturnType<typeof fixture>>, field: string, value: unknown) {
  const id = f.exported.manifest.sources.flatMap(source => source.rows).at(-1)!.id;
  const history = await core.readHistoryEntries(core.getHistoryPath(f.pmRoot, id), id);
  assert.ok(history.at(-1)?.message?.endsWith(":compensate"), "the poisoned target must actually have completed compensation");
  const message = history.find(entry => entry.message?.endsWith(":apply"))!.message!;
  await core.mutateItem({ pmRoot: f.pmRoot, settings: await core.readSettings(f.pmRoot), id, op: "update", author: "peer-agent", message,
    extensionFieldNames: fieldAttacks.map(([key]) => key).filter(key => key.startsWith("todos_")),
    mutate(document) {
      document.metadata[field] = structuredClone(value);
      return { changedFields: [field] };
    },
  });
  return { id, message };
}

/** Both preview and retry must refuse without overwriting any selected or unselected native value. */
async function rejectsForeignForward(f: Awaited<ReturnType<typeof fixture>>) {
  const before = await values(f), streams = historyStreams(f);
  for (const dryRun of [true, false]) {
    const result = await attemptRecovery(f, { dryRun, commit: f.commit });
    await assertUnchanged(f, before, streams);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.equal(result.refusals[0].code, "stale_revision"); assert.equal(result.applied, 0);
  }
}

test("two-row recovery refuses foreign ownership under its earlier apply marker", async t => {
  const f = await compensatedFixture(t);
  await forgedForward(f, "todos_source_file", "peer.txt");
  await rejectsForeignForward(f);
});

for (const point of ["prepared", "step_applied", "step_recorded"] as const) {
  test("pending forward ownership is revalidated inside the selection lease at " + point, async t => {
    const f = await fixture(t, 2), before = await values(f), target = f.ids[1];
    const originalHistory = await historyFor(f, 0);
    let injected = false, foreign: unknown, foreignHistory = "";
    const result = await apply(f.pmRoot, f.exported.manifest, f.exported.files, { author: "selection-test",
      async onTransition(context) {
        if (context.transition !== point || injected) return;
        injected = true;
        await core.mutateItem({ pmRoot: f.pmRoot, settings: await core.readSettings(f.pmRoot), id: target, op: "update", author: "peer-agent",
          message: "pm-todos-source-v1:" + context.transactionId + ":" + target + ":apply", extensionFieldNames: ["todos_source_file"],
          mutate(document) { document.metadata.todos_source_file = "peer.txt"; return { changedFields: ["todos_source_file"] }; },
        });
        foreign = (await f.client.get(target, { depth: "deep" })).item;
        foreignHistory = readFileSync(core.getHistoryPath(f.pmRoot, target), "utf8");
      },
    });
    assert.equal(injected, true);
    assert.deepEqual((await f.client.get(target, { depth: "deep" })).item, foreign);
    assert.equal(readFileSync(core.getHistoryPath(f.pmRoot, target), "utf8"), foreignHistory);
    const after = await values(f);
    assert.deepEqual(after[0], before[0]); assert.deepEqual(after[2], before[2]);
    const history = await historyFor(f, 0);
    assert.deepEqual(history.slice(originalHistory.length).map(entry => entry.message?.split(":").at(-1)), point === "prepared" ? [] : ["apply", "compensate"]);
    assert.equal(result.ok, false); assert.equal(result.refusals[0].code, "stale_revision"); assert.equal(result.applied, 0);
  });
}

for (const intent of ["edit", "move-only"] as const) {
  for (const [field, value] of fieldAttacks) {
    test(`forward ownership proof rejects copied apply marker: ${intent}, ${field}`, async t => {
      const f = await fixture(t, 3);
      // Fail if a future producer adds an owned field without extending this adversarial corpus.
      assert.deepEqual([...Object.keys(f.exported.manifest.session.entries[0].fieldDigests).filter(key => key !== "status"), "todos_source_file"].sort(), fieldAttacks.map(([key]) => key).sort());
      if (intent === "move-only") {
        for (const file of f.exported.files) file.text = file.text.replaceAll("Edited", "Original");
        const id = f.selected.at(-1)!, from = f.exported.files[0], to = f.exported.files[1];
        const lines = from.text.split("\n"), moved = lines.find(line => line.endsWith(`pm-session:${id}`))!;
        from.text = lines.filter(line => line !== moved).join("\n"); to.text += moved + "\n";
      }
      await interruptSourceRollback(apply, f.pmRoot, f.exported.manifest, f.exported.files, { sdk: core, point: "step_compensated", commit: f.commit });
      await forgedForward(f, field, value);
      await rejectsForeignForward(f);
    });
  }
}

for (const field of ["todos_source_file", "priority"] as const) {
  test(`forward ownership proof checks a poisoned ${field} event hidden by later compensation`, async t => {
    const f = await fixture(t, 3), baseline = await values(f);
    await interruptSourceRollback(apply, f.pmRoot, f.exported.manifest, f.exported.files, { sdk: core, point: "step_compensated", commit: f.commit });
    const { id, message } = await forgedForward(f, field, field === "priority" ? 4 : "peer.txt");
    const original = baseline[f.ids.indexOf(id)];
    await core.mutateItem({ pmRoot: f.pmRoot, settings: await core.readSettings(f.pmRoot), id, op: "update", author: "peer-agent", message: message.replace(/:apply$/, ":compensate"), extensionFieldNames: ["todos_source_file"],
      mutate(document) {
        const metadata: Record<string, unknown> = document.metadata;
        for (const [key] of fieldAttacks) {
          if (Object.hasOwn(original, key)) metadata[key] = original[key]; else delete metadata[key];
        }
        return { changedFields: fieldAttacks.map(([key]) => key) };
      },
    });
    assert.deepEqual((await values(f))[f.ids.indexOf(id)], original);
    await rejectsForeignForward(f);
  });
}

/** Stop a rollback before its first compensation and read the journal that the next attempt will use. */
async function interruptedJournal(f: Awaited<ReturnType<typeof fixture>>) {
  const interrupted = await interruptSourceRollback(apply, f.pmRoot, f.exported.manifest, f.exported.files, { sdk: core, point: "compensating" });
  return { path: join(f.pmRoot, "transactions", "sdk", interrupted.transaction! + ".json"), saved: await journal(f.pmRoot, interrupted.transaction!) };
}

/** Another attempt must fail without a change of any item or history. */
async function refusedWithoutWrite(f: Awaited<ReturnType<typeof fixture>>) {
  const before = await values(f), streams = historyStreams(f);
  const result = await attemptRecovery(f);
  await assertUnchanged(f, before, streams);
  assert.equal(result.ok, false);
  return result;
}

test("compensation intent refuses journal values that differ from the exported native baseline", async t => {
  const f = await fixture(t, 2);
  const { path, saved } = await interruptedJournal(f);
  (saved.compensationData[f.selected[1]] as Record<string, unknown>).todos_source_file = "peer.txt";
  writeFileSync(path, JSON.stringify(saved));
  assert.equal((await refusedWithoutWrite(f)).refusals[0].code, "apply_failed");
});

test("damaged compensation data keeps the written row and names the journal", async t => {
  const f = await fixture(t, 2);
  const { path, saved } = await interruptedJournal(f), id = f.selected[1], { [id]: _removed, ...others } = saved.compensationData;
  for (const compensationData of [others, ...[null, [], "text"].map(value => ({ ...others, [id]: value }))]) {
    writeFileSync(path, JSON.stringify({ ...saved, compensationData }));
    const result = await refusedWithoutWrite(f);
    assert.deepEqual(result.refusals, [{ code: "apply_failed", remedy: "Preserve and inspect the native transaction journal before retrying.", id }]);
  }
  writeFileSync(path, JSON.stringify(saved));
  assert.equal((await attemptRecovery(f)).ok, true);
});

test("compensating a row that is not applied writes nothing and needs no saved values", async t => {
  const f = await fixture(t, 2), before = await values(f);
  let finished = false;
  const result = await attemptRecovery(f, { async commit(options) {
    const [step] = options.steps;
    await step.compensate(undefined);
    assert.equal((await historyFor(f, 0)).length, 1);
    const saved = await step.prepareCompensation?.(undefined);
    await step.apply(undefined, async () => {});
    await step.compensate(saved);
    // A coordinator that crashed before it recorded the compensation calls it again.
    await step.compensate(undefined);
    finished = true;
    throw new Error("Coordinator stopped after the rollback");
  } });
  assert.equal(finished, true, JSON.stringify(result));
  assert.equal(result.ok, false); assert.equal(result.applied, 0);
  assert.deepEqual((await historyFor(f, 0)).slice(1).map(entry => entry.message?.split(":").at(-1)), ["apply", "compensate"]);
  assert.deepEqual(await values(f), before);
});

test("a coordinator completing only a subset cannot produce an ok selection receipt", async t => {
  const f = await fixture(t, 2), before = await values(f);
  const result = await apply(f.pmRoot, f.exported.manifest, f.exported.files, { author: "selection-test",
    commit: options => core.commitWorkspaceTransaction({ ...options, pmRoot: f.pmRoot, steps: options.steps.slice(0, 1) }),
  });
  assert.equal(result.ok, false); assert.equal(result.refusals[0].code, "apply_failed"); assert.equal(result.applied, 1);
  const after = await values(f);
  assert.equal(after[0].title, "Edited 0"); assert.deepEqual(after.slice(1), before.slice(1));
});

for (const forged of ["compensation_values", "intervening_revision"] as const) {
  test(`rollback recovery rejects a matching marker with ${forged}`, async t => {
    const f = await compensatedFixture(t);
    const history = await historyFor(f, 0);
    const compensate = history.at(-1)!.message!.replace(/:apply$/, ":compensate");
    if (forged === "intervening_revision") await f.client.update(f.ids[0], { description: "Intervening peer revision", message: "Foreign transition" });
    await f.client.update(f.ids[0], { title: "Peer title must survive", message: compensate });
    const before = await values(f);
    await assertStaleRecovery(f, before);
  });
}
/** Compare complete item values read through the SDK; only native update time is volatile. */
async function values(f: Awaited<ReturnType<typeof fixture>>) {
  return Promise.all(f.ids.map(async id => {
    const item = (await f.client.get(id, { depth: "deep" })).item;
    const { updated_at, ...stable } = item;
    return stable;
  }));
}
/** Journal reads assert coordinator progress, never serve as an item-state oracle. */
async function journal(pmRoot: string, transaction: string) {
  return (await core.readWorkspaceTransaction(pmRoot, transaction))!;
}

for (const count of [2, 3]) {
  const cases: { point: SourceRollbackBoundary; occurrence: number }[] = [
    { point: "step_compensated", occurrence: 1 },
    { point: "compensating", occurrence: 1 },
    ...Array.from({ length: count }, (_, index) => ({ point: "step_compensating" as const, occurrence: index + 1 })),
    ...Array.from({ length: count - 1 }, (_, index) => ({ point: "step_compensated" as const, occurrence: index + 2 })),
    { point: "compensated", occurrence: 1 },
  ];
  for (const { point, occurrence } of cases) {
    test(`rollback recovery resumes ${point} ${occurrence} of ${count} rows`, async t => {
      const f = await fixture(t, count), before = await values(f);
      const originalHistory = historyStreams(f);
      const crashed = await interruptSourceRollback(apply, f.pmRoot, f.exported.manifest, f.exported.files, { sdk: core, point, occurrence, commit: f.commit });
      assert.ok(crashed.transaction);
      assert.equal((await journal(f.pmRoot, crashed.transaction)).status, point === "compensated" ? "compensated" : "compensating");
      const interrupted = await values(f);
      const preview = await apply(f.pmRoot, f.exported.manifest, f.exported.files, { author: "selection-test", dryRun: true });
      assert.equal(preview.ok, true, JSON.stringify(preview));
      assert.deepEqual(await values(f), interrupted);
      const resumed = await apply(f.pmRoot, f.exported.manifest, f.exported.files, { author: "selection-test", commit: f.commit });
      assert.equal(resumed.ok, true, JSON.stringify(resumed));
      assert.equal(resumed.changed, preview.changed);
      assert.equal((await journal(f.pmRoot, crashed.transaction)).status, "committed");
      const after = await values(f);
      for (let index = 0; index < count; index++) {
        const { title, todos_todotxt, todos_source_file, ...rest } = after[index];
        const { title: baselineTitle, ...baseline } = before[index];
        assert.equal(title, `Edited ${index}`);
        assert.equal(todos_source_file, index % 2 === 0 ? "one.txt" : "two.txt");
        assert.deepEqual(rest, baseline);
        const history = await core.readHistoryEntries(core.getHistoryPath(f.pmRoot, f.ids[index]), f.ids[index]);
        assert.deepEqual(history.slice(1).map(entry => entry.message?.split(":").at(-1)), ["apply", "compensate", "apply"]);
      }
      assert.deepEqual(after[count], before[count]);
      for (const [index, id] of f.ids.entries()) assert.ok(readFileSync(core.getHistoryPath(f.pmRoot, id), "utf8").startsWith(originalHistory[index]));
      const replay = await apply(f.pmRoot, f.exported.manifest, f.exported.files, { author: "peer-agent" });
      assert.equal(replay.ok, true); assert.equal(replay.changed, 0); assert.equal(replay.applied, 0);
    });
  }
}

test("rollback recovery tolerates repeated interruptions without discarding any native history", async t => {
  const f = await fixture(t, 2);
  for (const point of ["step_compensated", "step_compensating", "compensated"] as const) {
    await interruptSourceRollback(apply, f.pmRoot, f.exported.manifest, f.exported.files, { sdk: core, point });
  }
  const recovered = await attemptRecovery(f);
  assert.equal(recovered.ok, true, JSON.stringify(recovered));
  for (const id of f.selected) assert.deepEqual((await core.readHistoryEntries(core.getHistoryPath(f.pmRoot, id), id)).slice(1).map(entry => entry.message?.split(":").at(-1)), ["apply", "compensate", "apply", "compensate", "apply", "compensate", "apply"]);
});

for (const selectedIndex of [0, 1]) {
  for (const copiedMarker of [false, true]) {
    test(`rollback recovery refuses a peer revision on row ${selectedIndex}, copied marker ${copiedMarker}`, async t => {
      const f = await compensatedFixture(t);
      const history = await historyFor(f, selectedIndex);
      await f.client.update(f.ids[selectedIndex], { description: "Peer revision must survive", message: copiedMarker ? history.at(-1)?.message : "Peer edit" });
      const before = await values(f), streams = historyStreams(f);
      const refused = await assertStaleRecovery(f, before);
      assert.equal(refused.applied, 0);
      assert.deepEqual(historyStreams(f), streams);
    });
  }
}
