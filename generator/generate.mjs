#!/usr/bin/env node
/*
 * Generate a 1:1 mock of the VS Code package layout for the pnpm-vs-npm evaluation.
 *
 * Fidelity/safety: every tree's REAL package.json + package-lock.json is copied
 * verbatim from the VS Code checkout, so the eval installs ONLY (name@version)
 * pairs already vetted and committed by VS Code — nothing extraneous. Only the
 * top-level `scripts` block is removed (VS Code's own install orchestration /
 * repo harness — NOT dependency build scripts, which live in node_modules and
 * are governed by the package-manager build-script allowlist).
 *
 * Emits four layouts under ../layouts:
 *   vscode_current_npm    per-tree (non-workspace), npm  (install: npm ci)
 *   vscode_current_pnpm   per-tree (non-workspace), pnpm (lock via `pnpm import`)
 *   vscode_workspace_npm  single npm workspace (packages/*)
 *   vscode_workspace_pnpm single pnpm workspace (packages/*)
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DIRS, slug, NATIVE_ALLOWLIST } from './dirs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EVAL_ROOT = path.resolve(__dirname, '..');
const VSCODE_ROOT = process.env.VSCODE_ROOT || '/Users/demohan/github/vscode';
const LAYOUTS = path.join(EVAL_ROOT, 'layouts');
const PNPM = path.join(EVAL_ROOT, 'tools', 'node_modules', '.bin', 'pnpm');

function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); }
function writeJson(p, obj) { ensureDir(path.dirname(p)); fs.writeFileSync(p, JSON.stringify(obj, null, 2) + '\n'); }

/** Read real package.json and strip the top-level scripts block. */
function loadStrippedPackageJson(dir) {
	const p = path.join(VSCODE_ROOT, dir, 'package.json');
	const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
	delete pkg.scripts;      // remove repo lifecycle/orchestration (not dependency builds)
	delete pkg.packageManager; // avoid corepack pinning interfering with our toolchain
	return pkg;
}

function copyLock(srcDir, destPkgDir) {
	const src = path.join(VSCODE_ROOT, srcDir, 'package-lock.json');
	if (!fs.existsSync(src)) { throw new Error(`missing lock: ${srcDir}`); }
	fs.copyFileSync(src, path.join(destPkgDir, 'package-lock.json'));
}

/** Recursively copy a directory (used for local `file:` dependencies), skipping node_modules. */
function copyDirRecursive(src, dest) {
	fs.mkdirSync(dest, { recursive: true });
	for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
		if (entry.name === 'node_modules') { continue; }
		const s = path.join(src, entry.name);
		const d = path.join(dest, entry.name);
		if (entry.isDirectory()) { copyDirRecursive(s, d); }
		else if (entry.isFile()) { fs.copyFileSync(s, d); }
	}
}

/** Copy any local `file:`-referenced dependency directories (e.g. packageMocks). */
function copyFileDeps(pkg, srcDir, destDir) {
	const all = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}), ...(pkg.optionalDependencies || {}) };
	for (const spec of Object.values(all)) {
		if (typeof spec === 'string' && spec.startsWith('file:')) {
			const rel = spec.slice('file:'.length);
			const from = path.join(VSCODE_ROOT, srcDir, rel);
			const to = path.join(destDir, rel);
			if (fs.existsSync(from)) { copyDirRecursive(from, to); }
		}
	}
}

function main() {
	console.log(`Generating 1:1 layouts from ${VSCODE_ROOT}`);
	const trees = DIRS.map(dir => ({ dir, slug: slug(dir), pkg: loadStrippedPackageJson(dir) }));

	// Guard: workspace requires unique package names. Detect real-name collisions.
	const nameCount = {};
	for (const t of trees) { const n = t.pkg.name || t.slug; nameCount[n] = (nameCount[n] || 0) + 1; }
	const collisions = Object.entries(nameCount).filter(([, c]) => c > 1).map(([n]) => n);

	fs.rmSync(LAYOUTS, { recursive: true, force: true });

	// ---- (A) Per-tree layouts (real nested paths) ----
	for (const variant of ['npm', 'pnpm']) {
		const base = path.join(LAYOUTS, `vscode_current_${variant}`);
		for (const t of trees) {
			const dest = path.join(base, t.dir);
			ensureDir(dest);
			writeJson(path.join(dest, 'package.json'), t.pkg);
			copyLock(t.dir, dest);
			copyFileDeps(t.pkg, t.dir, dest);
		}
		writeJson(path.join(base, '.eval.json'), {
			layout: 'current', pm: variant,
			nativeAllowlist: NATIVE_ALLOWLIST,
			trees: trees.map(t => t.dir),
		});
	}

	// ---- pnpm per-tree: translate each npm lock -> pnpm lock (same versions) ----
	console.log('Running `pnpm import` per tree for vscode_current_pnpm ...');
	const pnpmBase = path.join(LAYOUTS, 'vscode_current_pnpm');
	let ok = 0, fail = [];
	for (const t of trees) {
		const dir = path.join(pnpmBase, t.dir);
		try {
			execFileSync(PNPM, ['import'], { cwd: dir, stdio: 'pipe' });
			// pnpm import leaves package-lock.json in place; keep it for reference but
			// pnpm installs from pnpm-lock.yaml. Verify the pnpm lock exists.
			if (!fs.existsSync(path.join(dir, 'pnpm-lock.yaml'))) { throw new Error('no pnpm-lock.yaml produced'); }
			ok++;
		} catch (e) {
			fail.push({ dir: t.dir, err: (e.stderr?.toString() || e.message).split('\n').slice(-3).join(' ') });
		}
	}
	console.log(`  pnpm import ok: ${ok}/${trees.length}` + (fail.length ? `, failed: ${fail.length}` : ''));
	for (const f of fail) { console.log(`   ! ${f.dir}: ${f.err}`); }

	// ---- (B) Workspace layouts (flatten trees into packages/<slug>) ----
	// Names forced to @eval/<slug> to guarantee uniqueness; dependency versions stay 1:1.
	for (const variant of ['npm', 'pnpm']) {
		const base = path.join(LAYOUTS, `vscode_workspace_${variant}`);
		for (const t of trees) {
			const pkg = { ...t.pkg, name: `@eval/${t.slug}` };
			const dest = path.join(base, 'packages', t.slug);
			writeJson(path.join(dest, 'package.json'), pkg);
			copyFileDeps(t.pkg, t.dir, dest);
		}
		const rootPkg = { name: '@eval/workspace-root', version: '0.0.0', private: true };
		if (variant === 'npm') { rootPkg.workspaces = ['packages/*']; }
		writeJson(path.join(base, 'package.json'), rootPkg);
		if (variant === 'pnpm') {
			fs.writeFileSync(path.join(base, 'pnpm-workspace.yaml'),
				'packages:\n  - "packages/*"\nonlyBuiltDependencies:\n' +
				NATIVE_ALLOWLIST.map(n => `  - "${n}"`).join('\n') + '\n');
		}
		writeJson(path.join(base, '.eval.json'), {
			layout: 'workspace', pm: variant,
			nativeAllowlist: NATIVE_ALLOWLIST,
			trees: trees.map(t => t.slug),
		});
	}

	writeJson(path.join(EVAL_ROOT, 'generator', 'metadata.json'), {
		generatedFrom: VSCODE_ROOT,
		generatedAt: new Date().toISOString(),
		treeCount: trees.length,
		realNameCollisions: collisions,
		pnpmImportFailures: fail,
		nativeAllowlist: NATIVE_ALLOWLIST,
	});

	console.log('\nLayouts written:');
	for (const l of fs.readdirSync(LAYOUTS)) { console.log('  -', l); }
	if (collisions.length) { console.log('real-name collisions (workspace uses @eval/<slug>):', collisions); }
}

main();
