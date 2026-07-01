# pnpm vs npm — evaluation on the VS Code package layout

A reproducible benchmark that compares **pnpm** against **npm** on a faithful mock of
[microsoft/vscode](https://github.com/microsoft/vscode)'s multi-tree package layout, in
both **per-tree (non-workspace)** and **workspace** configurations.

> **Toolchain:** Node v25.9.0, npm 11.18.0, pnpm 11.9.0 · Apple M1 (8 cores) · macOS 26.6 · APFS

---

## TL;DR — results

Full VS Code layout: **55 independent trees**, dependencies pinned **1:1** to VS Code's
committed lockfiles. Native modules are really compiled (Electron 42.5.0 for the client,
Node 24.17.0 for `remote`, local Node elsewhere) via a build-script allowlist — **0 failures**.

| Layout | Cold install | CPU (user+sys) | Warm (up-to-date) | `node_modules` | Files | **Disk / extra worktree** |
|---|--:|--:|--:|--:|--:|--:|
| `current_npm`  (per-tree, npm)  | 104 s | 192 s | 15 s | 5.49 GiB | 242,859 | **5,729 MiB** |
| `current_pnpm` (per-tree, pnpm) | **48 s** | **91 s** | 16 s | 5.49 GiB | 254,692 | **131 MiB** |
| `workspace_npm`  (workspace, npm)  | 72 s | 142 s | 50 s | 3.76 GiB | 180,882 | **3,890 MiB** |
| `workspace_pnpm` (workspace, pnpm) | **39 s** | **75 s** | 17 s | 3.04 GiB | 178,758 | **106 MiB** |

*"Disk / extra worktree"* = physical volume growth (`df`) when adding another git worktree
with a fresh install, the shared cache/store already primed.

### Headline findings

1. **Disk across worktrees (the big one).** Every extra npm worktree costs a **full copy**
   (~5.7 GiB per-tree / ~3.9 GiB workspace). pnpm hardlinks/CoW-clones from a shared store, so
   an extra worktree costs only **~130 MiB** (per-tree) / **~106 MiB** (workspace) — **~40× less**.
   That ~130 MiB is exactly the recompiled native `.node` binaries, which are **not** shared
   across worktrees (matches the issue's prediction). One shared pnpm store (3.8 GiB) backs all
   worktrees; npm keeps a 2.0 GiB cache **and still copies everything into every tree**.

2. **Cold install speed.** pnpm is **~2.2× faster** per-tree (48 s vs 104 s) and **~1.8×**
   for workspace (39 s vs 72 s) — it links from the store instead of copying.

3. **Workspace vs per-tree (Q1).** Hoisting dedupes: workspace `node_modules` is smaller than
   per-tree for both PMs. But **npm workspaces have a slow "up-to-date" path** (50 s warm — it
   re-resolves the whole hoisted graph) and trade away per-tree isolation and per-tree ABI
   targeting. **`workspace_pnpm` is the best cell** on every axis: fastest cold (39 s), smallest
   `node_modules` (3.04 GiB), cheapest worktree (106 MiB), fast warm (17 s).

4. **Native builds work for both** via a per-package allowlist (no blanket `--ignore-scripts`):
   npm = `npm ci --ignore-scripts` + `npm rebuild <allowlist>`; pnpm 11 = `allowBuilds:` map in
   `pnpm-workspace.yaml` (+ `--config.strictDepBuilds=false` to skip the rest without failing).

---

## Lockfile fidelity & safety (validated 1:1)

`node generator/validate-locks.mjs` → **PASS**. Every package the eval installs is one VS Code
already vets — nothing extraneous reaches the system.

- **npm: 55/55 lockfiles byte-identical** to VS Code → `npm ci` installs *exactly* VS Code's
  versions.
- **pnpm: 55/55 direct-dependency 1:1** (locks produced by `pnpm import` from the same npm
  locks). 2 direct deps resolve to a *higher* version that is **also already in VS Code's own
  locks** (safe dedup hoist), not a new package.
- **36 transitive deps** that pnpm's resolver includes but npm pruned (e.g. `cpu-features`←`ssh2`,
  the karma stack←`@vscode/test-web`) are all reachable from VS Code's **own** direct
  dependencies — `pnpm import` cannot introduce a top-level package.
- VS Code declared universe checked: **2,212 names / 3,069 name@version**.

Details: [`results/lockfile-validation.json`](results/lockfile-validation.json).

---

## How to reproduce

Requires a local `microsoft/vscode` checkout (default `/Users/demohan/github/vscode`; override
with `VSCODE_ROOT`), Node 25.x, and Xcode Command Line Tools (for native compiles).

```bash
# 1. install the pinned tooling (standalone pnpm + a yaml parser)
npm --prefix tools install

# 2. generate the four 1:1 layouts from your VS Code checkout
VSCODE_ROOT=/path/to/vscode node generator/generate.mjs

# 3. prove the lockfiles are 1:1 / safe
node generator/validate-locks.mjs

# 4. run the benchmark for one layout (or all)
node bench/run.mjs vscode_current_pnpm
#   layouts: vscode_current_npm | vscode_current_pnpm | vscode_workspace_npm | vscode_workspace_pnpm

# ...or everything + summary in one go
bash bench/run-all.sh

# 5. print / regenerate the summary matrix
node results/summarize.mjs
```

Each `bench/run.mjs <layout>` executes: **prime** (populate cache/store, discarded) → **cold**
(fresh worktree, warm cache) → **warm** (re-run, "up-to-date") → **worktree2 / worktree3** (add
worktrees, measure incremental physical disk). Results land in `results/bench-<layout>.json`.

---

## Repository layout

```
generator/
  dirs.mjs            the 55 install trees, native allowlist, per-tree ABI targets
  generate.mjs        copies REAL vscode package.json + package-lock.json per tree; `pnpm import`
  validate-locks.mjs  proves eval locks are 1:1 with vscode & introduce no external packages
bench/
  lib.mjs             measurement (/usr/bin/time -l + df/du) and per-tree install logic
  run.mjs             per-layout orchestrator (prime/cold/warm/worktree scenarios)
  run-all.sh          runs all four layouts + summary
tools/                pinned standalone pnpm + js-yaml (package.json committed; node_modules ignored)
layouts/              generated: 4 layouts, each = package.json + lockfiles only (node_modules ignored)
results/              toolchain.json, lockfile-validation.json, bench-*.json, summary.json
```

---

## Methodology & caveats

- **Fairness.** Both PMs install from committed lockfiles (npm `ci` / pnpm `--frozen-lockfile`),
  build the **same** native allowlist, and share a per-PM cache/store on the same APFS volume so
  hardlinks work. Warm cache is primed once to remove network variance.
- **`@parcel/watcher`** is excluded from the *from-source* allowlist (its 2.5.6 sources hit a
  C++ `std::optional` toolchain error); both PMs use its official prebuilt binary identically.
- **Native ABI.** Client→Electron 42.5.0, `remote`→Node 24.17.0 mirror VS Code's real per-tree
  `.npmrc`. Workspace installs use a single (local-Node) ABI — per-package ABI targeting is
  awkward under one workspace manifest, itself a finding for a migration.
- **pnpm 11 config changes surfaced:** `pnpm.overrides`/`onlyBuiltDependencies` in
  `package.json` are ignored (moved to `pnpm-workspace.yaml`); `pnpm import` does not apply
  overrides; unapproved build scripts are a hard error unless `strictDepBuilds=false`.
