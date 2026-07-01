#!/usr/bin/env node
/*
 * Benchmark orchestrator for one layout. Scenarios:
 *   prime      install once into a throwaway worktree to populate cache/store (discarded)
 *   cold       fresh worktree, warm cache: "clone + install" PM link/build mechanics
 *   warm       re-run install on the same worktree (node_modules present): "up to date"
 *   worktree2  add a 2nd worktree (cache/store primed): incremental PHYSICAL disk (df) + time
 *   worktree3  add a 3rd worktree: confirm per-worktree disk scaling
 *
 * Usage: node bench/run.mjs <vscode_current_npm|vscode_current_pnpm|vscode_workspace_npm|vscode_workspace_pnpm>
 * Env:   SUBSET="remote,extensions/git,..."  restrict trees (default: all DIRS)
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
	DIRS, LAYOUTS, EVAL_ROOT, PNPM, NPM, installTree, nativesInTree,
	writeNpmrc, writePnpmWorkspace, abiEnv, abiForTree,
	measure, duKiB, dfUsedKiB, countFiles, rimraf, cpR, ensureDir,
} from './lib.mjs';

const layoutName = process.argv[2];
if (!layoutName) { console.error('usage: run.mjs <layoutName>'); process.exit(2); }
const pm = layoutName.includes('pnpm') ? 'pnpm' : 'npm';
const mode = layoutName.includes('workspace') ? 'workspace' : 'current';
const subset = process.env.SUBSET ? process.env.SUBSET.split(',').map(s => s === 'root' ? '' : s) : null;

const CACHE_ROOT = path.join(EVAL_ROOT, '.cache');
const NPM_CACHE = path.join(CACHE_ROOT, 'npm-cache');       // shared across npm layouts (one machine, one cache)
const PNPM_STORE = path.join(CACHE_ROOT, 'pnpm-store');     // shared across pnpm layouts (content-addressable store)
const WT_ROOT = path.join(CACHE_ROOT, 'worktrees', layoutName);
const srcLayout = path.join(LAYOUTS, layoutName);

ensureDir(CACHE_ROOT); ensureDir(WT_ROOT);

function log(...a) { console.log(`[${layoutName}]`, ...a); }

// ---- install a whole layout copy (all selected trees) ----
function installCurrent(workDir, { offline, warm }) {
	const trees = (subset || DIRS);
	const per = [];
	let wall = 0, cpu = 0, nmKiB = 0, files = 0, fails = [];
	for (const dir of trees) {
		const treeAbsDir = path.join(workDir, dir);
		if (!fs.existsSync(path.join(treeAbsDir, 'package.json'))) { continue; }
		const r = installTree(pm, { treeAbsDir, treeDir: dir, npmCache: NPM_CACHE, pnpmStore: PNPM_STORE, offline, warm });
		wall += r.wallMs; cpu += (r.userSec || 0) + (r.sysSec || 0); nmKiB += r.nmKiB; files += r.nmFiles;
		if (r.exit !== 0) { fails.push({ dir: dir || 'root', tail: r.stderr.split('\n').slice(-6).join(' ') }); }
		per.push({ dir: dir || 'root', exit: r.exit, wallMs: r.wallMs, cpuSec: +((r.userSec || 0) + (r.sysSec || 0)).toFixed(2), nmKiB: r.nmKiB, files: r.nmFiles, natives: r.natives.length });
	}
	return { wallMs: wall, cpuSec: +cpu.toFixed(2), nmKiB, files, fails, per };
}

function installWorkspace(workDir, { offline }) {
	// Single root install. Gather all natives across packages for allowlist.
	const trees = (subset || DIRS);
	const allNatives = new Set();
	for (const dir of trees) {
		for (const n of nativesInTree(srcLayout, mode === 'workspace' ? path.join('packages', slugOf(dir)) : dir)) { allNatives.add(n); }
	}
	const natives = [...allNatives];
	rimraf(path.join(workDir, 'node_modules'));
	// workspace installs against local node ABI (per-package ABI not expressible in one workspace)
	const env = { ...process.env };
	delete env.npm_config_runtime; delete env.npm_config_target; delete env.npm_config_disturl; delete env.npm_config_build_from_source;
	let cmd;
	if (pm === 'npm') {
		fs.writeFileSync(path.join(workDir, '.npmrc'), 'legacy-peer-deps=true\naudit=false\nfund=false\n');
		env.npm_config_cache = NPM_CACHE;
		const off = offline ? '--offline' : '--prefer-offline';
		cmd = `${NPM} install --ignore-scripts --no-audit --no-fund ${off}`;
		if (natives.length) { cmd += ` && ${NPM} rebuild ${natives.map(q).join(' ')}`; }
	} else {
		// pnpm workspace yaml already exists (packages + allowBuilds from generator); add store + natives
		let y = `packages:\n  - "packages/*"\nstoreDir: ${PNPM_STORE}\n`;
		if (natives.length) { y += 'allowBuilds:\n' + natives.map(n => `  "${n}": true`).join('\n') + '\n'; }
		fs.writeFileSync(path.join(workDir, 'pnpm-workspace.yaml'), y);
		const off = offline ? '--offline' : '--prefer-offline';
		cmd = `${q(PNPM)} install --config.strictDepBuilds=false ${off}`;
	}
	const m = measure(cmd, { cwd: workDir, env });
	const nm = path.join(workDir, 'node_modules');
	const per = [];
	// per-package node_modules also exist under packages/*/node_modules for pnpm
	return { wallMs: m.wallMs, cpuSec: +(((m.userSec || 0) + (m.sysSec || 0))).toFixed(2), nmKiB: duKiB(workDir), files: countFiles(workDir), fails: m.exit === 0 ? [] : [{ dir: 'root', tail: m.stderr.split('\n').slice(-8).join(' ') }], per, exit: m.exit };
}

function slugOf(dir) { return dir === '' ? 'root' : dir.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, ''); }
function q(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }

function freshWorktree(name) {
	const wt = path.join(WT_ROOT, name);
	rimraf(wt); cpR(srcLayout, wt); return wt;
}

function install(workDir, opts) { return mode === 'workspace' ? installWorkspace(workDir, opts) : installCurrent(workDir, opts); }

// ---- run scenarios ----
const results = { layout: layoutName, pm, mode, subset: subset ? (subset.map(s => s || 'root')) : 'ALL', startedAt: new Date().toISOString(), scenarios: {} };

log('PRIME (populate cache/store, discarded)…');
const wtPrime = freshWorktree('prime');
const primed = install(wtPrime, { offline: false });
log(`  prime done: wall=${(primed.wallMs / 1000).toFixed(1)}s fails=${primed.fails.length}`);
if (primed.fails.length) { for (const f of primed.fails.slice(0, 8)) { log('   FAIL', f.dir, f.tail); } }

log('COLD (fresh worktree, warm cache)…');
const wtCold = freshWorktree('cold');
const dfBeforeCold = dfUsedKiB(WT_ROOT);
const cold = install(wtCold, { offline: false });
const dfAfterCold = dfUsedKiB(WT_ROOT);
cold.dfDeltaKiB = dfAfterCold - dfBeforeCold;
results.scenarios.cold = summarize(cold);
log(`  cold: wall=${(cold.wallMs / 1000).toFixed(1)}s cpu=${cold.cpuSec}s nm=${(cold.nmKiB / 1024).toFixed(0)}MiB files=${cold.files} fails=${cold.fails.length}`);

log('WARM (re-run on same worktree)…');
const warm = install(wtCold, { offline: true, warm: true });
results.scenarios.warm = summarize(warm);
log(`  warm: wall=${(warm.wallMs / 1000).toFixed(1)}s cpu=${warm.cpuSec}s fails=${warm.fails.length}`);

for (const [name, key] of [['worktree2', 'wt2'], ['worktree3', 'wt3']]) {
	log(`${name.toUpperCase()} (add worktree, cache/store primed)…`);
	const wt = freshWorktree(key);
	const dfBefore = dfUsedKiB(WT_ROOT);
	const r = install(wt, { offline: true });
	const dfAfter = dfUsedKiB(WT_ROOT);
	r.dfDeltaKiB = dfAfter - dfBefore;
	results.scenarios[name] = summarize(r);
	log(`  ${name}: wall=${(r.wallMs / 1000).toFixed(1)}s cpu=${r.cpuSec}s nm=${(r.nmKiB / 1024).toFixed(0)}MiB dfDelta=${(r.dfDeltaKiB / 1024).toFixed(0)}MiB fails=${r.fails.length}`);
}

results.sharedNpmCacheKiB = pm === 'npm' ? duKiB(NPM_CACHE) : 0;
results.sharedPnpmStoreKiB = pm === 'pnpm' ? duKiB(PNPM_STORE) : 0;
results.finishedAt = new Date().toISOString();

function summarize(r) {
	return {
		wallSec: +(r.wallMs / 1000).toFixed(2), cpuSec: r.cpuSec,
		nmMiB: +(r.nmKiB / 1024).toFixed(1), files: r.files,
		dfDeltaMiB: r.dfDeltaKiB != null ? +(r.dfDeltaKiB / 1024).toFixed(1) : null,
		fails: r.fails.length, failSample: r.fails.slice(0, 6), per: r.per,
	};
}

ensureDir(path.join(EVAL_ROOT, 'results'));
fs.writeFileSync(path.join(EVAL_ROOT, 'results', `bench-${layoutName}.json`), JSON.stringify(results, null, 2) + '\n');
log('DONE ->', `results/bench-${layoutName}.json`);
