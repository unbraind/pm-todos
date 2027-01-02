import { resolveTodoCommandAuthor, TODO_ITEM_FIELDS } from "./workspace.ts";
import { detailOptions, readItemDetails, readRowDetails, unreadDetails, writeRelations, type ItemDetails, type RowRelations } from "./item-details.ts";
// pm-todos — Markdown TODO round-trip for pm-cli

import type {
  CommandHandlerContext,
  ExtensionApi,
  ExtensionModule,
  ImportExportContext,
  ImportExportRegistrationOptions,
  PreflightOverrideContext,
} from "@unbrained/pm-cli/sdk/authoring";
import {
  certifyCompleteListResult, EXIT_CODE, inspectCompleteListResult, PmClient,
  getActiveExtensionRegistrations, normalizeItemId, readSettings, resolveItemTypeRegistry, resolveRuntimeFieldRegistry, resolveRuntimeStatusRegistry, SETTINGS_DEFAULTS, statusIsTerminal,
  type RuntimeFieldRegistry, type RuntimeStatusRegistry, type PmCreateActionOptions, type PmUpdateActionOptions,
} from "@unbrained/pm-cli/sdk";
import { writeFileSync, readdirSync, statSync, existsSync, openSync, closeSync, unlinkSync } from "node:fs";
import { basename, isAbsolute, resolve, join, relative, sep } from "node:path";



export * from "./recurrence.ts";
import { previewTodoOccurrence, applyTodoOccurrence } from "./recurrence.ts";
export * from "./sessions.ts";
export * from "./source-sessions.ts";
export * from "./hierarchy.ts";
import { runTodoHierarchyCommand } from "./hierarchy-command.ts";
import { runTodoSourceCommand } from "./source-session-command.ts";
import { exportTodoEditingSession, applyTodoEditingSession } from "./sessions.ts";
export * from "./watcher.ts";
import { runTodoWatchCommand } from "./watcher.ts";
import { NotUtf8Error, readUtf8 } from "./utf8.ts";

// ---------------------------------------------------------------------------
// Error contract
// ---------------------------------------------------------------------------

// pm's extension command runtime only treats a thrown error as a cleanly
// handled non-zero exit when the error carries a numeric `exitCode` property.
// Use the same public SDK peer that certifies tracker reads so package and host
// contracts cannot drift independently.

class CommandError extends Error {
  exitCode: number;
  constructor(message: string, exitCode: number = EXIT_CODE.GENERIC_FAILURE) {
    super(message);
    this.name = "CommandError";
    this.exitCode = exitCode;
  }
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface TodoItem {
  checked: boolean;
  text: string;
  indent: number;
  lineNumber: number;
  /** Section header (`## …`) this item lives under, if any. Used as a tag. */
  section?: string;
  /** Priority inferred from `(p1)` / `!` markers (0 = highest). */
  priority?: number;
  /** Markdown metadata token `due:YYYY-MM-DD`, mapped to pm deadline. */
  deadline?: string;
  /** Source file the item was parsed from (absolute path). */
  file?: string;
  /**
   * pm id parsed out of a trailing `<!-- pm-id -->` provenance comment (the same
   * comment the exporter emits). Lets `--upsert` re-import update the original
   * item instead of creating a duplicate. Undefined when no comment is present.
   */
  pmId?: string;
  /**
   * Item type parsed out of the trailing ` [Type]` annotation the exporter emits
   * on open items (e.g. `- [ ] Title [Feature] <!-- pm-id -->`). Only captured
   * on lines that also carry a `<!-- pm-id -->` provenance comment, so a
   * round-trip restores the original type instead of resetting it to the import
   * default. Undefined for hand-written lines or when no type tag is present.
   */
  itemType?: string;
}

/** Tracker item fields used by all TODO conversion and session SDK operations. */
export interface PmItem {
  id: string;
  title: string;
  description?: string;
  status: string;
  type?: string;
  priority?: number;
  tags?: string[];
  deadline?: string;
  assignee?: string;
  sprint?: string;
  created_at?: string;
  updated_at?: string;
  /**
   * Optional todo.txt creation date (`YYYY-MM-DD`). When present, emitted on
   * todo.txt export. Used to carry a parsed creation date through round-trips.
   */
  creationDate?: string;
  /**
   * Optional todo.txt completion date (`YYYY-MM-DD`). When present and the item
   * is done, emitted right after the `x` marker on todo.txt export.
   */
  completionDate?: string;
  /**
   * Arbitrary todo.txt `key:value` metadata (e.g. `rec:1w`, `id:gh-123`)
   * preserved verbatim so it survives a todo.txt round-trip.
   */
  kv?: Record<string, string>;
  /** pm-todos extension fields used to preserve source-only JSONL metadata. */
  todos_kv?: Record<string, string>;
  /** Original todo.txt line, retained only by the explicit fidelity mapping. */
  todos_todotxt?: string;
  todos_creation_date?: string;
  todos_completion_date?: string;
  todos_source_created_at?: string;
  todos_source_updated_at?: string;
  /** Logical file owner established by a coordinated source editing selection. */
  todos_source_file?: string;
  /** Texts, plans, evidence, relations, logs and further fields, under their keys in a JSON Lines row. */
  details?: ItemDetails;
}

interface PiTodo {
  id: number;
  text: string;
  done: boolean;
}

interface PiTodoDetails {
  action: "list" | "add" | "toggle" | "clear";
  todos: PiTodo[];
  nextId: number;
  error?: string;
}

type TodoImportFormat = "markdown" | "todotxt" | "todojson" | "jsonl" | "checkbox";
type TodoExportFormat = "markdown" | "todotxt" | "tasklist" | "todojson" | "jsonl" | "checkbox";

/** todo.txt mapping: legacy folded tags, or ordered source provenance. */
export type TodoTxtMapping = "tags" | "fidelity";

/** Priority-rendering scheme for markdown/tasklist metadata tokens. */
type PriorityMapScheme = "number" | "letter";

// ---------------------------------------------------------------------------
// Markdown TODO parser
// ---------------------------------------------------------------------------

// A checkbox line: optional leading whitespace, a `-`/`*`/`+` bullet, then the
// `[ ]` / `[x]` marker, then the text. Indentation is preserved to detect
// nested sub-tasks.
const TODO_RE = /^(\s*)[-*+] \[([ xX])\] (.+)$/;
// A markdown section header (`## Title`, any level). We treat the heading text
// as a tag for every TODO that follows it (until the next heading).
//
// The separator `[ \t]+` and the capture `\S.*` are built from DISJOINT character
// sets and are separated by the single (non-quantified) `\S`, so any input splits
// in exactly one way and the match is provably linear. The earlier `\s+(.+)` form
// was flagged by CodeQL as polynomial: `\s` and `.` both match a space, so on an
// input containing an interior newline (`#` + many spaces + `a` + `\n`) the `.+`
// cannot reach `$` and the engine retries the `\s+`/`.+` split at every position
// — measured 280 ms at n=16000 and 1106 ms at n=32000 (a ~4x doubling). The
// disjoint form measures < 1 ms at n=64000.
//
// Trailing `#` closures (ATX style: `## Title ##`) are stripped in code after
// matching. Exported so the linear-time regression test can exercise the regex
// directly on newline-bearing input (parseMarkdownTodos splits on `\n` first, so
// the slow path is only reachable through uncontrolled input to the regex).
//
// Accepted-language note: a header whose text is whitespace-only (`#  `) no
// longer matches — `\S` requires the heading to start with a non-space. Such a
// header has no title and was previously captured as a lone space; pinning test
// below. All titled headers (including `## Title ##`) match exactly as before.
/**
 * A markdown ATX section header (`## Title`, any level 1–6). Capture group 1 is
 * the leading `#` run; capture group 2 is the heading text (with any trailing
 * ATX closing `#`s still attached — those are stripped in code after matching).
 *
 * The separator and capture are disjoint (space/tab vs. a non-space first char)
 * so the match is linear; see the line comments above for the polynomial-redos
 * rationale and the regression test in `test/formats.test.ts`.
 */
export const HEADER_RE = /^(#{1,6})[ \t]+(\S.*)$/;

/**
 * Read a boolean option honoring both the kebab-case long flag and the
 * camelCase key the runtime normalizes it to (e.g. `--dry-run` -> `dryRun`).
 * Without this, `ctx.options["dry-run"]` is silently `undefined`.
 */
function readBoolOption(options: Record<string, unknown>, ...keys: string[]): boolean {
  for (const key of keys) {
    if (options[key] !== undefined) return Boolean(options[key]);
  }
  return false;
}

/**
 * Read the first defined string option among the given keys (handles both the
 * kebab-case and camelCase forms the runtime may use, e.g. `closed-as` /
 * `closedAs`).
 */
function readStringOption(options: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const v = options[key];
    if (v !== undefined && v !== null) return String(v);
  }
  return undefined;
}

/** Resolve format aliases shared by import and export. */
function sharedTodoFormat(raw: string): TodoImportFormat | undefined {
  switch (raw.toLowerCase()) {
    case "markdown": case "md": return "markdown";
    case "todotxt": case "todo.txt": return "todotxt";
    case "todojson": case "todo-json": case "todo": case "pi-todo": case "pi-todos": return "todojson";
    case "jsonl": case "json-lines": case "jsonline": case "json-line": return "jsonl";
    // Flat checkboxes share markdown's import grammar.
    case "checkbox": case "checkbox-md": case "checkbox-markdown": return "checkbox";
  }
}

/** Resolve the aliases supported exclusively by the grouped task-list exporter. */
function isTaskListFormat(raw: string): boolean {
  return ["tasklist", "task-list", "gfm"].includes(raw.toLowerCase());
}

/** Read the import format, preserving the original spelling in usage errors. */
function readImportFormat(options: Record<string, unknown>): TodoImportFormat {
  const raw = readStringOption(options, "format");
  if (raw === undefined) return "markdown";
  const format = sharedTodoFormat(raw);
  if (format) return format;
  throw new CommandError(`Unknown --format '${raw}' (expected markdown|todotxt|todojson|jsonl|checkbox)`, EXIT_CODE.USAGE);
}

/** Read the export format, which also allows the export-only task list. */
function readExportFormat(options: Record<string, unknown>): TodoExportFormat {
  const raw = readStringOption(options, "format");
  if (raw === undefined) return "markdown";
  if (isTaskListFormat(raw)) return "tasklist";
  const format = sharedTodoFormat(raw);
  if (format) return format;
  throw new CommandError(`Unknown --format '${raw}' (expected markdown|todotxt|tasklist|todojson|jsonl|checkbox)`, EXIT_CODE.USAGE);
}

/** Resolve the same positional file, file flag or glob for import and preflight. */
function resolveTodoImportInputs(ctx: Pick<PreflightOverrideContext, "options" | "args" | "pm_root">): { files: string[]; glob?: string } {
  const options = ctx.options ?? {};
  const glob = readStringOption(options, "glob");
  const fileArg = ctx.args?.[0] as string | undefined;
  const fileOpt = readStringOption(options, "file");
  if (glob) {
    const files = resolveGlob(glob, process.cwd());
    return { files: files.length === 0 && ctx.pm_root ? resolveGlob(glob, resolve(ctx.pm_root, "..")) : files, glob };
  }
  return { files: fileArg || fileOpt ? [resolve((fileArg ?? fileOpt) as string)] : [] };
}

/** Return fresh flag descriptors for TODO commands that take a source file. */
function todoFileFlag(flag: "file" | "format" | "mapping") {
  return {
    file: { long: "--file", value_name: "path", description: "Path to the TODO file (alternative to the positional argument)" },
    format: { long: "--format", value_name: "fmt", description: "File format: markdown (default), todotxt, todojson, jsonl, or checkbox" },
    mapping: { long: "--todotxt-mapping", value_name: "mode", description: "todo.txt mapping: tags (default, lossy) | fidelity (retain ordered source tokens)" },
  }[flag];
}

/** Read the shared SDK/CLI todo.txt mapping policy; reject unknown modes. */
function readTodoTxtMapping(options: Record<string, unknown>): TodoTxtMapping {
  const raw = readStringOption(options, "todotxt-mapping", "todotxtMapping") ?? "tags";
  if (raw === "tags" || raw === "fidelity") return raw;
  throw new CommandError(`Unknown --todotxt-mapping '${raw}' (expected tags|fidelity)`, EXIT_CODE.USAGE);
}

/**
 * Read and validate the `--group-by` option (status | sprint | type).
 */
function readGroupBy(options: Record<string, unknown>): string | undefined {
  const raw = readStringOption(options, "group-by", "groupBy");
  if (raw === undefined) return undefined;
  const v = raw.toLowerCase();
  if (v === "status" || v === "sprint" || v === "type") return v;
  throw new CommandError(`Unknown --group-by '${raw}' (expected status|sprint|type)`, EXIT_CODE.USAGE);
}

/**
 * Read and validate the export `--sort` option (priority | deadline | title).
 * Returns undefined when absent (preserves pm's native ordering).
 */
function readSort(options: Record<string, unknown>): "priority" | "deadline" | "title" | undefined {
  const raw = readStringOption(options, "sort");
  if (raw === undefined) return undefined;
  const v = raw.toLowerCase();
  if (v === "priority" || v === "deadline" || v === "title") return v;
  throw new CommandError(`Unknown --sort '${raw}' (expected priority|deadline|title)`, EXIT_CODE.USAGE);
}

/**
 * Read and validate the export `--priority-map` option (number | letter).
 * `number` (default) emits `(p0)`..`(p4)` tokens in markdown/tasklist metadata;
 * `letter` emits todo.txt-style `(A)`..`(E)` letters instead. Unknown values throw
 * a USAGE error so typos surface before any export write.
 */
function readPriorityMap(options: Record<string, unknown>): PriorityMapScheme {
  const raw = readStringOption(options, "priority-map", "priorityMap");
  if (raw === undefined) return "number";
  const v = raw.toLowerCase();
  if (v === "number" || v === "numbers" || v === "num" || v === "p") return "number";
  if (v === "letter" || v === "letters" || v === "alpha" || v === "a") return "letter";
  throw new CommandError(`Unknown --priority-map '${raw}' (expected number|letter)`, EXIT_CODE.USAGE);
}

/**
 * Parse a `--filter <expr>` option into discrete status/type predicates.
 * Accepts a comma-separated list of `key=value` or `key:value` pairs where the
 * only recognized keys are `status` and `type` (e.g. `status=open`,
 * `type:Task`, or `status=open,type=Task`). Repeated keys take the last value.
 * Returns undefined when no `--filter` option is present. Throws a USAGE
 * error on an unrecognised key so a typo like `--filter statis=open` fails
 * loudly instead of silently matching nothing.
 */
export function parseFilterExpression(raw: string | undefined): { status?: string; type?: string } | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const out: { status?: string; type?: string } = {};
  for (const part of raw.split(",")) {
    const token = part.trim();
    if (token === "") continue;
    const sep = token.includes("=") ? "=" : ":";
    const idx = token.indexOf(sep);
    if (idx <= 0) {
      throw new CommandError(`Invalid --filter '${raw}' (expected key=value, e.g. status=open,type=Task)`, EXIT_CODE.USAGE);
    }
    const key = token.slice(0, idx).trim().toLowerCase();
    const value = token.slice(idx + 1).trim();
    if (key !== "status" && key !== "type") {
      throw new CommandError(`Unknown --filter key '${key}' (expected status|type)`, EXIT_CODE.USAGE);
    }
    if (value === "") {
      throw new CommandError(`Invalid --filter '${raw}' (value for '${key}' must not be empty)`, EXIT_CODE.USAGE);
    }
    out[key] = value;
  }
  return out;
}

/**
 * Merge the explicit `--status`/`--type` options with a `--filter` expression
 * into a single {status?, type?} predicate. The explicit option wins when both
 * name the same key (a redundant `--filter` does not override an explicit flag).
 * Returns undefined when neither source provides a predicate.
 */
function readExportFilter(options: Record<string, unknown>): { status?: string; type?: string } {
  const status = readStringOption(options, "status");
  const type = readStringOption(options, "type");
  const filter = parseFilterExpression(readStringOption(options, "filter"));
  return {
    status: status ?? filter?.status,
    type: type ?? filter?.type,
  };
}

/**
 * Read a bounded integer option (strict base-10 digits only). Throws a USAGE
 * error on invalid values so bad agent/user input fails loudly.
 */
function readBoundedIntOption(
  options: Record<string, unknown>,
  config: { key: string; label: string; min: number; max: number; defaultValue: number },
): number {
  const raw = readStringOption(options, config.key);
  if (raw === undefined) return config.defaultValue;
  const normalized = raw.trim();
  if (!/^\d+$/.test(normalized)) {
    throw new CommandError(`Invalid ${config.label} '${raw}' (expected an integer ${config.min}-${config.max})`, EXIT_CODE.USAGE);
  }
  const n = Number.parseInt(normalized, 10);
  if (n < config.min || n > config.max) {
    throw new CommandError(`Invalid ${config.label} '${raw}' (expected ${config.min}-${config.max})`, EXIT_CODE.USAGE);
  }
  return n;
}

/**
 * Return a new, stably-sorted copy of `items` by the requested key:
 *   - priority: ascending (0 = highest first); missing priority sorts last
 *   - deadline: ascending ISO date; missing deadline sorts last
 *   - title:    case-insensitive alphabetical
 * Pure (does not mutate the input). Undefined `sort` returns the input as-is.
 */
export function sortItems(items: PmItem[], sort: "priority" | "deadline" | "title" | undefined): PmItem[] {
  if (!sort) return items;
  const copy = [...items];
  if (sort === "priority") {
    copy.sort((a, b) => {
      const pa = a.priority ?? Number.POSITIVE_INFINITY;
      const pb = b.priority ?? Number.POSITIVE_INFINITY;
      return pa - pb;
    });
  } else if (sort === "deadline") {
    copy.sort((a, b) => {
      const da = a.deadline ?? "￿";
      const db = b.deadline ?? "￿";
      return da < db ? -1 : da > db ? 1 : 0;
    });
  } else {
    copy.sort((a, b) => (a.title ?? "").toLowerCase().localeCompare((b.title ?? "").toLowerCase()));
  }
  return copy;
}

interface TodoContextBuildOptions {
  /** Maximum number of focus items to include in the snapshot. */
  limit: number;
  /** Optional explicit focus ordering; default uses triage-friendly ordering. */
  sort?: "priority" | "deadline" | "title";
  /** Include tags on each focus row (off by default to save tokens). */
  includeTags?: boolean;
  /** Optional fixed clock for tests. */
  nowIso?: string;
  /** Optional filter metadata echoed in the result payload. */
  statusFilter?: string;
  /** Optional filter metadata echoed in the result payload. */
  typeFilter?: string;
}

/**
 * One TODO projected into a context snapshot's focus list.
 *
 * Carries only the fields an agent needs to triage or act, not the full pm
 * item: the optionals are absent when the source item has no value for them,
 * so a consumer can distinguish "no deadline" from a deadline that happens to
 * be empty. Serialized into {@link TodoContextSnapshot.focus}.
 */
export interface TodoContextFocusItem {
  id: string;
  title: string;
  status: string;
  type?: string;
  priority?: number;
  deadline?: string;
  assignee?: string;
  sprint?: string;
  tags?: string[];
}

/**
 * What the context command answers: counts over every matching item and a short list of the most urgent ones. The counts
 * cover `totalMatched` items while `focus` holds at most the limit, so the two numbers differ once the limit cuts.
 */
export interface TodoContextSnapshot {
  generatedAt: string;
  filters: {
    status?: string;
    type?: string;
    sort: "triage" | "priority" | "deadline" | "title";
    limit: number;
  };
  totalMatched: number;
  focusCount: number;
  counts: {
    byStatus: Record<string, number>;
    byType: Record<string, number>;
    highPriority: number;
    overdue: number;
    dueWithin7Days: number;
    withoutDeadline: number;
  };
  focus: TodoContextFocusItem[];
}

const CONTEXT_STATUS_ORDER = new Map([
  ["in_progress", 0], ["blocked", 1], ["open", 2], ["draft", 3], ["closed", 4], ["canceled", 5],
]);

/** Use the same fallback rank for every status outside the built-in triage order. */
function contextStatusRank(status: string): number {
  return CONTEXT_STATUS_ORDER.get(status) ?? 99;
}

function normalizeDeadlineDate(deadline?: string): string | undefined {
  if (!deadline) return undefined;
  const m = /(\d{4}-\d{2}-\d{2})/.exec(deadline);
  return m?.[1];
}

function compareText(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: "base" });
}

/**
 * Project a count map onto a count-descending plain record.
 *
 * The entries are sorted by count (highest first) and ties are broken with
 * `compareKeys` when supplied, otherwise a case-insensitive locale compare, so
 * the resulting object is reproducible rather than in map insertion order.
 * `Object.fromEntries` preserves that insertion order for the labels this is
 * called with - statuses and item types - so a consumer iterating the record
 * sees the most significant counts first. The guarantee is not universal: a
 * JavaScript object always enumerates integer-like keys (`"0"`, `"1"`) in
 * ascending numeric order regardless of insertion, so passing array-index-shaped
 * labels would silently discard the sort. Use a `Map` if such labels ever become
 * possible here.
 *
 * @param countMap - Counts keyed by a status, type, or other non-numeric label.
 * @param compareKeys - Optional tie-breaker over the keys; defaults to a
 *   case-insensitive locale compare.
 * @returns A record whose key order mirrors the sort, for non-integer-like keys.
 */
function toSortedCountRecord(
  countMap: Map<string, number>,
  compareKeys?: (a: string, b: string) => number,
): Record<string, number> {
  const entries = [...countMap.entries()];
  entries.sort((a, b) => {
    if (a[1] !== b[1]) return b[1] - a[1];
    if (compareKeys) return compareKeys(a[0], b[0]);
    return compareText(a[0], b[0]);
  });
  return Object.fromEntries(entries);
}

/**
 * Default focus ordering for `pm todos context`: active work first, then
 * urgency (priority/deadline), then recent updates.
 */
export function sortItemsForContext(items: PmItem[]): PmItem[] {
  const copy = [...items];
  copy.sort((a, b) => {
    const statusRankA = contextStatusRank(a.status);
    const statusRankB = contextStatusRank(b.status);
    if (statusRankA !== statusRankB) return statusRankA - statusRankB;

    const priorityA = a.priority ?? Number.POSITIVE_INFINITY;
    const priorityB = b.priority ?? Number.POSITIVE_INFINITY;
    if (priorityA !== priorityB) return priorityA - priorityB;

    const dueA = normalizeDeadlineDate(a.deadline) ?? "9999-12-31";
    const dueB = normalizeDeadlineDate(b.deadline) ?? "9999-12-31";
    if (dueA !== dueB) return dueA.localeCompare(dueB);

    const updatedA = a.updated_at ?? "";
    const updatedB = b.updated_at ?? "";
    if (updatedA !== updatedB) return updatedB.localeCompare(updatedA);

    return compareText(a.title ?? "", b.title ?? "");
  });
  return copy;
}

/**
 * Build a compact, high-signal context payload for agents:
 * aggregate counts + a bounded focus list.
 */
export function buildTodoContextSnapshot(items: PmItem[], options: TodoContextBuildOptions): TodoContextSnapshot {
  const generatedAt = options.nowIso ?? new Date().toISOString();
  const today = generatedAt.slice(0, 10);
  const todayEpoch = Date.parse(`${today}T00:00:00.000Z`);
  const soonEpoch = todayEpoch + 7 * 24 * 60 * 60 * 1000;

  let highPriority = 0;
  let overdue = 0;
  let dueWithin7Days = 0;
  let withoutDeadline = 0;
  const byStatusMap = new Map<string, number>();
  const byTypeMap = new Map<string, number>();

  for (const item of items) {
    const status = (item.status ?? "").trim() || "(unknown)";
    const type = (item.type ?? "").trim() || "(none)";
    byStatusMap.set(status, (byStatusMap.get(status) ?? 0) + 1);
    byTypeMap.set(type, (byTypeMap.get(type) ?? 0) + 1);

    if ((item.priority ?? Number.POSITIVE_INFINITY) <= 1) {
      highPriority++;
    }

    const due = normalizeDeadlineDate(item.deadline);
    if (!due) {
      withoutDeadline++;
      continue;
    }

    const dueEpoch = Date.parse(`${due}T00:00:00.000Z`);
    if (Number.isNaN(dueEpoch)) {
      withoutDeadline++;
      continue;
    }
    if (dueEpoch < todayEpoch) {
      overdue++;
    } else if (dueEpoch <= soonEpoch) {
      dueWithin7Days++;
    }
  }

  const ordered = options.sort ? sortItems(items, options.sort) : sortItemsForContext(items);
  const focus = ordered.slice(0, options.limit).map((item) => {
    const row: TodoContextFocusItem = {
      id: item.id,
      title: item.title,
      status: item.status,
      type: item.type,
      priority: item.priority,
      deadline: normalizeDeadlineDate(item.deadline),
      assignee: item.assignee,
      sprint: item.sprint,
    };
    if (options.includeTags && item.tags && item.tags.length > 0) {
      row.tags = [...item.tags];
    }
    return row;
  });

  return {
    generatedAt,
    filters: {
      status: options.statusFilter,
      type: options.typeFilter,
      sort: options.sort ?? "triage",
      limit: options.limit,
    },
    totalMatched: items.length,
    focusCount: focus.length,
    counts: {
      byStatus: toSortedCountRecord(
        byStatusMap,
        (a, b) => contextStatusRank(a) - contextStatusRank(b) || compareText(a, b),
      ),
      byType: toSortedCountRecord(byTypeMap),
      highPriority,
      overdue,
      dueWithin7Days,
      withoutDeadline,
    },
    focus,
  };
}

/**
 * Strip priority markers from a TODO's text and return the inferred priority.
 *
 * Recognised markers (case-insensitive), anywhere in the text:
 *   - `(p0)`..`(p4)`  → that numeric priority
 *   - trailing/leading `!`, `!!`, `!!!` → 0, 1, 2 (more bangs = higher)
 *
 * Returns the cleaned text plus the inferred priority (undefined if none).
 */
function extractPriority(text: string): { text: string; priority?: number } {
  let priority: number | undefined;
  let cleaned = text;

  const pMatch = /\(p([0-4])\)/i.exec(cleaned);
  if (pMatch) {
    priority = parseInt(pMatch[1], 10);
    cleaned = cleaned.replace(pMatch[0], "");
  }

  // Bang markers: only count a contiguous run of `!` that is its own token
  // (surrounded by start/space/end) so we don't strip "!" inside words.
  const bangMatch = /(^|\s)(!{1,3})(?=\s|$)/.exec(cleaned);
  if (bangMatch && priority === undefined) {
    priority = Math.max(0, 3 - bangMatch[2].length); // ! -> 2, !! -> 1, !!! -> 0
    cleaned = cleaned.replace(bangMatch[0], bangMatch[1]);
  }

  return { text: cleaned.replace(/\s+/g, " ").trim(), priority };
}

/**
 * Pull a `due:YYYY-MM-DD` marker out of a markdown TODO and strip it.
 *
 * Matches a `due:` date only when it is a whole token (bounded by whitespace
 * or the string edges), so a date embedded in a word is left alone. The marker
 * is removed from the returned `text` and surrounding whitespace collapsed, so
 * the line reads cleanly whether or not it carried a due date; the date itself
 * is returned in `deadline` only on a match.
 *
 * @param text - One markdown TODO line, possibly carrying a `due:` marker.
 * @returns The cleaned text and the captured deadline, or no deadline on miss.
 */
export function extractMarkdownDue(text: string): { text: string; deadline?: string } {
  const dueRe = /(^|\s)due:(\d{4}-\d{2}-\d{2})(?=\s|$)/;
  const match = dueRe.exec(text);
  if (!match) return { text };
  const before = text.slice(0, match.index) + match[1];
  const after = text.slice(match.index + match[0].length);
  return {
    text: `${before}${after}`.replace(/\s+/g, " ").trim(),
    deadline: match[2],
  };
}

// A trailing `<!-- pm-id -->` provenance comment, exactly as the exporter emits
// it (`- [ ] Title <!-- pm-abc123 -->`). The capture is constrained to pm-cli's
// item-id grammar — one or more alphanumeric segments joined by hyphens
// (`pm-uhkv`, `pm-todos-982k`, `bug-3f2a`): the configurable id prefix always
// contributes at least one hyphen. This deliberately does NOT match a free-form
// trailing comment such as `<!-- note -->` or `<!-- see figure 1 -->`, so a
// hand-written line is never mistaken for provenance — which would otherwise
// set a bogus `pmId` AND, via the type-tag gate below, strip a legitimate
// trailing `[WIP]` from the title.
// NOTE: no leading `\s*`. The provenance extractor runs this pattern before it trims
// anything - it trims the match's prefix afterwards - so the reason a leading
// `\s*` is unnecessary is that the caller passes text it has already trimmed.
// Adding one anyway causes polynomial backtracking, because the engine retries
// it at every position in a long whitespace run.
const PM_ID_COMMENT_RE = /<!--\s*([A-Za-z0-9]+(?:-[A-Za-z0-9]+)+)\s*-->\s*$/;

/**
 * Strip a trailing `<!-- pm-id -->` comment from a TODO's text and return the
 * cleaned text plus the captured id. When there is no provenance comment, `id`
 * is undefined and `text` is returned unchanged (a non-id trailing comment is
 * left in the title verbatim). Only the LAST trailing comment is consumed (the
 * exporter always emits exactly one, at end of line).
 */
export function extractPmIdComment(text: string): { text: string; id?: string } {
  const match = PM_ID_COMMENT_RE.exec(text);
  if (!match) return { text, id: undefined };
  return { text: text.slice(0, match.index).trim(), id: match[1] };
}

// pm's built-in item types, for callers without a project; the commands take the
// types of their project, which can have more. The exporter normalizes aliases
// before emitting (e.g. `bug` → `Issue`), and pm rejects unregistered types at
// create time, so a trailing tag is only a real type tag when it is EXACTLY one
// of these. Matching the closed set — rather than a generic Title-Case shape —
// means a title that naturally ends in another capitalized bracket
// (`Support [Safari]`, `Deploy to [Staging]`, `Fix [Firefox]`) is never
// mistaken for a type tag and corrupted.
const PM_ITEM_TYPES = [
  "Chore", "Decision", "Epic", "Event", "Feature", "Issue",
  "Meeting", "Milestone", "Plan", "Reminder", "Task",
] as const;

// The last bracket of a text. The exporter appends each open item's type as a trailing ` [Type]` annotation
// (see `renderDefaultMarkdown`: `- [ ] ${title} [${type}] <!-- ${id} -->`). Only
// the LAST such group is consumed, so an item titled `Deploy to [Staging]` keeps
// that bracket and sheds only the real type tag the exporter appended after it.
// No leading `\s*`: the caller trims before `extractTrailing` runs this pattern
// (`extractTrailing` itself trims only after the match), and a leading `\s*`
// causes polynomial backtracking on long whitespace runs.
const LAST_BRACKET_RE = /\s\[([^[\]]+)\]\s*$/;

/**
 * Strip the exporter's trailing ` [Type]` annotation from a TODO's text and
 * return the cleaned text plus the captured type. The tag must be EXACTLY one
 * of `types`, the built-in ones of pm by default; otherwise `type` is undefined
 * and `text` is returned unchanged.
 *
 * The caller only applies this to lines that carry a `<!-- pm-id -->` provenance
 * comment, so hand-written titles ending in `[foo]` are never disturbed — this
 * keeps the default (non-round-trip) parse path byte-stable. Matching the exact
 * type set means a title ending in a non-type bracket (`Support [Safari]`) is
 * left intact regardless of the item's open/closed checkbox state.
 */
export function extractTypeTag(text: string, types: readonly string[] = PM_ITEM_TYPES): { text: string; type?: string } {
  // The exporter writes a space before the bracket and none inside of it, so anything else belongs to the title.
  const match = LAST_BRACKET_RE.exec(text);
  return match && types.includes(match[1]!) ? { text: text.slice(0, match.index).trim(), type: match[1] } : { text, type: undefined };
}

/**
 * Decide the title and type to apply when upserting onto an EXISTING item.
 *
 * `parsedText`/`parsedType` come from the imported line (the type tag, if any,
 * already split off). The exporter omits the type tag on closed items, so a
 * closed item titled `Complete [Task]` parses to text `Complete` + type `Task`
 * — but its real title ends in `[Task]`. When re-attaching the parsed tag
 * reproduces the matched item's stored title, the bracket was title content,
 * not a round-trip type tag: restore the RAW stored title and drop the spurious
 * type. A genuine open-export-then-ticked line (`Implement login [Feature]`,
 * stored title `Implement login`) does not reproduce the stored title, so its
 * type tag is preserved.
 *
 * Whitespace is normalised for the comparison only (the parser collapses runs
 * of whitespace in `parsedText`), while the original `existingTitle` is restored
 * verbatim so its exact spacing survives.
 */
export function resolveUpsertTitleType(
  parsedText: string,
  parsedType: string | undefined,
  existingTitle: string | undefined,
): { title: string; type?: string } {
  if (
    parsedType &&
    existingTitle &&
    existingTitle.replace(/\s+/g, " ").trim() === `${parsedText} [${parsedType}]`
  ) {
    return { title: existingTitle, type: undefined };
  }
  return { title: parsedText, type: parsedType };
}

/**
 * Normalise a section heading into a tag-safe slug (lowercase, dashes).
 */
function sectionToTag(section: string): string {
  return section
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Parse a markdown string into TODO items.
 *
 * Supports:
 *  - `-`/`*`/`+` bullets with `[ ]` / `[x]` checkboxes
 *  - nested/indented sub-tasks (indentation captured on `.indent`)
 *  - section headers (`## Foo`) attached to every following item as `.section`
 *  - priority markers (`(p1)`, `!`/`!!`/`!!!`) parsed out of the text
 *
 * @param file  absolute source path recorded on each item (for provenance)
 * @param types the item types of the project, for the annotation of the exporter
 */
export function parseMarkdownTodos(md: string, file?: string, types?: readonly string[]): TodoItem[] {
  // Split on either line ending. Both HEADER_RE and TODO_RE end in `$` with
  // patterns built from `.`, and neither `.` nor `$` accepts the `\r` a CRLF
  // file leaves at the end of every line - so a CRLF document parsed as `\n`
  // matches nothing at all. Normalising here fixes headings and TODO lines
  // together, rather than teaching each pattern about `\r` separately and
  // leaving the next one to rediscover it.
  const lines = splitContentLines(md);
  const todos: TodoItem[] = [];
  let currentSection: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const header = HEADER_RE.exec(line);
    if (header) {
      // Strip ATX closing `#`s (e.g. `## Title ##`) and trim whitespace.
      // Scanned backwards rather than with `/#*$/`: an unanchored `#*` that the
      // engine retries at every start position is quadratic on a long run of
      // `#`, measured here at 5.4 seconds for 64000 of them. A backward scan is
      // linear and needs no backtracking.
      const heading = header[2];
      let end = heading.length;
      while (end > 0 && heading[end - 1] === "#") end -= 1;
      currentSection = heading.slice(0, end).trim();
      continue;
    }

    const match = TODO_RE.exec(line);
    if (match) {
      const raw = match[3].trim();
      const checked = match[2] !== " ";
      // Strip a trailing `<!-- pm-id -->` provenance comment first so it never
      // becomes part of the title or interferes with priority-marker parsing.
      const { text: withoutId, id: pmId } = extractPmIdComment(raw);
      // Then, on any line carrying provenance (a pm-id comment), strip the
      // exporter's trailing ` [Type]` annotation and capture it so a round-trip
      // restores the type instead of folding the tag into the title. We do NOT
      // gate on the checkbox: a user who exports open items and then ticks one
      // off (`- [ ] Task [Feature]` → `- [x] Task [Feature]`) before re-importing
      // must still have `[Feature]` recognised as the type tag, not folded into
      // the title. Recognition is by the exact type vocabulary of the project, so a title ending in a non-type bracket
      // (`Support [Safari]`) is never touched; hand-written lines (no pm-id)
      // keep any trailing `[bracket]` verbatim.
      const { text: withoutType, type: itemType } = pmId
        ? extractTypeTag(withoutId, types)
        : { text: withoutId, type: undefined };
      const { text, priority } = extractPriority(withoutType);
      const { text: withoutDue, deadline } = extractMarkdownDue(text);
      todos.push({
        indent: match[1].replace(/\t/g, "    ").length,
        checked,
        text: withoutDue,
        priority,
        deadline,
        section: currentSection,
        lineNumber: i + 1,
        file,
        pmId,
        itemType,
      });
    }
  }
  return todos;
}

function mapStatusToPm(checked: boolean, closedAs: string, openAs = "open"): string {
  return checked ? closedAs : openAs;
}

/** Core semantics for callers of the pure converters without workspace settings. */
const DEFAULT_STATUS_REGISTRY = resolveRuntimeStatusRegistry(SETTINGS_DEFAULTS.schema);

/** Map configured terminal roles to completed TODO output. */
function mapPmStatusToChecked(status: string, registry: RuntimeStatusRegistry = DEFAULT_STATUS_REGISTRY): boolean {
  return statusIsTerminal(status, registry);
}

/**
 * Whether a resolved pm status has a configured terminal role. pm refuses to
 * CREATE or UPDATE an item directly into a terminal status without a close
 * reason whenever `governance.require_close_reason` is enabled — and that
 * policy is a built-in default, so this is the out-of-the-box path. The import
 * create/update paths must therefore attach a close reason for every terminal
 * status they write, or the item is rejected and the line is lost.
 */
export function isTerminalStatus(status: string, registry: RuntimeStatusRegistry = DEFAULT_STATUS_REGISTRY): boolean {
  return statusIsTerminal(status, registry);
}

/**
 * Build the traceable close reason an imported completed/canceled line carries
 * into the pm store. The source file and line number are already known at the
 * call site, so the reason names them — making the immutable closure evidence
 * reconstructable from the originating TODO file rather than invented. Mirrors
 * the `Imported from <file> line <n>` provenance string already written to the
 * item description so the two records agree.
 */
export function buildImportCloseReason(status: string, file: string | undefined, lineNumber: number): string {
  return `Imported as ${status} from ${sourceName(file)} line ${lineNumber}`;
}

/**
 * Name a source file in an item. A tracker is shared and published, so it gets
 * the path below the current folder, and of any other file only the name.
 */
function sourceName(file: string | undefined): string {
  if (file === undefined || !isAbsolute(file)) return file ?? "stdin";
  const path = relative(process.cwd(), file);
  return path.startsWith("..") || isAbsolute(path) ? basename(file) : path.split(sep).join("/");
}

/**
 * A handler result carrying the partial-import report.
 *
 * `Omit` is deliberate rather than a plain intersection: a base result that
 * already declared `dropped` or `exit_code` would otherwise intersect into an
 * impossible type (`string & DroppedTodoLine[]`), which typed callers cannot
 * consume. Omitting first lets the report's own fields win, which matches what
 * the spread at runtime actually does.
 */
export type DroppedReportOf<T> = Omit<T, "dropped" | "exit_code"> & {
  /** Every source line that could not be imported, in file order. */
  dropped: DroppedTodoLine[];
  /** Non-zero exit code echoed into the result so structured consumers see it on the normal output path. */
  exit_code: number;
};

/**
 * Apply the partial-import contract to a handler result object. When no line
 * was dropped, the base result is returned unchanged and the process exit code
 * is left untouched (success). When one or more lines were dropped, the
 * per-line `dropped` report and a non-zero `exit_code` are attached to the
 * result so they reach the normal output path (stdout), and `process.exitCode`
 * is set directly so the command exits non-zero.
 *
 * Setting `process.exitCode` directly (rather than relying on the result-level
 * `exit_code` alone) is required because the pm runtime renders an extension
 * importer's RESULT to stdout but does not propagate a result-level `exit_code`
 * to the process exit on the importer dispatch path — the action wrapper
 * renders and returns without reading `exitCode`. A thrown error would exit
 * non-zero but moves the report to stderr, contradicting the "normal output
 * path" requirement. Setting the process exit code directly is the only way to
 * satisfy both: the structured `dropped` report on stdout AND a non-zero exit.
 */
export function withDroppedReport<T extends object>(
  base: T,
  droppedLines: DroppedTodoLine[],
): T | DroppedReportOf<T> {
  if (droppedLines.length === 0) return base;
  process.exitCode = EXIT_CODE.GENERIC_FAILURE;
  return { ...base, dropped: droppedLines, exit_code: EXIT_CODE.GENERIC_FAILURE };
}

// ---------------------------------------------------------------------------
// todo.txt format (https://github.com/todotxt/todo.txt)
// ---------------------------------------------------------------------------

/**
 * A parsed todo.txt line. `raw` is the original line; the structured fields are
 * the de-facto todo.txt grammar:
 *   - leading `x ` marks completion
 *   - `(A)`..`(Z)` is a priority letter
 *   - `+project` and `@context` are tags (collected into `projects`/`contexts`)
 *   - `key:value` pairs (notably `due:YYYY-MM-DD`) are extra metadata
 *   - everything else is the description text
 */
interface TodoTxtItem {
  /** Original line, with whitespace normalized on fidelity export. */
  raw: string;
  /** Ordered description tokens before projects/contexts/metadata are removed. */
  bodyTokens: string[];
  done: boolean;
  /** Priority letter A..Z (uppercase) or undefined. */
  priorityLetter?: string;
  /** Free-text description with projects/contexts/key:value tokens removed. */
  text: string;
  projects: string[];
  contexts: string[];
  /** `due:` value if present (raw, un-validated date string). */
  due?: string;
  /** All other `key:value` pairs preserved verbatim. */
  kv: Record<string, string>;
  /** Completion date (`x 2026-01-02 …`), preserved if present. */
  completionDate?: string;
  /** Creation date, preserved if present. */
  creationDate?: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Render a TODO's pm metadata as a trailing markdown suffix.
 *
 * Emits a priority token and a `due:` date, space-joined and led by a single
 * space, ready to append to a checkbox line. The priority is clamped to the
 * `0`–`4` band pm uses (truncated, never rounded) and rendered through the
 * chosen scheme — `(p0)`…`(p4)` for `number`, `(A)`…`(E)` for `letter` — and is
 * omitted entirely when the item has no priority. The deadline is taken from
 * the first ten characters and only emitted when they satisfy `DATE_RE`, so a
 * malformed deadline never produces a broken `due:` token. Returns an empty
 * string when neither field contributes.
 *
 * @param item - The pm item whose metadata to render.
 * @param priorityMap - How to spell a priority; defaults to the `number` scheme.
 * @returns A leading-space-prefixed suffix, or "" when there is nothing to add.
 */
function markdownMetadataSuffix(item: PmItem, priorityMap: PriorityMapScheme = "number"): string {
  const parts: string[] = [];
  if (item.priority !== undefined && item.priority !== null) {
    const n = Math.max(0, Math.min(4, Math.trunc(item.priority)));
    if (priorityMap === "letter") {
      parts.push(`(${String.fromCharCode(65 + n)})`);
    } else {
      parts.push(`(p${n})`);
    }
  }
  if (item.deadline) {
    const date = item.deadline.slice(0, 10);
    if (DATE_RE.test(date)) parts.push(`due:${date}`);
  }
  return parts.length > 0 ? ` ${parts.join(" ")}` : "";
}

/**
 * True when `s` is a real ISO calendar date `YYYY-MM-DD` (right shape AND a
 * valid month/day, e.g. rejects `2026-13-99`). Used by validation; the looser
 * `DATE_RE` is fine for serialization where pm already produced the date.
 */
function isValidIsoDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const [y, m, d] = s.split("-").map((n) => parseInt(n, 10));
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * Map a todo.txt priority letter to a pm numeric priority.
 * todo.txt: `(A)` is highest. pm: `0` is highest.
 * `(A)`→0, `(B)`→1, … `(E)`→4. Letters beyond E (F..Z) clamp to 4 (lowest).
 * Returns undefined for an absent/invalid letter.
 */
export function priorityLetterToPm(letter: string | undefined): number | undefined {
  if (!letter) return undefined;
  const code = letter.toUpperCase().charCodeAt(0);
  if (code < 65 || code > 90) return undefined; // not A..Z
  return Math.min(4, code - 65);
}

/**
 * Map a pm numeric priority to a todo.txt priority letter.
 * `0`→`A`, `1`→`B`, … `4`→`E`. Out-of-range values clamp into A..E.
 * Returns undefined when priority is undefined.
 */
export function pmPriorityToLetter(priority: number | undefined): string | undefined {
  if (priority === undefined || priority === null || Number.isNaN(priority)) return undefined;
  const clamped = Math.max(0, Math.min(4, Math.trunc(priority)));
  return String.fromCharCode(65 + clamped);
}

/**
 * Parse a single todo.txt line into a structured item. Returns null for blank
 * lines (which carry no task).
 */
export function parseTodoTxtLine(line: string): TodoTxtItem | null {
  let rest = line.trim();
  if (rest === "") return null;

  let done = false;
  let completionDate: string | undefined;
  // Disjoint whitespace and body starts prevent retries over long space runs.
  // Completed task: leading `x ` then an optional completion date.
  const doneMatch = /^x\s+(\S.*)$/.exec(rest);
  if (doneMatch) {
    done = true;
    rest = doneMatch[1].trim();
    const dateMatch = /^(\d{4}-\d{2}-\d{2})\s+(\S.*)$/.exec(rest);
    if (dateMatch) {
      completionDate = dateMatch[1];
      rest = dateMatch[2].trim();
    }
  }

  let priorityLetter: string | undefined;
  const prioMatch = /^\(([A-Z])\)\s+(\S.*)$/.exec(rest);
  if (prioMatch) {
    priorityLetter = prioMatch[1];
    rest = prioMatch[2].trim();
  }

  // Optional creation date (a leading bare date after the priority).
  let creationDate: string | undefined;
  const createMatch = /^(\d{4}-\d{2}-\d{2})\s+(\S.*)$/.exec(rest);
  if (createMatch) {
    creationDate = createMatch[1];
    rest = createMatch[2].trim();
  }

  const projects: string[] = [];
  const contexts: string[] = [];
  const kv: Record<string, string> = {};
  let due: string | undefined;

  const words = rest.split(/\s+/);
  const textWords: string[] = [];
  for (const w of words) {
    if (w.length > 1 && w[0] === "+") {
      projects.push(w.slice(1));
    } else if (w.length > 1 && w[0] === "@") {
      contexts.push(w.slice(1));
    } else if (/^[^\s:]+:[^\s:]+$/.test(w)) {
      const idx = w.indexOf(":");
      const key = w.slice(0, idx);
      const val = w.slice(idx + 1);
      if (key === "due") due = val;
      else kv[key] = val;
    } else {
      textWords.push(w);
    }
  }

  return {
    raw: line.trim(),
    bodyTokens: words,
    done,
    priorityLetter,
    text: textWords.join(" ").trim(),
    projects,
    contexts,
    due,
    kv,
    completionDate,
    creationDate,
  };
}

/**
 * Split document text into lines, accepting either line ending.
 *
 * Shared deliberately. Every pattern this file matches lines against ends in
 * `$` and is built from `.`, and neither accepts the carriage return a CRLF
 * document leaves on each line - so a splitter that only knows `\n` hands those
 * patterns text they cannot match. When the parser learned about CRLF and the
 * validator did not, a malformed record parsed cleanly on import while the
 * validator failed to see the line at all, so it evaded the preflight it exists
 * to pass through. One splitter is what stops the two drifting apart again.
 *
 * @param content - The document text.
 * @returns The lines, without their terminators.
 */
export function splitContentLines(content: string): string[] {
  return content.split(/\r?\n/u);
}

/**
 * Parse a whole todo.txt document into structured items (blank lines skipped).
 */
export function parseTodoTxt(content: string): TodoTxtItem[] {
  const out: TodoTxtItem[] = [];
  for (const line of splitContentLines(content)) {
    const item = parseTodoTxtLine(line);
    if (item) out.push(item);
  }
  return out;
}

/**
 * Serialize a PM item using legacy tags by default. Fidelity mode retains
 * source token order and spelling while reflecting current PM edits. New tags
 * append as projects; a changed title moves ahead of the retained metadata.
 */
export function serializeTodoTxtLine(item: PmItem, mapping: TodoTxtMapping = "tags", registry: RuntimeStatusRegistry = DEFAULT_STATUS_REGISTRY): string {
  const source = mapping === "fidelity" && item.todos_todotxt
    ? parseTodoTxtLine(item.todos_todotxt) : null;
  const parts: string[] = [];
  const done = mapPmStatusToChecked(item.status, registry);
  const completionDate = item.todos_completion_date ?? item.completionDate;
  const creationDate = item.todos_creation_date ?? item.creationDate;
  const kv = item.todos_kv ?? item.kv;
  if (done) parts.push("x");
  if (done && completionDate && DATE_RE.test(completionDate)) parts.push(completionDate);

  const letter = source && (priorityLetterToPm(source.priorityLetter) ?? 2) === item.priority
    ? source.priorityLetter : pmPriorityToLetter(item.priority);
  if (letter && (!done || source)) parts.push(`(${letter})`);
  if (creationDate && DATE_RE.test(creationDate)) parts.push(creationDate);

  const tags = item.tags ?? [];
  const due = item.deadline && DATE_RE.test(item.deadline.slice(0, 10)) ? item.deadline.slice(0, 10) : undefined;
  const seenTags = new Set<string>();
  const seenKeys = new Set<string>();
  if (source) {
    if (item.title !== source.text) parts.push(item.title);
    for (const token of source.bodyTokens) {
      if (token.length > 1 && (token[0] === "+" || token[0] === "@")) {
        const tag = token.slice(1).toLowerCase();
        if (tags.some((current) => current.toLowerCase() === tag)) parts.push(token);
        seenTags.add(tag);
      } else if (/^[^\s:]+:[^\s:]+$/.test(token)) {
        const [key, value] = token.split(":");
        const current = key === "due" ? due : kv && Object.hasOwn(kv, key) ? kv[key] : undefined;
        const original = key === "due" ? source.due : Object.hasOwn(source.kv, key) ? source.kv[key] : undefined;
        if (current) parts.push(`${key}:${current === original ? value : current}`);
        seenKeys.add(key);
      } else if (item.title === source.text) {
        parts.push(token);
      }
    }
  } else {
    parts.push(item.title);
  }
  for (const tag of tags) {
    if (!seenTags.has(tag.toLowerCase())) parts.push(`+${tag}`);
  }
  if (due && !seenKeys.has("due")) parts.push(`due:${due}`);
  if (kv) {
    for (const key of Object.keys(kv).sort()) {
      const value = kv[key];
      if (!seenKeys.has(key) && value !== undefined && value !== "") parts.push(`${key}:${value}`);
    }
  }
  return parts.join(" ");
}

/**
 * Convert a parsed todo.txt item under the same policy as persisted imports.
 * Tags mode folds projects/contexts together and clamps priorities to A..E.
 * Fidelity mode also carries ordered source provenance, including duplicates
 * and priorities A..Z. Serialization requires the same explicit mapping.
 */
export function todoTxtItemToPm(item: TodoTxtItem, id = "", mapping: TodoTxtMapping = "tags"): PmItem {
  return {
    id,
    title: item.text,
    status: item.done ? "closed" : "open",
    priority: priorityLetterToPm(item.priorityLetter) ?? (mapping === "fidelity" ? 2 : undefined),
    tags: [...item.projects, ...item.contexts],
    deadline: item.due,
    creationDate: item.creationDate,
    completionDate: item.completionDate,
    kv: Object.keys(item.kv).length > 0 ? { ...item.kv } : undefined,
    ...(mapping === "fidelity" ? { todos_todotxt: item.raw } : {}),
  };
}

/**
 * Serialize pm items to a todo.txt document (one line per item, trailing NL).
 */
export function serializeTodoTxt(items: PmItem[], mapping: TodoTxtMapping = "tags", registry: RuntimeStatusRegistry = DEFAULT_STATUS_REGISTRY): string {
  if (items.length === 0) return "";
  return items.map((item) => serializeTodoTxtLine(item, mapping, registry)).join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// pi coding-agent todo extension JSON state
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate one element of a todojson `todos` array as a {@link PiTodo}.
 *
 * Each field is checked against the shape the pi todo extension emits: `id` is
 * an integer, `text` a string whose trimmed form is non-empty, `done` a
 * boolean. Nothing is coerced or normalised - `text` is returned exactly as it
 * arrived, so surrounding whitespace survives; trimming is used only to reject
 * a value that is entirely blank. Any failure
 * throws a usage {@link CommandError} that names the offending index, so the
 * caller's aggregate error pinpoints the bad entry rather than aborting on a
 * generic "invalid JSON".
 *
 * @param value - One raw element from the parsed todos array.
 * @param index - Position in the array, used in the thrown message.
 * @returns The validated `{ id, text, done }` triple.
 * @throws {CommandError} When `value` is not an object or a field is malformed.
 */
function parsePiTodo(value: unknown, index: number): PiTodo {
  if (!isRecord(value)) {
    throw new CommandError(`todojson item at index ${index} is not an object`, EXIT_CODE.USAGE);
  }
  const { id, text, done } = value;
  if (typeof id !== "number" || !Number.isInteger(id)) {
    throw new CommandError(`todojson item at index ${index} has invalid id (expected integer)`, EXIT_CODE.USAGE);
  }
  if (typeof text !== "string" || text.trim() === "") {
    throw new CommandError(`todojson item at index ${index} has invalid text (expected non-empty string)`, EXIT_CODE.USAGE);
  }
  if (typeof done !== "boolean") {
    throw new CommandError(`todojson item at index ${index} has invalid done (expected boolean)`, EXIT_CODE.USAGE);
  }
  return { id, text, done };
}

/** Preserve the original failure reason, including values thrown outside Error. */
function thrownMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Parse the todo extension's tool-result details payload. The canonical shape
 * mirrors upstream `todo.ts`: `{ action, todos, nextId }`. For convenience, a
 * raw `Todo[]` array is also accepted.
 */
export function parsePiTodoDetails(content: string): PiTodoDetails {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (err: unknown) {
    const msg = thrownMessage(err);
    throw new CommandError(`Invalid todojson: ${msg}`, EXIT_CODE.USAGE);
  }

  const todosRaw = Array.isArray(parsed) ? parsed : isRecord(parsed) ? parsed.todos : undefined;
  if (!Array.isArray(todosRaw)) {
    throw new CommandError("Invalid todojson: expected a TodoDetails object with a todos array", EXIT_CODE.USAGE);
  }

  const todos = todosRaw.map(parsePiTodo);
  const maxId = todos.reduce((max, todo) => Math.max(max, todo.id), 0);
  const nextIdRaw = isRecord(parsed) ? parsed.nextId : undefined;
  const nextId = typeof nextIdRaw === "number" && Number.isInteger(nextIdRaw) && nextIdRaw > maxId
    ? nextIdRaw
    : maxId + 1;
  const actionRaw = isRecord(parsed) ? parsed.action : undefined;
  const action =
    actionRaw === "list" || actionRaw === "add" || actionRaw === "toggle" || actionRaw === "clear"
      ? actionRaw
      : "list";

  return { action, todos, nextId };
}

const TODOJSON_ID_MARKER_RE = /\btodo-id:(\d+)\b/;
const TODOJSON_IMPORTED_DESCRIPTION_RE = /^Imported from .+ line \d+(?: \(todo-id:\d+\))?$/;

/**
 * Extract a persisted todojson source id (`todo-id:<n>`) from an item's
 * description, if present.
 */
export function extractTodojsonSourceId(description: string | undefined): number | undefined {
  if (!description) return undefined;
  const match = TODOJSON_ID_MARKER_RE.exec(description);
  if (!match) return undefined;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Build the import provenance description used by todojson imports. Includes a
 * persisted `todo-id:<n>` marker so later exports can keep todo ids stable.
 */
export function buildTodojsonImportDescription(file: string | undefined, lineNumber: number, todoId?: number): string {
  const base = `Imported from ${sourceName(file)} line ${lineNumber}`;
  return todoId !== undefined ? `${base} (todo-id:${todoId})` : base;
}

/**
 * Decide whether an upserted todojson line should refresh an existing item's
 * description with the canonical import-provenance marker.
 */
function shouldRefreshTodojsonDescription(existingDescription: string | undefined, todoId: number): boolean {
  if (!existingDescription) return true;
  const existingId = extractTodojsonSourceId(existingDescription);
  if (existingId !== undefined) return existingId !== todoId;
  return TODOJSON_IMPORTED_DESCRIPTION_RE.test(existingDescription);
}

function parseTimestamp(value: string | undefined): number {
  if (!value) return Number.POSITIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

/**
 * Serialize pm items back into the pi todojson details JSON.
 *
 * Assigns stable todo ids in two passes: first reuse the `todo-id:<n>` marker
 * persisted in each item's description, skipping any id already taken so a
 * duplicate marker cannot collide; then hand out fresh ids to the rest in a
 * deterministic order (created_at, then updated_at, then id, then title),
 * starting one above the highest preserved id. `nextId` is left one past the
 * last assigned id so a subsequent `add` does not reuse one. The emitted todos
 * are ordered by id and mapped to `{ id, text, done }` with `done` derived from
 * the pm status, and the whole payload is pretty-printed with a trailing
 * newline so it round-trips through a text file cleanly.
 *
 * @param items - pm items to export, in any order.
 * @returns A newline-terminated JSON string in the todojson details shape.
 */
export function serializePiTodoDetails(items: PmItem[], registry: RuntimeStatusRegistry = DEFAULT_STATUS_REGISTRY): string {
  type Row = { item: PmItem; todoId?: number };
  const rows: Row[] = items.map((item) => ({ item }));
  const usedIds = new Set<number>();

  // First pass: preserve persisted todo ids when present and non-conflicting.
  for (const row of rows) {
    const persisted = extractTodojsonSourceId(row.item.description);
    if (persisted !== undefined && !usedIds.has(persisted)) {
      row.todoId = persisted;
      usedIds.add(persisted);
    }
  }

  // Second pass: assign deterministic new ids to items lacking persisted ids.
  const unassigned = rows
    .filter((row) => row.todoId === undefined)
    .sort((a, b) =>
      parseTimestamp(a.item.created_at) - parseTimestamp(b.item.created_at)
        || parseTimestamp(a.item.updated_at) - parseTimestamp(b.item.updated_at)
        || (a.item.id ?? "").localeCompare(b.item.id ?? "")
        || (a.item.title ?? "").localeCompare(b.item.title ?? ""),
    );

  let nextId = usedIds.size > 0 ? Math.max(...usedIds) + 1 : 1;
  for (const row of unassigned) {
    row.todoId = nextId;
    usedIds.add(nextId);
    nextId += 1;
  }

  // Each row has a preserved id or received its new id in the loop above.
  const todos = rows
    .sort((a, b) => a.todoId! - b.todoId!)
    .map((row) => ({
      id: row.todoId!,
      text: row.item.title,
      done: mapPmStatusToChecked(row.item.status, registry),
    }));

  const details: PiTodoDetails = {
    action: "list",
    todos,
    nextId,
  };
  return JSON.stringify(details, null, 2) + "\n";
}

// ---------------------------------------------------------------------------
// JSON Lines format (one PmItem-shaped JSON object per line)
// ---------------------------------------------------------------------------

/** Keys serialized on each jsonl row (a stable, alphabetical order). */
const JSONL_KEYS = [
  "id", "title", "description", "status", "type", "priority",
  "tags", "deadline", "assignee", "sprint", "created_at", "updated_at",
  "creationDate", "completionDate", "kv", "todos_todotxt",
] as const;

/**
 * Serialize pm items to JSON Lines (one compact JSON object per item, trailing NL).
 * Each row carries the item with its texts, plans, evidence, relations, logs and
 * further fields (unlike markdown, which encodes only a subset). Linked files,
 * tests and documents belong to the repository of the tracker and stay there.
 * Empty input returns the empty string (no rows, no trailing newline).
 */
export function serializeJsonl(items: PmItem[]): string {
  if (items.length === 0) return "";
  return (
    items
      .map((item) => {
        const row: Record<string, unknown> = {};
        const sourceFields: Partial<Record<(typeof JSONL_KEYS)[number], unknown>> = {
          created_at: item.todos_source_created_at,
          updated_at: item.todos_source_updated_at,
          creationDate: item.todos_creation_date,
          completionDate: item.todos_completion_date,
          kv: item.todos_kv,
        };
        for (const key of JSONL_KEYS) {
          const v = sourceFields[key] ?? (item as unknown as Record<string, unknown>)[key];
          if (v === undefined || v === null) continue;
          if (Array.isArray(v) && v.length === 0) continue;
          if (typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0) continue;
          row[key] = v;
        }
        return JSON.stringify({ ...row, ...item.details });
      })
      .join("\n") + "\n"
  );
}

/**
 * Parse a JSON Lines document into pm items. Blank lines are skipped. Each
 * non-blank line MUST be a JSON object with at least a `title` string; `status`
 * defaults to "open" when absent. Other pm fields are passed through when
 * present, so a `serializeJsonl → parseJsonl` cycle is lossless. Throws a USAGE
 * CommandError on malformed JSON or a missing/empty title.
 */
export function parseJsonl(content: string): PmItem[] {
  const out: PmItem[] = [];
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (err: unknown) {
      const msg = thrownMessage(err);
      throw new CommandError(`Invalid jsonl on line ${i + 1}: ${msg}`, EXIT_CODE.USAGE);
    }
    if (!isRecord(parsed)) {
      throw new CommandError(`Invalid jsonl on line ${i + 1} (expected a JSON object)`, EXIT_CODE.USAGE);
    }
    const title = typeof parsed.title === "string" ? parsed.title.trim() : "";
    if (title === "") {
      throw new CommandError(`Invalid jsonl on line ${i + 1}: Missing or empty 'title'`, EXIT_CODE.USAGE);
    }
    const status = typeof parsed.status === "string" && parsed.status !== "" ? parsed.status : "open";
    const item: PmItem = {
      id: typeof parsed.id === "string" ? parsed.id : "",
      title,
      status,
    };
    // Pass through optional fields only when present and well-typed.
    if (typeof parsed.description === "string") item.description = parsed.description;
    if (typeof parsed.type === "string") item.type = parsed.type;
    if (typeof parsed.priority === "number") item.priority = parsed.priority;
    if (Array.isArray(parsed.tags)) item.tags = (parsed.tags as unknown[]).filter((t) => typeof t === "string") as string[];
    if (typeof parsed.deadline === "string") item.deadline = parsed.deadline;
    if (typeof parsed.assignee === "string") item.assignee = parsed.assignee;
    if (typeof parsed.sprint === "string") item.sprint = parsed.sprint;
    if (typeof parsed.created_at === "string") item.created_at = parsed.created_at;
    if (typeof parsed.updated_at === "string") item.updated_at = parsed.updated_at;
    if (typeof parsed.todos_todotxt === "string") item.todos_todotxt = parsed.todos_todotxt;
    if (typeof parsed.creationDate === "string") item.creationDate = parsed.creationDate;
    if (typeof parsed.completionDate === "string") item.completionDate = parsed.completionDate;
    if (isRecord(parsed.kv)) {
      const kv: Record<string, string> = {};
      for (const [key, value] of Object.entries(parsed.kv)) {
        if (value === null || value === undefined) continue;
        kv[key] = typeof value === "string"
          ? value
          : typeof value === "object"
            ? JSON.stringify(value)
            : String(value);
      }
      if (Object.keys(kv).length > 0) item.kv = kv;
    }
    const details = readRowDetails(parsed);
    if (details) item.details = details;
    out.push(item);
  }
  return out;
}

// ---------------------------------------------------------------------------
// GitHub-flavored task list rendering + grouping
// ---------------------------------------------------------------------------

/** A markdown group: a heading and the items beneath it. */
interface ItemGroup {
  heading: string;
  items: PmItem[];
}

/**
 * Group pm items for sectioned export. `status` (default) splits into Open
 * and Done using workspace terminal roles, retaining the historical layout. `sprint`/`type` group by that field value
 * (items missing the field land in an "(unassigned)" group, sorted last).
 */
export function groupItems(items: PmItem[], groupBy: string, registry: RuntimeStatusRegistry = DEFAULT_STATUS_REGISTRY): ItemGroup[] {
  if (groupBy === "status") {
    const open = items.filter(
      (i) => !isTerminalStatus(i.status, registry),
    );
    const done = items.filter((i) => isTerminalStatus(i.status, registry));
    const groups: ItemGroup[] = [];
    if (open.length) groups.push({ heading: "Open", items: open });
    if (done.length) groups.push({ heading: "Done", items: done });
    return groups;
  }

  const key = (i: PmItem): string => {
    const v = (i as unknown as Record<string, unknown>)[groupBy];
    return v === undefined || v === null || v === "" ? "(unassigned)" : String(v);
  };
  const buckets = new Map<string, PmItem[]>();
  for (const item of items) {
    const k = key(item);
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k)!.push(item);
  }
  const headings = [...buckets.keys()].sort((a, b) => {
    if (a === "(unassigned)") return 1;
    if (b === "(unassigned)") return -1;
    return a.localeCompare(b);
  });
  return headings.map((h) => ({ heading: h, items: buckets.get(h)! }));
}

/** Format one checkbox row, retaining its provenance comment and optional metadata. */
function renderCheckboxRow(item: PmItem, metadata: boolean, priorityMap: PriorityMapScheme, registry: RuntimeStatusRegistry): string {
  const check = mapPmStatusToChecked(item.status, registry) ? "x" : " ";
  return `- [${check}] ${item.title}${metadata ? markdownMetadataSuffix(item, priorityMap) : ""} <!-- ${item.id} -->`;
}

/** Append the same heading and checkbox layout to both sectioned exports. */
function appendCheckboxGroups(lines: string[], groups: ItemGroup[], metadata: boolean, priorityMap: PriorityMapScheme, registry: RuntimeStatusRegistry): void {
  for (const group of groups) {
    lines.push(`## ${group.heading}`, "");
    for (const item of group.items) lines.push(renderCheckboxRow(item, metadata, priorityMap, registry));
    lines.push("");
  }
}

/**
 * Render pm items as a GitHub-flavored task list grouped into `## <heading>`
 * sections. Configured terminal items become `- [x]`, everything else `- [ ]`.
 * A trailing `<!-- id -->` comment preserves the pm id for round-trips.
 */
export function renderTaskList(items: PmItem[], groupBy: string, metadata = false, priorityMap: PriorityMapScheme = "number", registry: RuntimeStatusRegistry = DEFAULT_STATUS_REGISTRY): string {
  const lines: string[] = [];
  appendCheckboxGroups(lines, groupItems(items, groupBy, registry), metadata, priorityMap, registry);
  return lines.join("\n").trimEnd() + "\n";
}

/**
 * Render pm items as a flat checkbox markdown list: one `- [ ]`/`- [x]` line
 * per item, each carrying a `<!-- id -->` provenance comment for round-trips.
 * Unlike the default markdown export, there is no `# TODO` header and no
 * `## Open`/`## Done` (or `--group-by`) sectioning — just the checkboxes. The
 * import grammar is identical to the default `markdown` parser, so a
 * `renderCheckboxMarkdown → parseMarkdownTodos` cycle is a clean round-trip.
 */
export function renderCheckboxMarkdown(items: PmItem[], metadata = false, priorityMap: PriorityMapScheme = "number", registry: RuntimeStatusRegistry = DEFAULT_STATUS_REGISTRY): string {
  const lines: string[] = [];
  for (const item of items) lines.push(renderCheckboxRow(item, metadata, priorityMap, registry));
  return lines.length === 0 ? "" : lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

interface ValidationIssue {
  line: number;
  severity: "error" | "warning";
  message: string;
  text: string;
}

/**
 * Validate a todo file (markdown or todo.txt) and return structured issues.
 *   - errors (structural): bad date in `due:`, priority letter out of A..Z
 *   - warnings: lines that look like tasks but don't parse, empty titles
 * `format` selects the grammar; `markdown` validates checkbox lines, `todotxt`
 * validates todo.txt lines.
 */
export function validateTodoFile(
  content: string,
  format: TodoImportFormat,
): { issues: ValidationIssue[]; taskCount: number } {
  const issues: ValidationIssue[] = [];
  let taskCount = 0;
  const lines = splitContentLines(content);

  if (format === "todojson") {
    try {
      const details = parsePiTodoDetails(content);
      const seen = new Set<number>();
      for (const todo of details.todos) {
        taskCount++;
        if (seen.has(todo.id)) {
          issues.push({ line: 0, severity: "error", message: `Duplicate todo id '${todo.id}'`, text: String(todo.id) });
        }
        seen.add(todo.id);
      }
    } catch (err: unknown) {
      const msg = thrownMessage(err);
      issues.push({ line: 0, severity: "error", message: msg, text: "" });
    }
    return { issues, taskCount };
  }

  if (format === "jsonl") {
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      if (raw.trim() === "") continue;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!isRecord(parsed)) {
          issues.push({ line: i + 1, severity: "error", message: "Line is not a JSON object", text: raw.trim() });
          continue;
        }
        const title = typeof parsed.title === "string" ? parsed.title.trim() : "";
        if (title === "") {
          issues.push({ line: i + 1, severity: "error", message: "Missing or empty 'title'", text: raw.trim() });
          continue;
        }
        taskCount++;
        if (parsed.deadline !== undefined && typeof parsed.deadline === "string" && parsed.deadline !== "" && !isValidIsoDate(parsed.deadline.slice(0, 10))) {
          issues.push({ line: i + 1, severity: "error", message: `Invalid deadline '${parsed.deadline}' (expected YYYY-MM-DD)`, text: raw.trim() });
        }
        if (parsed.priority !== undefined && typeof parsed.priority === "number" && (parsed.priority < 0 || parsed.priority > 4 || !Number.isInteger(parsed.priority))) {
          issues.push({ line: i + 1, severity: "error", message: `Invalid priority '${parsed.priority}' (expected integer 0-4)`, text: raw.trim() });
        }
      } catch (err: unknown) {
        const msg = thrownMessage(err);
        issues.push({ line: i + 1, severity: "error", message: `Invalid JSON: ${msg}`, text: raw.trim() });
      }
    }
    return { issues, taskCount };
  }

  if (format === "todotxt") {
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const item = parseTodoTxtLine(raw);
      if (!item) continue;
      taskCount++;
      if (item.due !== undefined && !isValidIsoDate(item.due)) {
        issues.push({ line: i + 1, severity: "error", message: `Invalid due date '${item.due}' (expected YYYY-MM-DD)`, text: raw.trim() });
      }
      if (item.text === "") {
        issues.push({ line: i + 1, severity: "warning", message: "Task has no description text", text: raw.trim() });
      }
    }
    return { issues, taskCount };
  }

  // markdown
  let sawAnyTask = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const match = TODO_RE.exec(raw);
    if (match) {
      sawAnyTask = true;
      taskCount++;
      const { text } = extractPriority(match[3].trim());
      const { text: cleanedText } = extractMarkdownDue(text);
      if (cleanedText === "") {
        issues.push({ line: i + 1, severity: "warning", message: "Checkbox has no text", text: raw.trim() });
      }
      const badDue = /(^|\s)due:(\S+)/.exec(match[3]);
      if (badDue && !isValidIsoDate(badDue[2])) {
        issues.push({ line: i + 1, severity: "error", message: `Invalid due date '${badDue[2]}' (expected YYYY-MM-DD)`, text: raw.trim() });
      }
      // The parser only honours `(p0)`..`(p4)`; a `(pN)` with N>4 is therefore
      // silently treated as literal text. Surface it as an error so the typo
      // isn't lost on import.
      const badP = /\(p(\d+)\)/i.exec(match[3]);
      if (badP && parseInt(badP[1], 10) > 4) {
        issues.push({ line: i + 1, severity: "error", message: `Priority marker (p${badP[1]}) out of range (0-4)`, text: raw.trim() });
      }
      continue;
    }
    // A line that looks like a checkbox but has a malformed marker, e.g. `- [y]`
    // or `- []`, is flagged so typos surface before import.
    if (/^\s*[-*+]\s*\[[^ xX]?\]?/.test(raw) && !match) {
      issues.push({ line: i + 1, severity: "warning", message: "Line resembles a checkbox but did not parse (check the `[ ]`/`[x]` marker)", text: raw.trim() });
    }
  }
  if (!sawAnyTask && issues.length === 0) {
    issues.push({ line: 0, severity: "warning", message: "No checkbox tasks found in file", text: "" });
  }
  return { issues, taskCount };
}

// ---------------------------------------------------------------------------
// Import preflight (fail-fast syntax gate)
//
// `pm todos import` previously read and wrote each file in turn, so a malformed
// line in (say) the second file would surface only AFTER the first file's items
// were already written to the pm store — leaving a partial import behind. To
// fail fast, every input file is validated UP FRONT, before any pm-store write,
// reusing the same `validateTodoFile` grammar the `todos validate` command uses.
//
// On any structural error in any file this throws a CommandError naming the
// problem (file + line + reason). On clean input it returns silently and the
// import proceeds. Warnings (e.g. lines that resemble checkboxes but don't
// parse) are NOT fatal — they keep the existing lenient import behaviour and are
// echoed to stderr so they remain visible.
// ---------------------------------------------------------------------------

/** Read a TODO file and translate I/O errors into the command's existing exit codes. */
function readTodoFile(path: string, failure: string, resolvePath = false): string {
  try {
    return readUtf8(resolvePath ? resolve(path) : path);
  } catch (err: unknown) {
    const msg = thrownMessage(err);
    const exitCode = /ENOENT|no such file/i.test(msg) ? EXIT_CODE.NOT_FOUND : EXIT_CODE.GENERIC_FAILURE;
    throw new CommandError(`${failure} ${path}: ${msg}`, exitCode);
  }
}

/**
 * Validate the syntax of every file about to be imported, BEFORE touching the
 * pm store. Throws a CommandError on the first file containing structural
 * errors (or an unreadable file). Returns silently when all files are clean.
 */
export function preflightValidateImportFiles(
  files: string[],
  format: TodoImportFormat,
): void {
  for (const file of files) {
    const content = readTodoFile(file, "Preflight: cannot read");

    const { issues } = validateTodoFile(content, format);
    const errors = issues.filter((i) => i.severity === "error");
    const warnings = issues.filter((i) => i.severity === "warning");

    // Surface warnings (non-fatal) so they stay visible even though we don't
    // abort on them — matches the lenient pre-existing import behaviour.
    for (const w of warnings) {
      const where = w.line > 0 ? `line ${w.line}` : "file";
      console.error(`  [warning] ${file}:${where}: ${w.message}` + (w.text ? `  >> ${w.text}` : ""));
    }

    if (errors.length > 0) {
      const detail = errors
        .map((e) => `  ${file}:${e.line > 0 ? `line ${e.line}` : "file"}: ${e.message}` + (e.text ? `  >> ${e.text}` : ""))
        .join("\n");
      throw new CommandError(
        `Preflight: ${errors.length} structural error(s) in ${file} — import aborted before any items were created.\n` +
          `${detail}\n` +
          `Fix the file (or run \`pm todos validate ${file}\`) and re-import.`,
        EXIT_CODE.GENERIC_FAILURE,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// File discovery (glob)
// ---------------------------------------------------------------------------

/**
 * Convert a simple glob pattern (supporting `*`, `?`, `**`) into a RegExp that
 * matches a path relative to the base directory (with `/` separators).
 */
function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        // `**` matches across directory separators
        re += ".*";
        i++;
        if (glob[i + 1] === "/") i++; // swallow the trailing slash of `**/`
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      re += "[^/]";
    } else if (".+^${}()|[]\\".includes(ch)) {
      re += "\\" + ch;
    } else {
      re += ch;
    }
  }
  return new RegExp("^" + re + "$");
}

/**
 * Resolve a `--glob <pattern>` into a sorted list of absolute file paths.
 * Walks the working directory (capped depth) and matches relative paths.
 */
function resolveGlob(pattern: string, cwd: string): string[] {
  const re = globToRegExp(pattern);
  const out: string[] = [];

  const walk = (dir: string, depth: number): void => {
    if (depth > 12) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry === "node_modules" || entry === ".git" || entry === "dist") continue;
      const abs = join(dir, entry);
      let st;
      try {
        st = statSync(abs);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        walk(abs, depth + 1);
      } else if (st.isFile()) {
        const rel = relative(cwd, abs).split(sep).join("/");
        if (re.test(rel)) out.push(abs);
      }
    }
  };

  walk(cwd, 0);
  return out.sort();
}

// ---------------------------------------------------------------------------
// Shared import core (used by `todos import` command + `todos` importer)
// ---------------------------------------------------------------------------

/** Invocation-owned host client and one resolved workspace lifecycle registry. */
interface TodoRuntime {
  client: PmClient;
  registry: RuntimeStatusRegistry;
  /** The item types of the project and of the packages that are active. */
  itemTypes: ReturnType<typeof resolveItemTypeRegistry>;
  /** The start of every id in this tracker, and the fields that its project declares. */
  idPrefix: string;
  fields: RuntimeFieldRegistry;
}

/** Bind TODO operations to the host workspace and invocation author. */
async function todoRuntime(ctx: CommandHandlerContext | ImportExportContext): Promise<TodoRuntime> {
  const settings = await readSettings(ctx.pm_root);
  return {
    client: ctx.sdk?.client ?? new PmClient({ pmRoot: ctx.pm_root, cwd: process.cwd(), author: readStringOption(ctx.options, "author") ?? process.env.PM_AUTHOR }),
    registry: resolveRuntimeStatusRegistry(settings.schema),
    itemTypes: resolveItemTypeRegistry(settings, getActiveExtensionRegistrations()),
    idPrefix: settings.id_prefix,
    fields: resolveRuntimeFieldRegistry(settings.schema),
  };
}

/** Resolve a registered type alias to the stored name. */
function canonicalTodoType(type: string | undefined, { alias_to_type: aliases }: TodoRuntime["itemTypes"]): string | undefined {
  const alias = type?.trim().toLowerCase();
  return alias !== undefined && Object.hasOwn(aliases, alias) ? aliases[alias] : type;
}

/** Read the options that describe the items imported by both import and sync. */
function readImportItemOptions(options: Record<string, unknown>) {
  return {
    itemType: readStringOption(options, "type") ?? "Task",
    closedAs: readStringOption(options, "closed-as", "closedAs") ?? "closed",
    openAs: readStringOption(options, "status"),
    priority: readStringOption(options, "priority"),
    section: readStringOption(options, "section"),
    extraTags: (readStringOption(options, "tags") ?? "").split(",").map(tag => tag.trim()).filter(Boolean),
    sectionTags: options["sectionTags"] !== false && options["section-tags"] !== false,
  };
}

interface TodoImportOptions extends TodoRuntime {
  files: string[];
  itemType: string;
  closedAs: string;
  /** Status assigned to open (unchecked) items (default: open). */
  openAs?: string;
  priority?: string;
  extraTags: string[];
  section?: string;
  /** When true, derive a tag from each item's markdown section heading. */
  sectionTags: boolean;
  dryRun: boolean;
  pmRoot: string;
  /** Source format: markdown checkboxes (default) or todo.txt. */
  format: TodoImportFormat;
  /** todo.txt provenance policy shared with the SDK conversion. */
  todoTxtMapping?: TodoTxtMapping;
  /**
   * When true, re-importing matches existing pm items and UPDATES them instead
   * of creating duplicates. Matching keys (in order): the embedded
   * `<!-- pm-id -->` comment, else a stable title signature. Default
   * false → every item is always created (historical behaviour, unchanged).
   */
  upsert?: boolean;
  /** Optional --filter status predicate; items whose mapped status differs are skipped. */
  statusFilter?: string;
  /** Optional --filter type predicate; items whose resolved type differs are skipped. */
  typeFilter?: string;
}

/**
 * Internal normalized shape a parsed line (markdown or todo.txt) is reduced to
 * before becoming a pm item. Lets the import core share one create path.
 */
interface NormalizedTodo {
  checked: boolean;
  /** Exact pm status carried by lossless formats such as jsonl. */
  status?: string;
  /** The format can name a status, but this line does not; `checked` means nothing then. */
  withoutStatus?: boolean;
  text: string;
  priority?: number;
  tags: string[];
  deadline?: string;
  section?: string;
  /** The heading above the line is one that pm-todos wrote, so it is no tag of the author. */
  ownHeading?: boolean;
  indent: number;
  lineNumber: number;
  file: string;
  /** Source todojson id, when importing TodoDetails JSON. */
  todoId?: number;
  /** pm id parsed from a `<!-- pm-id -->` comment (markdown only); upsert key. */
  pmId?: string;
  /** Item type recovered from the exporter's ` [Type]` tag (markdown round-trip). */
  itemType?: string;
  description?: string;
  assignee?: string;
  sprint?: string;
  createdAt?: string;
  updatedAt?: string;
  creationDate?: string;
  completionDate?: string;
  kv?: Record<string, string>;
  todoTxtSource?: string;
  /** What else a JSON Lines row says about the item, and what of it cannot be read. */
  details?: ItemDetails;
  unread?: string[];
  /** The line says that the item has no tags. */
  withoutTags?: true;
  /** Not every tag can be read. A new item gets the others, an existing one keeps its own. */
  oddTags?: true;
}

/** Whether a JSON Lines row says that its item has no tags. */
const readsAsNoTags = (tags: unknown): boolean => tags === "" || (Array.isArray(tags) && tags.length === 0);
/** Whether every tag of a JSON Lines row can be read. A missing or null value says nothing. */
const readsAsTags = (tags: unknown): boolean =>
  tags === undefined || tags === null || readsAsNoTags(tags) || (Array.isArray(tags) && tags.every((tag) => typeof tag === "string" && tag.trim() !== ""));

/**
 * Read+parse one file into normalized todos for either supported format. For
 * todo.txt, `+project`/`@context` become tags and `due:` becomes the deadline.
 */
function parseFileToNormalized(
  md: string,
  file: string,
  format: TodoImportFormat,
  mapping: TodoTxtMapping = "tags",
  registry: RuntimeStatusRegistry = DEFAULT_STATUS_REGISTRY,
  types?: readonly string[],
): NormalizedTodo[] {
  if (format === "todojson") {
    return parsePiTodoDetails(md).todos.map((item) => ({
      checked: item.done,
      text: item.text,
      tags: ["todo"],
      indent: 0,
      lineNumber: item.id,
      todoId: item.id,
      file,
    }));
  }

  if (format === "jsonl") {
    // Each line is a full PmItem JSON object; the upsert key is the carried pm
    // id (when present), making a jsonl round-trip idempotent under --upsert.
    // The parser fills in "open". An item that exists already must not get that from a line that says nothing about it.
    const rows = md.split("\n").flatMap((line, i) => line.trim() === "" ? [] : [{ lineNumber: i + 1, row: JSON.parse(line) as Record<string, unknown> }]);
    const named = rows.map(({ row: { status } }) => typeof status === "string" && status.trim() !== "");
    return parseJsonl(md).map((item, i) => ({
      checked: mapPmStatusToChecked(item.status, registry),
      status: named[i] ? item.status : undefined,
      ...(named[i] ? {} : { withoutStatus: true }),
      text: item.title,
      priority: item.priority,
      tags: (item.tags ?? []).filter((tag) => tag.trim() !== ""),
      ...(readsAsNoTags(rows[i]!.row.tags) ? { withoutTags: true } : {}),
      deadline: item.deadline,
      indent: 0,
      lineNumber: rows[i]!.lineNumber,
      file,
      pmId: item.id || undefined,
      itemType: item.type,
      description: item.description,
      assignee: item.assignee,
      sprint: item.sprint,
      createdAt: item.created_at,
      updatedAt: item.updated_at,
      creationDate: item.creationDate,
      completionDate: item.completionDate,
      kv: item.kv,
      todoTxtSource: item.todos_todotxt,
      details: item.details,
      unread: unreadDetails(rows[i]!.row),
      ...(readsAsTags(rows[i]!.row.tags) ? {} : { oddTags: true }),
    }));
  }

  if (format === "todotxt") {
    const lines = splitContentLines(md);
    const out: NormalizedTodo[] = [];
    for (let i = 0; i < lines.length; i++) {
      const item = parseTodoTxtLine(lines[i]);
      if (!item) continue;
      const mapped = todoTxtItemToPm(item, "", mapping);
      out.push({
        checked: item.done,
        text: item.text,
        priority: mapped.priority,
        tags: mapped.tags ?? [],
        deadline: mapped.deadline,
        ...(mapping === "fidelity" ? {
          creationDate: mapped.creationDate,
          completionDate: mapped.completionDate,
          kv: mapped.kv,
          todoTxtSource: mapped.todos_todotxt,
        } : {}),
        indent: 0,
        lineNumber: i + 1,
        file,
      });
    }
    return out;
  }
  // `checkbox` shares the markdown checkbox grammar; only the export layout
  // differs (flat list, no `# TODO` header / sections), so the same parser is
  // reused for both.
  return parseMarkdownTodos(md, file, types).map((t) => ({
    checked: t.checked,
    text: t.text,
    priority: t.priority,
    tags: [],
    deadline: t.deadline,
    section: t.section,
    indent: t.indent,
    lineNumber: t.lineNumber,
    file,
    pmId: t.pmId,
    itemType: t.itemType,
  }));
}

/** Preserve an exact source status when available; checkbox-style formats
 * continue to map their binary checked state through --closed-as/--status. */
export function resolveImportedTodoStatus(
  sourceStatus: string | undefined,
  checked: boolean,
  closedAs: string,
  openAs = "open",
): string {
  return sourceStatus?.trim() || mapStatusToPm(checked, closedAs, openAs);
}

/**
 * Decide the status of an item that exists already. A checkbox knows only done and not done, so it changes the status
 * only when it disagrees about that: work in progress, blocked work and canceled work stay what they are.
 * A status in the source, or `--status` for the lines without a check mark, is an explicit wish and wins.
 */
function reconciledStatus(todo: NormalizedTodo, existing: ExistingTodoItem | undefined, opts: TodoImportOptions): string {
  const imported = resolveImportedTodoStatus(todo.status, todo.checked, opts.closedAs, opts.openAs ?? "open");
  if (existing?.status === undefined || todo.status?.trim() || (opts.openAs && !todo.checked)) return imported;
  return todo.withoutStatus || isTerminalStatus(existing.status, opts.registry) === todo.checked ? existing.status : imported;
}

/** The line at the top of a file that pm-todos wrote. Group 1 names the field of `--group-by sprint|type`. */
const EXPORT_MARK_RE = /^<!-- Exported from pm-cli(?: on \S+?)?(?:, grouped by (\w+))? -->$/m;

/** Write the line that lets a later import know which headings are our own; without a time, equal exports stay equal. */
function exportMark(nowIso?: string, groupBy = "status"): string {
  return `<!-- Exported from pm-cli${nowIso === undefined ? "" : ` on ${nowIso}`}${groupBy === "status" ? "" : `, grouped by ${groupBy}`} -->`;
}

/**
 * Mark the lines below headings that pm-todos wrote: Open and Done, or in a file grouped by a field each heading that
 * has an exported item below it. A heading that the author added has only new lines.
 */
function markOwnHeadings(source: string, todos: NormalizedTodo[]): NormalizedTodo[] {
  const mark = EXPORT_MARK_RE.exec(source);
  if (!mark) return todos;
  const own = mark[1] ? new Set(todos.filter((todo) => todo.pmId).map((todo) => todo.section?.toLowerCase())) : new Set(["open", "done"]);
  return todos.map((todo) => todo.section !== undefined && own.has(todo.section.toLowerCase()) ? { ...todo, ownHeading: true } : todo);
}

/** The number of updated items for a message, and how many of them already had everything that their line says. */
function updatedPhrase(updated: number, unchanged: number): string {
  return unchanged > 0 ? `${updated} (${unchanged} already up to date)` : String(updated);
}

interface TodoImportResult {
  imported: number;
  skipped: number;
  /** Number of existing items updated in place (zero when --upsert is absent). */
  updated: number;
  /** Number of them that needed no write, because they had everything that their line says. */
  unchanged: number;
  previews?: Array<Record<string, unknown>>;
  /**
   * Every source line whose pm create/update FAILED, with the file, line,
   * title, and the pm error that rejected it. A non-empty array means the
   * import was partial: the tracker now holds a subset of the file and the two
   * disagree. Callers surface this on the normal output path (the structured
   * result) and exit non-zero so a partial import is never reported as success.
   */
  dropped: DroppedTodoLine[];
  /** Relations and fields of a row that this tracker could not take, although the item itself is written. */
  leftOut: string[];
}

/**
 * A single source TODO line that did not land in the pm store. `reason` is the
 * pm error message (stripped of the surrounding recovery envelope) so the user
 * can see why the line was lost without re-running.
 */
export interface DroppedTodoLine {
  file: string;
  line: number;
  title: string;
  reason: string;
}

// ---------------------------------------------------------------------------
// Upsert support — match an incoming TODO to an existing pm item
// ---------------------------------------------------------------------------

/**
 * An existing pm item the upsert path may target. `status` is carried so the
 * update can omit `--status` when unchanged: re-sending a terminal status
 * (closed/canceled) makes `pm update` demand `--force`.
 */
export interface ExistingTodoItem {
  pmId: string;
  status?: string;
  type?: string;
  /** The matched item's stored title — used to disambiguate a trailing type
   * bracket that is actually title content (`Complete [Task]`) from a real
   * round-trip type tag. */
  title?: string;
  /** Description is used to maintain todojson id persistence markers. */
  description?: string;
  /** What the item has beyond its TODO fields, to write only what differs. */
  details?: ItemDetails;
  /** When the item was created here, and at its source if an import brought it. */
  createdAt?: string;
  sourceCreatedAt?: string;
  /** The item as the tracker has it, to see whether an update would change it. */
  stored?: PmItem;
}

/** Fields that an update carries in the form in which the item stores them. */
const PLAIN_FIELDS = ["title", "description", "priority", "assignee", "sprint"] as const;
/** Fields that `unset` can name and that the complete list of items always carries. */
const CLEARABLE_FIELDS = new Set(["assignee", "deadline", "sprint", "todos_kv", "todos_todotxt", "todos_creation_date", "todos_completion_date"]);

/**
 * Whether an update would leave an item as it is, so that importing an unchanged list does not go through every item.
 * An option that is not known here, or a value in another form, counts as a change and goes to pm.
 *
 * @param update - The options of the update.
 * @param item - The item as the tracker has it. Without it nothing is known, so the update counts as a change.
 */
export function updateChangesNothing(update: PmUpdateActionOptions, item: PmItem | undefined): boolean {
  if (item === undefined) return false;
  const stored = item as unknown as Record<string, unknown>;
  /** The form in which `field` takes the value of a custom field. */
  const text = (value: unknown) => value === undefined ? undefined : typeof value === "string" ? value : JSON.stringify(value);
  const known: Partial<Record<keyof PmUpdateActionOptions, (value: unknown) => boolean>> = {
    type: (value) => String(value).toLowerCase() === item.type?.toLowerCase(),
    tags: (value) => JSON.stringify(String(value).split(",").filter(Boolean).sort()) === JSON.stringify([...item.tags ?? []].sort()),
    addTags: (value) => (value as string[]).every((tag) => item.tags?.includes(tag)),
    unset: (value) => (value as string[]).every((field) => CLEARABLE_FIELDS.has(field) && stored[field] === undefined),
    field: (value) => (value as string[]).every((entry) => text(stored[entry.slice(0, entry.indexOf("="))]) === entry.slice(entry.indexOf("=") + 1)),
  };
  for (const field of PLAIN_FIELDS) known[field] = (value) => String(value) === String(stored[field] ?? "");
  // pm stores a day as its midnight in UTC. Any other form is compared as it is.
  known.deadline = (value) => String(value).replace(/^\d{4}-\d{2}-\d{2}$/, "$&T00:00:00.000Z") === item.deadline;
  return Object.entries(update).every(([option, value]) => value === undefined || known[option as keyof PmUpdateActionOptions]?.(value) === true);
}

/**
 * Build a stable signature key for an incoming TODO from its title (and an
 * optional section). Used as the fallback upsert key when a line carries no
 * `<!-- pm-id -->` comment (e.g. a hand-written markdown file that was never
 * exported by pm-todos).
 *
 * The title is lowercased and whitespace-collapsed; the optional section is
 * slugged the same way it becomes a tag. The import path keys on the TITLE
 * ALONE (passing no section) because a stored pm item has no reliable markdown
 * section heading; the `section` parameter is retained for callers that do have
 * a trustworthy section to disambiguate on. Returns undefined for an empty
 * title (nothing stable to key on).
 */
export function todoSignatureKey(title: string, section?: string): string | undefined {
  const t = title.toLowerCase().replace(/\s+/g, " ").trim();
  if (!t) return undefined;
  const s = section ? sectionToTag(section) : "";
  return `${s}\u001f${t}`;
}

/**
 * Build the two lookup indexes an `--upsert` import needs from the current
 * workspace items:
 *   - byId:  pm id  → existing item (exact match on the embedded comment id)
 *   - bySig: title signature → all existing matches (fallback candidates)
 *   - bySource: id in the tracker that an import came from → its items here
 *
 * Preserve every signature match so imports can refuse ambiguous titles before
 * writing. The id index uses the exact id embedded by the exporter.
 */
export function buildExistingTodoIndex(items: PmItem[]): {
  byId: Map<string, ExistingTodoItem>;
  bySig: Map<string, ExistingTodoItem[]>;
  bySource: Map<string, ExistingTodoItem[]>;
} {
  const byId = new Map<string, ExistingTodoItem>();
  const bySig = new Map<string, ExistingTodoItem[]>();
  const bySource = new Map<string, ExistingTodoItem[]>();
  for (const item of items) {
    if (!item.id) continue;
    const entry: ExistingTodoItem = {
      pmId: item.id,
      status: item.status,
      type: item.type,
      title: item.title,
      description: item.description,
      details: item.details,
      createdAt: item.created_at,
      sourceCreatedAt: item.todos_source_created_at,
      stored: item,
    };
    byId.set(item.id, entry);
    const source = item.details?.source_id;
    if (source) bySource.set(source, [...(bySource.get(source) ?? []), entry]);
    // Section headings do not reliably identify stored items; use title alone.
    const sigNoSection = todoSignatureKey(item.title ?? "");
    if (sigNoSection) bySig.set(sigNoSection, [...(bySig.get(sigNoSection) ?? []), entry]);
  }
  return { byId, bySig, bySource };
}

/** What a line or a relation says about the item that it means. */
type TodoIdentity = { id: string; sourceId?: string; createdAt?: string };

/**
 * Find the items that an id in a file stands for.
 *
 * An item keeps the id that it had in the tracker it came from. On the way back,
 * a JSON Lines row names the id that the item had here. Older versions stored only
 * an id behind the prefix of the new tracker, which another item can have by
 * chance. So that one counts only with the same time of creation.
 *
 * @param index - The items of this tracker.
 * @param prefix - The start of every id in this tracker.
 * @param identity - The id in the file, the id before it, and the time of creation.
 * @returns The items: none, one, or several after imports without `--upsert`.
 */
export function findTodoItems(
  { byId, bySource }: Pick<ReturnType<typeof buildExistingTodoIndex>, "byId" | "bySource">, prefix: string, { id, sourceId, createdAt }: TodoIdentity,
): ExistingTodoItem[] {
  const own = byId.get(id);
  if (own) return [own];
  const imported = bySource.get(id);
  if (imported) return imported;
  const before = (sourceId ? byId.get(sourceId) : undefined) ?? byId.get(normalizeItemId(id, prefix));
  return before && (before.pmId === sourceId || (createdAt !== undefined && before.sourceCreatedAt === createdAt)) ? [before] : [];
}

/** Pull the created item id out of `pm --json create` output (shape varies). */
export function extractCreatedTodoId(stdout: string): string | undefined {
  try {
    const j = JSON.parse(stdout);
    return j?.id || j?.item?.id || j?.result?.id;
  } catch {
    return undefined;
  }
}

/** Render an untrusted receipt value while preserving missing evidence. */
function describeReceiptValue(value: unknown): string {
  return value === undefined ? "<missing>" : String(JSON.stringify(value));
}

/** Receipt contracts whose completeness semantics this reader has verified. */
const SUPPORTED_READ_OUTPUT_CONTRACT_VERSIONS: ReadonlySet<number> = new Set([1]);

/** Canonical whole-corpus arguments shared by both TODO read consumers. */
export const COMPLETE_LIST_COMMAND_ARGUMENTS = [
  "list", "--all", "--json", "--include-body", "--strict-read", "--no-truncate",
  "--output-budget", "unbounded", "--output-limit", "unbounded", "--output-include", "full",
] as const;

/** Collect the pm 2026.8.21 receipt gaps not yet rejected by the public SDK. */
function supplementalCompleteListFindings(record: Record<string, unknown>): string[] {
  const findings: string[] = [];
  const completeness = isRecord(record.completeness) ? record.completeness : undefined;
  for (const field of ["unreadable_item_count", "unreadable_directory_count"] as const) {
    if (completeness?.[field] !== 0) findings.push(`completeness.${field}=${describeReceiptValue(completeness?.[field])}`);
  }
  const omission = isRecord(record.omission_receipt) ? record.omission_receipt : undefined;
  if (omission === undefined) {
    findings.push("omission_receipt=<missing>");
  } else {
    if (omission.has_omissions !== false) findings.push(`omission_receipt.has_omissions=${describeReceiptValue(omission.has_omissions)}`);
    if (!Number.isSafeInteger(omission.omitted_field_group_count) || omission.omitted_field_group_count !== 0) {
      findings.push(`omission_receipt.omitted_field_group_count=${describeReceiptValue(omission.omitted_field_group_count)}`);
    }
    if (!Array.isArray(omission.omitted_field_groups) || omission.omitted_field_groups.length !== 0) {
      findings.push(`omission_receipt.omitted_field_groups=${describeReceiptValue(omission.omitted_field_groups)}`);
    }
  }
  const rawReadOutput = record.read_output;
  const readOutput = isRecord(rawReadOutput) ? rawReadOutput : undefined;
  if (readOutput === undefined) {
    findings.push(`read_output=${describeReceiptValue(rawReadOutput)}`);
  } else {
    for (const [field, expected] of [
      ["command", "list"], ["within_budget", true], ["strings_compacted", false],
      ["rows_compacted", false], ["result_omitted", false],
    ] as const) {
      if (readOutput[field] !== expected) findings.push(`read_output.${field}=${describeReceiptValue(readOutput[field])}`);
    }
    const contractVersion = readOutput.contract_version;
    if (typeof contractVersion !== "number" || !SUPPORTED_READ_OUTPUT_CONTRACT_VERSIONS.has(contractVersion)) {
      findings.push(`read_output.contract_version=${describeReceiptValue(contractVersion)}`);
    }
    const dimensions = readOutput.requested_dimensions;
    if (!Array.isArray(dimensions)) {
      findings.push(`read_output.requested_dimensions=${describeReceiptValue(dimensions)}`);
    } else {
      for (const dimension of ["include", "amount", "cost"] as const) {
        if (!dimensions.includes(dimension)) findings.push(`read_output.requested_dimensions missing ${dimension}`);
      }
    }
  }
  if (record.output_budget_truncation !== undefined) findings.push("output_budget_truncation=<present>");
  if (record.output_budget_exceeded !== undefined) findings.push("output_budget_exceeded=<present>");
  return findings;
}

/** Decode only a complete, unbounded `pm list --all` envelope. */
export function readItemsFromListAll(parsed: unknown, usedFor = "the TODO operation"): PmItem[] {
  const record = isRecord(parsed) ? parsed : undefined;
  const sdkFindings = inspectCompleteListResult(parsed).findings.map((finding) => `${finding.code}: ${finding.message}`);
  const findings = record === undefined ? sdkFindings : [...sdkFindings, ...supplementalCompleteListFindings(record)];
  if (record === undefined || findings.length > 0) {
    const count = record && typeof record.count === "number" ? record.count : "unknown";
    const total = record && typeof record.total === "number" ? record.total : "unknown";
    throw new CommandError(
      `pm list --all complete-corpus answer was refused for ${usedFor}: ${findings.join("; ")}; `
      + `count=${count} of total=${total}. A partial tracker read could create duplicates or omit exported tasks.`,
    );
  }
  const rows: PmItem[] = [];
  for (const item of certifyCompleteListResult(record).items) {
    if (typeof item.title !== "string" || typeof item.status !== "string") {
      throw new CommandError(`Refusing unverifiable pm list --all output: item ${item.id} needs string title and status.`);
    }
    const row: PmItem = { id: item.id, title: item.title, status: item.status };
    for (const field of ["description", "type", "deadline", "assignee", "sprint", "created_at", "updated_at", "todos_creation_date", "todos_completion_date", "todos_source_created_at", "todos_source_updated_at", "todos_todotxt"] as const) {
      if (item[field] !== undefined && typeof item[field] !== "string") {
        throw new CommandError(`Refusing unverifiable pm list --all output: item ${item.id} field ${field} must be a string when present.`);
      }
      if (typeof item[field] === "string") row[field] = item[field];
    }
    if (item.priority !== undefined && typeof item.priority !== "number") {
      throw new CommandError(`Refusing unverifiable pm list --all output: item ${item.id} priority must be a number when present.`);
    }
    if (typeof item.priority === "number") row.priority = item.priority;
    if (item.tags !== undefined && (!Array.isArray(item.tags) || item.tags.some((tag) => typeof tag !== "string"))) {
      throw new CommandError(`Refusing unverifiable pm list --all output: item ${item.id} tags must be strings when present.`);
    }
    if (Array.isArray(item.tags)) row.tags = item.tags as string[];
    for (const field of ["todos_kv", "kv"] as const) {
      if (item[field] !== undefined && (!isRecord(item[field]) || Object.values(item[field]).some((value) => typeof value !== "string"))) {
        throw new CommandError(`Refusing unverifiable pm list --all output: item ${item.id} field ${field} must contain string values.`);
      }
      if (isRecord(item[field])) row[field] = item[field] as Record<string, string>;
    }
    const details = readItemDetails(item);
    if (details) row.details = details;
    rows.push(row);
  }
  return rows;
}

/** Backward-compatible assertion backed by the canonical SDK certifier. */
export function assertListAllComplete(envelope: unknown, usedFor: string): void {
  readItemsFromListAll(envelope, usedFor);
}

/** Fetch current workspace items for either upsert indexing or TODO export. */
async function readCompletePmItems(client: PmClient, usedFor: string): Promise<PmItem[]> {
  return readItemsFromListAll(await client.listAllComplete({ includeBody: true }), usedFor);
}

/**
 * Convert source metadata into namespaced extension fields for JSONL or todo.txt. pm owns its
 * audit timestamps and reserved `kv` slot, so imports must not overwrite those
 * internals. Namespaced fields preserve the source payload losslessly and the
 * JSONL serializer maps them back to the public JSONL keys on export.
 */
function jsonlImportFields(todo: Pick<NormalizedTodo,
  "kv" | "creationDate" | "completionDate" | "createdAt" | "updatedAt" | "todoTxtSource"
>): string[] {
  const fields: Array<[string, string | Record<string, string> | undefined]> = [
    ["todos_kv", todo.kv],
    ["todos_todotxt", todo.todoTxtSource],
    ["todos_creation_date", todo.creationDate],
    ["todos_completion_date", todo.completionDate],
    ["todos_source_created_at", todo.createdAt],
    ["todos_source_updated_at", todo.updatedAt],
  ];
  const args: string[] = [];
  for (const [name, value] of fields) {
    if (value === undefined || (typeof value === "string" && value.trim() === "")) continue;
    args.push(`${name}=${typeof value === "string" ? value : JSON.stringify(value)}`);
  }
  return args;
}

/** Backward-compatible CLI field arguments for consumers of the pure adapter. */
export function buildJsonlImportFieldArgs(todo: Parameters<typeof jsonlImportFields>[0]): string[] {
  return jsonlImportFields(todo).flatMap((field) => ["--field", field]);
}


/**
 * Parse and filter all sources, then refuse ambiguous upsert keys before any
 * create/update. Dry-run uses the same checks; commands and importers share this
 * path so sync cannot overwrite a source file after collapsing two tasks.
 */
async function runTodoImport(opts: TodoImportOptions): Promise<TodoImportResult> {
  let imported = 0;
  let skipped = 0;
  let updated = 0;
  // Items without a write by the place of their row, and the rows of which the tracker did not take everything.
  const unchanged = new Map<string, string>();
  const incomplete = new Set<string>();
  const previews: Array<Record<string, unknown>> = [];
  // Every source line whose pm create/update failed. A non-empty array is the
  // signal that the import was partial and the tracker/file now disagree; the
  // caller turns it into a non-zero exit and a structured report so the loss is
  // never silent. (With the close-reason fix below, the normal completed-line
  // path no longer fails, so this stays empty on the common case.)
  const dropped: DroppedTodoLine[] = [];

  // With --upsert, build the lookup indexes once up front (also in dry-run so
  // the preview reports create vs. update accurately). Without --upsert these
  // stay empty and every item is created — the unchanged historical behaviour.
  const index = opts.upsert
    ? buildExistingTodoIndex(await readCompletePmItems(opts.client, "the --upsert key index"))
    : buildExistingTodoIndex([]);
  const leftOut: string[] = [];
  /** Tell and list what a row says and this tracker cannot take. */
  const leaveOut = (location: string, what: string, reason: string): void => {
    const line = `${location}: ${what} was not written: ${reason}`;
    console.error(line);
    leftOut.push(line);
    incomplete.add(location);
  };
  // The item of each id in the files, and the rows whose relations follow once every row has its item.
  const written = new Map<string, string>();
  const related: RowRelations[] = [];
  /** Remember the item of a line for its relations and for those of other lines. */
  const follow = (todo: NormalizedTodo, location: string, existing: ExistingTodoItem | undefined, item: string): void => {
    // A relation can name a row by its id in the file or by the one that it has here. In a preview, a new row without an id has none.
    for (const name of [todo.pmId, item]) if (name && !written.has(name)) written.set(name, item);
    if (todo.details) related.push({ location, item, details: todo.details, existing: existing?.details });
  };

  /** Find the upsert candidates by id or title. */
  const resolveExisting = (todo: NormalizedTodo): ExistingTodoItem[] => {
    if (!opts.upsert) return [];
    return todo.pmId
      ? findTodoItems(index, opts.idPrefix, { id: todo.pmId, sourceId: todo.details?.source_id, createdAt: todo.createdAt })
      : index.bySig.get(todoSignatureKey(todo.text) ?? "") ?? [];
  };
  /** Resolve the fields for selection, preview and write. */
  const resolveTitleType = (todo: NormalizedTodo, existing?: ExistingTodoItem) => {
    // JSON Lines names the type separately from the title.
    const storedTitle = opts.format === "jsonl" ? undefined : existing?.title;
    const { title, type: updateType } = resolveUpsertTitleType(todo.text, todo.itemType, storedTitle);
    const requestedType = existing ? updateType || undefined : updateType ?? opts.itemType;
    const type = canonicalTodoType(requestedType, opts.itemTypes) ?? existing?.type;
    return { title, type, updateType };
  };

  // Read and filter every source before mutating any item.
  const parsedFiles: NormalizedTodo[][] = [];
  const typeFilter = canonicalTodoType(opts.typeFilter, opts.itemTypes);
  for (const file of opts.files) {
    const md = readTodoFile(file, "Failed to read file");

    let todos = markOwnHeadings(md, parseFileToNormalized(md, file, opts.format, opts.todoTxtMapping, opts.registry, opts.itemTypes.types));
    if (opts.section && opts.format === "markdown") {
      const want = opts.section.trim().toLowerCase();
      todos = todos.filter((t) => (t.section ?? "").toLowerCase() === want);
    }
    // Apply --filter status/type predicates (after parsing, before creating).
    if (opts.statusFilter || typeFilter) {
      todos = todos.filter((t) => {
        const matches = resolveExisting(t);
        const candidates = matches.length > 0 ? matches : [undefined];
        // An ambiguous title without a named status must reach the conflict check.
        const named = Boolean(t.status?.trim()) || Boolean(opts.openAs && !t.checked);
        const ambiguousTitle = !named && !t.pmId && matches.length > 1;
        return candidates.some((existing) =>
          (!typeFilter || canonicalTodoType(resolveTitleType(t, existing).type, opts.itemTypes) === typeFilter) &&
          (!opts.statusFilter || ambiguousTitle || reconciledStatus(t, existing, opts) === opts.statusFilter));
      });
    }

    parsedFiles.push(todos);
  }

  // Every row must identify exactly one task across the entire invocation.
  // This runs in dry-run too, before create/update or sync's file replacement.
  if (opts.upsert) {
    const incomingBySig = new Map<string, NormalizedTodo>();
    // Every row's resolved PM target: two rows updating one item would collapse
    // into one exported row, so a shared target is refused like a shared title.
    const incomingByTarget = new Map<string, NormalizedTodo>();
    const conflicts: string[] = [];
    for (const todo of parsedFiles.flat()) {
      const location = `${todo.file}:${todo.lineNumber}`;
      const sig = todo.pmId ? undefined : todoSignatureKey(todo.text);
      const matches = resolveExisting(todo);
      if (matches.length > 1) {
        conflicts.push(`${location} matches multiple existing items: ${matches.map((item) => item.pmId).join(", ")}`);
      }
      if (sig) {
        const previous = incomingBySig.get(sig);
        if (previous) {
          conflicts.push(`${previous.file}:${previous.lineNumber} and ${location} share a fallback title signature`);
        } else {
          incomingBySig.set(sig, todo);
        }
      }
      // A new item of a JSON Lines row gets its id behind the prefix of this tracker, so two spellings can mean one item.
      const target = matches[0]?.pmId ?? (todo.pmId && opts.format === "jsonl" ? normalizeItemId(todo.pmId, opts.idPrefix) : todo.pmId);
      if (target === undefined) continue;
      const claimant = incomingByTarget.get(target);
      if (claimant) {
        conflicts.push(`${claimant.file}:${claimant.lineNumber} and ${location} resolve to the same item ${target}`);
      } else {
        incomingByTarget.set(target, todo);
      }
    }
    if (conflicts.length > 0) {
      throw new CommandError(
        `Ambiguous TODO rows: ${conflicts.join("; ")}. ` +
        "Use distinct titles or embedded pm-id comments to identify each task, then retry. No items or source files were written.",
        EXIT_CODE.USAGE,
      );
    }
  }

  // todo.txt and JSON Lines carry the tags of an item, so their list is the whole truth. The other formats know nothing
  // about them and may only add some.
  const carriesTags = opts.format === "todotxt" || opts.format === "jsonl";
  for (const todos of parsedFiles) {
    for (const todo of todos) {
      const tags = [...opts.extraTags];
      // Per-item tags (todo.txt +project/@context) carry through.
      for (const t of todo.tags) {
        if (t && !tags.includes(t)) tags.push(t);
      }
      if (opts.sectionTags && todo.section && !todo.ownHeading) {
        const tag = sectionToTag(todo.section);
        if (tag && !tags.includes(tag)) tags.push(tag);
      }

      // CLI --priority wins; otherwise use the priority inferred from markers.
      const priority =
        opts.priority !== undefined && opts.priority !== ""
          ? opts.priority
          : todo.priority !== undefined
            ? String(todo.priority)
            : undefined;

      const existing = resolveExisting(todo)[0];
      const { title, type, updateType } = resolveTitleType(todo, existing);
      const status = reconciledStatus(todo, existing, opts);

      const terminal = isTerminalStatus(status, opts.registry);
      const location = `${todo.file}:${todo.lineNumber}`;
      const reason = todo.details?.close_reason;
      const details = todo.details && detailOptions(todo.details, {
        existing: existing?.details, closed: status === opts.registry.close_status, fields: opts.fields,
        leaveOut: (what, why) => leaveOut(location, what, why),
      });
      const unread = [...todo.unread ?? [], ...(todo.oddTags ? [existing || todo.tags.length === 0 ? "tags" : "a part of tags"] : [])];
      for (const what of unread) leaveOut(location, what, "it has no value that pm-todos can read");
      if (opts.dryRun) {
        const action = existing ? "update" : "create";
        previews.push({
          action,
          existingId: existing?.pmId,
          todoId: todo.todoId,
          checked: todo.checked,
          title,
          type,
          status,
          priority,
          tags,
          deadline: todo.deadline,
          section: todo.section,
          indent: todo.indent,
          file: todo.file,
          line: todo.lineNumber,
        });
        console.error(
          `  [dry-run] ${action}${existing ? ` ${existing.pmId}` : ""} ${todo.checked ? "[x]" : "[ ]"} ${"  ".repeat(Math.floor(todo.indent / 2))}${title}` +
            (type ? ` (type: ${type})` : "") +
            (tags.length ? ` (tags: ${tags.join(",")})` : "") +
            (priority !== undefined ? ` (p${priority})` : "") +
            (todo.deadline ? ` (due: ${todo.deadline})` : ""),
        );
        if (action === "update") updated++;
        else imported++;
        follow(todo, location, existing, existing?.pmId ?? (todo.pmId ? normalizeItemId(todo.pmId, opts.idPrefix) : ""));
        continue;
      }

      let itemId: string | undefined;
      try {
        if (existing) {
          const update: PmUpdateActionOptions = { title };
          // Tagless rows preserve the matched type and unchanged terminal state.
          if (updateType) update.type = type;
          if (status !== existing.status) {
            update.status = status;
            if (terminal) update.closeReason = reason ?? buildImportCloseReason(status, todo.file, todo.lineNumber);
          } else if (terminal && reason && reason !== existing.details?.close_reason) update.closeReason = reason;
          if (priority !== undefined && priority !== "") update.priority = priority;
          if (!carriesTags || todo.oddTags) {
            // The tag "todo" of a tool's list marks items that it created, not those it finds.
            const added = tags.filter((tag) => !todo.tags.includes(tag) || opts.extraTags.includes(tag));
            if (added.length > 0) update.addTags = added;
          } else if (tags.length > 0 || todo.withoutTags || (opts.format === "todotxt" && opts.todoTxtMapping === "fidelity")) update.tags = tags.join(",");
          // A list names the day only. When it is the day that the export writes for the item, the item keeps its time.
          // JSON Lines have the time as well, so a day without one is an edit there.
          const sameDay = opts.format !== "jsonl" && todo.deadline === normalizeDeadlineDate(existing.stored?.deadline);
          if (todo.deadline && !sameDay) update.deadline = todo.deadline;
          if (opts.format === "jsonl") {
            if (todo.description !== undefined) update.description = todo.description;
            if (todo.assignee) update.assignee = todo.assignee;
            if (todo.sprint) update.sprint = todo.sprint;
            Object.assign(update, details);
            // Times that are the item's own need no copy, which would hide later ones from the next export.
            const times = todo.createdAt !== undefined && todo.createdAt === existing.createdAt ? { createdAt: undefined, updatedAt: undefined } : {};
            update.field = [...jsonlImportFields({ ...todo, ...times }), ...(details?.field ?? [])];
            const cleared = ([["assignee", "assignee"], ["deadline", "deadline"], ["sprint", "sprint"], ["creationDate", "todos_creation_date"], ["completionDate", "todos_completion_date"]] as const)
              .flatMap(([key, field]) => todo[key]?.trim() === "" ? [field] : []);
            if (cleared.length > 0) update.unset = [...(update.unset ?? []), ...cleared];
            // An older version stored the item without the id that it came with. Later files can name only that one.
            if (todo.pmId && todo.pmId !== existing.pmId && !existing.details?.source_id && normalizeItemId(todo.pmId, opts.idPrefix) === existing.pmId) {
              update.field.push(`todos_source_id=${todo.pmId}`);
            }
          }
          if (opts.format === "todotxt") {
            // The fidelity converter already supplies a default priority.
            if (opts.todoTxtMapping === "fidelity" && !todo.deadline) update.unset = ["deadline"];
            update.field = jsonlImportFields(todo);
            for (const [field, value] of [
              ["todos_todotxt", todo.todoTxtSource],
              ["todos_creation_date", todo.creationDate],
              ["todos_completion_date", todo.completionDate],
              ["todos_kv", todo.kv],
            ] as const) {
              if (value === undefined) update.unset = [...(update.unset ?? []), field];
            }
          }
          const todojsonTodoId = opts.format === "todojson" ? todo.todoId : undefined;
          const todojsonDescription = todojsonTodoId !== undefined
            ? buildTodojsonImportDescription(todo.file, todo.lineNumber, todojsonTodoId)
            : undefined;
          if (todojsonTodoId !== undefined && shouldRefreshTodojsonDescription(existing.description, todojsonTodoId)) {
            update.description = todojsonDescription;
          }
          if (updateChangesNothing(update, existing.stored)) unchanged.set(location, existing.pmId);
          else await opts.client.update(existing.pmId, update);
          itemId = existing.pmId;
          existing.status = status;
          existing.title = title;
          if (todojsonDescription) existing.description = todojsonDescription;
          updated++;
        } else {
          const isTodojson = opts.format === "todojson" && todo.todoId !== undefined;
          const importDescription = buildTodojsonImportDescription(
            todo.file,
            todo.lineNumber,
            isTodojson ? todo.todoId : undefined,
          );
          const create: PmCreateActionOptions = {
            unset: ["parent", "blocked_by", ...(["goal", "objective", "release"] as const).filter((key) => details?.[key] === undefined),
              ...(opts.format === "jsonl" && todo.sprint ? [] : ["sprint"])], dep: [],
            title,
            type,
            status,
            description: opts.format === "jsonl" ? (todo.description ?? "") : importDescription,
          };
          if (opts.format === "jsonl" && todo.pmId) create.id = todo.pmId;
          if (terminal) create.closeReason = reason ?? buildImportCloseReason(status, todo.file, todo.lineNumber);
          if (priority !== undefined && priority !== "") create.priority = priority;
          if (tags.length > 0) create.tags = tags.join(",");
          if (todo.deadline) create.deadline = todo.deadline;
          if (opts.format === "jsonl") {
            if (todo.assignee) create.assignee = todo.assignee;
            if (todo.sprint) create.sprint = todo.sprint;
            Object.assign(create, details);
            create.field = [...jsonlImportFields(todo), ...(details?.field ?? [])];
          }
          if (opts.format === "todotxt") create.field = jsonlImportFields(todo);
          // An item with another id than the file names remembers that one for the next import. With the same id, it keeps the one before.
          const renamed = todo.pmId !== undefined && (create.id === undefined || normalizeItemId(todo.pmId, opts.idPrefix) !== todo.pmId);
          const source = renamed ? todo.pmId : todo.details?.source_id;
          if (source) create.field = [...(create.field ?? []), `todos_source_id=${source}`];
          const result = await opts.client.create(create);
          imported++;
          itemId = result.item.id;
          // pm up to 2026.12.25 creates a canceled item without the reason that it was given.
          if (create.closeReason && result.item.close_reason !== create.closeReason) {
            await opts.client.update(itemId, { closeReason: create.closeReason });
          }
        }
      } catch (err: unknown) {
        const msg = thrownMessage(err);
        console.error(`${todo.file}:${todo.lineNumber}: ${existing ? "update" : "create"} failed — ${msg}`);
        // Record the loss in the structured result so it reaches the normal
        // output path (stdout), not only the stderr line above. `skipped` stays
        // as the historical count; `dropped` is the per-line report a caller or
        // script can inspect to see exactly which finished work vanished.
        dropped.push({ file: todo.file, line: todo.lineNumber, title: todo.text, reason: msg });
        skipped++;
      }
      if (itemId !== undefined) follow(todo, location, existing, itemId);
    }
  }

  if (related.some(({ details: { parent, blocked_by, dependencies } }) => parent !== undefined || blocked_by !== undefined || dependencies)) {
    // A name that is no row of the files means an item of this tracker.
    const known = opts.upsert ? index : buildExistingTodoIndex(await readCompletePmItems(opts.client, "the relations of the rows"));
    /** The one item of the tracker that a name stands for. */
    const find = (name: string): string | undefined => {
      const items = findTodoItems(known, opts.idPrefix, { id: name });
      return items.length === 1 ? items[0]!.pmId : undefined;
    };
    const client: Pick<PmClient, "update"> = { update: (id, options) => {
      for (const [place, item] of unchanged) if (item === id) unchanged.delete(place);
      return opts.client.update(id, options);
    } };
    await writeRelations(opts.dryRun ? undefined : client, related, { rows: written, find },
      ({ location }, what, why) => leaveOut(location, what, why));
  }

  return { imported, skipped, updated, unchanged: [...unchanged.keys()].filter((place) => !incomplete.has(place)).length, dropped, leftOut, previews: opts.dryRun ? previews : undefined };
}

// ---------------------------------------------------------------------------
// Shared export core (used by `todos export` command + `todos` exporter)
// ---------------------------------------------------------------------------

/** Parse presentation flags in the same order for sync and standalone export. */
function readExportPresentation(options: Record<string, unknown>) {
  return {
    todoTxtMapping: readTodoTxtMapping(options),
    groupBy: readGroupBy(options),
    sort: readSort(options),
    metadata: readBoolOption(options, "metadata", "include-metadata", "includeMetadata"),
    priorityMap: readPriorityMap(options),
    reverse: readBoolOption(options, "reverse"),
  };
}

interface TodoExportOptions extends TodoRuntime {
  statusFilter?: string;
  typeFilter?: string;
  pmRoot: string;
  /** Output format: markdown (default), todotxt, tasklist, todojson, jsonl, or checkbox. */
  format?: TodoExportFormat;
  /** Explicit todo.txt serialization policy. */
  todoTxtMapping?: TodoTxtMapping;
  /** Section grouping for markdown/tasklist: status (default) | sprint | type. */
  groupBy?: string;
  /** Optional ordering applied after filtering: priority | deadline | title. */
  sort?: "priority" | "deadline" | "title";
  /** Include parseable priority/deadline tokens in markdown/tasklist output. */
  metadata?: boolean;
  /** Priority-rendering scheme for markdown/tasklist metadata tokens. */
  priorityMap?: PriorityMapScheme;
  /** Reverse the final item order. With --sort this produces descending order;
   * without --sort it reverses pm's native list order. */
  reverse?: boolean;
}

/**
 * Apply the export `--sort` and `--reverse` ordering to a list of pm items.
 * Pure: returns a new array, never mutates the input. `--sort` orders ascending
 * (priority 0 first, earliest deadline first, alphabetical title); `--reverse`
 * then flips the order. The two flags compose: `--sort priority --reverse`
 * yields lowest-priority first. Without a sort key, reverse simply flips pm's
 * native `list-all` order. The input array is never returned or mutated.
 */
export function applyExportOrder(
  items: PmItem[],
  sort: "priority" | "deadline" | "title" | undefined,
  reverse: boolean | undefined,
): PmItem[] {
  const out = sort ? sortItems(items, sort) : [...items];
  if (reverse) out.reverse();
  return out;
}

/** Fetch + filter proven-complete pm items via canonical `pm list --all`. */
async function fetchPmItems(opts: TodoExportOptions): Promise<PmItem[]> {
  let items = await readCompletePmItems(opts.client, "the TODO export");
  if (opts.statusFilter) items = items.filter((i) => i.status === opts.statusFilter);
  const typeFilter = canonicalTodoType(opts.typeFilter, opts.itemTypes);
  if (typeFilter) items = items.filter((i) => canonicalTodoType(i.type, opts.itemTypes) === typeFilter);
  return applyExportOrder(items, opts.sort, opts.reverse);
}

/**
 * Render the default-markdown TODO export. Kept byte-identical to the original
 * (the `# TODO` header, export-timestamp comment, `## Open`/`## Done` sections,
 * and the `[type]` annotation on open items) so existing behaviour is stable.
 * This is the path used when no `--group-by` (or `--group-by status`) is set.
 */
export function renderDefaultMarkdown(items: PmItem[], nowIso: string, metadata = false, priorityMap: PriorityMapScheme = "number", registry: RuntimeStatusRegistry = DEFAULT_STATUS_REGISTRY): string {
  const lines: string[] = [
    "# TODO",
    "",
    exportMark(nowIso),
    "",
  ];

  const openItems = items.filter(
    (i) => !isTerminalStatus(i.status, registry),
  );
  const closedItems = items.filter((i) => isTerminalStatus(i.status, registry));

  if (openItems.length > 0) {
    lines.push("## Open", "");
    for (const item of openItems) {
      const meta = metadata ? markdownMetadataSuffix(item, priorityMap) : "";
      const typeTag = item.type ? ` [${item.type}]` : "";
      lines.push(`- [ ] ${item.title}${meta}${typeTag} <!-- ${item.id} -->`);
    }
    lines.push("");
  }

  if (closedItems.length > 0) {
    lines.push("## Done", "");
    for (const item of closedItems) {
      lines.push(`- [x] ${item.title}${metadata ? markdownMetadataSuffix(item, priorityMap) : ""} <!-- ${item.id} -->`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Render grouped markdown for `--group-by sprint|type` (or an explicit
 * `--group-by status`). Each group is a `## <heading>` section of checkboxes
 * carrying the pm id comment for round-trips.
 */
export function renderGroupedMarkdown(items: PmItem[], groupBy: string, nowIso: string, metadata = false, priorityMap: PriorityMapScheme = "number", registry: RuntimeStatusRegistry = DEFAULT_STATUS_REGISTRY): string {
  const lines: string[] = [
    "# TODO",
    "",
    exportMark(nowIso, groupBy),
    "",
  ];
  appendCheckboxGroups(lines, groupItems(items, groupBy, registry), metadata, priorityMap, registry);
  return lines.join("\n");
}

/**
 * Build export output for any supported format. Returns `count: 0` (empty
 * string) when there are no items, matching the original contract.
 */
async function buildTodoMarkdown(opts: TodoExportOptions & { format: TodoExportFormat; priorityMap: PriorityMapScheme }): Promise<{ markdown: string; count: number }> {
  const items = await fetchPmItems(opts);
  if (items.length === 0) return { markdown: "", count: 0 };

  const { format, groupBy, priorityMap } = opts;

  if (format === "todotxt") {
    return { markdown: serializeTodoTxt(items, opts.todoTxtMapping, opts.registry), count: items.length };
  }
  if (format === "todojson") {
    return { markdown: serializePiTodoDetails(items, opts.registry), count: items.length };
  }
  if (format === "jsonl") {
    return { markdown: serializeJsonl(items), count: items.length };
  }
  if (format === "checkbox") {
    return { markdown: renderCheckboxMarkdown(items, opts.metadata, priorityMap, opts.registry), count: items.length };
  }
  if (format === "tasklist") {
    const list = renderTaskList(items, groupBy ?? "status", opts.metadata, priorityMap, opts.registry);
    // GitHub does not show the mark, but a later import needs it.
    return { markdown: `${exportMark(undefined, groupBy)}\n\n${list}`, count: items.length };
  }
  // markdown
  if (groupBy && groupBy !== "status") {
    return { markdown: renderGroupedMarkdown(items, groupBy, new Date().toISOString(), opts.metadata, priorityMap, opts.registry), count: items.length };
  }
  return { markdown: renderDefaultMarkdown(items, new Date().toISOString(), opts.metadata, priorityMap, opts.registry), count: items.length };
}

// ---------------------------------------------------------------------------
// Extension
// ---------------------------------------------------------------------------

/**
 * Local stand-in for the SDK's `defineExtension` identity helper.
 *
 * Declared here rather than imported so this package keeps a type-only
 * dependency on `@unbrained/pm-cli` and adds no runtime module edge. The
 * generic constraint is the SDK's own, so the extension object is contract-
 * checked against {@link ExtensionModule} exactly as the imported helper would.
 */
const defineExtension = <TModule extends ExtensionModule>(module: TModule): TModule => module;

export default defineExtension({
  name: "pm-todos",
  version: "2027.1.2",

  activate(api: ExtensionApi) {
    api.registerCommand({
      name: "todos hierarchy",
      description: "Export, preview or apply reviewed native relations from marked checklist indentation.",
      arguments: [{ name: "action", required: true, description: "export | preview | apply" }],
      flags: [
        { long: "--selection", value_name: "path", description: "JSON array of canonical item IDs (export only)" },
        { long: "--file", value_name: "path", description: "Marked Markdown checklist" },
        { long: "--session", value_name: "path", description: "Unchanged revision baseline JSON" },
        { long: "--relation", value_name: "kind", description: "parent (default) | blocked_by (export only)" },
      ],
      run: runTodoHierarchyCommand,
    });
    api.registerCommand({
      name: "todos sources",
      description: "Export, preview or atomically apply row ownership across explicitly selected todo.txt files.",
      arguments: [{ name: "action", required: true, description: "export | preview | apply" }],
      flags: [
        { long: "--selection", value_name: "path", description: "Explicit source-to-ID JSON selection (export only)" },
        { long: "--manifest", value_name: "path", description: "Immutable source manifest JSON" },
        { long: "--directory", value_name: "path", description: "Directory for the selected editing files" },
      ],
      run: runTodoSourceCommand,
    });
    api.registerCommand({
      name: "todos watch",
      description: "Propose stable edits from one authorized session todo.txt file; never apply them.",
      flags: [
        { long: "--file", value_name: "path", description: "Authorized session todo.txt file" },
        { long: "--session", value_name: "path", description: "Original baseline JSON sidecar" },
        { long: "--spool", value_name: "path", description: "Durable proposal directory outside the tracker" },
        { long: "--follow", description: "Poll until SIGINT/SIGTERM; emit compact NDJSON receipts" },
        { long: "--stable-ms", value_name: "ms", description: "Identical sample window (default 500)" },
        { long: "--poll-ms", value_name: "ms", description: "Polling interval (default 100)" },
        { long: "--max-bytes", value_name: "count", description: "Source byte limit (default 1048576)" },
        { long: "--max-changes", value_name: "count", description: "Changes per proposal (default 100)" },
        { long: "--max-pending", value_name: "count", description: "Queue length limit (default 20)" },
      ],
      run: runTodoWatchCommand,
    });
    api.registerCommand({
      name: "todos session",
      description: "Export, preview or apply conflict-aware todo.txt editing sessions.",
      arguments: [{ name: "action", required: true, description: "export | preview | apply" }],
      flags: [
        { long: "--file", value_name: "path", description: "Editable todo.txt file" },
        { long: "--session", value_name: "path", description: "Baseline JSON sidecar" },
      ],
      async run(ctx: CommandHandlerContext) {
        const action = ctx.args[0];
        const file = readStringOption(ctx.options, "file");
        const sidecar = readStringOption(ctx.options, "session");
        if (!file || !sidecar || resolve(file) === resolve(sidecar) || !["export", "preview", "apply"].includes(action)) {
          throw new CommandError("Use pm todos session export|preview|apply --file todo.txt --session baseline.json (distinct files).", EXIT_CODE.USAGE);
        }
        if (action === "export") {
          if (existsSync(file) || existsSync(sidecar)) throw new CommandError("Session output already exists; choose fresh text and sidecar filenames.", EXIT_CODE.USAGE);
          const result = await exportTodoEditingSession(ctx.pm_root);
          // Exclusive creation protects existing editing work from accidental export.
          const created: string[] = [];
          try {
            for (const [path, content] of [[sidecar, JSON.stringify(result.session)], [file, result.text]]) {
              const descriptor = openSync(path, "wx");
              created.push(path);
              try { writeFileSync(descriptor, content); }
              finally { closeSync(descriptor); }
            }
          } catch (error) {
            // Remove only outputs created by this attempt, including partial writes.
            for (const path of created.reverse()) { try { unlinkSync(path); } catch {} }
            throw error;
          }
          return { ok: true, exported: result.session.entries.length, digest: result.session.digest };
        }
        let session: unknown;
        try { session = JSON.parse(readUtf8(sidecar)); }
        catch (error) {
          if (error instanceof NotUtf8Error) throw new CommandError(`Cannot read session JSON: ${error.message}`, EXIT_CODE.USAGE);
          throw new CommandError("Cannot read session JSON; export a new baseline sidecar.", EXIT_CODE.USAGE);
        }
        let text: string;
        try { text = readUtf8(file); }
        catch (error) {
          if (error instanceof NotUtf8Error) throw new CommandError(`Cannot read session todo.txt: ${error.message}`, EXIT_CODE.USAGE);
          throw new CommandError("Cannot read session todo.txt; restore the editing file or export a new session.", EXIT_CODE.USAGE);
        }
        const result = await applyTodoEditingSession(ctx.pm_root, session, text, { author: await resolveTodoCommandAuthor(ctx), dryRun: action === "preview" });
        if (!result.ok) process.exitCode = EXIT_CODE.GENERIC_FAILURE;
        return result;
      },
    });

    api.registerCommand({
      name: "todos recur",
      description: "Preview or explicitly apply one weekly todo.txt occurrence (disabled without --dialect).",
      arguments: [
        { name: "action", required: true, description: "preview | apply" },
        { name: "id", required: true, description: "Completed fidelity todo.txt item id" },
      ],
      flags: [
        { long: "--dialect", value_name: "name", description: "Opt in with todotxt-weekly-v1" },
        { long: "--timezone", value_name: "policy", description: "floating only; date-only calendars, no DST conversion" },
        { long: "--expected-revision", value_name: "hash", description: "Source revision returned by preview (required to apply)" },
        { long: "--expected-target-revision", value_name: "hash", description: "Successor revision returned by preview (required to reschedule)" },
      ],
      async run(ctx: CommandHandlerContext) {
        if (!["preview", "apply"].includes(ctx.args[0])) throw new CommandError("Use pm todos recur preview|apply <id>; preview first and pass its --expected-revision to apply.", EXIT_CODE.USAGE);
        const input = { id: ctx.args[1], dialect: readStringOption(ctx.options, "dialect"), timezone: readStringOption(ctx.options, "timezone"), expectedRevision: readStringOption(ctx.options, "expected-revision", "expectedRevision"), expectedTargetRevision: readStringOption(ctx.options, "expected-target-revision", "expectedTargetRevision") };
        const result = ctx.args[0] === "preview" || input.dialect === undefined
          ? await previewTodoOccurrence(ctx.pm_root, input)
          : await applyTodoOccurrence(ctx.pm_root, input, { author: await resolveTodoCommandAuthor(ctx) });
        if (!result.ok) process.exitCode = EXIT_CODE.GENERIC_FAILURE;
        return result;
      },
    });

    api.registerItemFields(TODO_ITEM_FIELDS);

    // -----------------------------------------------------------------------
    // Command: pm todos validate <file>
    // -----------------------------------------------------------------------
    api.registerCommand({
      name: "todos validate",
      description:
        "Parse a TODO file and report problems (unparseable checkbox lines, " +
        "out-of-range priorities, malformed due dates) WITHOUT importing. " +
        "Exits non-zero when structural errors are found.",
      intent: "validate a markdown or todo.txt TODO file without importing",
      examples: [
        "pm todos validate TODO.md",
        "pm todos validate todo.txt --format todotxt",
        "pm todos validate todo-state.json --format todojson",
        "pm todos validate backlog.jsonl --format jsonl",
        "pm todos validate TODO.md --format checkbox --json",
        "pm todos validate TODO.md --json",
      ],
      flags: [
        { long: "--format", value_name: "fmt", description: "File format: markdown (default) | todotxt | todojson | jsonl | checkbox" },
        // `--json` is a host-owned global flag: do not redeclare it (the host
        // rejects the registration); read it from ctx.global instead.
      ],
      async run(ctx: CommandHandlerContext) {
        const format = readImportFormat(ctx.options);
        // `--json` is a host-owned global flag; read it from ctx.global.
        const asJson = ctx.global?.json === true;
        const filePath = ctx.args[0] as string | undefined;
        if (!filePath) {
          throw new CommandError(
            "Usage: pm todos validate <file> [--format markdown|todotxt|todojson|jsonl|checkbox] [--json]",
            EXIT_CODE.USAGE,
          );
        }

        const content = readTodoFile(filePath, "Failed to read file", true);

        const { issues, taskCount } = validateTodoFile(content, format);
        const errors = issues.filter((i) => i.severity === "error");
        const warnings = issues.filter((i) => i.severity === "warning");

        // Always echo a human-readable summary to stderr (stderr survives a
        // throw, unlike stdout, so this stays visible even when we exit non-zero
        // on structural errors). Under --json the full report — including the
        // structured `issues` array — is returned and rendered by the runtime as
        // JSON on stdout; for the error case the non-zero exit + this stderr
        // summary signal invalidity (the runtime discards a throwing handler's
        // stdout, so we deliberately do not duplicate JSON there).
        for (const issue of issues) {
          const where = issue.line > 0 ? `line ${issue.line}` : "file";
          console.error(`  [${issue.severity}] ${where}: ${issue.message}` + (issue.text ? `  >> ${issue.text}` : ""));
        }
        console.error(`Validated ${taskCount} task(s): ${errors.length} error(s), ${warnings.length} warning(s).`);

        if (errors.length > 0) {
          throw new CommandError(`${errors.length} structural error(s) found in ${filePath}`, EXIT_CODE.GENERIC_FAILURE);
        }
        const report = { file: resolve(filePath), format, taskCount, errors: errors.length, warnings: warnings.length };
        return asJson ? { ...report, issues } : report;
      },
    });

    // -----------------------------------------------------------------------
    // Command: pm todos context
    // -----------------------------------------------------------------------
    api.registerCommand({
      name: "todos context",
      description:
        "Return a compact TODO workspace context snapshot (counts + focused " +
        "items) optimized for agent prompts and low-token handoffs.",
      intent: "summarize actionable TODO context for agents without exporting full files",
      examples: [
        "pm todos context",
        "pm todos context --status open --sort priority",
        "pm todos context --type Task --limit 10",
        "pm todos context --include-tags",
      ],
      flags: [
        { long: "--status", value_name: "status", description: "Filter items by status before summarizing" },
        { long: "--type", value_name: "type", description: "Filter items by type before summarizing" },
        { long: "--sort", value_name: "key", description: "Focus order: priority | deadline | title (default: triage)" },
        { long: "--limit", value_name: "n", description: "Max focus rows in output (1-200, default: 20)" },
        { long: "--include-tags", description: "Include tags on focus rows (off by default for token efficiency)" },
      ],
      async run(ctx: CommandHandlerContext) {
        const statusFilter = readStringOption(ctx.options, "status");
        const typeFilter = readStringOption(ctx.options, "type");
        const sort = readSort(ctx.options);
        const limit = readBoundedIntOption(ctx.options, {
          key: "limit",
          label: "--limit",
          min: 1,
          max: 200,
          defaultValue: 20,
        });
        const includeTags = readBoolOption(ctx.options, "include-tags", "includeTags");

        const items = await fetchPmItems({
          ...await todoRuntime(ctx),
          statusFilter,
          typeFilter,
          pmRoot: ctx.pm_root,
          sort,
        });
        const snapshot = buildTodoContextSnapshot(items, {
          limit,
          sort,
          includeTags,
          statusFilter,
          typeFilter,
        });
        console.error(`Context snapshot: ${snapshot.totalMatched} matched item(s), ${snapshot.focusCount} focus row(s).`);
        return snapshot;
      },
    });

    // -----------------------------------------------------------------------
    // Command: pm todos sync <file>
    //
    // Bidirectional reconciliation: import file changes into the pm store
    // (upserting onto existing items so re-syncing does not duplicate), then
    // write a fresh export of the reconciled pm state back to the SAME file so
    // pm-side changes (ids, statuses, priorities, deadlines) flow back. The
    // net effect is that file and pm store converge to the same state.
    //
    // Sync always upserts (the import half is meaningless without it). It
    // supports every round-trippable format (markdown, todotxt, todojson,
    // jsonl, checkbox). `tasklist` is export-only and rejected.
    // -----------------------------------------------------------------------
    api.registerCommand({
      name: "todos sync",
      description:
        "Bidirectionally sync a TODO file with the pm store: import file " +
        "changes (upsert, no duplicates) and write the reconciled pm state " +
        "back to the file so ids/statuses round-trip.",
      intent: "bidirectionally sync a markdown/todo.txt/todojson/jsonl/checkbox file with pm items",
      examples: [
        "pm todos sync TODO.md",
        "pm todos sync todo.txt --format todotxt",
        "pm todos sync todo-state.json --format todojson",
        "pm todos sync backlog.jsonl --format jsonl --filter status=open",
        "pm todos sync TODO.md --format checkbox --metadata --priority-map letter",
      ],
      arguments: [
        { name: "file", required: false, description: "Path to the TODO file to sync (or use --file)" },
      ],
      flags: [
        todoFileFlag("file"),
        todoFileFlag("format"),
        todoFileFlag("mapping"),
        { long: "--type", value_name: "type", description: "Item type for newly created items (default: Task)" },
        { long: "--closed-as", value_name: "status", description: "Status for checked items (default: closed)" },
        { long: "--status", value_name: "status", description: "Status for open/unchecked items (default: open)" },
        { long: "--priority", value_name: "n", description: "Priority 0-4; overrides markers inferred from text" },
        { long: "--tags", value_name: "csv", description: "Comma-separated extra tags added to every imported item" },
        { long: "--section", value_name: "name", description: "Only sync the named markdown section" },
        { long: "--section-tags", description: "Derive tags from markdown section headings (default; pass --no-section-tags to disable)" },
        { long: "--group-by", value_name: "field", description: "Section the re-export by status (default) | sprint | type (markdown/tasklist only)" },
        { long: "--metadata", description: "Include (pN)/(A)..(E) and due:YYYY-MM-DD tokens in markdown/tasklist re-export" },
        { long: "--priority-map", value_name: "scheme", description: "Priority token scheme for markdown/tasklist re-export: number (default) | letter" },
        { long: "--filter", value_name: "expr", description: "Filter items by status/type in both import and re-export (e.g. status=open,type=Task)" },
        { long: "--sort", value_name: "key", description: "Sort the re-export by priority | deadline | title" },
        { long: "--reverse", description: "Reverse the final re-export order; with --sort this produces descending order" },
        { long: "--allow-empty", description: "Allow sync to replace a non-empty file with an empty export" },
        { long: "--dry-run", description: "Report what would change without writing to pm or the file" },
        // `--json` is a host-owned global flag: do not redeclare it (the host
        // rejects the registration); read it from ctx.global instead.
      ],
      async run(ctx: CommandHandlerContext) {
        const fileArg = (ctx.args && ctx.args[0]) as string | undefined;
        const fileOpt = readStringOption(ctx.options, "file");
        if (!fileArg && !fileOpt) {
          throw new CommandError(
            "Usage: pm todos sync <file> [--format markdown|todotxt|todojson|jsonl|checkbox] [--dry-run]",
            EXIT_CODE.USAGE,
          );
        }
        const filePath = resolve((fileArg ?? fileOpt) as string);

        // A single --format drives both directions. `tasklist` is export-only
        // (no import grammar), so reject it explicitly with a clear message.
        const formatRaw = readStringOption(ctx.options, "format");
        if (formatRaw && isTaskListFormat(formatRaw)) {
          throw new CommandError(
            "todos sync does not support --format tasklist (tasklist is export-only; use markdown, todotxt, todojson, jsonl, or checkbox)",
            EXIT_CODE.USAGE,
          );
        }
        const importFormat = readImportFormat(ctx.options);
        const exportFormat: TodoExportFormat =
          importFormat === "checkbox" ? "checkbox" : importFormat;

        const itemOptions = readImportItemOptions(ctx.options);
        const dryRun = readBoolOption(ctx.options, "dry-run", "dryRun");
        const allowEmpty = readBoolOption(ctx.options, "allow-empty", "allowEmpty");
        // In sync, --status maps unchecked source rows and --type supplies the
        // default type for newly created items. Only --filter selects rows;
        // otherwise those import options would silently erase unrelated items
        // during the re-export half.
        const syncFilter = parseFilterExpression(readStringOption(ctx.options, "filter"));

        // Preserve the original bytes for the destructive-empty guard below.
        // The syntax gate still runs before any pm-store write.
        const originalContent = readTodoFile(filePath, "Failed to read sync file");
        preflightValidateImportFiles([filePath], importFormat);

        const runtime = await todoRuntime(ctx);
        const importResult = await runTodoImport({
          ...runtime,
          files: [filePath],
          ...itemOptions,
          dryRun,
          pmRoot: ctx.pm_root,
          format: importFormat,
          todoTxtMapping: readTodoTxtMapping(ctx.options),
          upsert: true,
          statusFilter: syncFilter?.status,
          typeFilter: syncFilter?.type,
        });

        // Read the dropped report BEFORE the re-export. The import half has
        // already mutated the pm store by this point, so the record of which
        // lines were lost is the only thing standing between the user and a
        // silent partial write. `buildTodoMarkdown` reads pm and parses JSON,
        // both of which can throw; letting it run first meant a re-export
        // failure propagated a bare error and took the dropped report with it,
        // leaving the store modified and no record of what was dropped.
        const droppedLines = importResult.dropped;

        // Re-export the reconciled pm state back to the same file. The export
        // honours --filter/--group-by/--metadata/--priority-map so the written
        // file matches the user's preferred layout. Under --dry-run nothing is
        // written to pm or disk; the export is computed only to report the
        // post-sync row count.
        let reexport: string;
        let exportCount: number;
        try {
          ({ markdown: reexport, count: exportCount } = await buildTodoMarkdown({
            ...runtime,
            statusFilter: syncFilter?.status,
            typeFilter: syncFilter?.type,
            pmRoot: ctx.pm_root,
            format: exportFormat,
            ...readExportPresentation(ctx.options),
          }));
        } catch (error) {
          // With nothing dropped there is no report to protect, so the export
          // failure is the whole story and propagates unchanged. With lines
          // dropped, the report outranks the export error: the file is left
          // untouched either way, but only this path tells the user which lines
          // the store is now missing.
          if (droppedLines.length === 0) throw error;
          const reason = thrownMessage(error);
          console.error(
            `sync: imported ${importResult.imported}, updated ${importResult.updated}, but DROPPED ${droppedLines.length} item(s), and the re-export then failed (${reason}); NOT writing ${filePath} (see the 'dropped' field for file/line/reason).`,
          );
          return withDroppedReport(
            {
              file: filePath,
              format: importFormat,
              imported: importResult.imported,
              updated: importResult.updated,
              skipped: importResult.skipped,
              reexported: 0,
              dryRun,
              reexport_error: reason,
            },
            droppedLines,
          );
        }

        const result = {
          file: filePath,
          format: importFormat,
          imported: importResult.imported,
          updated: importResult.updated,
          skipped: importResult.skipped,
          reexported: exportCount,
          dryRun,
          ...(importResult.leftOut.length > 0 ? { left_out: importResult.leftOut } : {}),
        };

        if (dryRun) {
          console.error(
            `[dry-run] sync ${filePath}: import ${importResult.imported}, update ${importResult.updated}, skip ${importResult.skipped}, re-export ${exportCount} item(s).`,
          );
          return withDroppedReport({ ...result, previews: importResult.previews }, droppedLines);
        }

        // If the import half dropped any line, the pm store now holds a subset
        // of the file. Re-exporting that subset back over the file would
        // SILENTLY DELETE the dropped lines (the exact data-loss this command
        // must never cause), so refuse the write, report every dropped line on
        // the normal output path, and exit non-zero. The original file bytes
        // are preserved so the user can fix the cause and re-run. This guard
        // runs BEFORE the empty-result refusal: a drop is the primary
        // diagnosis, and an empty export caused entirely by drops must not be
        // misreported as a bare "refusing to replace non-empty file" error.
        if (droppedLines.length > 0) {
          console.error(
            `sync: imported ${importResult.imported}, updated ${importResult.updated}, but DROPPED ${droppedLines.length} item(s); NOT writing ${filePath} to avoid losing them (see the 'dropped' field for file/line/reason).`,
          );
          return withDroppedReport(result, droppedLines);
        }
        // The file still names what the tracker did not take. Writing it anew would delete that.
        if (importResult.leftOut.length > 0) {
          console.error(
            `sync: imported ${importResult.imported}, updated ${importResult.updated}; NOT writing ${filePath}, because the tracker did not take everything in it (see 'left_out').`,
          );
          process.exitCode = EXIT_CODE.GENERIC_FAILURE;
          return { ...result, exit_code: EXIT_CODE.GENERIC_FAILURE };
        }

        if (exportCount === 0 && originalContent.trim() !== "" && !allowEmpty) {
          throw new CommandError(
            `Refusing to replace non-empty ${filePath} with an empty sync result. ` +
              "Broaden/remove --filter, or pass --allow-empty to clear the file intentionally.",
            EXIT_CODE.USAGE,
          );
        }

        // An empty write is allowed for an already-empty file or when the user
        // explicitly acknowledges the destructive result with --allow-empty.
        writeFileSync(filePath, reexport, "utf-8");
        if (exportCount === 0) {
          console.error(`sync: imported ${importResult.imported} item(s); cleared ${filePath} because no items remain.`);
        } else {
          console.error(
            `sync: imported ${importResult.imported}, updated ${updatedPhrase(importResult.updated, importResult.unchanged)}, skipped ${importResult.skipped}; wrote ${exportCount} item(s) back to ${filePath}.`
          );
        }
        return result;
      },
    });

    // -----------------------------------------------------------------------
    // Importer: todos  (native `pm import todos` pipeline)
    //
    // Driven by options (config-driven import). Accepts the same knobs as the
    // command: `file`, `glob`, `section`, `closed-as`, `type`, `priority`,
    // `tags`. Reuses the shared import core so behaviour stays identical.
    // -----------------------------------------------------------------------
    // NOTE: registering the importer under the name "todos" makes the pm
    // runtime route `pm todos import` through THIS handler (the action contract
    // shadows the like-named registerCommand). So this handler is the single
    // source of truth for `pm todos import` and must accept the positional file
    // argument (`ctx.args[0]`) exactly as the command did — otherwise the
    // existing CLI usage would silently break.
    /** Import through the native file/glob pipeline for both registered names. */
    const importTodos = async (ctx: ImportExportContext) => {
      const dryRun = readBoolOption(ctx.options, "dry-run", "dryRun");
      const { files, glob } = resolveTodoImportInputs(ctx);
      if (glob) {
        if (files.length === 0) {
          throw new CommandError(`No files matched glob: ${glob}`, EXIT_CODE.NOT_FOUND);
        }
        console.error(`Matched ${files.length} file(s) for glob '${glob}'.`);
      } else if (files.length === 0) {
        throw new CommandError(
          "Usage: pm todos import <file> [--glob <pattern>] [--section <name>] [--closed-as <status>] [--dry-run]",
          EXIT_CODE.USAGE,
        );
      }

      const itemOptions = readImportItemOptions(ctx.options);
      const format = readImportFormat(ctx.options);
      const upsert = readBoolOption(ctx.options, "upsert") || format === "todojson";
      const importFilter = parseFilterExpression(readStringOption(ctx.options, "filter"));

      // Fail-fast syntax gate: this importer is the real `pm todos import` path
      // (the action contract shadows the like-named command). Validate every
      // file before any pm-store write so malformed input aborts immediately
      // with a clear error and leaves the store untouched.
      preflightValidateImportFiles(files, format);

      const { imported, skipped, updated, unchanged, previews, dropped, leftOut } = await runTodoImport({
        ...await todoRuntime(ctx),
        files,
        ...itemOptions,
        dryRun,
        pmRoot: ctx.pm_root,
        format,
        todoTxtMapping: readTodoTxtMapping(ctx.options),
        upsert,
        statusFilter: importFilter?.status,
        typeFilter: importFilter?.type,
      });

      if (imported === 0 && skipped === 0 && updated === 0) {
        console.error("No TODO items found.");
        return { imported: 0, skipped: 0 };
      }

      if (dryRun) {
        const updPart = upsert ? `, update ${updated}` : "";
        console.error(`[dry-run] Would import ${imported}${updPart} TODO item(s), skip ${skipped}.`);
        return { dryRun: true, wouldImport: imported, wouldUpdate: updated, wouldSkip: skipped, previews, ...(leftOut.length > 0 ? { left_out: leftOut } : {}) };
      }

      const droppedLines = dropped;
      // A partial import (some lines rejected by pm) must NOT exit 0. The
      // per-line `dropped` report travels in the structured result so it reaches
      // the normal output path (stdout), and `withDroppedReport` sets the
      // non-zero process exit code. The stderr line repeats the count so a
      // human scanning the terminal also sees it next to the import summary.
      if (droppedLines.length > 0) {
        console.error(
          `Imported ${imported}${upsert ? `, updated ${updatedPhrase(updated, unchanged)}` : ""}, but DROPPED ${droppedLines.length} item(s) (see the 'dropped' field for file/line/reason).`,
        );
      } else {
        const updPart = upsert ? `, updated ${updatedPhrase(updated, unchanged)}` : "";
        console.error(`Imported ${imported}${updPart} TODO item(s), skipped ${skipped}.`);
      }
      const base = { ...(upsert ? { imported, updated, skipped } : { imported, skipped }), ...(leftOut.length > 0 ? { left_out: leftOut } : {}) };
      return withDroppedReport(base, droppedLines);
    };
    /** Shared CLI input contract for native and legacy TODO imports. */
    const importContract = {
      // Declare the same file argument + flag contracts the handler already
      // reads (ctx.args[0], ctx.options.*). Without them the derived
      // `pm todos import` command rejects the positional file ("too many
      // arguments") and every option ("unknown option"), even though the
      // handler supports them — mirroring the working `todos sync` command.
      description:
        "Import TODO items from a markdown/todo.txt/todojson/jsonl/checkbox file into the pm store.",
      intent: "import a markdown/todo.txt/todojson/jsonl/checkbox file into pm items",
      examples: [
        "pm todos import TODO.md",
        "pm todos import backlog.jsonl --format jsonl --upsert",
        "pm todos import todo.txt --format todotxt --status open",
        "pm todos import --glob 'docs/**/*.todo.md' --dry-run",
      ],
      arguments: [
        { name: "file", required: false, description: "Path to the TODO file to import (or use --file/--glob)" },
      ],
      flags: [
        todoFileFlag("file"),
        { long: "--glob", value_name: "pattern", description: "Import every file matching this glob pattern" },
        todoFileFlag("format"),
        todoFileFlag("mapping"),
        { long: "--type", value_name: "type", description: "Item type for newly created items (default: Task)" },
        { long: "--closed-as", value_name: "status", description: "Status for checked/closed items (default: closed)" },
        { long: "--status", value_name: "status", description: "Status for open/unchecked items (default: open)" },
        { long: "--priority", value_name: "n", description: "Priority 0-4; overrides markers inferred from text" },
        { long: "--section", value_name: "name", description: "Only import the named markdown section" },
        { long: "--section-tags", description: "Derive tags from markdown section headings (default; pass --no-section-tags to disable)" },
        { long: "--tags", value_name: "csv", description: "Comma-separated extra tags added to every imported item" },
        { long: "--filter", value_name: "expr", description: "Only import rows matching status/type (e.g. status=open,type=Task)" },
        { long: "--upsert", description: "Update existing items in place instead of skipping duplicates" },
        { long: "--dry-run", description: "Report what would change without writing to pm" },
      ],
    } satisfies ImportExportRegistrationOptions;
    api.registerImporter("todos", importTodos, importContract);

    // -----------------------------------------------------------------------
    // Exporter: todos  (native `pm export todos` pipeline)
    //
    // Mirrors the `todos export` command so markdown is a first-class
    // import/export pair. Writes to `--output` or prints to stdout.
    // -----------------------------------------------------------------------
    api.registerExporter("todos", async (ctx: ImportExportContext) => {
      const outputPath = readStringOption(ctx.options, "output");
      const filter = readExportFilter(ctx.options);
      const { markdown, count } = await buildTodoMarkdown({
        ...await todoRuntime(ctx),
        statusFilter: filter.status,
        typeFilter: filter.type,
        pmRoot: ctx.pm_root,
        format: readExportFormat(ctx.options),
        ...readExportPresentation(ctx.options),
      });

      if (count === 0) {
        console.error("todos: no items found.");
        return { exported: 0 };
      }

      if (outputPath) {
        const absolutePath = resolve(outputPath);
        writeFileSync(absolutePath, markdown, "utf-8");
        console.error(`todos: wrote ${count} item(s) to ${absolutePath}`);
        return { exported: count, file: absolutePath };
      }

      return { exported: count, markdown };
    }, {
      // Declare the flag contracts the handler already reads so the derived
      // `pm todos export` command accepts them (parity with `todos sync`).
      description:
        "Export pm items to a markdown/todo.txt/tasklist/todojson/jsonl/checkbox TODO file.",
      intent: "export pm items to a markdown/todo.txt/tasklist/todojson/jsonl/checkbox file",
      examples: [
        "pm todos export --output TODO.md",
        "pm todos export --format jsonl --output backlog.jsonl",
        "pm todos export --status open --sort priority --reverse",
      ],
      flags: [
        { long: "--output", value_name: "path", description: "Write the export to this file (default: stdout)" },
        { long: "--format", value_name: "fmt", description: "Output format: markdown (default), todotxt, tasklist, todojson, jsonl, or checkbox" },
        todoFileFlag("mapping"),
        { long: "--status", value_name: "status", description: "Only export items with this status" },
        { long: "--type", value_name: "type", description: "Only export items of this type" },
        { long: "--filter", value_name: "expr", description: "Only export items matching status/type (e.g. status=open,type=Task)" },
        { long: "--group-by", value_name: "field", description: "Section the export by status (default) | sprint | type" },
        { long: "--sort", value_name: "key", description: "Sort the export by priority | deadline | title" },
        { long: "--metadata", description: "Include (pN)/(A)..(E) and due:YYYY-MM-DD tokens in markdown/tasklist output" },
        { long: "--priority-map", value_name: "scheme", description: "Priority token scheme for --metadata: number (default) | letter" },
        { long: "--reverse", description: "Reverse the final export order (composes with --sort)" },
      ],
    });

    // -----------------------------------------------------------------------
    // Importer: todos-import  (legacy alias — retained for backward compat)
    // -----------------------------------------------------------------------
    api.registerImporter("todos-import", importTodos, importContract);

    // -----------------------------------------------------------------------
    // Preflight: fail-fast syntax gate for `pm todos import`
    //
    // This registers the SDK preflight override (manifest capability
    // "preflight"). It is scoped to the import path and runs the same up-front
    // syntax validation as the handler-level gate, so malformed input is caught
    // as early as possible in the pipeline.
    //
    // IMPORTANT (runtime fact): the pm runtime's `runPreflightOverride` wraps
    // this callback in a try/catch and SWALLOWS a thrown error (it merely emits
    // a `preflight_override_failed` warning and continues). So a throw here can
    // NOT by itself abort the command. The authoritative fail-fast enforcement
    // therefore lives inside the import handler/importer
    // (`preflightValidateImportFiles`), which runs as the command action where a
    // thrown CommandError DOES produce a clean non-zero exit before any
    // pm-store write. This override is the documented, scoped preflight surface
    // and a best-effort early check; it returns a pass-through decision so it
    // never changes the runtime's gate behaviour.
    //
    // Ownership is declared STATICALLY via `commands` so the HOST scopes
    // dispatch. An unscoped registration is owned by every command, so pm
    // invokes it on every command and the callback body is the only thing
    // stopping it from acting. Declaring the command here means the override is
    // invoked only for `todos import` — which is what the previous runtime
    // `ctx.command` guard enforced dynamically, and why that guard is now gone.
    //
    // This is about dispatch only. It does NOT change the `pm health`
    // `extension_preflight_override_collision` warnings: that check does not
    // inspect declared ownership, so it reports the same pairwise clique over
    // every extension registering a preflight, scoped or not. Verified before
    // and after this change; filed upstream as unbraind/pm-cli#971.
    // -----------------------------------------------------------------------
    api.registerPreflight({
      commands: ["todos import"],
      run: (ctx: PreflightOverrideContext) => {
        const d = ctx?.decision ?? {};
        const passthrough = {
          enforce_item_format_gate: d.enforce_item_format_gate ?? true,
          run_preflight_item_format_sync: d.run_preflight_item_format_sync ?? false,
          run_extension_migrations: d.run_extension_migrations ?? true,
          enforce_mandatory_migration_gate: d.enforce_mandatory_migration_gate ?? false,
        };

        // Resolve the input file(s) exactly as the import handler does.
        const { files } = resolveTodoImportInputs(ctx);
        if (files.length === 0) return passthrough; // usage error surfaces in the handler

        const format = readImportFormat(ctx.options ?? {});
        // Best-effort early gate. The handler re-runs (and enforces) the same
        // check, so even though a throw here is swallowed by the runtime, the
        // import still fails fast with no partial write.
        preflightValidateImportFiles(files, format);
        return passthrough;
      },
    });
  },
});
