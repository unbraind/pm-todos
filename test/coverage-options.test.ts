import assert from "node:assert/strict";
import fs, { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  buildExistingTodoIndex,
  buildTodoContextSnapshot,
  buildTodojsonImportDescription,
  extractTodojsonSourceId,
  groupItems,
  parseFilterExpression,
  parseJsonl,
  parseMarkdownTodos,
  parsePiTodoDetails,
  preflightValidateImportFiles,
  renderDefaultMarkdown,
  serializeJsonl,
  serializePiTodoDetails,
  serializeTodoTxtLine,
  sortItems,
  sortItemsForContext,
  validateTodoFile,
} from "../index.ts";

test("parseFilterExpression skips empty comma-separated tokens", () => {
  assert.deepEqual(parseFilterExpression("status=open,,type=Task,"), { status: "open", type: "Task" });
  assert.equal(parseFilterExpression(undefined), undefined);
});

test("sortItems covers missing, equal, and ordered priority/deadline values", () => {
  const priority = sortItems([
    { id: "missing", title: "Missing", status: "open" },
    { id: "high", title: "High", status: "open", priority: 0 },
    { id: "low", title: "Low", status: "open", priority: 2 },
    { id: "same", title: "Same", status: "open", priority: 2 },
  ], "priority");
  assert.deepEqual(priority.map((item) => item.id), ["high", "low", "same", "missing"]);
  const deadlines = sortItems([
    { id: "missing", title: "Missing", status: "open" },
    { id: "late", title: "Late", status: "open", deadline: "2026-07-01" },
    { id: "early", title: "Early", status: "open", deadline: "2026-06-01" },
    { id: "same", title: "Same", status: "open", deadline: "2026-06-01" },
  ], "deadline");
  assert.deepEqual(deadlines.map((item) => item.id), ["early", "same", "late", "missing"]);
  assert.deepEqual(sortItems([
    { id: "dated", title: "Dated", status: "open", deadline: "2026-06-01" },
    { id: "none", title: "None", status: "open" },
  ], "deadline").map((item) => item.id), ["dated", "none"]);
});

test("sortItemsForContext covers unknown values and final title ties", () => {
  const missingTitle = { id: "missing-title", title: undefined as unknown as string, status: "open" };
  const namedTitle = { id: "named-title", title: "Named", status: "open" };
  sortItemsForContext([missingTitle, namedTitle]);
  sortItemsForContext([namedTitle, missingTitle]);
  const sorted = sortItemsForContext([
    { id: "b", title: "Zulu", status: "mystery", priority: 1, deadline: "2026-06-10", updated_at: "2026-06-01" },
    { id: "a", title: "alpha", status: "mystery", priority: 1, deadline: "2026-06-10", updated_at: "2026-06-01" },
  ]);
  assert.deepEqual(sorted.map((item) => item.id), ["a", "b"]);
});

test("buildTodoContextSnapshot uses unknown status/type fallbacks", () => {
  const snapshot = buildTodoContextSnapshot([
    { id: "unknown", title: "Unknown", status: " ", type: " " },
    { id: "open", title: "Open", status: "open", type: "Task" },
    { id: "missing-fields", title: "Missing", status: undefined as unknown as string, type: undefined },
  ], { limit: 3, nowIso: "2026-06-10T00:00:00.000Z" });
  assert.equal(snapshot.counts.byStatus["(unknown)"], 2);
  assert.equal(snapshot.counts.byType["(none)"], 2);
});

test("buildTodoContextSnapshot counts an invalid normalized deadline as without-deadline", () => {
  const snapshot = buildTodoContextSnapshot([
    { id: "bad-date", title: "Bad date", status: "open", deadline: "2026-99-99" },
  ], { limit: 1, nowIso: "2026-06-10T00:00:00.000Z" });
  assert.equal(snapshot.counts.withoutDeadline, 1);
});

test("validateTodoFile warns when a checkbox has only metadata and no text", () => {
  const result = validateTodoFile("- [ ] due:2026-07-01\n", "markdown");
  assert.ok(result.issues.some((issue) => issue.severity === "warning" && /no text/.test(issue.message)));
});

test("serializeTodoTxtLine handles absent tags and render metadata", () => {
  assert.equal(serializeTodoTxtLine({ id: "bare", title: "Bare", status: "open" }), "Bare");
  assert.match(renderDefaultMarkdown([{ id: "bare", title: "Bare", status: "open" }], "2026-06-10T00:00:00.000Z", true), /- \[ \] Bare/);
});

test("todojson provenance helpers cover absent and non-positive ids", () => {
  assert.equal(extractTodojsonSourceId("Imported from f line 1 (todo-id:0)"), undefined);
  assert.equal(buildTodojsonImportDescription(undefined, 4), "Imported from stdin line 4");
});

test("serializeJsonl omits empty optional arrays and objects", () => {
  const line = serializeJsonl([{ id: "empty", title: "Empty", status: "open", tags: [], kv: {} }]);
  const parsed = JSON.parse(line) as Record<string, unknown>;
  assert.equal(parsed.id, "empty");
  assert.equal("tags" in parsed, false);
  assert.equal("kv" in parsed, false);
});

test("parseJsonl preserves optional fields when present", () => {
  const [item] = parseJsonl(JSON.stringify({
    id: "pm-rich", title: "Rich", status: "open", description: "desc", type: "Task", priority: 1,
    tags: ["tag"], deadline: "2026-06-01", assignee: "a", sprint: "s",
    created_at: "2026-01-01", updated_at: "2026-01-02", creationDate: "2026-01-01",
    completionDate: "2026-01-03", kv: { key: "value" },
  }));
  assert.equal(item.description, "desc");
  assert.equal(item.created_at, "2026-01-01");
  assert.equal(item.completionDate, "2026-01-03");
});

test("serializePiTodoDetails resolves deterministic ids", () => {
  const output = JSON.parse(serializePiTodoDetails([
    { id: "b", title: "Same", status: "open", created_at: "2026-01-01" },
    { id: "a", title: "Same", status: "closed", created_at: "2026-01-01" },
  ])) as { todos: Array<{ id: number; done: boolean }> };
  assert.deepEqual(output.todos.map(({ id, done }) => ({ id, done })), [
    { id: 1, done: true },
    { id: 2, done: false },
  ]);
});

test("groupItems compares unassigned and assigned buckets", () => {
  const groups = groupItems([
    { id: "a", title: "A", status: "open" },
    { id: "b", title: "B", status: "open", sprint: "S1" },
  ], "sprint");
  assert.equal(groups.at(-1)?.heading, "(unassigned)");
});

test("preflight reports file-level todojson errors without line text", () => {
  const dir = mkdtempSync(join(tmpdir(), "pm-todos-preflight-"));
  const file = join(dir, "bad.json");
  writeFileSync(file, "not json");
  assert.throws(() => preflightValidateImportFiles([file], "todojson"), (err: unknown) => err instanceof Error && /file:/.test(err.message));
  rmSync(dir, { recursive: true, force: true });
});

test("parsePiTodoDetails rejects malformed payloads", () => {
  assert.throws(() => parsePiTodoDetails("not json"), /Invalid todojson/);
  assert.throws(() => parsePiTodoDetails(JSON.stringify({ action: "list", todos: "bad" })), /todos array/);
  assert.throws(() => parsePiTodoDetails(JSON.stringify({ action: "list", todos: [{ id: 1, text: 2, done: false }] })), /invalid text/);
});

test("context sorts by deadline before title and counts unknown statuses after known ones", () => {
  const deadlines = [
    { id: "late", title: "First alphabetically", status: "open", deadline: "2026-06-02" },
    { id: "early", title: "Last alphabetically", status: "open", deadline: "2026-06-01" },
  ];
  assert.deepEqual(sortItemsForContext(deadlines).map(item => item.id), ["early", "late"]);
  const items = [
    { id: "unknown-constructor", title: "Constructor", status: "constructor" },
    { id: "unknown-zeta", title: "Zeta", status: "zeta" },
    ...deadlines,
    { id: "unknown-alpha", title: "Alpha", status: "alpha" },
  ];
  for (const order of [items, [...items].reverse()]) {
    const snapshot = buildTodoContextSnapshot(order, { limit: 5, nowIso: "2026-06-01T00:00:00Z" });
    assert.deepEqual(snapshot.focus.map(row => row.id), ["early", "late", "unknown-alpha", "unknown-constructor", "unknown-zeta"]);
    assert.deepEqual(Object.keys(snapshot.counts.byStatus), ["open", "alpha", "constructor", "zeta"]);
  }
});

test("bang markers set priority only without a numeric marker", () => {
  const rows = parseMarkdownTodos("- [ ] Task !!\n- [ ] (p3) Priority wins !!!\n");
  assert.deepEqual(rows.map(({ text, priority }) => [text, priority]), [["Task", 1], ["Priority wins !!!", 3]]);
});

test("todojson errors identify the offending shape or field", () => {
  for (const [data, reason] of [
    [42, /expected a TodoDetails object/],
    [[null], /item at index 0 is not an object/],
    [[{ id: 1.5, text: "Task", done: false }], /item at index 0 has invalid id/],
    [[{ id: 1, text: "Task", done: "false" }], /item at index 0 has invalid done/],
  ] as const) {
    assert.throws(() => parsePiTodoDetails(JSON.stringify(data)), reason);
  }
});

test("todojson assigns valid dates first and breaks equal ids by title", () => {
  const rows = [
    { id: "shared", title: "Zulu", status: "open", created_at: "invalid date" },
    { id: "shared", title: "Alpha", status: "open" },
    { id: "dated", title: "Dated", status: "open", created_at: "2026-06-01" },
  ];
  assert.deepEqual(parsePiTodoDetails(serializePiTodoDetails(rows)).todos.map(row => [row.id, row.text]), [[1, "Dated"], [2, "Alpha"], [3, "Zulu"]]);
  assert.deepEqual(parsePiTodoDetails(serializePiTodoDetails(rows.slice(0, 2))).todos.map(row => row.text), ["Alpha", "Zulu"]);
  const dated = { ...rows[2], id: "z-dated" };
  const invalid = { ...rows[0], id: "a-invalid" };
  assert.deepEqual(parsePiTodoDetails(serializePiTodoDetails([dated, invalid])).todos.map(row => row.text), ["Dated", "Zulu"]);
});

test("validation reports malformed JSON Lines leaves and skips blank todo.txt lines", () => {
  const json = validateTodoFile('false\n{"title":"Task","deadline":"2026-99-99"}\n', "jsonl");
  assert.equal(json.taskCount, 1);
  assert.deepEqual(json.issues.map(({ line, message }) => [line, message]), [
    [1, "Line is not a JSON object"], [2, "Invalid deadline '2026-99-99' (expected YYYY-MM-DD)"],
  ]);
  assert.deepEqual(validateTodoFile("  \n(A) A task\n", "todotxt"), { taskCount: 1, issues: [] });
});

test("grouping places an unassigned bucket last and upsert excludes incomplete identities", () => {
  const items = [
    { id: "first", title: "First", status: "open", sprint: "S2" },
    { id: "", title: "Unassigned", status: "open" },
    { id: "last", title: "Last", status: "open", sprint: "S1" },
  ];
  assert.deepEqual(groupItems(items, "sprint").map(group => group.heading), ["S1", "S2", "(unassigned)"]);
  const index = buildExistingTodoIndex(items);
  assert.deepEqual([...index.byId.keys()], ["first", "last"]);
  assert.deepEqual([...index.bySig.values()].flat().map(row => row.pmId), ["first", "last"]);
});

test("file preflight retains the reason when a read throws a string", t => {
  const root = mkdtempSync(join(tmpdir(), "todos-foreign-read-")), file = join(root, "tasks.md");
  const nativeRead = fs.readFileSync;
  writeFileSync(file, "- [ ] Task\n");
  t.mock.method(fs, "readFileSync", ((...args: Parameters<typeof nativeRead>) => {
    if (args[0] === file) throw "Synthetic read failure";
    return nativeRead(...args);
  }) as typeof nativeRead);
  syncBuiltinESMExports();
  try { assert.throws(() => preflightValidateImportFiles([file], "markdown"), /: Synthetic read failure$/); }
  finally { t.mock.restoreAll(); syncBuiltinESMExports(); rmSync(root, { recursive: true, force: true }); }
});
