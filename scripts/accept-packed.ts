import type { SpawnSyncReturns } from "node:child_process";
import { PackedValidationError, packedFailureReport, packedMatrixReport, runPackedCommand, type PackedAcceptanceState } from "./packed-diagnostics.ts";
import { packedNpmInstall } from "./packed-npm-install.ts";
import { createHash } from "node:crypto";
import { stripTypeScriptTypes } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { decodeToon } from "@unbrained/pm-cli/sdk/testing";

/** Package fields that define the installed-extension acceptance matrix. */
interface PackageContract {
  readonly devDependencies: Readonly<Record<string, string>>;
  readonly peerDependencies: Readonly<Record<string, string>>;
}

/** One package-manager and host-version combination exercised in isolation. */
interface AcceptanceScenario {
  readonly name: string;
  readonly manager: "npm" | "bun";
  readonly hostVersion: string;
  readonly global?: boolean;
}

/** Machine-readable proof emitted for one successful packed extension. */
interface AcceptanceReceipt {
  readonly scenario: string;
  readonly host_version: string;
  readonly imported: number;
  readonly exported_rows: number;
  readonly stderr_bytes: number;
  readonly fixtures_present: true;
  readonly source_rows: number;
  readonly hierarchy_rows: number;
  readonly hierarchy_applied: number;
  readonly hierarchy_replay_changed: number;
  readonly hierarchy_prefix_safe: true;
  readonly extension_schema_safe: true;
  readonly directory_scope_safe: true;
  readonly source_replay_changed: number;
  readonly rollback_recovered: true;
  readonly copied_apply_refused: true;
  readonly recovery_format: "json" | "toon";
}

const repoRoot = resolve(import.meta.dirname, "..");

/** Install a fixture next to the packed extension, letting the consumer host resolve its SDK. */
function installPackedDriver(directory: string, name: string, outputName = name): void {
  const source = readFileSync(join(repoRoot, "scripts", name + ".ts"), "utf8");
  const javascript = stripTypeScriptTypes(source).replace(/"\.\/(source-recovery-fixture|packed-native-item)\.ts"/g, '"./$1.js"');
  writeFileSync(join(directory, outputName + ".js"), javascript);
}
const packageJson = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8")) as PackageContract;
const cliPackage = "@unbrained/pm-cli";
const developmentVersion = packageJson.devDependencies[cliPackage];
const minimumMatch = packageJson.peerDependencies[cliPackage]?.match(/^>=\s*(\d+\.\d+\.\d+)$/u);
const minimumVersion = minimumMatch?.[1];
if (!developmentVersion || !/^\d+\.\d+\.\d+$/u.test(developmentVersion) || !minimumVersion) {
  throw new Error(`package.json must declare an exact development version and a >= exact minimum peer version for ${cliPackage}`);
}

const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const npxCommand = process.platform === "win32" ? "npx.cmd" : "npx";
const bunCommand = process.platform === "win32" ? "bun.exe" : "bun";
const bunxCommand = process.platform === "win32" ? "bunx.exe" : "bunx";
const cleanEnvironment: NodeJS.ProcessEnv = {
  ...process.env,
  npm_config_userconfig: devNull,
  NPM_CONFIG_USERCONFIG: devNull,
  PM_TELEMETRY_DISABLED: "1",
  PM_SENTRY_DISABLED: "1",
};
for (const key of Object.keys(cleanEnvironment)) {
  if (key.toLowerCase() === "npm_config_allow_scripts" || /token|secret|password|credential|api.?key|private.?key|access.?key|^NPM_MEDIA_SERVER$/i.test(key)) delete cleanEnvironment[key];
}
const diagnostics: PackedAcceptanceState = {
  scenario: "matrix", phase: "pack", selected_scenarios: [], runtimes: { node: process.version }, receipts: [],
};

/** Run every subprocess through the same fail-closed diagnostic boundary. */
function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = cleanEnvironment, expectedStatus = 0): SpawnSyncReturns<string> {
  return runPackedCommand(diagnostics, command, args, cwd, env, expectedStatus);
}

/** Invoke the scenario-local pm host through its user-facing launcher. */
function runPm(scenario: AcceptanceScenario, cwd: string, env: NodeJS.ProcessEnv, args: string[], expectedStatus = 0): SpawnSyncReturns<string> {
  const verbs = new Set(["init", "create", "install", "import", "export", "hierarchy", "sources", "preview", "apply", "get", "--version"]);
  diagnostics.phase = "pm:" + args.filter(arg => verbs.has(arg)).join(":");
  if (scenario.global) return run(join(env.PM_ACCEPT_PREFIX!, "bin", process.platform === "win32" ? "pm.cmd" : "pm"), args, cwd, env, expectedStatus);
  return scenario.manager === "npm"
    ? run(npxCommand, ["--no-install", "pm", ...args], cwd, env, expectedStatus)
    : run(bunxCommand, ["--no-install", "pm", ...args], cwd, env, expectedStatus);
}

/** Require parseable object stdout from one installed command surface. */
function requireJsonObject(stdout: string, label: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(stdout);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new PackedValidationError("json_object");
  }
  return parsed as Record<string, unknown>;
}

const temporaryRoot = mkdtempSync(join(tmpdir(), "pm-todos-packed-acceptance-"));
try {
  const scenarios: AcceptanceScenario[] = [
    { name: "npm-current", manager: "npm", hostVersion: developmentVersion },
    { name: "bun-current", manager: "bun", hostVersion: developmentVersion },
    { name: "npm-minimum", manager: "npm", hostVersion: minimumVersion },
    { name: "bun-minimum", manager: "bun", hostVersion: minimumVersion },
    { name: "npm-global", manager: "npm", hostVersion: developmentVersion, global: true },
    { name: "bun-global", manager: "bun", hostVersion: developmentVersion, global: true },
  ];
  const receipts: AcceptanceReceipt[] = [];
  diagnostics.receipts = receipts;

  const requested = process.argv[2];
  const selectedScenarios = requested ? scenarios.filter(scenario => scenario.name === requested) : scenarios;
  if (!selectedScenarios.length) throw new PackedValidationError("unknown_scenario");
  diagnostics.selected_scenarios = selectedScenarios.map(scenario => scenario.name);
  diagnostics.phase = "runtime:npm";
  const npmVersion = run(npmCommand, ["--version"], repoRoot).stdout.trim();
  if (!/^\d+\.\d+\.\d+$/u.test(npmVersion)) throw new PackedValidationError("npm_version");
  diagnostics.runtimes.npm = npmVersion;
  if (selectedScenarios.some(scenario => scenario.manager === "bun")) {
    diagnostics.phase = "runtime:bun";
    const bunVersion = run(bunCommand, ["--version"], repoRoot).stdout.trim();
    if (!/^\d+\.\d+\.\d+(?:\+[a-f0-9]+)?$/u.test(bunVersion)) throw new PackedValidationError("bun_version");
    diagnostics.runtimes.bun = bunVersion;
  }
  diagnostics.phase = "pack";
  const packRoot = join(temporaryRoot, "pack");
  mkdirSync(packRoot);
  // npm 10 can emit lifecycle output on stdout during pack even when its
  // ignore-scripts controls are present. The fresh destination directory is a
  // stronger receipt than parsing that mixed human/machine output.
  run(
    npmCommand,
    ["pack", "--ignore-scripts", "--pack-destination", packRoot],
    repoRoot,
    { ...cleanEnvironment, npm_config_ignore_scripts: "true", NPM_CONFIG_IGNORE_SCRIPTS: "true" },
  );
  const packedNames = readdirSync(packRoot).filter((name) => name.endsWith(".tgz"));
  if (packedNames.length !== 1) {
    throw new PackedValidationError("pack_artifact_count");
  }
  const tarball = join(packRoot, packedNames[0]!);
  for (const scenario of selectedScenarios) {
    diagnostics.scenario = scenario.name;
    diagnostics.phase = "initialize";
    diagnostics.host_version = scenario.hostVersion;
    const scenarioRoot = join(temporaryRoot, scenario.name);
    const isolatedConfig = join(scenarioRoot, "xdg-config");
    const isolatedData = join(scenarioRoot, "xdg-data");
    const prefix = join(scenarioRoot, "prefix");
    const npmInstall = packedNpmInstall(temporaryRoot, `${cliPackage}@${scenario.hostVersion}`, tarball, scenario.global ? prefix : undefined);
    const isolatedBunCache = join(scenarioRoot, "bun-cache");
    mkdirSync(scenarioRoot);
    mkdirSync(isolatedConfig);
    mkdirSync(isolatedData);
    const scenarioEnvironment: NodeJS.ProcessEnv = {
      ...cleanEnvironment,
      // A linked pm test exports its own tracker path; each consumer must
      // initialize and exercise only its scenario-local tracker.
      PM_PATH: join(scenarioRoot, ".agents", "pm"),
      PM_GLOBAL_PATH: join(scenarioRoot, "global-pm"),
      XDG_CONFIG_HOME: isolatedConfig,
      XDG_DATA_HOME: isolatedData,
      npm_config_cache: scenario.manager === "npm" ? npmInstall.cache : join(scenarioRoot, "npm-cache"),
      BUN_INSTALL_CACHE_DIR: isolatedBunCache,
      BUN_INSTALL: prefix,
      // Bun exposes independent global package/bin destinations; pin both so
      // the consumer fixture never assumes they follow its install prefix.
      BUN_INSTALL_GLOBAL_DIR: join(scenarioRoot, "prefix", "install", "global"),
      BUN_INSTALL_BIN: join(scenarioRoot, "prefix", "bin"),
      PM_ACCEPT_PREFIX: prefix,
      GIT_CEILING_DIRECTORIES: temporaryRoot,
    };
    if (scenario.manager === "npm") {
      run(npmCommand, ["init", "-y"], scenarioRoot, scenarioEnvironment);
      diagnostics.phase = "install";
      run(npmCommand, npmInstall.args, scenarioRoot, scenarioEnvironment);
    } else {
      const bunConfig = join(scenarioRoot, "accept-bunfig.toml");
      writeFileSync(bunConfig, `[install]\nglobalDir = ${JSON.stringify(scenarioEnvironment.BUN_INSTALL_GLOBAL_DIR)}\nglobalBinDir = ${JSON.stringify(scenarioEnvironment.BUN_INSTALL_BIN)}\n`);
      run(bunCommand, ["init", "-y"], scenarioRoot, scenarioEnvironment);
      diagnostics.phase = "install";
      run(bunCommand, ["add", `--config=${bunConfig}`, "--ignore-scripts", ...(scenario.global ? ["--global"] : []), `${cliPackage}@${scenario.hostVersion}`, tarball], scenarioRoot, scenarioEnvironment);
    }
    const actualVersion = runPm(scenario, scenarioRoot, scenarioEnvironment, ["--version"]).stdout.trim();
    if (actualVersion !== scenario.hostVersion) {
      throw new PackedValidationError("host_version");
    }

    runPm(scenario, scenarioRoot, scenarioEnvironment, ["init", "--defaults", "--agent-guidance", "skip", "--prefix", "accept"]);
    const existingTitle = `Existing packed TODO ${scenario.name}`;
    runPm(scenario, scenarioRoot, scenarioEnvironment, ["create", "task", existingTitle, "--status", "open", "--create-mode", "progressive"]);
    runPm(scenario, scenarioRoot, scenarioEnvironment, ["install", tarball, "--project"]);
    const importedTitle = `Imported packed TODO ${scenario.name}`;
    const input = join(scenarioRoot, "TODO.md");
    const output = join(scenarioRoot, "export.jsonl");
    writeFileSync(input, `# TODO\n\n- [ ] ${importedTitle}\n`, "utf8");
    const imported = runPm(scenario, scenarioRoot, scenarioEnvironment, ["--json", "todos", "import", input, "--upsert"]);
    const importReceipt = requireJsonObject(imported.stdout, `${scenario.name} todos import`);
    if (importReceipt.imported !== 1 || importReceipt.updated !== 0 || importReceipt.skipped !== 0) {
      throw new PackedValidationError("import_receipt");
    }
    const exported = runPm(scenario, scenarioRoot, scenarioEnvironment, ["--json", "todos", "export", "--format", "jsonl", "--output", output]);
    const exportReceipt = requireJsonObject(exported.stdout, `${scenario.name} todos export`);
    if (exportReceipt.exported !== 2) {
      throw new PackedValidationError("export_receipt");
    }
    const rows = readFileSync(output, "utf8").split(/\r?\n/u).filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    if (rows.length !== exportReceipt.exported) {
      throw new PackedValidationError("export_row_count");
    }
    const titles = new Set(rows.map((row) => row.title));
    if (!titles.has(existingTitle) || !titles.has(importedTitle)) {
      throw new PackedValidationError("export_fixtures");
    }
    const stderr = `${imported.stderr}\n${exported.stderr}`;
    if (/deprecated|list-all/iu.test(stderr)) {
      throw new PackedValidationError("deprecated_command");
    }
    // Exercise the shipped hierarchy module through every global/local launcher.
    const hierarchySelection = join(scenarioRoot, "hierarchy-ids.json"), hierarchyFile = join(scenarioRoot, "hierarchy.md"), hierarchySession = join(scenarioRoot, "hierarchy.json");
    const hierarchyIds = rows.map(row => String(row.id));
    writeFileSync(hierarchySelection, JSON.stringify(hierarchyIds));
    const hierarchyArgs = ["--file", hierarchyFile, "--session", hierarchySession];
    const hierarchyExport = requireJsonObject(runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "hierarchy", "export", "--selection", hierarchySelection, ...hierarchyArgs, "--json"]).stdout, "hierarchy export");
    if (hierarchyExport.selected !== 2) throw new PackedValidationError("Packed hierarchy selection omitted an identity");
    const hierarchyLines = readFileSync(hierarchyFile, "utf8").trimEnd().split("\n");
    hierarchyLines[1] = "  " + hierarchyLines[1];
    writeFileSync(hierarchyFile, hierarchyLines.join("\r\n") + "\r\n");
    const hierarchyPreview = requireJsonObject(runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "hierarchy", "preview", ...hierarchyArgs, "--json"]).stdout, "hierarchy preview");
    const hierarchyApply = requireJsonObject(runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "hierarchy", "apply", ...hierarchyArgs, "--json"]).stdout, "hierarchy apply");
    const hierarchyReplay = requireJsonObject(runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "hierarchy", "apply", ...hierarchyArgs, "--json"]).stdout, "hierarchy replay");
    if (hierarchyPreview.changed !== 1 || hierarchyApply.applied !== 1 || hierarchyReplay.changed !== 0) throw new PackedValidationError("Packed hierarchy preview/apply/replay mismatch");
    const hierarchyChild = requireJsonObject(runPm(scenario, scenarioRoot, scenarioEnvironment, ["get", hierarchyIds[1]!, "--full", "--json"]).stdout, "hierarchy native read-back");
    if ((hierarchyChild.item as Record<string, unknown>).parent !== hierarchyIds[0]) throw new PackedValidationError("Packed hierarchy relation did not persist");
    // A claimed prerequisite must stop the entire unsafe prefix, in JSON and
    // TOON, under every supported local/global package-manager consumer.
    const prefixDriverDirectory = join(scenarioEnvironment.PM_PATH!, "extensions", "pm-todos", ".accept-hierarchy");
    mkdirSync(prefixDriverDirectory);
    const prefixDriver = join(prefixDriverDirectory, "prefix.js");
    installPackedDriver(prefixDriverDirectory, "accept-hierarchy-prefix", "prefix");
    installPackedDriver(prefixDriverDirectory, "packed-native-item");
    const prefixFile = join(scenarioRoot, "prefix.md"), prefixSession = join(scenarioRoot, "prefix.json");
    const prefixDriverArgs = [prefixDriver, scenarioEnvironment.PM_PATH!, prefixFile, prefixSession];
    diagnostics.phase = "fixture:hierarchy-seed";
    run(process.execPath, [...prefixDriverArgs, "seed"], scenarioRoot, scenarioEnvironment);
    const prefixArgs = ["--file", prefixFile, "--session", prefixSession];
    const prefixFormat = scenario.manager === "npm" ? ["--json"] : [];
    /** Decode either public output transport without a separate graph oracle. */
    const prefixReceipt = (stdout: string) => requireJsonObject(prefixFormat.length ? stdout : JSON.stringify(decodeToon(stdout)), "hierarchy prefix");
    const prefixPreview = prefixReceipt(runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "hierarchy", "preview", ...prefixArgs, ...prefixFormat]).stdout);
    if (prefixPreview.ok !== true || prefixPreview.changed !== 2) throw new PackedValidationError("Packed prefix preview failed");
    const prefixRefused = prefixReceipt(runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "hierarchy", "apply", ...prefixArgs, ...prefixFormat], 1).stdout);
    if (prefixRefused.ok !== false || prefixRefused.applied !== 0 || (prefixRefused.refusals as Record<string, unknown>[])[0]?.code !== "native_refusal") throw new PackedValidationError("Packed hierarchy persisted an unsafe prefix before ownership refusal");
    diagnostics.phase = "fixture:hierarchy-verify-refused";
    run(process.execPath, [...prefixDriverArgs, "verify-refused"], scenarioRoot, scenarioEnvironment);
    const prefixApplied = prefixReceipt(runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "hierarchy", "apply", ...prefixArgs, ...prefixFormat]).stdout);
    if (prefixApplied.ok !== true || prefixApplied.applied !== 2) throw new PackedValidationError("Packed safe prefix ordering failed");
    diagnostics.phase = "fixture:hierarchy-verify-applied";
    run(process.execPath, [...prefixDriverArgs, "verify-applied"], scenarioRoot, scenarioEnvironment);
    const selectionFile = join(scenarioRoot, "selection.json"), manifestFile = join(scenarioRoot, "sources.json");
    const edits = join(scenarioRoot, "edits"); mkdirSync(edits);
    const selectedIds = rows.map(row => String(row.id));
    // The installed transport must preserve nested released manifests and refuse
    // linked ancestors before either reading source text or creating review files.
    const nestedEdits = join(scenarioRoot, "nested-edits"), nestedDirectory = join(nestedEdits, "nested"), outsideDirectory = join(scenarioRoot, "outside-scope"), heldDirectory = join(scenarioRoot, "held-nested");
    mkdirSync(nestedDirectory, { recursive: true }); mkdirSync(outsideDirectory);
    writeFileSync(join(outsideDirectory, "one.txt"), "Outside sentinel one"); writeFileSync(join(outsideDirectory, "two.txt"), "Outside sentinel two");
    const nestedSelection = join(scenarioRoot, "nested-selection.json"), nestedManifest = join(scenarioRoot, "nested-manifest.json");
    writeFileSync(nestedSelection, JSON.stringify({ sources: [{ file: "nested/one.txt", ids: selectedIds }, { file: "nested/two.txt", ids: [] }] }));
    const nestedFormat = scenario.manager === "npm" ? ["--json"] : [];
    /** Decode the installed host's JSON or TOON without a separate scope implementation. */
    const nestedReceipt = (stdout: string) => requireJsonObject(nestedFormat.length ? stdout : JSON.stringify(decodeToon(stdout)), "directory scope");
    const nestedArgs = ["--manifest", nestedManifest, "--directory", nestedEdits];
    const nestedExport = nestedReceipt(runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "sources", "export", "--selection", nestedSelection, ...nestedArgs, ...nestedFormat]).stdout);
    if (nestedExport.selected !== selectedIds.length) throw new PackedValidationError("Packed nested source export omitted native rows");
    const nestedPreview = nestedReceipt(runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "sources", "preview", ...nestedArgs, ...nestedFormat]).stdout);
    if (nestedPreview.ok !== true || nestedPreview.applied !== 0) throw new PackedValidationError("Packed nested source preview failed");
    renameSync(nestedDirectory, heldDirectory); symlinkSync(outsideDirectory, nestedDirectory, "dir");
    try {
      const refused = nestedReceipt(runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "sources", "preview", ...nestedArgs, ...nestedFormat], 1).stdout);
      if (refused.ok !== false || (refused.refusals as Record<string, unknown>[])[0]?.code !== "source_scope") throw new PackedValidationError("Packed source preview followed a linked ancestor");
      const refusedManifest = join(scenarioRoot, "refused-nested.json");
      const refusedExport = nestedReceipt(runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "sources", "export", "--selection", nestedSelection, "--manifest", refusedManifest, "--directory", nestedEdits, ...nestedFormat], 1).stdout);
      if (refusedExport.ok !== false || existsSync(refusedManifest)) throw new PackedValidationError("Packed source export wrote before scope validation");
      if (readFileSync(join(outsideDirectory, "one.txt"), "utf8") !== "Outside sentinel one" || readFileSync(join(outsideDirectory, "two.txt"), "utf8") !== "Outside sentinel two" || readdirSync(outsideDirectory).length !== 2) throw new PackedValidationError("Packed transport changed outside scope data");
    } finally { rmSync(nestedDirectory); renameSync(heldDirectory, nestedDirectory); }
    writeFileSync(selectionFile, JSON.stringify({ sources: [{ file: "one.txt", ids: selectedIds }, { file: "two.txt", ids: [] }] }));
    const sourceArgs = ["--manifest", manifestFile, "--directory", edits];
    const sourceExport = requireJsonObject(runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "sources", "export", "--selection", selectionFile, ...sourceArgs, "--json"]).stdout, "sources export");
    if (sourceExport.selected !== 2) throw new PackedValidationError("Packed source export omitted selected rows");
    writeFileSync(join(edits, "two.txt"), readFileSync(join(edits, "one.txt")));
    writeFileSync(join(edits, "one.txt"), "");
    const sourcePreview = requireJsonObject(runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "sources", "preview", ...sourceArgs, "--json"]).stdout, "sources preview");
    const sourceApply = requireJsonObject(runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "sources", "apply", ...sourceArgs, "--json"]).stdout, "sources apply");
    const sourceReplay = requireJsonObject(runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "sources", "apply", ...sourceArgs, "--json"]).stdout, "sources replay");
    if (sourcePreview.changed !== 2 || sourceApply.applied !== 2 || sourceReplay.changed !== 0) throw new PackedValidationError("Packed cross-file move or replay failed");
    for (const id of selectedIds) {
      const read = requireJsonObject(runPm(scenario, scenarioRoot, scenarioEnvironment, ["get", id, "--full", "--json"]).stdout, "source SDK read-back");
      if ((read.item as Record<string, unknown>).todos_source_file !== "two.txt") throw new PackedValidationError("Packed row ownership was not persisted");
    }
    // Interrupt the installed artifact after one native compensation, then
    // recover via the actual consumer CLI in both supported output formats.
    const recoveryDirectory = join(scenarioRoot, "recovery-edits"), recoveryManifest = join(scenarioRoot, "recovery-manifest.json");
    mkdirSync(recoveryDirectory);
    writeFileSync(selectionFile, JSON.stringify({ sources: [{ file: "one.txt", ids: [] }, { file: "two.txt", ids: selectedIds }] }));
    const recoveryArgs = ["--manifest", recoveryManifest, "--directory", recoveryDirectory];
    runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "sources", "export", "--selection", selectionFile, ...recoveryArgs, "--json"]);
    writeFileSync(join(recoveryDirectory, "one.txt"), readFileSync(join(recoveryDirectory, "two.txt")));
    writeFileSync(join(recoveryDirectory, "two.txt"), "");
    // Use the host-managed artifact already installed above, independent of the
    // package manager's global storage layout. Its public loader supplies the SDK.
    const packageDirectory = join(scenarioEnvironment.PM_PATH!, "extensions", "pm-todos");
    const driverDirectory = join(packageDirectory, ".accept-recovery"); mkdirSync(driverDirectory);
    for (const name of ["interrupt-packed-source", "source-recovery-fixture", "packed-native-item"]) {
      installPackedDriver(driverDirectory, name);
    }
    diagnostics.phase = "fixture:source-interrupt";
    run(process.execPath, [join(driverDirectory, "interrupt-packed-source.js"), scenarioEnvironment.PM_PATH!, recoveryManifest, recoveryDirectory], scenarioRoot, scenarioEnvironment);
    const recoveryPreview = requireJsonObject(runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "sources", "preview", ...recoveryArgs, "--json"]).stdout, "sources recovery preview");
    if (recoveryPreview.ok !== true || recoveryPreview.changed !== 1 || recoveryPreview.applied !== 0) throw new PackedValidationError("Packed recovery preview rejected the native rollback lineage");
    const recoveryFormat = scenario.manager === "npm" ? "json" : "toon";
    const rawRecovery = runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "sources", "apply", ...recoveryArgs, ...(recoveryFormat === "json" ? ["--json"] : [])]);
    const recovered = requireJsonObject(recoveryFormat === "json" ? rawRecovery.stdout : JSON.stringify(decodeToon(rawRecovery.stdout)), "sources rollback recovery");
    if (recovered.ok !== true || recovered.applied !== 2 || recovered.changed !== recoveryPreview.changed) throw new PackedValidationError("Packed consumer could not finish rollback and retry its selection");
    for (const id of selectedIds) {
      const read = requireJsonObject(runPm(scenario, scenarioRoot, scenarioEnvironment, ["get", id, "--full", "--json"]).stdout, "recovered ownership read-back");
      if ((read.item as Record<string, unknown>).todos_source_file !== "one.txt") throw new PackedValidationError("Recovered packed ownership was not persisted");
    }
    const poisonedDirectory = join(scenarioRoot, "foreign-edits"), poisonedManifest = join(scenarioRoot, "foreign-manifest.json");
    mkdirSync(poisonedDirectory);
    writeFileSync(selectionFile, JSON.stringify({ sources: [{ file: "one.txt", ids: selectedIds }, { file: "two.txt", ids: [] }] }));
    const poisonedArgs = ["--manifest", poisonedManifest, "--directory", poisonedDirectory];
    runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "sources", "export", "--selection", selectionFile, ...poisonedArgs, "--json"]);
    writeFileSync(join(poisonedDirectory, "two.txt"), readFileSync(join(poisonedDirectory, "one.txt")));
    writeFileSync(join(poisonedDirectory, "one.txt"), "");
    const foreignDriverArgs = [join(driverDirectory, "interrupt-packed-source.js"), scenarioEnvironment.PM_PATH!, poisonedManifest, poisonedDirectory];
    diagnostics.phase = "fixture:source-poison";
    run(process.execPath, [...foreignDriverArgs, "poison"], scenarioRoot, scenarioEnvironment);
    for (const action of ["preview", "apply"]) {
      const refused = runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "sources", action, ...poisonedArgs, ...(recoveryFormat === "json" ? ["--json"] : [])], 1);
      const output = requireJsonObject(recoveryFormat === "json" ? refused.stdout : JSON.stringify(decodeToon(refused.stdout)), "copied apply refusal");
      const reason = (output.refusals as Record<string, unknown>[] | undefined)?.[0];
      if (output.ok !== false || output.applied !== 0 || reason?.code !== "stale_revision" || typeof reason.remedy !== "string" || !reason.remedy) throw new PackedValidationError("Packed consumer accepted foreign ownership under a copied apply marker");
    }
    diagnostics.phase = "fixture:source-verify-poison";
    run(process.execPath, [...foreignDriverArgs, "verify-poison"], scenarioRoot, scenarioEnvironment);
    // The foreign bridge must remain in graph validation, and strict schema
    // reads/writes must retain fields contributed by another installed package.
    const schemaDriverDirectory = join(packageDirectory, ".accept-schema"); mkdirSync(schemaDriverDirectory);
    for (const name of ["accept-extension-schema", "extension-schema-fixture"]) {
      const source = readFileSync(join(repoRoot, "scripts", name + ".ts"), "utf8");
      writeFileSync(join(schemaDriverDirectory, name + ".js"), stripTypeScriptTypes(source).replace('"./extension-schema-fixture.ts"', '"./extension-schema-fixture.js"'));
    }
    const schemaFile = join(scenarioRoot, "schema"), schemaDriver = [join(schemaDriverDirectory, "accept-extension-schema.js"), scenarioEnvironment.PM_PATH!, schemaFile];
    diagnostics.phase = "fixture:schema-seed";
    run(process.execPath, [...schemaDriver, "seed"], scenarioRoot, scenarioEnvironment);
    const schemaFormat = scenario.manager === "npm" ? ["--json"] : [];
    /** Exercise the same strict-schema receipt in both installed output transports. */
    const schemaReceipt = (stdout: string) => requireJsonObject(schemaFormat.length ? stdout : JSON.stringify(decodeToon(stdout)), "extension schema");
    for (const action of ["preview", "apply"]) {
      const refused = schemaReceipt(runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "hierarchy", action, "--file", schemaFile + ".blocked.md", "--session", schemaFile + ".blocked.json", ...schemaFormat], 1).stdout);
      if (refused.ok !== false || refused.applied !== 0 || (refused.refusals as Record<string, unknown>[])[0]?.code !== "cycle") throw new PackedValidationError("Packed consumer omitted a registered bridge type from cycle validation");
    }
    diagnostics.phase = "fixture:schema-verify-refused";
    run(process.execPath, [...schemaDriver, "verify-refused"], scenarioRoot, scenarioEnvironment);
    const schemaArgs = ["--file", schemaFile + ".parent.md", "--session", schemaFile + ".parent.json"];
    const schemaExport = schemaReceipt(runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "hierarchy", "export", "--selection", schemaFile + ".ids.json", ...schemaArgs, ...schemaFormat]).stdout);
    if (schemaExport.selected !== 2 || schemaExport.skipped !== 0) throw new PackedValidationError("Packed export refused valid registered foreign fields");
    writeFileSync(schemaFile + ".parent.md", readFileSync(schemaFile + ".edited"));
    const schemaPreview = schemaReceipt(runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "hierarchy", "preview", ...schemaArgs, ...schemaFormat]).stdout);
    const schemaApply = schemaReceipt(runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "hierarchy", "apply", ...schemaArgs, ...schemaFormat]).stdout);
    const schemaReplay = schemaReceipt(runPm(scenario, scenarioRoot, scenarioEnvironment, ["todos", "hierarchy", "apply", ...schemaArgs, ...schemaFormat]).stdout);
    if (schemaPreview.ok !== true || schemaPreview.changed !== 1 || schemaApply.ok !== true || schemaApply.applied !== 1 || schemaReplay.ok !== true || schemaReplay.changed !== 0) throw new PackedValidationError("Packed strict-schema preview/apply/replay failed");
    diagnostics.phase = "fixture:schema-verify-applied";
    run(process.execPath, [...schemaDriver, "verify-applied"], scenarioRoot, scenarioEnvironment);
    receipts.push({
      scenario: scenario.name,
      host_version: actualVersion,
      imported: importReceipt.imported as number,
      exported_rows: rows.length,
      stderr_bytes: Buffer.byteLength(stderr),
      fixtures_present: true,
      source_rows: selectedIds.length,
      hierarchy_rows: hierarchyIds.length,
      hierarchy_applied: hierarchyApply.applied as number,
      hierarchy_replay_changed: hierarchyReplay.changed as number,
      hierarchy_prefix_safe: true,
      extension_schema_safe: true,
      directory_scope_safe: true,
      source_replay_changed: sourceReplay.changed as number,
      rollback_recovered: true,
      copied_apply_refused: true,
      recovery_format: recoveryFormat,
    });
  }

  process.stdout.write(`${JSON.stringify({ ...packedMatrixReport(diagnostics, true), artifact_sha256: createHash("sha256").update(readFileSync(tarball)).digest("hex"), receipts })}\n`);
} catch (error) {
  const report = packedFailureReport(diagnostics, error);
  process.stderr.write(`${JSON.stringify(report)}\n`);
  process.exitCode = 1;
} finally {
  rmSync(temporaryRoot, { recursive: true, force: true });
}
