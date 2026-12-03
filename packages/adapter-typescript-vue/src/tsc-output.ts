import { isAbsolute, relative } from "node:path";
import { toPosix, type CompilerError } from "@api-dominoo/core";

/** `file(line,col): error TSxxxx: message` as printed by tsc / vue-tsc with `--pretty false`. */
const HEADER = /^(?<file>.+?)\((?<line>\d+),(?<col>\d+)\): error (?<code>TS\d+): (?<message>.*)$/;

/**
 * Parses tsc / vue-tsc output (CRLF or LF). Indented lines after a header are the
 * elaboration of that error and are appended to its message.
 * Paths are returned relative to `cwd` with forward slashes.
 */
export function parseTscOutput(text: string, cwd: string): CompilerError[] {
  const out: CompilerError[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = HEADER.exec(raw);
    if (m?.groups) {
      const file = m.groups.file!;
      out.push({
        file: toPosix(isAbsolute(file) ? relative(cwd, file) : file),
        line: Number(m.groups.line),
        column: Number(m.groups.col),
        code: m.groups.code!,
        message: m.groups.message!.trim(),
      });
    } else if (/^\s+\S/.test(raw) && out.length > 0) {
      const last = out[out.length - 1]!;
      last.message = `${last.message} ${raw.trim()}`;
    }
  }
  return out;
}
