/*
 * Shared benchmark helpers for the pnpm-vs-npm evaluation.
 * Measurement uses `/usr/bin/time -l` (CPU cycles + instructions retired + peak RSS,
 * native on Apple Silicon) plus wall-clock and df/du disk accounting.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DIRS, slug, NATIVE_ALLOWLIST, abiForTree } from '../generator/dirs.mjs';

export { DIRS, slug, NATIVE_ALLOWLIST, abiForTree };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const EVAL_ROOT = path.resolve(__dirname, '..');
export const LAYOUTS = path.join(EVAL_ROOT, 'layouts');
export const PNPM = path.join(EVAL_ROOT, 'tools', 'node_modules', '.bin', 'pnpm');
export const NPM = 'npm';

/** Native packages actually present as direct/dev deps of a tree. */
export function nativesInTree(layoutDir, treeSubdir) {
	const pkgPath = path.join(layoutDir, treeSubdir, 'package.json');
	if (!fs.existsSync(pkgPath)) { return []; }
	const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
	const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}), ...(pkg.optionalDependencies || {}) };
	return NATIVE_ALLOWLIST.filter(n => deps[n] !== undefined);
}

/** Build the node-gyp ABI env for a tree (electron/node/local). */
export function abiEnv(treeDir) {
	const abi = abiForTree(treeDir);
	const env = { ...process.env };
	if (abi) {
		env.npm_config_runtime = abi.runtime;
		env.npm_config_target = abi.target;
		env.npm_config_disturl = abi.disturl;
		env.npm_config_build_from_source = 'true';
	} else {
		delete env.npm_config_runtime; delete env.npm_config_target;
		delete env.npm_config_disturl; delete env.npm_config_build_from_source;
	}
	return env;
}

/** Run a shell command under /usr/bin/time -l; return metrics + captured output. */
export function measure(shellCmd, { cwd, env } = {}) {
	const started = Date.now();
	const res = spawnSync('/usr/bin/time', ['-l', 'sh', '-c', shellCmd], {
		cwd, env: env || process.env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
	});
	const wallMs = Date.now() - started;
	const err = res.stderr || '';
	const num = (re) => { const m = err.match(re); return m ? Number(m[1]) : null; };
	return {
		exit: res.status,
		wallMs,
		userSec: num(/([\d.]+)\s+user/),
		sysSec: num(/([\d.]+)\s+sys/),
		instructions: num(/(\d+)\s+instructions retired/),
		cycles: num(/(\d+)\s+cycles elapsed/),
		peakRssBytes: num(/(\d+)\s+peak memory footprint/),
		maxRssBytes: num(/(\d+)\s+maximum resident set size/),
		stdout: res.stdout || '',
		stderr: err,
	};
}

/** Apparent size (KiB) of a path via du -sk (follows the real bytes on disk). */
export function duKiB(p) {
	if (!fs.existsSync(p)) { return 0; }
	const r = spawnSync('du', ['-sk', p], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	const m = (r.stdout || '').match(/^(\d+)/);
	return m ? Number(m[1]) : 0;
}

/** Physical disk-space accounting for a volume: used KiB via df -k. */
export function dfUsedKiB(p) {
	const r = spawnSync('df', ['-k', p], { encoding: 'utf8' });
	const lines = (r.stdout || '').trim().split('\n');
	if (lines.length < 2) { return null; }
	const cols = lines[1].split(/\s+/);
	return Number(cols[2]); // Used (KiB)
}

/** Count files under a dir (proxy for inode/metadata pressure). */
export function countFiles(p) {
	if (!fs.existsSync(p)) { return 0; }
	const r = spawnSync('sh', ['-c', `find "${p}" | wc -l`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	return Number((r.stdout || '0').trim());
}

export function rimraf(p) { fs.rmSync(p, { recursive: true, force: true }); }
export function cpR(src, dest) { spawnSync('cp', ['-R', src, dest], { encoding: 'utf8' }); }
export function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); }

/** Write the npm run-config (.npmrc) for a tree: legacy-peer-deps + ABI target. */
export function writeNpmrc(treeAbsDir, treeDir) {
	const abi = abiForTree(treeDir);
	let rc = 'legacy-peer-deps=true\naudit=false\nfund=false\n';
	if (abi) {
		rc += `runtime=${abi.runtime}\ntarget=${abi.target}\ndisturl=${abi.disturl}\nbuild_from_source=true\n`;
	}
	fs.writeFileSync(path.join(treeAbsDir, '.npmrc'), rc);
}

/** Write the pnpm run-config (pnpm-workspace.yaml) for a tree: store + allowBuilds. */
export function writePnpmWorkspace(treeAbsDir, natives, storeDir) {
	let y = `storeDir: ${storeDir}\n`;
	if (natives.length) {
		y += 'allowBuilds:\n' + natives.map(n => `  "${n}": true`).join('\n') + '\n';
	}
	fs.writeFileSync(path.join(treeAbsDir, 'pnpm-workspace.yaml'), y);
}

/**
 * Install ONE tree with a package manager, measured end-to-end (resolve + link +
 * native builds). Returns the measurement plus node_modules size/file counts.
 *   pm: 'npm' | 'pnpm'
 *   treeAbsDir: absolute path to the tree in the work copy
 *   treeDir: canonical tree subdir (e.g. '', 'remote') for ABI selection
 *   npmCache / pnpmStore: shared cache/store dirs
 *   offline: if true, forbid network (enforces "no extraneous fetch")
 */
export function installTree(pm, { treeAbsDir, treeDir, npmCache, pnpmStore, offline, warm }) {
	const nativeList = nativesInTreeAbs(treeAbsDir);
	if (!warm) { rimraf(path.join(treeAbsDir, 'node_modules')); }
	const env = abiEnv(treeDir);
	let cmd;
	if (pm === 'npm') {
		writeNpmrc(treeAbsDir, treeDir);
		env.npm_config_cache = npmCache;
		const off = offline ? '--offline' : '--prefer-offline';
		if (warm) {
			// "up to date" path: npm install detects nothing to do (ci would wipe node_modules)
			cmd = `${NPM} install --ignore-scripts --no-audit --no-fund ${off}`;
		} else {
			cmd = `${NPM} ci --ignore-scripts --no-audit --no-fund ${off}`;
			if (nativeList.length) { cmd += ` && ${NPM} rebuild ${nativeList.map(q).join(' ')}`; }
		}
	} else {
		writePnpmWorkspace(treeAbsDir, nativeList, pnpmStore);
		const off = offline ? '--offline' : '--prefer-offline';
		// strictDepBuilds=false => non-allowlisted build scripts are skipped without failing,
		// exactly matching npm's silent skip (npm only builds the `npm rebuild <allowlist>` set).
		cmd = `${q(PNPM)} install --frozen-lockfile --config.strictDepBuilds=false ${off}`;
	}
	const m = measure(cmd, { cwd: treeAbsDir, env });
	const nm = path.join(treeAbsDir, 'node_modules');
	return { pm, treeDir, natives: nativeList, ...m, nmKiB: duKiB(nm), nmFiles: countFiles(nm) };
}

function q(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }

function nativesInTreeAbs(treeAbsDir) {
	const pkgPath = path.join(treeAbsDir, 'package.json');
	if (!fs.existsSync(pkgPath)) { return []; }
	const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
	const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}), ...(pkg.optionalDependencies || {}) };
	return NATIVE_ALLOWLIST.filter(n => deps[n] !== undefined);
}
