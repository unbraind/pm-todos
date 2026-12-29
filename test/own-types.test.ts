/** An item of a type that the project registered comes back from a file as it was. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PmClient } from "@unbrained/pm-cli/sdk";
import { createExtensionTestHarness } from "@unbrained/pm-cli/sdk/testing";
import extension, { extractTypeTag } from "../index.ts";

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
