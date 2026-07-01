#!/usr/bin/env node
// Quick driver: install one tree for one PM and print metrics. Usage:
//   node bench/test-tree.mjs <npm|pnpm> <treeDir> [offline]
import path from 'node:path';
import { installTree, LAYOUTS, cpR, rimraf, ensureDir } from './lib.mjs';

const pm = process.argv[2];
const treeDir = process.argv[3] === 'root' ? '' : (process.argv[3] || 'remote');
const offline = process.argv[4] === 'offline';
const layoutName = pm === 'npm' ? 'vscode_current_npm' : 'vscode_current_pnpm';

const work = `/tmp/tt-${pm}-${(treeDir || 'root').replace(/\//g, '_')}`;
rimraf(work); ensureDir(path.dirname(work));
cpR(path.join(LAYOUTS, layoutName, treeDir || '.'), work);

const res = installTree(pm, {
	treeAbsDir: work, treeDir,
	npmCache: '/tmp/tt-npm-cache', pnpmStore: '/tmp/tt-pnpm-store', offline,
});
const g = 1024 * 1024;
console.log(JSON.stringify({
	pm, treeDir: treeDir || 'root', exit: res.exit, natives: res.natives,
	wallSec: (res.wallMs / 1000).toFixed(2),
	userSec: res.userSec, sysSec: res.sysSec,
	instructionsB: res.instructions ? (res.instructions / 1e9).toFixed(2) + 'B' : null,
	cyclesB: res.cycles ? (res.cycles / 1e9).toFixed(2) + 'B' : null,
	peakRssMB: res.peakRssBytes ? (res.peakRssBytes / g).toFixed(0) : null,
	nmMiB: (res.nmKiB / 1024).toFixed(1), nmFiles: res.nmFiles,
}, null, 2));
if (res.exit !== 0) { console.error('--- tail stderr ---\n' + res.stderr.split('\n').slice(-15).join('\n')); }
process.exit(res.exit === 0 ? 0 : 1);
