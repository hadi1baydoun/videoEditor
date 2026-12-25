import {createReadStream} from 'node:fs';

/** Lines of a UTF-8 file (LF or CRLF). Built on the stream's own async iterator, which pauses while the consumer awaits.
 * readline's async iteration can throw "readline was closed" when the input ends while the loop body is awaiting
 * (seen importing a real recording, 2026-09-28); this reader cannot. */
export async function* readLines(path: string): AsyncGenerator<string> {
  let rest = '';
  for await (const chunk of createReadStream(path, {encoding: 'utf8'})) {
    rest += chunk as string;
    let index: number;
    while ((index = rest.indexOf('\n')) >= 0) {
      const line = rest.slice(0, index);
      rest = rest.slice(index + 1);
      yield line.endsWith('\r') ? line.slice(0, -1) : line;
    }
  }
  if (rest.length) yield rest.endsWith('\r') ? rest.slice(0, -1) : rest;
}
