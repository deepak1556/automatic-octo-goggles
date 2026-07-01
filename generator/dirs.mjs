/*
 * Canonical list of independent install trees, copied verbatim from the VS Code
 * repo's build/npm/dirs.ts (distro entries excluded — absent in a clean checkout).
 */
export const DIRS = [
	'',
	'build',
	'build/rspack',
	'build/vite',
	'extensions',
	'extensions/configuration-editing',
	'extensions/copilot',
	'extensions/css-language-features',
	'extensions/css-language-features/server',
	'extensions/debug-auto-launch',
	'extensions/debug-server-ready',
	'extensions/emmet',
	'extensions/extension-editing',
	'extensions/git',
	'extensions/git-base',
	'extensions/github',
	'extensions/github-authentication',
	'extensions/grunt',
	'extensions/gulp',
	'extensions/html-language-features',
	'extensions/html-language-features/server',
	'extensions/ipynb',
	'extensions/jake',
	'extensions/json-language-features',
	'extensions/json-language-features/server',
	'extensions/markdown-language-features',
	'extensions/markdown-math',
	'extensions/media-preview',
	'extensions/merge-conflict',
	'extensions/mermaid-markdown-features',
	'extensions/microsoft-authentication',
	'extensions/notebook-renderers',
	'extensions/npm',
	'extensions/php-language-features',
	'extensions/references-view',
	'extensions/search-result',
	'extensions/simple-browser',
	'extensions/tunnel-forwarding',
	'extensions/terminal-suggest',
	'extensions/typescript-language-features',
	'extensions/vscode-api-tests',
	'extensions/vscode-colorize-tests',
	'extensions/vscode-colorize-perf-tests',
	'extensions/vscode-test-resolver',
	'remote',
	'remote/web',
	'test/automation',
	'test/integration/browser',
	'test/monaco',
	'test/smoke',
	'test/mcp',
	'.vscode/extensions/vscode-selfhost-import-aid',
	'.vscode/extensions/vscode-selfhost-test-provider',
	'.vscode/extensions/vscode-extras',
	'.vscode/extensions/vscode-pr-pinger',
];

export function slug(dir) {
	return dir === '' ? 'root' : dir.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/*
 * Dependency packages whose native build scripts we permit (node-gyp from-source
 * or prebuilt install). Everything else is denied by default under both package
 * managers. Windows-only packages are listed for completeness but skipped on macOS.
 *
 * NOTE: @parcel/watcher is intentionally EXCLUDED — its 2.5.6 sources fail to compile
 * from source in this toolchain (std::optional / C++ standard mismatch), and it ships
 * official prebuilt binaries (@parcel/watcher-darwin-arm64) that BOTH package managers
 * install identically. Forcing its from-source build is orthogonal to the npm-vs-pnpm
 * comparison, so we let both use the prebuild. (Documented in README.)
 */
export const NATIVE_ALLOWLIST = [
	'@vscode/deviceid',
	'@vscode/native-watchdog',
	'@vscode/policy-watcher',
	'@vscode/spdlog',
	'@vscode/sqlite3',
	'@vscode/windows-mutex',
	'@vscode/windows-process-tree',
	'@vscode/windows-registry',
	'@vscode/windows-ca-certs',
	'kerberos',
	'native-is-elevated',
	'native-keymap',
	'node-pty',
];

/*
 * Per-tree native ABI build target (mirrors VS Code's real per-tree .npmrc):
 *   client/root  -> Electron 42.5.0   (root .npmrc: runtime=electron target=42.5.0)
 *   remote       -> Node 24.17.0      (remote/.npmrc: runtime=node target=24.17.0)
 *   everything else -> local Node (no override; node-gyp targets the running node)
 */
export function abiForTree(dir) {
	if (dir === '') {
		return { runtime: 'electron', target: '42.5.0', disturl: 'https://electronjs.org/headers' };
	}
	if (dir === 'remote') {
		return { runtime: 'node', target: '24.17.0', disturl: 'https://nodejs.org/dist' };
	}
	return null; // local node ABI
}
