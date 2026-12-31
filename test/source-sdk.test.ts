/** How the source selection finds its SDK. The module caches a found SDK, so this file runs in a process of its own. */
import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { plainTracker } from "./support/workspaces.ts";
import * as core from "@unbrained/pm-cli/sdk";
import { applyTodoSourceSelection as apply, exportTodoSourceSelection as checkout } from "../index.ts";

const REMEDY = "Install the supported pm CLI peer or inject its public SDK.";

test("a missing or too old SDK is named with a remedy; an injected SDK works without the peer", async t => {
  const { root, pmRoot } = await plainTracker(t, "todos-source-sdk-", "explicit-cwd");
  const { item } = await new core.PmClient({ pmRoot, author: "selection-test" }).create({ title: "Original row", type: "Task" });
  const selection = { sources: [{ file: "one.txt", ids: [String(item.id)] }] };
  // pm CLI 2026.10.22 and older have every name that the package imports, but no fenced lease yet: the real SDK without it.
  const older = join(root, "older-sdk.cjs"), current = createRequire(import.meta.url).resolve("@unbrained/pm-cli/sdk");
  writeFileSync(older, `const { acquireLockLease, ...older } = require(${JSON.stringify(current)});\nmodule.exports = older;\n`);
  let resolved = 0, exported: Awaited<ReturnType<typeof checkout>> | undefined;
  for (const peer of ["missing", "older"] as const) {
    const hooks = registerHooks({ resolve(specifier, context, next) {
      if (specifier !== "@unbrained/pm-cli/sdk") return next(specifier, context);
      resolved++;
      if (peer === "missing") throw Object.assign(new Error("Cannot find module"), { code: "MODULE_NOT_FOUND" });
      return { url: pathToFileURL(older).href, format: "commonjs", shortCircuit: true };
    } });
    try {
      await assert.rejects(checkout(pmRoot, selection), { code: "sdk_unavailable", remedy: REMEDY });
      exported = await checkout(pmRoot, selection, { sdk: core });
      const refused = await apply(pmRoot, exported.manifest, exported.files, { author: "selection-test" });
      assert.deepEqual([refused.ok, refused.applied, refused.refusals], [false, 0, [{ code: "sdk_unavailable", remedy: REMEDY }]]);
    } finally { hooks.deregister(); }
  }
  assert.ok(resolved >= 2, "the package must ask Node for its peer");
  assert.equal((await apply(pmRoot, exported!.manifest, exported!.files, { author: "selection-test", sdk: core })).applied, 1);
});
