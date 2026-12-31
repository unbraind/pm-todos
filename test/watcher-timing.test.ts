import { testDepth } from "./support/depth.ts";
/** Early timer wakes exercise the real command, filesystem and SDK tracker outside git. */
import assert from "node:assert/strict";
import test from "node:test";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { create, init } from "@unbrained/pm-cli/sdk";
import type { CommandHandlerContext } from "@unbrained/pm-cli/sdk/authoring";
import { exportTodoEditingSession, TodoSourceWatcher, type TodoChangeProposal, type TodoWatcherOptions, type TodoWatcherReceipt } from "../index.ts";
import { runTodoWatchCommand, type TodoWatcherClock } from "../watcher.ts";

/** Isolate source, queue and a real non-git tracker; preserve source and history bytes. */
async function withSource(run: (ctx: CommandHandlerContext, edited: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "todos-watch-timing-"));
  const ceiling = process.env.GIT_CEILING_DIRECTORIES, path = process.env.PATH;
  const exit = process.exitCode;
  process.env.GIT_CEILING_DIRECTORIES = tmpdir();
  try {
    const pmRoot = join(root, "tracker");
    await init(undefined, {}, { pmRoot, cwd: root, noExtensions: true });
    const created = await create({ title: "Original task", type: "Task", author: "test-agent" }, { pmRoot });
    const baseline = await exportTodoEditingSession(pmRoot);
    const history = join(pmRoot, "history", `${created.item.id}.jsonl`);
    const before = readFileSync(history, "utf8");
    const file = join(root, "todo.txt"), session = join(root, "session.json");
    const edited = baseline.text.replace("Original task", "Edited task");
    writeFileSync(file, edited);
    writeFileSync(session, JSON.stringify(baseline.session));
    process.env.PATH = root; // No git executable, including during complete tracker reads.
    await run({ command: "todos watch", args: [], global: {}, pm_root: pmRoot, options: { file, session, spool: join(root, "queue"), "stable-ms": 1 } }, edited);
    assert.equal(readFileSync(history, "utf8"), before);
    assert.equal(readFileSync(session, "utf8"), JSON.stringify(baseline.session));
    assert.equal(existsSync(join(root, ".git")), false);
  } finally {
    if (ceiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES; else process.env.GIT_CEILING_DIRECTORIES = ceiling;
    if (path === undefined) delete process.env.PATH; else process.env.PATH = path;
    process.exitCode = exit;
    rmSync(root, { recursive: true, force: true });
  }
}

/** Inspect persisted evidence rather than trusting a successful receipt alone. */
function proposals(ctx: CommandHandlerContext): TodoChangeProposal[] {
  return (JSON.parse(readFileSync(join(String(ctx.options.spool), "proposals.json"), "utf8")) as { proposals: TodoChangeProposal[] }).proposals;
}

test("one-shot command rechecks the monotonic clock after early timer wakes", async () => {
  await withSource(async (ctx, edited) => {
    let now = 0, sleeps = 0;
    const clock: TodoWatcherClock = {
      now: () => now,
      sleep: async ms => { assert.equal(ms, 1); now += ++sleeps === 1 ? 0.75 : 0.25; },
    };
    const result = await runTodoWatchCommand(ctx, clock) as TodoWatcherReceipt;
    assert.equal(result.state, "queued");
    assert.equal(result.ok, true);
    assert.equal(sleeps, 2);
    assert.equal(proposals(ctx).length, 1);
    assert.equal(proposals(ctx)[0].text, edited);
    assert.equal(proposals(ctx)[0].patches[0].values.title, "Edited task");
    assert.equal(readFileSync(String(ctx.options.file), "utf8"), edited);
    const duplicate = await runTodoWatchCommand(ctx, clock) as TodoWatcherReceipt;
    assert.equal(duplicate.state, "duplicate");
    assert.equal(duplicate.proposalId, result.proposalId);
    assert.equal(proposals(ctx).length, 1);
  });
});

test("one-shot command refuses still_waiting nonzero when changing sources exhaust either budget", async () => {
  await withSource(async (ctx, edited) => {
    for (const stableMs of [1, 60_000]) {
      let now = 0, sleeps = 0;
      ctx.options["stable-ms"] = stableMs;
      ctx.options["poll-ms"] = 60_000;
      const budget = Math.max(1000, 3 * stableMs);
      const clock: TodoWatcherClock = {
        now: () => now,
        sleep: async ms => {
          assert.ok(ms > 0 && ms <= stableMs);
          now += budget / 2;
          writeFileSync(String(ctx.options.file), edited.replace("Edited task", `Changing task ${++sleeps}`));
        },
      };
      const result = await runTodoWatchCommand(ctx, clock) as TodoWatcherReceipt;
      assert.equal(result.ok, false);
      assert.equal(result.state, "refused");
      assert.equal(result.refusal?.code, "still_waiting");
      assert.match(result.refusal.remedy, /stop the source writer.*--follow/);
      assert.equal(process.exitCode, 1);
      assert.equal(now, budget);
      assert.equal(sleeps, 2);
      assert.equal(existsSync(join(String(ctx.options.spool), "proposals.json")), false);
    }
  });
});

test("one-shot command refuses an overslept deadline before another sample", async () => {
  await withSource(async ctx => {
    let now = 0;
    const clock: TodoWatcherClock = { now: () => now, sleep: async () => { now = 1001; } };
    const result = await runTodoWatchCommand(ctx, clock) as TodoWatcherReceipt;
    assert.equal(result.refusal?.code, "still_waiting");
    assert.equal(process.exitCode, 1);
    assert.equal(existsSync(join(String(ctx.options.spool), "proposals.json")), false);
  });
});

test("one-shot command persists explicit zero-change evidence", async () => {
  await withSource(async ctx => {
    const baseline = await exportTodoEditingSession(ctx.pm_root);
    writeFileSync(String(ctx.options.file), baseline.text);
    const result = await runTodoWatchCommand(ctx) as TodoWatcherReceipt;
    assert.equal(result.state, "queued");
    assert.equal(result.changed, 0);
    assert.deepEqual(proposals(ctx)[0].patches, []);
  });
});

test("one-shot real-timer command queues durable proposals in 200 serial cycles without git", async () => {
  await withSource(async (ctx, edited) => {
    const spool = String(ctx.options.spool);
    for (let iteration = 0; iteration < testDepth(200); iteration++) {
      ctx.options.spool = `${spool}-${iteration}`;
      const result = await runTodoWatchCommand(ctx) as TodoWatcherReceipt;
      assert.equal(result.state, "queued", `cycle ${iteration + 1}`);
      assert.equal(proposals(ctx).length, 1);
      assert.equal(proposals(ctx)[0].text, edited);
    }
  });
});

/** A watcher on the files of the command context, with a clock that the test moves. */
function watcherFor(ctx: CommandHandlerContext, clock: TodoWatcherClock, limits: Partial<TodoWatcherOptions> = {}): TodoSourceWatcher {
  return new TodoSourceWatcher({ pmRoot: ctx.pm_root, file: String(ctx.options.file), sessionFile: String(ctx.options.session), spool: String(ctx.options.spool), stableMs: 1, ...limits }, clock);
}

/** Let another process write at one fixed moment of `run`: before `file` is opened for the nth time, or after that open read its size. */
async function writeDuring(t: test.TestContext, file: string, nth: number, moment: "before open" | "after stat", write: () => void, run: () => Promise<void>): Promise<void> {
  const nativeOpen = fsPromises.open;
  let opened = 0;
  t.mock.method(fsPromises, "open", async (...args: Parameters<typeof nativeOpen>) => {
    const due = args[0] === file && ++opened === nth;
    if (due && moment === "before open") write();
    const handle = await nativeOpen(...args);
    if (due && moment === "after stat") {
      const nativeStat = handle.stat.bind(handle);
      let looked = 0;
      t.mock.method(handle, "stat", async () => { const stat = await nativeStat(); if (++looked === 1) write(); return stat; });
    }
    return handle;
  });
  syncBuiltinESMExports();
  try { await run(); }
  finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
  assert.ok(opened >= nth, "the watcher must reach the moment of the write");
}

test("a source that grows while it is read is refused, also when only the growth passes the byte limit", async t => {
  await withSource(async (ctx, edited) => {
    const file = String(ctx.options.file), clock: TodoWatcherClock = { now: () => 0, sleep: async () => {} };
    for (const [limits, code] of [[{ maxBytes: statSync(file).size }, "source_too_large"], [{}, "source_unstable"]] as const) {
      const watcher = watcherFor(ctx, clock, limits);
      await writeDuring(t, file, 1, "after stat", () => appendFileSync(file, "\n"), async () => {
        const refused = await watcher.poll();
        assert.equal(refused.ok, false); assert.equal(refused.refusal?.code, code); assert.match(refused.refusal.remedy, /retry after the writer finishes/);
      });
      writeFileSync(file, edited);
      assert.equal((await watcher.poll()).state, "waiting");
    }
  });
});

test("a source or sidecar that changes during the tracker read queues nothing and starts a new stability window", async t => {
  await withSource(async ctx => {
    for (const path of [String(ctx.options.file), String(ctx.options.session)]) {
      const queueFile = join(String(ctx.options.spool), "proposals.json"), original = readFileSync(path, "utf8");
      let now = 0;
      const watcher = watcherFor(ctx, { now: () => now, sleep: async () => {} });
      assert.equal((await watcher.poll()).state, "waiting");
      now = 10;
      // The second open in one poll is the check before the queue write; the first read and the plan are complete by then.
      await writeDuring(t, path, 2, "before open", () => writeFileSync(path, original.replace("task", "chore")), async () => {
        const refused = await watcher.poll();
        assert.deepEqual([refused.ok, refused.refusal], [false, { code: "source_unstable", remedy: "Wait for the source and sidecar to stop changing, then retry." }]);
      });
      assert.notEqual(readFileSync(path, "utf8"), original);
      assert.equal(existsSync(queueFile), false);
      // The old content is back, but it was not there all the time: it has to stay for a whole window again.
      writeFileSync(path, original);
      assert.equal((await watcher.poll()).state, "waiting");
      now = 20;
      assert.equal((await watcher.poll()).state, "queued");
      ctx.options.spool = `${String(ctx.options.spool)}-next`;
    }
  });
});

test("a queue that would pass 16 MiB refuses the new proposal and keeps the pending one", async () => {
  await withSource(async (ctx, edited) => {
    const file = String(ctx.options.file), queueFile = join(String(ctx.options.spool), "proposals.json");
    // A blank line of vertical tabs belongs to no row. JSON writes each of them with six characters.
    const padding = "\v".repeat(1_450_000) + "\n";
    let now = 0;
    const watcher = watcherFor(ctx, { now: () => now += 10, sleep: async () => {} }, { maxBytes: 4_194_304 });
    writeFileSync(file, edited + padding);
    assert.equal((await watcher.runOnce()).state, "queued");
    const pending = readFileSync(queueFile, "utf8");
    writeFileSync(file, edited.replace("Edited", "Second") + padding);
    const refused = await watcher.runOnce();
    assert.deepEqual([refused.ok, refused.refusal], [false, { code: "queue_full", remedy: "Archive the queue and use a fresh spool; the queue byte ceiling is 16 MiB." }]);
    assert.ok(readFileSync(queueFile, "utf8") === pending, "the pending proposal must stay as it was");
    writeFileSync(file, edited);
    assert.equal((await watcher.runOnce()).pending, 2);
  });
});
