/** Real tracker fixtures with isolated host state. */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { create, init } from "@unbrained/pm-cli/sdk";

/** Set up an isolated CLI home and XDG layout for an installed-artifact test. */
export function cliWorkspace(prefix: string, layout: "short" | "xdg") {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const home = join(root, "home");
  const config = join(root, layout === "short" ? "config" : "xdg-config");
  const data = join(root, layout === "short" ? "data" : "xdg-data");
  mkdirSync(home);
  if (layout === "xdg") {
    mkdirSync(config);
    mkdirSync(data);
  }
  return {
    root,
    tracker: join(root, "tracker"),
    pmBin: join(process.cwd(), "node_modules", ".bin", "pm"),
    env: {
      ...process.env,
      HOME: home,
      PM_GLOBAL_PATH: join(root, layout === "short" ? "global" : "global-pm"),
      PM_TELEMETRY_DISABLED: "1",
      PM_SENTRY_DISABLED: "1",
      XDG_CONFIG_HOME: config,
      XDG_DATA_HOME: data,
    },
  };
}

/** Restore a missing environment key by deleting it, not assigning a string value. */
function restoreEnv(key: string, previous: string | undefined): void {
  if (previous === undefined) delete process.env[key];
  else process.env[key] = previous;
}

/** Make a non-git SDK tracker and restore process state on test exit. */
export async function plainTracker(t: TestContext, prefix: string, mode: "sdk" | "explicit-cwd" | "node-only") {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const pmRoot = join(root, "tracker");
  const ceiling = process.env.GIT_CEILING_DIRECTORIES;
  const previousPath = process.env.PATH;
  const nodeOnly = mode === "node-only";
  if (nodeOnly) {
    const bin = join(root, "bin");
    mkdirSync(bin);
    symlinkSync(process.execPath, join(bin, "node"));
    process.env.PATH = bin;
  }
  process.env.GIT_CEILING_DIRECTORIES = dirname(root);
  t.after(() => {
    if (nodeOnly) restoreEnv("PATH", previousPath);
    restoreEnv("GIT_CEILING_DIRECTORIES", ceiling);
    rmSync(root, { recursive: true, force: true });
  });
  await init(undefined, {}, mode === "sdk" ? { pmRoot, noExtensions: true } : { pmRoot, cwd: root, noExtensions: true });
  return { root, pmRoot };
}

/** Seed the same TODO row for native editing-session merge and replay tests. */
export async function seedEditingSession(root: string, pmRoot: string): Promise<string> {
  await init(undefined, {}, { pmRoot, cwd: root, noExtensions: true });
  const created = await create({ title: "Original", type: "Task", priority: 2, tags: "project", author: "test-agent" }, { pmRoot });
  return String(created.item.id);
}
