// Chromeウェブストアに提出するZIPを作る: node store/pack.mjs [置き場所]
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const TAR = path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32/tar.exe'); // Windowsに付いている。ZIPも作れる

const here = import.meta.dirname;
const [folder = here] = process.argv.slice(2);
const copy = mkdtempSync(path.join(tmpdir(), 'pack-'));
cpSync(path.join(here, '../extension'), copy, { recursive: true });

// key は、手元で読み込んだときのIDを固定するためのもの。ストアでは、ストアがIDを決めるので外す
const { key, ...manifest } = JSON.parse(readFileSync(path.join(copy, 'manifest.json'), 'utf8'));
writeFileSync(path.join(copy, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

const zip = path.resolve(folder, `history-pinpoint-delete-${manifest.version}.zip`);
rmSync(zip, { force: true });
execFileSync(TAR, ['-a', '-c', '-f', zip, '-C', copy, ...readdirSync(copy)]);
rmSync(copy, { recursive: true });
console.log(zip);
