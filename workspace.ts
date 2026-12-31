/** Shared native schema context for every direct SDK path in this package. */
import type * as Core from "@unbrained/pm-cli/sdk";
import { readSettings } from "@unbrained/pm-cli/sdk";
import type { CommandHandlerContext, ExtensionApi } from "@unbrained/pm-cli/sdk/authoring";

/** One source of truth for fields emitted and registered by pm-todos. */
export const TODO_ITEM_FIELDS: Parameters<ExtensionApi["registerItemFields"]>[0] = [
  { name: "todos_kv", type: "object", optional: true },
  { name: "todos_todotxt", type: "string", optional: true },
  { name: "todos_creation_date", type: "string", optional: true },
  { name: "todos_completion_date", type: "string", optional: true },
  { name: "todos_source_created_at", type: "string", optional: true },
  { name: "todos_source_updated_at", type: "string", optional: true },
  { name: "todos_source_file", type: "string", optional: true },
  { name: "todos_source_id", type: "string", optional: true },
];
/** Host primitives required to keep direct reads and mutations in one workspace registry. */
export type TodoWorkspaceSdk = Pick<typeof Core, "runWithActiveExtensions" | "getActiveExtensionRegistrations">;
/** Preserve every registered extension field while retaining standalone package-field compatibility. */
export function todoExtensionFieldNames(core: Pick<TodoWorkspaceSdk, "getActiveExtensionRegistrations">): string[] {
  return [...new Set([...TODO_ITEM_FIELDS.map(field => field.name), ...(core.getActiveExtensionRegistrations()?.item_fields ?? []).flatMap(entry => entry.fields.map(field => field.name))])];
}
/** Activate the target workspace through the supported SDK, isolated from concurrent workspaces. */
export function withTodoWorkspace<T>(core: Pick<TodoWorkspaceSdk, "runWithActiveExtensions">, pmRoot: string, run: () => Promise<T>): Promise<T> {
  return core.runWithActiveExtensions({ path: pmRoot }, run);
}

/** Resolve the author for command-driven writes in the target tracker. */
export async function resolveTodoCommandAuthor(ctx: CommandHandlerContext): Promise<string> {
  for (const author of [ctx.options.author, ctx.global.author, process.env.PM_AUTHOR]) {
    if (typeof author === "string" && author.trim()) return author.trim();
  }
  return (await readSettings(ctx.pm_root)).author_default.trim() || "pm-todos";
}

/** Validate the author and optional dry-run switch shared by native editing commands. */
export function validTodoApplyOptions(options: { readonly author: unknown; readonly dryRun?: unknown }): boolean {
  return typeof options.author === "string" && Boolean(options.author.trim()) && options.author.length <= 160 &&
    (options.dryRun === undefined || typeof options.dryRun === "boolean");
}
