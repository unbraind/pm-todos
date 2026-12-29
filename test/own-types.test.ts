/** An item of a type that the project registered comes back from a file as it was. */
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PmClient } from "@unbrained/pm-cli/sdk";
import { createExtensionTestHarness } from "@unbrained/pm-cli/sdk/testing";
import extension, { extractTypeTag } from "../index.ts";
import { TODO_ITEM_FIELDS } from "../workspace.ts";
import { plainTracker } from "./support/workspaces.ts";

test("the type of the project after a title is read as a type, and never becomes part of the title", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "todos-types-")), pmRoot = join(cwd, ".agents", "pm"), file = join(cwd, "TODO.md");
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const client = new PmClient({ cwd, pmRoot, author: "fixture", noExtensions: true });
  await client.init("own", { defaults: true, mergeFence: false, agentGuidance: "skip" });
  await client.schemaAddType("Spike", { folder: "spikes" });
  await client.create({ title: "Look at the cache", type: "Spike" });
  await client.create({ title: "Support [Safari]", type: "Task" });
  const harness = await createExtensionTestHarness(extension, { name: "pm-todos", capabilities: ["commands", "schema", "importers", "preflight"] });
  t.after(() => harness.deactivate());
  /** Run a command of the package in the project. */
  const run = (command: string, options: Record<string, unknown>) => harness.runCommand({ command, args: [file], options, pmRoot, global: { json: true, author: "fixture" } });
  /** Titles, types and statuses of the project. */
  const items = async () => (await client.listAllComplete()).items.map(({ title, type, status }) => `${title} | ${type} | ${status}`).sort();

  for (const round of [1, 2]) {
    await run("todos export", { output: file });
    await run("todos import", { file, upsert: true });
    assert.deepEqual(await items(), ["Look at the cache | Spike | open", "Support [Safari] | Task | open"], `round ${round}`);
  }
  // A ticked line closes the item and keeps its title.
  writeFileSync(file, readFileSync(file, "utf8").replace("- [ ] Look", "- [x] Look"));
  await run("todos import", { file, upsert: true });
  assert.deepEqual(await items(), ["Look at the cache | Spike | closed", "Support [Safari] | Task | open"]);
});

test("only a type of the project counts as one", () => {
  assert.deepEqual(extractTypeTag("Look at the cache [Spike]", ["Task", "Spike"]), { text: "Look at the cache", type: "Spike" });
  assert.deepEqual(extractTypeTag("Look at the cache [Spike]"), { text: "Look at the cache [Spike]", type: undefined });
  assert.deepEqual(extractTypeTag("Pay [a [Task]", ["Task"]), { text: "Pay [a", type: "Task" });
  for (const title of ["Support [ Task ]", "Support [Task ]", "Support[Task]"]) assert.deepEqual(extractTypeTag(title), { text: title, type: undefined }, "the exporter writes no such text");
});

const exportStyles = [
  { name: "default markdown", format: "markdown", typed: true },
  { name: "markdown grouped by type", format: "markdown", groupBy: "type" },
  { name: "markdown grouped by sprint", format: "markdown", groupBy: "sprint" },
  { name: "checkbox", format: "checkbox" },
  { name: "GitHub task list", format: "tasklist" },
  { name: "JSON Lines", format: "jsonl", typed: true },
  { name: "todo.txt", format: "todotxt" },
  { name: "pi todo JSON", format: "todojson" },
];

for (const { name, format, groupBy, typed } of exportStyles) {
  test(`a ${name} upsert filters and previews the title and type it writes`, async (t) => {
    const { root: cwd, pmRoot } = await plainTracker(t, "todos-title-", "explicit-cwd");
    const file = join(cwd, "todos.txt");
    const markdown = ["markdown", "checkbox", "tasklist"].includes(format);
    const client = new PmClient({ cwd, pmRoot, author: "fixture", noExtensions: true });
    if (markdown || format === "todotxt") {
      const schema = join(cwd, "schema");
      const manifest = { name: "fixture-todo-schema", version: "1.0.0" };
      mkdirSync(schema);
      writeFileSync(join(schema, "package.json"), JSON.stringify({ ...manifest, type: "module", main: "index.js" }));
      writeFileSync(join(schema, "manifest.json"), JSON.stringify({ ...manifest, entry: "index.js", capabilities: ["schema"] }));
      writeFileSync(join(schema, "index.js"), `export default { activate(api) { api.registerItemFields(${JSON.stringify(TODO_ITEM_FIELDS)}); } };`);
      await client.packageInstall(schema, { project: true });
    }
    const bracket = `Support ${randomInt(10000)} [Task]`, plain = `Support ${randomInt(10000)} [Safari]`;
    const { item: bracketItem } = await client.create({ title: bracket, type: "Feature", status: "closed", closeReason: "Done" });
    const { item: plainItem } = await client.create({ title: plain, type: "Feature", status: "closed", closeReason: "Done" });
    const { item: annotated } = await client.create({ title: "Implement", type: "Chore" });
    const harness = await createExtensionTestHarness(extension, { name: "pm-todos", capabilities: ["commands", "schema", "importers", "preflight"] });
    t.after(() => harness.deactivate());
    await harness.runExporter({ exporter: "todos", options: { output: file, format, groupBy }, pmRoot });

    if (typed) await client.update(annotated.id, { type: "Feature", ...(format === "jsonl" ? { title: "Implement [Chore]" } : {}) });
    if (markdown) {
      const source = readFileSync(file, "utf8").replace("- [ ] Implement", "- [x] Implement");
      writeFileSync(file, `${source.trimEnd()}\n- [ ] New [Task] <!-- titles-missing -->\n- [ ] New [Safari] <!-- titles-other -->\n`);
    }

    const expected = [
      { title: bracket, type: "Feature", existingId: bracketItem.id },
      { title: plain, type: "Feature", existingId: plainItem.id },
      { title: "Implement", type: "Chore", existingId: annotated.id },
      ...(markdown ? [
        { title: "New", type: "Task", existingId: undefined },
        { title: "New [Safari]", type: "Issue", existingId: undefined },
      ] : []),
    ].sort((a, b) => a.title.localeCompare(b.title));
    type Preview = typeof expected[number];
    /** Run an import or preview for one type. */
    const run = async (dryRun: boolean, type?: string) => {
      const result = await harness.runImporter({
        importer: "todos", args: [file], pmRoot,
        options: { format: format === "tasklist" ? "markdown" : format, upsert: true, dryRun, filter: type && `type=${type}`, type: "issue" },
        global: { json: true, author: "fixture" },
      });
      return result.result as { previews?: Preview[]; imported?: number; updated?: number; skipped?: number };
    };
    /** Compare only the fields used for selection and identity. */
    const project = (previews: Preview[] = []) => previews.map(({ title, type, existingId }) => ({ title, type, existingId }))
      .sort((a, b) => a.title.localeCompare(b.title));
    const { previews } = await run(true);
    assert.deepEqual(project(previews), expected);
    assert.deepEqual(project((await run(true, "Feature")).previews), expected.filter((item) => item.type === "Feature"));
    if (markdown) assert.deepEqual(project((await run(true, "Task")).previews), expected.filter((item) => item.type === "Task"));
    assert.deepEqual(await run(false, "Feature"), { imported: 0, updated: 2, skipped: 0 });
    assert.deepEqual(await run(false), { imported: markdown ? 2 : 0, updated: 3, skipped: 0 });
    const stored = (await client.listAllComplete()).items;
    for (const { title, type, existingId } of expected) {
      const item = stored.find((item) => existingId ? item.id === existingId : item.title === title);
      assert.deepEqual([item?.title, item?.type], [title, type]);
    }
    assert.equal(stored.length, expected.length);
  });
}
