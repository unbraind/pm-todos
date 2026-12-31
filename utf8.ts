/** Read text files without replacing bytes that are not UTF-8. */
import { readFileSync } from "node:fs";

/** A file in another encoding, such as Latin-1 or UTF-16. */
export class NotUtf8Error extends Error {
  /** What to do, for the typed refusals of the session commands. */
  static readonly remedy = "Save the edited files as UTF-8 and run the command again; nothing was changed.";
  /** Say what is wrong; the message names no file, because each command does that in its own way. */
  constructor() { super(`the file is not UTF-8 text. ${NotUtf8Error.remedy}`); }
}

/**
 * Read a whole file as UTF-8. `readFileSync(file, "utf8")` puts U+FFFD in place of every other byte, so the letters
 * would be lost without a word. A byte order mark is left out, because it would hide the first task of a list and is
 * no valid JSON. A file saved as UTF-16 without a mark can be valid UTF-8 by chance. It shows itself by two plain
 * characters in a row that each have a NUL behind them, as in every `- [ ]`; a stray NUL does not look like that.
 */
export function readUtf8(file: string | number): string {
  const bytes = readFileSync(file);
  if (/[\t\n\r -~]\0[\t\n\r -~]\0/.test(bytes.toString("latin1"))) throw new NotUtf8Error();
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new NotUtf8Error(); }
}
