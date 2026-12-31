/** Files in another encoding are refused before anything is written; UTF-8 files work with and without a byte order mark. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { PmClient } from "@unbrained/pm-cli/sdk";
import { createExtensionTestHarness } from "@unbrained/pm-cli/sdk/testing";
import extension from "../index.ts";

const latin1 = (text: string) => Buffer.from(text, "latin1");
const utf16 = (text: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
const remedy = "Save the edited files as UTF-8 text without NUL characters and run the command again; nothing was changed.";

/** A tracker with one item, a folder for files and the commands of the package. */
async function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "todos-utf8-")), pmRoot = join(root, ".agents/pm");
  t.after(() => { process.exitCode = 0; rmSync(root, { recursive: true, force: true }); });
  const client = new PmClient({ cwd: root, pmRoot, author: "utf8-test", noExtensions: true });
  await client.run("init", { prefix: "u" });
  const { item } = await client.create({ type: "Task", title: "Größe prüfen" });
  const harness = await createExtensionTestHarness(extension, { name: "pm-todos", capabilities: ["commands", "schema", "importers", "preflight"] });
  /** Everything a refused command must leave as it was. */
  const state = async () => (await client.listAllComplete({ includeBody: true })).items;
  return { root, pmRoot, client, id: item.id, harness, state };
}

test("import, sync and validate refuse other encodings and keep the file and the tracker", async (t) => {
  const { root, pmRoot, harness, state } = await fixture(t);
  const before = await state();
  for (const [name, bytes] of [["latin.md", latin1("- [ ] Größe\n")], ["utf16.md", utf16("- [ ] Größe\n")], ["unmarked.md", Buffer.from("- [ ] Plain letters\n", "utf16le")],
    ["chance.md", Buffer.from("- [ ] 你好世界你好世界\n", "utf16le")], ["big-endian.md", Buffer.from("- [ ] 你好世界\n", "utf16le").swap16()],
    ["utf32.md", Buffer.concat([..."- [ ] Plain letters\n"].map((letter) => Buffer.from([letter.charCodeAt(0), 0, 0, 0])))], ["stray.md", Buffer.from("<!-- a stray \0 -->\n- [ ] Behind a NUL\n")]] as const) {
    const file = join(root, name);
    writeFileSync(file, bytes);
    for (const command of ["todos import", "todos sync", "todos validate"]) {
      await assert.rejects(harness.runCommand({ command, args: [file], pmRoot }), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.ok(error.message.includes(file) && error.message.endsWith(`the file is not UTF-8 text. ${remedy}`), error.message);
        return true;
      }, command);
      assert.deepEqual(readFileSync(file), bytes, `${command} keeps the bytes of ${name}`);
    }
  }
  assert.deepEqual(await state(), before);
});

test("a second file in another encoding stops the import before the first is written", async (t) => {
  const { root, pmRoot, harness, state } = await fixture(t);
  const before = await state();
  writeFileSync(join(root, "a.md"), "- [ ] Written first\n");
  writeFileSync(join(root, "b.md"), latin1("- [ ] Größe\n"));
  const cwd = process.cwd();
  process.chdir(root);
  try { await assert.rejects(harness.runCommand({ command: "todos import", options: { glob: "*.md" }, pmRoot }), /b\.md: the file is not UTF-8 text/); }
  finally { process.chdir(cwd); }
  assert.deepEqual(await state(), before);
});

test("UTF-8 files keep every letter, with and without a byte order mark", async (t) => {
  const { root, pmRoot, harness, state } = await fixture(t);
  for (const [name, text] of [["plain.md", "- [ ] Maß € 漢字 🌱\n"], ["mark.md", "\uFEFF- [ ] Übung nach der Marke\n"]] as const) {
    writeFileSync(join(root, name), text);
    await harness.runCommand({ command: "todos import", args: [join(root, name)], pmRoot });
  }
  assert.deepEqual((await state()).map(({ title }) => title).sort(), ["Größe prüfen", "Maß € 漢字 🌱", "Übung nach der Marke"].sort());
});

test("the session commands refuse an edited file and a sidecar in another encoding", async (t) => {
  const { root, pmRoot, id, harness, state } = await fixture(t);
  const before = await state();
  const path = (name: string) => join(root, name);
  const refused = { ok: false, refusals: [{ code: "invalid_input", remedy }] };
  /** Put one Latin-1 letter at the end of a file and return how to take it back. */
  const damage = (file: string) => { const bytes = readFileSync(file); writeFileSync(file, Buffer.concat([bytes, latin1("ß")])); return () => writeFileSync(file, bytes); };

  /** Put a byte order mark in front of a file, as some Windows editors do. */
  const mark = (file: string) => writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), readFileSync(file)]));

  const session = { file: path("s.txt"), session: path("s.json") };
  await harness.runCommand({ command: "todos session", args: ["export"], options: session, pmRoot });
  let restore = () => {};
  for (const [file, name] of [[session.file, "todo.txt"], [session.session, "JSON"]]) {
    restore = damage(file);
    for (const action of ["preview", "apply"]) {
      await assert.rejects(harness.runCommand({ command: "todos session", args: [action], options: session, pmRoot }), { message: `Cannot read session ${name}: the file is not UTF-8 text. ${remedy}` });
    }
    restore();
  }
  mark(session.file); mark(session.session);
  assert.equal(((await harness.runCommand({ command: "todos session", args: ["preview"], options: session, pmRoot })).result as { ok: boolean }).ok, true);

  writeFileSync(path("ids.json"), JSON.stringify([id]));
  mark(path("ids.json"));
  const hierarchy = { file: path("h.md"), session: path("h.json"), selection: path("ids.json") };
  await harness.runCommand({ command: "todos hierarchy", args: ["export"], options: hierarchy, pmRoot });
  for (const file of [hierarchy.file, hierarchy.session]) {
    restore = damage(file);
    for (const action of ["preview", "apply"]) {
      const { selection: _selection, ...options } = hierarchy;
      assert.deepEqual((await harness.runCommand({ command: "todos hierarchy", args: [action], options, pmRoot })).result, refused);
    }
    restore();
  }
  mark(hierarchy.file); mark(hierarchy.session);
  const preview = (await harness.runCommand({ command: "todos hierarchy", args: ["preview"], options: { file: hierarchy.file, session: hierarchy.session }, pmRoot })).result as { ok: boolean };
  assert.equal(preview.ok, true, JSON.stringify(preview));

  writeFileSync(path("sources.json"), JSON.stringify({ sources: [{ file: "work.txt", ids: [id] }] }));
  mark(path("sources.json"));
  const sources = { manifest: path("m.json"), directory: root };
  const exported = (await harness.runCommand({ command: "todos sources", args: ["export"], options: { ...sources, selection: path("sources.json") }, pmRoot })).result as { ok: boolean };
  assert.equal(exported.ok, true, JSON.stringify(exported));
  restore = damage(path("work.txt"));
  for (const action of ["preview", "apply"]) assert.deepEqual((await harness.runCommand({ command: "todos sources", args: [action], options: sources, pmRoot })).result, refused);
  restore();
  const previewSources = async () => (await harness.runCommand({ command: "todos sources", args: ["preview"], options: sources, pmRoot })).result as { ok: boolean };
  const unmarked = await previewSources();
  assert.equal(unmarked.ok, true, JSON.stringify(unmarked));
  mark(path("work.txt")); mark(sources.manifest);
  assert.deepEqual(await previewSources(), unmarked);
  assert.deepEqual(await state(), before);
});
