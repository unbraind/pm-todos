import { testTime } from "./test-time.ts";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { constants } from "node:os";

/** Diagnostic state owned by the packed-consumer matrix, never child output. */
export interface PackedAcceptanceState {
  scenario: string;
  phase: string;
  host_version?: string;
  selected_scenarios: readonly string[];
  runtimes: { node: string; npm?: string; bun?: string };
  receipts: { readonly scenario: string }[];
}

const redacted = "[redacted]";
const sampleLimit = 16384;
const excerptLimit = 1024;
const safeArgs = new Set([
  "--", "--version", "pack", "--pack-destination", "init", "-y", "install", "add",
  "--ignore-scripts", "--global", "--prefix", "--prefer-offline", "--no-install", "pm",
  "--json", "--defaults", "--agent-guidance", "skip", "create", "task", "--status", "open",
  "--create-mode", "progressive", "--project", "todos", "import", "--upsert", "export",
  "hierarchy", "sources", "preview", "apply", "get", "--full", "--selection", "--file",
  "--session", "--manifest", "--directory",
]);

/** Use a fixed vocabulary so arbitrary package arguments and paths stay private. */
function summarizePackedCommand(command: string, args: readonly string[]): string {
  const name = command.split(/[/\\]/u).at(-1) ?? "";
  const parts = [/^(?:node|npm|npx|bun|bunx|pm)(?:\.exe|\.cmd)?$/u.test(name) ? name : redacted];
  for (const arg of args.slice(0, 32)) {
    if (safeArgs.has(arg) || /^@unbrained\/pm-cli@\d{1,4}\.\d{1,2}\.\d{1,2}$/u.test(arg)) parts.push(arg);
    else if (arg.startsWith("--config=")) parts.push(`--config=${redacted}`);
    else parts.push(redacted);
  }
  if (args.length > 32) parts.push("...");
  return parts.join(" ");
}

/** Keep complete lines near either end of a large stream without parsing fragments at the cuts. */
function samplePackedOutput(text: string): string {
  if (text.length <= sampleLimit) return text;

  const half = sampleLimit / 2;
  const head = text.slice(0, half);
  const headEnd = text[half] === "\n" || text.startsWith("\r\n", half)
    ? half
    : head.lastIndexOf("\n") + 1;
  const tailOffset = text.length - half;
  let tail = text.slice(tailOffset);
  if (text[tailOffset - 1] !== "\n") {
    const firstNewline = tail.indexOf("\n");
    tail = firstNewline === -1 ? "" : tail.slice(firstNewline + 1);
  }
  return head.slice(0, headEnd) + "\n" + tail;
}

const errorCodes = new Set([
  ...Object.keys(constants.errno),
  "EAI_AGAIN", "EAI_FAIL", "EBADENGINE", "ECONNRESET", "EINTEGRITY", "ENEEDAUTH", "ENOTCACHED",
  "ENOTFOUND", "ERESOLVE", "ETARGET", "E401", "E403", "E404", "E500", "E502", "E503", "E504",
  "FETCH_ERROR", "ERR_SOCKET_TIMEOUT", "ERR_TLS_CERT_ALTNAME_INVALID",
]);
const errorOperation = /^(?:access|chmod|connect|getaddrinfo|link|lstat|mkdir|open|read|realpath|rename|rmdir|stat|symlink|unlink|write)$/u;

/** Keep structured package-manager error fields and mask all unrecognized text. */
function redactStderrLine(line: string): string | undefined {
  const cleaned = line.replace(/\x1b\[[0-9;]*[A-Za-z]/gu, "").trim();
  const npm = cleaned.match(/^npm (?:error|ERR!) (.*)$/iu);
  const message = npm?.[1] ?? cleaned.replace(/^error:\s*/iu, "");
  const field = message.match(/^(code|errno|syscall|path|file|dest)\s+(\S.*)$/u);
  const prefix = npm ? "npm error " : "";
  if (field) {
    const [, key, value] = field;
    if ((key === "code" && errorCodes.has(value!)) ||
        (key === "errno" && /^-?\d{1,5}$/u.test(value!)) ||
        (key === "syscall" && errorOperation.test(value!))) return `${prefix}${key} ${value}`;
    return `${prefix}${key} ${redacted}`;
  }
  const request = message.match(/^(network )?request to .+ failed, reason: (.+)$/u);
  const detail = request?.[2] ?? message;
  const [operation, code] = detail.split(/\s+/u, 3);
  if (operation && code && errorOperation.test(operation) && errorCodes.has(code)) {
    const label = request ? `${request[1] ?? ""}request to ${redacted} failed, reason: ` : "";
    return `${prefix}${label}${operation} ${code} ${redacted}`;
  }
  if (npm && message.startsWith("A complete log of this run can be found in:")) {
    return `${prefix}A complete log of this run can be found in: ${redacted}`;
  }
}

/** Cap the serialized excerpt after filtering paths, credentials and fixture text. */
function summarizePackedStderr(output: string | null) {
  const text = output ?? "";
  const lines: string[] = [];
  let length = 0;
  let excerpt_truncated = text.length > sampleLimit;
  for (const line of samplePackedOutput(text).split(/\r?\n/u)) {
    const safe = redactStderrLine(line);
    if (!safe) continue;
    length += safe.length + 1;
    if (length > excerptLimit) {
      excerpt_truncated = true;
      break;
    }
    lines.push(safe);
  }
  return {
    ...summarizePackedOutput(output),
    excerpt: lines.length ? lines.join("\n") : text.trim() ? redacted : "",
    excerpt_truncated,
  };
}

/** Retain only known progress grammar; arbitrary fixture and credential text is private. */
export function summarizePackedOutput(output: string | null) {
  const text = output ?? "";
  const progress = samplePackedOutput(text).split(/\r?\n/u).map(line => line.replace(/\x1b\[[0-9;]*[A-Za-z]/gu, "").trim()).filter(line =>
    /^(?:Resolving dependencies|Installing dependencies|Saved lockfile|Resolved, downloaded and extracted \[\d{1,8}\]|bun (?:init|install|add) v\d{1,4}\.\d{1,4}\.\d{1,4}(?: \([a-f0-9]{1,40}\))?)$/u.test(line),
  ).slice(0, 16);
  return { bytes: Buffer.byteLength(text), progress, other_output: text.trim().length > 0, truncated: text.length > sampleLimit };
}

/** Only the exact selected matrix may emit a complete receipt. */
export function packedMatrixReport(state: PackedAcceptanceState, complete: boolean) {
  if (complete && (!state.selected_scenarios.length || state.receipts.length !== state.selected_scenarios.length ||
    state.receipts.some((receipt, index) => receipt.scenario !== state.selected_scenarios[index]))) {
    throw new PackedValidationError("matrix_receipts_incomplete_or_misordered");
  }
  return { ok: complete, matrix_complete: complete, scenario: state.scenario, phase: state.phase, host_version: state.host_version,
    selected_scenarios: [...state.selected_scenarios], runtimes: { ...state.runtimes }, receipts: [...state.receipts] };
}

/** A trusted assertion identifier, kept separate from arbitrary exception messages. */
export class PackedValidationError extends Error {
  /** Identifies an assertion using the harness vocabulary. */
  readonly validation: string;

  /** Store an identifier supplied by the acceptance script's own assertions. */
  constructor(validation: string) {
    super(validation);
    this.validation = validation;
  }
}

/** Structured failures expose bounded diagnostic context with sensitive values masked. */
export class PackedCommandError extends Error {
  /** Carries the failed command and receipts collected before it ran. */
  readonly report: ReturnType<typeof packedMatrixReport> & {
    reason: string; timeout_ms: number; status: number | null; signal: string | null;
    command: string; stdout: ReturnType<typeof summarizePackedOutput>; stderr: ReturnType<typeof summarizePackedStderr>;
  };

  /** Snapshot completed receipts and bounded stream context before cleanup. */
  constructor(state: PackedAcceptanceState, result: SpawnSyncReturns<string>, timeoutMs: number, command: string, args: readonly string[]) {
    const code = (result.error as NodeJS.ErrnoException | undefined)?.code;
    const reason = code === "ETIMEDOUT" || code === "ENOBUFS" || code === "ENOENT" || code === "EACCES" ? code : "subprocess_failed";
    const report = { ...packedMatrixReport(state, false), reason, timeout_ms: timeoutMs, status: result.status,
      signal: result.signal, command: summarizePackedCommand(command, args),
      stdout: summarizePackedOutput(result.stdout), stderr: summarizePackedStderr(result.stderr) };
    super(JSON.stringify(report));
    this.report = report;
  }
}

/** Preserve trusted validation reasons while hiding parser, filesystem and fixture text. */
export function packedFailureReport(state: PackedAcceptanceState, error: unknown) {
  if (error instanceof PackedCommandError) return error.report;
  return { ...packedMatrixReport(state, false), reason: "acceptance_validation_failed",
    validation: error instanceof PackedValidationError ? error.validation : error instanceof SyntaxError ? "invalid_json" : "unexpected_error" };
}

/** Run one shell-free command with the unchanged five-minute production bound. */
export function runPackedCommand(state: PackedAcceptanceState, command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, expectedStatus = 0, timeoutMs = 300000): SpawnSyncReturns<string> {
  timeoutMs = testTime(timeoutMs);
  const result = spawnSync(command, args, { cwd, encoding: "utf8", env, maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs, killSignal: "SIGKILL" });
  if (result.error || result.status !== expectedStatus) throw new PackedCommandError(state, result, timeoutMs, command, args);
  return result;
}
