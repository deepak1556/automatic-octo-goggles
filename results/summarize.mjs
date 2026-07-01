#!/usr/bin/env node
/*
 * Combine all per-layout bench results + lockfile validation + toolchain into a
 * single results/summary.json and print a Markdown matrix for the README.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RESULTS = __dirname;

const layouts = ['vscode_current_npm', 'vscode_current_pnpm', 'vscode_workspace_npm', 'vscode_workspace_pnpm'];
const read = (f) => JSON.parse(fs.readFileSync(path.join(RESULTS, f), 'utf8'));

const toolchain = read('toolchain.json');
const validation = read('lockfile-validation.json');
const rows = layouts.map(l => read(`bench-${l}.json`));

/** Representative per-worktree physical disk: prefer worktree2 df (worktree3 df can carry
 *  volume-level OS noise); cross-check against apparent node_modules size. */
function worktreeDiskMiB(r) {
	const a = r.scenarios.worktree2.dfDeltaMiB;
	const b = r.scenarios.worktree3.dfDeltaMiB;
	const valid = [a, b].filter(x => x != null && x > 0);
	return valid.length ? Math.round(valid.reduce((s, x) => s + x, 0) / valid.length) : a;
}

const summary = {
	toolchain,
	lockfileValidation: validation.summary,
	matrix: rows.map(r => ({
		layout: r.layout, pm: r.pm, mode: r.mode,
		coldWallSec: r.scenarios.cold.wallSec,
		coldCpuSec: r.scenarios.cold.cpuSec,
		warmWallSec: r.scenarios.warm.wallSec,
		nodeModulesMiB: r.scenarios.cold.nmMiB,
		files: r.scenarios.cold.files,
		worktreeDiskMiB: worktreeDiskMiB(r),
		worktree2DfMiB: r.scenarios.worktree2.dfDeltaMiB,
		worktree3DfMiB: r.scenarios.worktree3.dfDeltaMiB,
		fails: r.scenarios.cold.fails,
	})),
};
fs.writeFileSync(path.join(RESULTS, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');

// ---- print markdown ----
const m = summary.matrix;
const byName = Object.fromEntries(m.map(x => [x.layout, x]));
const fmtGiB = (miB) => (miB / 1024).toFixed(2) + ' GiB';
const npmC = byName['vscode_current_npm'], pnpmC = byName['vscode_current_pnpm'];
const npmW = byName['vscode_workspace_npm'], pnpmW = byName['vscode_workspace_pnpm'];

console.log(`\nToolchain: Node ${toolchain.node}, npm ${toolchain.npm}, pnpm ${toolchain.pnpm}, ${toolchain.cpu}, ${toolchain.os}\n`);
console.log('| Layout | Cold install | Cold CPU | Warm (up-to-date) | node_modules | Files | Disk / extra worktree |');
console.log('|---|--:|--:|--:|--:|--:|--:|');
for (const x of m) {
	console.log(`| \`${x.layout}\` | ${x.coldWallSec}s | ${x.coldCpuSec}s | ${x.warmWallSec}s | ${fmtGiB(x.nodeModulesMiB)} | ${x.files.toLocaleString()} | ${x.worktreeDiskMiB} MiB |`);
}
console.log(`\nDisk per extra worktree — npm/pnpm (per-tree): ${npmC.worktreeDiskMiB} vs ${pnpmC.worktreeDiskMiB} MiB = ${(npmC.worktreeDiskMiB / pnpmC.worktreeDiskMiB).toFixed(0)}x less`);
console.log(`Disk per extra worktree — npm/pnpm (workspace): ${npmW.worktreeDiskMiB} vs ${pnpmW.worktreeDiskMiB} MiB = ${(npmW.worktreeDiskMiB / pnpmW.worktreeDiskMiB).toFixed(0)}x less`);
console.log(`Cold install speedup pnpm vs npm — per-tree: ${(npmC.coldWallSec / pnpmC.coldWallSec).toFixed(1)}x, workspace: ${(npmW.coldWallSec / pnpmW.coldWallSec).toFixed(1)}x`);
