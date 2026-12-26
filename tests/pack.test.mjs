import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const PACK = fileURLToPath(new URL('../store/pack.mjs', import.meta.url));
const EXTENSION = fileURLToPath(new URL('../extension', import.meta.url));
const TAR = path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32/tar.exe');

const listFiles = folder => readdirSync(folder, { recursive: true })
  .filter(name => statSync(path.join(folder, name)).isFile()).map(name => name.replaceAll('\\', '/')).sort();

test('提出用のZIPの中身は、manifest.json の key がないことだけが違う', t => {
  const folder = mkdtempSync(path.join(tmpdir(), 'pack-test-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const zip = execFileSync(process.execPath, [PACK, folder], { encoding: 'utf8' }).trim();
  const names = execFileSync(TAR, ['-t', '-f', zip], { encoding: 'utf8' }).trim().split(/\r?\n/).filter(name => !name.endsWith('/')).sort();
  assert.deepEqual(names, listFiles(EXTENSION));
  assert.equal(readFileSync(zip).toString('latin1', 0, 2), 'PK'); // tar.exe は、ZIPでないものも同じように読めてしまう

  execFileSync(TAR, ['-x', '-f', zip, '-C', folder]);
  const readBoth = name => [folder, EXTENSION].map(place => readFileSync(path.join(place, name)));
  for (const name of names.filter(name => name !== 'manifest.json')) assert.deepEqual(...readBoth(name), name);
  const [packed, { key, ...rest }] = readBoth('manifest.json').map(text => JSON.parse(text));
  assert.ok(key);
  assert.deepEqual(packed, rest);
});
