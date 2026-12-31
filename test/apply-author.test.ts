import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { create, getHistoryPath, init, PmClient, readHistoryEntries, readSettings } from "@unbrained/pm-cli/sdk";
import { createExtensionTestHarness } from "@unbrained/pm-cli/sdk/testing";
import extension from "../index.ts";
import { packExtension } from "./packed-fixture.ts";

type AuthorCase = { label: string; expected: string; project?: string; env?: string; host?: string; option?: string };

const authors: readonly AuthorCase[] = [
  { label: "project default", project: "project-agent", expected: "project-agent" },
  { label: "project default of a harness", project: "harness:codex", expected: "harness:codex" },
  { label: "project default with a host name", project: "dev@build-host", expected: "dev@build-host" },
  { label: "package fallback", expected: "pm-todos" },
  { label: "environment over project", project: "project-agent", env: "env-agent", expected: "env-agent" },
  { label: "host over environment", project: "project-agent", env: "env-agent", host: "host-agent", expected: "host-agent" },
  { label: "option over host", project: "project-agent", env: "env-agent", host: "host-agent", option: "option-agent", expected: "option-agent" },
  { label: "blank authors are absent", project: "project-agent", env: " ", host: "", option: " ", expected: "project-agent" },
];

/** Set up an isolated non-git tracker and invoke registered commands against its native history. */
async function fixture(t: test.TestContext, author: AuthorCase) {
  const root = mkdtempSync(join(tmpdir(), "todos-apply-author-"));
  const pmRoot = join(root, "tracker"), previous = process.env.PM_AUTHOR;
  t.after(() => {
    if (previous === undefined) delete process.env.PM_AUTHOR;
    else process.env.PM_AUTHOR = previous;
    rmSync(root, { recursive: true, force: true });
  });
  delete process.env.PM_AUTHOR;
  await init(undefined, { author: author.project }, { pmRoot, cwd: root, noExtensions: true });
  assert.equal((await readSettings(pmRoot)).author_default, author.project ?? "");
  if (author.env !== undefined) process.env.PM_AUTHOR = author.env;
  const harness = await createExtensionTestHarness(extension, { name: "pm-todos", capabilities: ["commands", "schema", "importers", "preflight"] });
  const seed = async (title: string) => (await create({ title, type: "Task", author: "seed-agent" }, { pmRoot })).item.id;
  const run = async (command: string, args: string[], options: Record<string, unknown> = {}) => {
    const applyOptions = args[0] === "apply" && author.option !== undefined ? { ...options, author: author.option } : options;
    const { result } = await harness.runCommand({ command, args, options: applyOptions, global: { author: author.host }, pmRoot });
    const receipt = result as { ok: boolean; action?: string; applied?: number; created?: number; revision?: string; nextId?: string };
    assert.equal(receipt.ok, true, JSON.stringify(receipt));
    return receipt;
  };
  return { root, pmRoot, seed, run };
}

/** Read the persisted author of the last native mutation. */
async function lastAuthor(pmRoot: string, id: string): Promise<string | undefined> {
  return (await readHistoryEntries(getHistoryPath(pmRoot, id), id)).at(-1)?.author;
}

for (const author of authors) {
  test(`session apply writes the ${author.label} to native history`, async t => {
    const f = await fixture(t, author), id = await f.seed("Original title");
    const file = join(f.root, "todo.txt"), session = join(f.root, "session.json");
    await f.run("todos session", ["export"], { file, session });
    writeFileSync(file, readFileSync(file, "utf8").replace("Original title", "Edited title"));
    assert.equal((await f.run("todos session", ["apply"], { file, session })).applied, 1);
    assert.equal(await lastAuthor(f.pmRoot, id), author.expected);
  });
}

// The order of the sources is one function, tested above. Here every command proves that it uses that function.
for (const author of authors.filter(row => row.env === undefined)) {
  test(`hierarchy apply writes the ${author.label} to native history`, async t => {
    const f = await fixture(t, author), parent = await f.seed("Parent row"), child = await f.seed("Child row");
    const file = join(f.root, "rows.md"), session = join(f.root, "hierarchy.json"), selection = join(f.root, "selection.json");
    writeFileSync(selection, JSON.stringify([parent, child]));
    await f.run("todos hierarchy", ["export"], { file, session, selection });
    writeFileSync(file, readFileSync(file, "utf8").replace("- [ ] Child row", "  - [ ] Child row"));
    assert.equal((await f.run("todos hierarchy", ["apply"], { file, session })).applied, 1);
    assert.equal(await lastAuthor(f.pmRoot, child), author.expected);
  });

  test(`sources apply writes the ${author.label} to native history`, async t => {
    const f = await fixture(t, author), id = await f.seed("Original title");
    const directory = join(f.root, "edits"), selection = join(f.root, "sources.json"), manifest = join(f.root, "manifest.json");
    const file = join(directory, "todo.txt");
    mkdirSync(directory);
    writeFileSync(selection, JSON.stringify({ sources: [{ file: "todo.txt", ids: [id] }] }));
    await f.run("todos sources", ["export"], { directory, selection, manifest });
    writeFileSync(file, readFileSync(file, "utf8").replace("Original title", "Edited title"));
    assert.equal((await f.run("todos sources", ["apply"], { directory, manifest })).applied, 1);
    assert.equal(await lastAuthor(f.pmRoot, id), author.expected);
  });

  test(`recurrence apply writes the ${author.label} to native history`, async t => {
    const f = await fixture(t, author);
    const client = new PmClient({ pmRoot: f.pmRoot, cwd: f.root, author: "seed-agent" });
    await client.packageInstall(packExtension(f.root), { project: true });
    const { item } = await client.create({
      title: "Weekly", type: "Task", status: "closed", closeReason: "Completed test work",
      deadline: "2026-10-20", author: "seed-agent",
      field: ['todos_kv={"rec":"+1w"}', "todos_todotxt=x 2026-10-25 Weekly rec:+1w due:2026-10-20", "todos_completion_date=2026-10-25"],
    });
    const id = item.id, dialect = "todotxt-weekly-v1";
    assert.equal((await f.run("todos recur", ["apply", id])).action, "disabled");
    const preview = await f.run("todos recur", ["preview", id], { dialect });
    const receipt = await f.run("todos recur", ["apply", id], { dialect, "expected-revision": preview.revision });
    assert.equal(receipt.created, 1);
    assert.ok(receipt.nextId);
    assert.equal(await lastAuthor(f.pmRoot, receipt.nextId), author.expected);
  });
}
