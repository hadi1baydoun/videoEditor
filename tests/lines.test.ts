import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readLines} from '../packages/ingest/lines.js';

test('line reader survives slow consumers that await inside the loop, with LF and CRLF endings', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avf-lines-')), file = join(dir, 'lines.txt');
  const expected = Array.from({length: 200_000}, (_, i) => `frame=${i}|pts=${i * 33}`);
  await writeFile(file, expected.slice(0, 100_000).join('\n') + '\n' + expected.slice(100_000).join('\r\n'));
  const seen: string[] = [];
  for await (const line of readLines(file)) {seen.push(line); if (seen.length % 5000 === 0) await new Promise(resolve => setTimeout(resolve, 5));}
  assert.equal(seen.length, expected.length);
  assert.deepEqual(seen.slice(99_998, 100_002), expected.slice(99_998, 100_002));
  assert.equal(seen.at(-1), expected.at(-1));
});
