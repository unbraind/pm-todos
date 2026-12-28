/**
 * What a JSON Lines row says about an item beyond its TODO fields.
 *
 * A row uses pm's own names for texts, plans, evidence, relations and comments.
 * An import writes them with the public SDK options, so pm checks them like any
 * other input. The files, tests and documents linked to an item belong to its
 * repository, and a test is a command to run: they are neither exported nor
 * imported.
 */
import {
  getActiveExtensionRegistrations, ITEM_METADATA_KEY_ORDER,
  type PmClient, type PmUpdateActionOptions, type RuntimeFieldRegistry,
} from "@unbrained/pm-cli/sdk";
import { todoExtensionFieldNames } from "./workspace.ts";

/** One entry of a log. An older file may not name its author or time. */
interface LogEntry { text: string; author?: string; created_at?: string }
/** One typed relation to another item. */
interface Relation { id: string; kind: string; author?: string; created_at?: string }

/** Metadata with one value. The SDK option is the same name in camel case. */
const VALUE_KEYS = [
  "body", "estimated_minutes", "acceptance_criteria", "definition_of_ready", "order", "goal", "objective", "value",
  "impact", "outcome", "why_now", "reviewer", "risk", "confidence", "release", "blocked_reason", "unblock_note",
  "reporter", "severity", "environment", "repro_steps", "resolution", "expected_result", "actual_result",
  "affected_version", "fixed_version", "component", "regression", "customer_impact",
] as const;
/** The logs of an item and the option that adds to each. */
const LOGS = [["comments", "comment"], ["notes", "note"], ["learnings", "learning"]] as const;
/** Values with rules of their own: when the work ended and why, and names of other items. */
const TEXT_KEYS = ["close_reason", "completed_at", "closed_at", "parent", "blocked_by", "source_id"] as const;

/** Details of an item or a row, under the keys of the row. */
export type ItemDetails =
  & Partial<Record<(typeof VALUE_KEYS)[number], string | number | boolean>>
  & Partial<Record<(typeof LOGS)[number][0], LogEntry[]>>
  & Partial<Record<(typeof TEXT_KEYS)[number], string>>
  & { dependencies?: Relation[]; fields?: Record<string, unknown> };

/** Whether a value is an object with keys. */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
/** A string with at least one visible character, or nothing. */
const text = (value: unknown): string | undefined => typeof value === "string" && value.trim() !== "" ? value : undefined;
/** The name of an SDK option for a metadata key or a flag. */
const optionName = (key: string): string => key.replace(/[-_](\w)/g, (_, letter: string) => letter.toUpperCase());
/** An object without the keys that have no value. */
const present = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
/** The value of an option or field as text. */
const asText = (value: unknown): string => typeof value === "string" ? value : JSON.stringify(value);

/** The entries of a list that have the needed text, with author and time when they are known. */
function entries<K extends "text" | "id">(list: unknown, key: K, more: (entry: Record<string, unknown>) => object | undefined = () => ({})) {
  return (Array.isArray(list) ? list : []).flatMap((entry: unknown) => {
    if (!isRecord(entry) || !text(entry[key])) return [];
    const rest = more(entry);
    return rest ? [present({ [key]: entry[key], ...rest, author: text(entry.author), created_at: text(entry.created_at) })] : [];
  });
}

/**
 * Read the details of a row. Values of a wrong type are left out, like those of the other keys.
 *
 * @param row - The JSON object of one line.
 * @returns The details, or nothing when the row has none.
 */
export function readRowDetails(row: Record<string, unknown>): ItemDetails | undefined {
  const details: Record<string, unknown> = {};
  for (const key of VALUE_KEYS) {
    const value = row[key];
    if (text(value) !== undefined || typeof value === "number" || typeof value === "boolean") details[key] = value;
  }
  for (const key of TEXT_KEYS) if (text(row[key])) details[key] = row[key];
  const dependencies = entries(row.dependencies, "id", ({ kind }) => text(kind) ? { kind } : undefined);
  if (dependencies.length > 0) details.dependencies = dependencies;
  for (const [key] of LOGS) {
    const log = entries(row[key], "text");
    if (log.length > 0) details[key] = log;
  }
  if (isRecord(row.fields)) {
    const fields = Object.entries(row.fields).filter(([, value]) => value !== null && value !== "");
    if (fields.length > 0) details.fields = Object.fromEntries(fields);
  }
  return Object.keys(details).length > 0 ? details as ItemDetails : undefined;
}

/**
 * Read the details of a stored item. What pm does not know by itself is a field
 * of the project or of another package, and goes below `fields`.
 *
 * @param item - Complete metadata and body of an item.
 * @returns The details, or nothing when the item has none.
 */
export function readItemDetails(item: Record<string, unknown>): ItemDetails | undefined {
  const own = new Set<string>([...ITEM_METADATA_KEY_ORDER, "body", "kv"]);
  const fields = Object.fromEntries(Object.entries(item).filter(([key]) => !own.has(key) && !key.startsWith("todos_")));
  return readRowDetails({ ...item, fields, source_id: item.todos_source_id });
}

/** Write key=value pairs the way pm reads them. The text comes last: after a backslash at its end, pm would read the next key as part of it. */
const pairs = ({ text: last, ...entry }: { text?: string; [key: string]: unknown }): string =>
  Object.entries(present({ ...entry, text: last })).map(([key, value]) => `${key}="${String(value).replaceAll('"', '\\"')}"`).join(",");

/** What the import knows about the target of a row. */
export interface DetailTarget {
  /** The details that the item has now; none for a new item. */
  existing?: ItemDetails;
  /** The item is finished after this write. */
  terminal: boolean;
  /** The fields that this project declares. */
  fields: RuntimeFieldRegistry;
  /** Report a value that cannot be written here. */
  leaveOut: (what: string, reason: string) => void;
}

/**
 * The SDK options for everything in a row that differs from the item, without its relations.
 *
 * Comments, notes and learnings are only added, never removed. A field that this
 * project does not declare is reported, because pm would refuse the whole item.
 *
 * @param details - The details of the row.
 * @param target - The item and the project that receive them.
 * @returns Options for a create or an update; `field` is always a list.
 */
export function detailOptions(details: ItemDetails, target: DetailTarget): Record<string, unknown> & { field: string[] } {
  const { existing = {}, terminal, fields, leaveOut } = target;
  const options: Record<string, unknown> & { field: string[] } = { field: [] };
  for (const key of VALUE_KEYS) {
    if (details[key] !== undefined && details[key] !== existing[key]) options[optionName(key)] = String(details[key]);
  }
  // A tracker that does not say when the work ended knows at least when the item was closed.
  const ended = details.completed_at ?? details.closed_at;
  if (terminal && ended && ended !== (existing.completed_at ?? existing.closed_at)) options.completedAt = ended;
  for (const [key, option] of LOGS) {
    const missing = (details[key] ?? []).filter((entry) => !(existing[key] ?? []).some((known) => known.text === entry.text
      && (entry.author ?? known.author) === known.author && (entry.created_at ?? known.created_at) === known.created_at));
    if (missing.length > 0) options[option] = missing.map((entry) => pairs({ ...entry }));
  }
  const registered = new Set(todoExtensionFieldNames({ getActiveExtensionRegistrations }));
  for (const [name, value] of Object.entries(details.fields ?? {})) {
    if (JSON.stringify(value) === JSON.stringify(existing.fields?.[name])) continue;
    const field = fields.definitions.find((definition) => definition.metadata_key === name);
    if (field) options[optionName(field.cli_flag)] = Array.isArray(value) ? value.map(asText) : asText(value);
    else if (registered.has(name)) options.field.push(`${name}=${asText(value)}`);
    else leaveOut(`field ${name}`, "this project does not declare it");
  }
  return options;
}

/** The item for a row, and what the row says about its relations. */
export interface RowRelations {
  /** Where the row is, for reports. */
  location: string;
  item: string;
  details: ItemDetails;
  existing?: ItemDetails;
}

/** One relation to write. */
interface Link { what: string; options: Pick<PmUpdateActionOptions, "parent" | "blockedBy" | "dep"> }

/** The relations of a row that its item does not have yet. */
function missingLinks({ details, existing = {} }: RowRelations, resolve: (name: string) => string | undefined, leaveOut: (what: string) => void): Link[] {
  const links: Link[] = [];
  /** Add a relation unless the item has it; a name without an item is reported. */
  const add = (what: string, id: string | undefined, known: boolean, options: (id: string) => Link["options"]): void => {
    if (id === undefined) leaveOut(what);
    else if (!known) links.push({ what, options: options(id) });
  };
  if (details.parent) {
    const id = resolve(details.parent);
    add(`parent ${details.parent}`, id, id === existing.parent, (parent) => ({ parent }));
  }
  for (const { id: name, ...relation } of details.dependencies ?? []) {
    const id = resolve(name), known = (existing.dependencies ?? []).some((entry) => entry.id === id && entry.kind === relation.kind);
    add(`${relation.kind} ${name}`, id, known, (target) => ({ dep: [pairs({ id: target, ...relation })] }));
  }
  if (details.blocked_by) {
    // pm also accepts a reason in words here.
    const id = resolve(details.blocked_by) ?? (/\s/.test(details.blocked_by) ? details.blocked_by : undefined);
    add(`blocked_by ${details.blocked_by}`, id, id === existing.blocked_by, (blockedBy) => ({ blockedBy }));
  }
  return links;
}

/**
 * Write the relations of all rows, once every row has its item.
 *
 * A row can name a later one. pm can also refuse a relation because of another
 * that comes later: an item cannot go below its own child before the child has
 * moved. So refused ones are tried again while at least one more succeeds.
 *
 * @param client - The tracker that receives the relations.
 * @param rows - The items and their rows.
 * @param resolve - Finds the item that a name in the file stands for.
 * @param leaveOut - Reports a relation that was not written.
 */
export async function writeRelations(
  client: Pick<PmClient, "update">, rows: readonly RowRelations[],
  resolve: (name: string) => string | undefined, leaveOut: (row: RowRelations, what: string, reason: string) => void,
): Promise<void> {
  let open = rows.map((row) => ({ row, links: missingLinks(row, resolve, (what) => leaveOut(row, what, "there is no such item here")) }));
  /** Write some relations of an item in one update and return why pm refused it. */
  const refusal = async (item: string, links: readonly Link[]): Promise<string | undefined> => {
    const dep = links.flatMap(({ options }) => options.dep ?? []);
    try {
      await client.update(item, { ...Object.assign({}, ...links.map(({ options }) => options)), ...(dep.length > 0 ? { dep } : {}) });
      return undefined;
    } catch (error: unknown) { return error instanceof Error ? error.message : String(error); }
  };
  for (let before = Infinity; ;) {
    const refused: Array<{ row: RowRelations; link: Link; reason: string }> = [];
    for (const { row, links } of open) {
      if (links.length === 0 || (links.length > 1 && await refusal(row.item, links) === undefined)) continue;
      for (const link of links) {
        const reason = await refusal(row.item, [link]);
        if (reason !== undefined) refused.push({ row, link, reason });
      }
    }
    if (refused.length === 0) return;
    if (refused.length >= before) {
      for (const { row, link, reason } of refused) leaveOut(row, link.what, reason);
      return;
    }
    before = refused.length;
    open = open.map(({ row }) => ({ row, links: refused.filter((entry) => entry.row === row).map(({ link }) => link) }));
  }
}
