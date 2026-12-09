/** Shared native item lookup for installed-artifact acceptance drivers. */
import assert from "node:assert/strict";
import type * as Core from "@unbrained/pm-cli/sdk";

/** Resolve the selected item with the installed host's active type registry. */
export async function locatePackedItem(core: typeof Core, pmRoot: string, id: string, settings: Awaited<ReturnType<typeof Core.readSettings>>) {
  const folders = core.resolveItemTypeRegistry(settings, core.getActiveExtensionRegistrations()).type_to_folder;
  const located = await core.locateItem(pmRoot, id, settings.id_prefix, settings.item_format, folders);
  assert.ok(located);
  return located;
}
