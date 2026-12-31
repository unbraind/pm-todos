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
 * would be lost without a word. A byte order mark stays in the text, as with `readFileSync`.
 */
export function readUtf8(file: string | number): string {
  const bytes = readFileSync(file);
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new NotUtf8Error(); }
}
