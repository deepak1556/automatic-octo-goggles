#!/usr/bin/env bash
# Run the full pnpm-vs-npm benchmark matrix (4 layouts) and print the summary.
# Prereqs: Node 25.x active, tools/ installed (npm --prefix tools install).
set -euo pipefail
cd "$(dirname "$0")/.."

echo "==> Regenerating 1:1 layouts from the VS Code checkout"
node generator/generate.mjs

echo "==> Validating lockfiles are 1:1 with VS Code"
node generator/validate-locks.mjs

for layout in vscode_current_npm vscode_current_pnpm vscode_workspace_npm vscode_workspace_pnpm; do
	echo "==> Benchmarking $layout"
	node bench/run.mjs "$layout" | tee "results/log-$layout.txt"
done

echo "==> Summary"
node results/summarize.mjs
