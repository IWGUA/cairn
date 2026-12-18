# cairn Usage Guide (English)

> A research trail CLI: a Markdown graph that answers **Was this path tried? Why did it die? Is that conclusion still valid?**
> Background: [plan.md](plan.md) · Validation: [M0.md](M0.md) · Related systems: [related-systems.en.md](related-systems.en.md)

---

## 1. Install and initialize

**Requires** [Bun](https://bun.sh) ≥ 1.2.

```bash
git clone https://github.com/IWGUA/cairn.git
cd cairn
bun install
bun link                 # Recommended: `cairn` on PATH (global skill wrapper uses it first)
cairn --help

# Without link: bun src/cli.ts --help
```

**No clone?** Download `cairn-trail-0.3.1.tgz` from [GitHub Releases](https://github.com/IWGUA/cairn/releases/latest), then run `npm install -g ./cairn-trail-0.3.1.tgz` from the download directory. All four commands are installed; running them still requires Bun ≥ 1.2. No npm account is needed.

**No Bun?** For distribution, `bun run build:binaries` produces single-file binaries (building needs Bun; running them does not; the Bun runtime is embedded, 61–85 MiB; only Linux x64 has been run-tested locally, other platforms are format-checked only). See [README](../README.md) for the size table.

**Initialize in a research repo** (creates `.cairn/config.json` and `.cairn/nodes/`):

```bash
cd /path/to/your-project
cairn init
```

- Only this project's `.cairn/` is read. Without `--root`, the current directory wins if it already has a trail; otherwise the CLI walks up only to the nearest directory that contains `.git`. With no `.git`, it does not leave the current directory — a non-Git project must pass `--root /path/to/project` from a subdirectory. Inside a Git repo, if a parent already has a trail, `cairn init` in a child directory fails unless `--force`. A missing trail is exit 1, not proof the path is new, and is not a reason to `init` a second graph.
- Commit `.cairn/` with your project. Atomic writes use `.cairn/.tmp-*` (gitignored).

---

## 2. Core workflow

| Question | Command |
|---|---|
| Was this path tried? | `cairn check "keywords"` |
| Why did it die; where is evidence? | `cairn why <id or title>` |
| Is the conclusion still valid? | `cairn check` / `cairn why` (superseded premises, condition drift) |

### 2.1 Before you experiment: dedupe

```bash
cairn check "esbuild whole pipeline" --json
cairn check "swap compiler" "bundler replace"   # aliases, mixed languages
```

**Exit codes** (for scripts and CI):

| Code | Meaning | What to do |
|---|---|---|
| `0` | No **final negative** hit | Still read **triage coverage** in output; empty graph ≠ never tried |
| `3` | Final negative, **no reopen signals** | **Stop**; run `why`; do not retry by default |
| `4` | Only reopenable negatives | Explain resolved blockers / superseded premises / condition drift / poisoned measurement |
| `1` | Error | Fix data or arguments |

`--reopen "<one sentence>"` is only for a final refute. It is stored as `reopen`. Frontier labels it 自述可重开 when no automatic reopen signal applies. The sentence does not turn exit 3 into 4. A poisoned measurement (`edit --poison-by`) is another automatic signal: exit 3 becomes 4, and it does not follow `--from`. `--poison-scope "<one sentence>"` only says where that bad measurement applies; it does not turn 4 back into 3, and leaving it empty does not mean the bad measurement applies everywhere.

### 2.2 Log one experiment

Prefer **one command** from experiment to verdict:

```bash
cairn log "Disable sourcemaps to shorten build" \
  --dir dir-frontend \
  --hyp hyp-sourcemap \
  --verdict refute --final \
  --conditions runner=small --conditions jobs=2 \
  --method "3 CI runs + 3 local" \
  --result "No meaningful wall-clock gain vs baseline" \
  --evidence runs://2026-12-09/sourcemap-off.json \
  --commit abc1234 \
  --hits blk-disk-quota \
  --yields "new:Disabling sourcemaps is not worth it"
```

**Enforced rules**:

- `refute` + `final`: at least one `conditions` entry (`axis=value`) and one `evidence` (`--commit` counts);
- `blocked`: must `--hits` a blocker (`new:<title>` creates one);
- `inconclusive`: `--result` must state why (sample size, noise, bug, environment, …);
- **Final experiments are immutable**; overturn with a new experiment (`--from`) or finding (`--supersedes`), not `verdict` again.
- `--against <experiment>` records which run this one is compared with. It is not `--from`: the baseline is not a parent, and it does not change `check`'s exit code. A comparison that loops back is rejected; a loop already in the files is `compares-cycle` from `doctor`. Add one later with `edit --against`, drop it with `--against-remove`.
- `--relies-on <experiment or finding>` records whose result this run's work rests on still standing. It is not `--assumes` and not `--uses`: a superseded premise reopens the node, and a use only says the numbers went into this run. Reliance says the work should be reread if the other side no longer stands, but it does not reopen the run and it does not change `check`'s exit code. The same node cannot be both used and relied on. A reliance that loops back is rejected; a loop already in the files is `relies-cycle` from `doctor`, and listing the same node as both is `relies-conflict`. Add one later with `edit --relies-on`, drop it with `--relies-on-remove`. A final experiment can still be edited, because the verdict stays.
- `--replicates <experiment or finding>` records whose claim this run reproduces. It is not `--from`, not `--against`, and not `--inspired-by`: a reproduction does not rewrite the original verdict, and it does not change `check`'s exit code. A replication that loops back is rejected; a loop already in the files is `replicates-cycle` from `doctor`. Add one later with `edit --replicates`, drop it with `--replicates-remove`.
- `fnd --gathers <experiment>` records which runs a finding collects. It is not `--yields`: gathering is not a yield, and it does not change `check`'s exit code. A gather that loops back through a yield is rejected; a loop already in the files is `gathers-cycle` from `doctor`. Add one later with `edit --gathers`, drop it with `--gathers-remove`.
- `fnd --generalizes <experiment or finding>` records that this finding widens an already scoped local result. It is not `--supersedes` and not `--gathers`: the target stays, and `check`'s exit code does not change. The finding and every target must already have a `scope`; an empty scope is not "applies everywhere". A widen that loops back is rejected. A loop already in the files is `generalizes-cycle` from `doctor`; a missing scope is `generalizes-scope`. A node that is widened cannot be cleared with `edit --scope ""`. Add one later with `edit --generalizes`, drop it with `--generalizes-remove`.
- `fnd --narrows <experiment or finding>` records that this finding restricts a broader claim. It is not `--supersedes` and not `--generalizes`: the target stays, and `check`'s exit code does not change. The finding itself must already have a `scope`. The target may omit one; an empty scope is not "applies everywhere" and not "already void". A narrow that loops back is rejected. A loop already in the files is `narrows-cycle` from `doctor`; a missing scope on the finding is `narrows-scope`; narrowing the same node the finding also widens or supersedes is `narrows-conflict`. The target may still be cleared with `edit --scope ""`. The finding that narrows may not. Add one later with `edit --narrows`, drop it with `--narrows-remove`.
- `fnd --withstands <experiment>` records counterevidence this finding has already weighed and still stands after. It is not `--objects` and not `--supersedes`: the contrary run stays on the graph, the finding is not voided, and `check`'s exit code does not change. The same finding cannot both withstand a run and list it as an open objection. A withstand that loops back through the finding's own yield is rejected. A loop already in the files is `withstands-cycle` from `doctor`; listing the same run as both is `withstands-conflict`. Add one later with `edit --withstands`, drop it with `--withstands-remove`.
- `fnd --rules-out <experiment>` records a final refuted run that still stands beside this finding as a dead end not to walk again. It is not `--withstands`, not `--objects`, and not `--broken-by`: withstanding means the contrary run bears on this claim, an objection is still unanswered, and a breaker requires a supersession first. The target must be a final refute whose measurement is still trusted. An empty scope on that run is not "fails everywhere", and this edge does not widen it. The same finding cannot both rule a run out and list it as an open objection or as withstood counterevidence. Ruling out the run that yielded this finding, including through a longer loop, is rejected. A loop already in the files is `rules-out-cycle` from `doctor`; listing the same run as both is `rules-out-conflict`; a target that is not a final refute is `rules-out-verdict`; a poisoned measurement is `rules-out-poisoned`. `check`'s exit code does not change. Add one later with `edit --rules-out`, drop it with `--rules-out-remove`.
- `--exit "<one sentence>"` records what would close this experiment (`exitCriteria`). It is not a verdict and does not change `check`'s exit code; a hit on that sentence is a body hit. Change it later with `edit --exit`, clear it with `--exit ""`. A final experiment can still be edited, because the verdict stays. It is not accepted by `verdict`.
- `--scope "<one sentence>"` records where this result or finding applies (`scope`). It is not a `conditions` axis and it does not change `check`'s exit code; leaving it empty is not a claim that the result applies everywhere. A hit on that sentence is a body hit, and the sentence is shown with the hit. Set it with `log --scope` or `fnd --scope`, change it with `edit --scope`, clear it with `--scope ""`. A final experiment can still be edited. It is not accepted by `verdict`.
- `edit --poison-scope "<one sentence>"` records where a poisoned measurement applies (`poisonScope`). It is not `scope`: only an experiment already marked poisoned can carry it, and it does not change `check`'s exit code. Leaving it empty does not mean the bad measurement applies everywhere, and writing it does not turn exit 4 back into 3. A hit on that sentence is a body hit. `--poison-scope ""` clears the sentence; `--poison-clear` drops it with the mark.
- `--ran <status>@<where>|<pointer>` records one execution. Status is `running`, `completed`, `failed` or `canceled`. The seed for that one run is `<status>@<where>|<pointer>~<seed>`. It is not `method`, and leaving it off is not seed 0. The command for that one run is `<status>@<where>|<pointer>~~<command>`. It is not `method`, and leaving it off is not an empty command. The output directory for that one run is `<status>@<where>|<pointer>~~~<directory>`. It is not an artifact of the whole experiment, and leaving it off is not an empty directory. A run whose numbers do not count is `<status>#<reason>@<where>|<pointer>`: the reason applies to that one run, not to the experiment. It is not `evidenceStatus: poisoned`, it does not change the verdict, and it does not change `check`'s exit code. The reason cannot contain `@` or `|`, because those split where and the pointer. The seed cannot contain another `~`. The command starts at `~~` and may contain `~`, but not three in a row, because that starts the directory. The directory starts at `~~~` and may itself contain `~`. A `#` with no reason, a `~` with no seed, a `~~` with no command, or a `~~~` with no directory, is rejected. Add one later with `edit --ran`, drop the same line with `--ran-remove`. A run with no pointer is `run-no-pointer` from `doctor`. cairn starts nothing.
- `--artifact <label>|<pointer>` records a file this experiment produced. It is not `--evidence` and not `--ran`: the pointer is not what closed the verdict, and it does not change `check`'s exit code. Add one later with `edit --artifact`, drop the same line with `--artifact-remove`. A line missing the label or the pointer is rejected; a bad line already in the file makes the whole node unreadable.
- New nodes and `import` reject impossible Gregorian dates such as `2026-13-01` and `2026-02-30`; leap day `2024-02-29` is accepted. A bad date already in a file is reported by `doctor` as `bad-date` and is not rewritten.

**Required hypothesis (opt-in)**: off by default (`requireHypothesis` absent means off). After `cairn config set requireHypothesis true` (also accepts `1` / `false` / `0`):

- `cairn log` must carry at least one non-empty `--hyp <id>` or `--hyp new:<title>`; otherwise it exits 1 and the error gives the next step: `cairn hyp "<title>" --dir <direction>` then `cairn log ... --hyp <id>`, or `--hyp new:<title>` in the same command. While the flag is on, a standalone `--hyp new:<title>` creates the hypothesis and attaches it in the same command (direction taken from `--dir`); while off, standalone `--hyp` still rejects `new:` and only creates it together with `--of`.
- `cairn edit <experiment> --hyp-remove ...` cannot remove the experiment's last hypothesis; the error says at least one must remain.
- `cairn doctor` reports `experiment-no-hypothesis` (warning) for experiments with no hypothesis and never backfills old nodes.
- When off, behavior is unchanged; existing graphs and `cairn import` are unaffected. `cairn config get requireHypothesis` reads `false` when unset.

A window note is not a node. `cairn-record` is a separate binary, not a `cairn` subcommand. It writes the note, one ledger row, and caller-named appends in the project tree. It does not read `.cairn/`, and its exit codes are only 0 and 1. The reading section is prose, not a verdict. Passing `experiment` checks that `cairn` is on `PATH` and the node is an experiment before anything is written. It then calls `cairn edit --artifact`; that pointer is not evidence. A failed edit rolls the files back. A ledger row is inserted after the last data row of the date table, so a blank line does not split the table. `cairn-record window --help` prints a full JSON example. See [0035](decisions/0035-a-record-is-not-a-node.md).

`cairn-record preflight --manifest <relative path> --prereg <relative path> [--gate <shell command>]` (or `--json -` reading `{ manifest, prereg, gate? }`) is a read-only check before writing; exit codes are 0 and 1. Every non-empty manifest line is `<32-hex md5>   <relative path>` (whitespace separated); each file must exist with matching md5; `prereg` must appear in the manifest and match md5; manifest / prereg inputs and manifest paths must be relative to the project root, must not escape it, and the manifest / prereg inputs must not live under `.cairn/`. Failures list each item and exit 1. `gate` is a shell command **explicitly supplied by the caller**: it runs via `sh -c` in the project root only when explicitly given and after earlier checks pass; **omit it and it does not run**. A failing gate includes a tail of its output. `window` JSON may include `"preflight": { "manifest": "...", "prereg": "...", "gate": "..." }`: the same checks run before any write (record file / ledger row / appends / `cairn edit` link); on failure nothing is written, no ledger row is appended, `cairn edit` is not called, exit 1, and JSON `error.details.preflight` explains why. `gate` again runs only when explicitly given.

Verdict on an existing open experiment:

```bash
cairn verdict exp-261209-01-a1b2 refute --final \
  --conditions runner=small --evidence runs://...
```

### 2.3 Blockers and frontier

```bash
cairn log "8-way parallelism" --verdict blocked --hits "new:CI parallel quota cap 4" --evidence runs://...

cairn fnd "Quota ticket approved" --evidence tickets://CI-1234
cairn resolve "CI parallel quota cap 4" --by "Quota ticket approved"

cairn frontier
cairn brief          # ~1KB summary for a new session / agent
```

### 2.4 Handoff and hygiene

```bash
cairn path exp-261204-01
cairn ls --kind experiment --verdict refute
cairn ls --bead bd-a1b2          # experiments whose bead field equals this id; does not call bd
cairn stats
cairn doctor
cairn doctor --fix-hints    # print fix commands only; never executes them
```

### 2.5 Evidence namespaces and config

`evidence` accepts `path:line`, `namespace:path:line`, `runs://id`, and `commit:sha`. A relative path such as `memory/...` is resolved under `evidenceRoots.memory` **only when that mapping is explicitly configured**. Without it, `doctor` reports `unmapped-namespace` and suggests a command; it never rewrites `memory/` to `memory:` automatically.

```bash
cairn config set evidenceRoots.memory ~/notes/memory
cairn config get evidenceRoots.memory
cairn config set conditions.ios 26.0
cairn config set requireHypothesis true
```

- `config set` writes `.cairn/config.json` atomically, preserves unknown fields and version 1, and expands `~`.
- `requireHypothesis` is off by default (`config get` reads `false` when unset); see §2.2 for the rules when enabled.
- Every `doctor --json` issue carries `id/code/evidence/reason/field/repo/suggestedCommand`; `--fix-hints` adds `fix:` lines to text output.
- Untracked `test_records` suggest `git -C <repo> add -f <path>`; missing method suggests `cairn edit <id> --method ...`; orphan hypotheses suggest `cairn log ... --hyp <id>`. The CLI never runs these commands.
- **Write guard** (shared by `--evidence` in `log`/`fnd` and `--evidence`/`--evidence-append` in `edit`/`verdict`): a `<…>` placeholder within a single path segment (a placeholder spanning segments, e.g. `<a/b>.md`, only warns), or a bare pointer equal to an existing node id, is rejected on the spot (`validation` error, exit 1, nothing written; express sibling relations with `--replicates`/`--continues`/`--against`/`--inspired-by` or body links). A missing target (checked against project root and configured roots) only warns: `⚠ [evidence-write-warn] <id>: <pointer> — <reason>` before the success line, plus a `warnings` array in `--json`; exit code unchanged. Slash-form unconfigured namespaces warn exactly like the colon form (`evidence-unmapped`); multi-root name collisions warn to rewrite as a unique `ns:path`. `commit:` and `scheme://` URIs are not warned at write time (commit existence stays a `doctor` warning). An absolute pointer under the system temp directory earns one generic archive hint (symlinked ancestors are normalized); relative pointers never trigger it.
- `doctor`'s `evidence-missing` for a missing local relative path looks in the same directory for up to 3 near matches by generic similarity (common prefix, basename edit distance, common subsequence; threshold 0.6), appends a near-match hint naming the likely real files, and sets `details.candidates` in JSON. Configured-root candidates are scanned in the resolved real directory and formatted as `ns:path`. Directory listings and scores are cached per audit; directories with over 1000 files, or over 200 scored pointers in one audit, skip hints. No candidates means no hint; severity and exit code are unchanged. Real artifact paths are only suggested in warning text; `artifacts` are never copied into `evidence` automatically.

---

## 3. Where data lives

```
.cairn/
  config.json
  nodes/
    exp-261209-01-a1b2.md
    blk-ci-quota.md
```

`config.json` maps namespaces to absolute paths via `evidenceRoots`; change it with `cairn config set evidenceRoots.<ns> <path>`, not by hand-editing JSON.

One node per file: **YAML frontmatter + Markdown body**. Edges are implied by fields, not separate edge files.

On save, cairn appends a **relations block** (do not edit by hand):

```markdown
<!-- cairn:relations -->
- Direction: [dir-cache](dir-cache.md)
- Blocker: [blk-ci-quota](blk-ci-quota.md)
<!-- /cairn:relations -->
```

(Labels in generated files may be localized; links stay relative Markdown.)

**Kinds**: `direction` · `hypothesis` · `experiment` · `blocker` · `finding`.

**Reopen signals**: blocker `resolved`; assumed finding `supersedes`’d; `conditions` differ from `.cairn/config.json` defaults; the measurement is poisoned (or the node assumes a finding yielded only by poisoned experiments). A handwritten `reopen` sentence is not one of these.

**Ids**: auto `exp-261209-01-a1b2` (random suffix for merge-safe Git); human ids: `--id exp-sourcemap-off`.

---

## 4. View in popular GUIs (no custom app)

### Obsidian: two topology views

cairn does not copy trail data into your personal vault. In Obsidian you typically use **one or both** of the following.

| Mode | What you see | Best for |
|---|---|---|
| **Graph view** | One note per node; edges = relative Markdown links in the relations block | Click through experiments/blockers, local neighborhood, `aliases` search |
| **Mermaid preview** | Flowchart snapshot from `cairn render --out` | Reports, screenshots, one direction or blocker at a time |

#### A. Graph view (interactive topology)

1. Obsidian → **Open folder as vault**.
2. Select the **`.cairn` folder** inside your research repo (`…/your-project/.cairn`).
   - Avoid using only the **project root** as vault and hoping `.cairn` gets indexed — hidden folders are often skipped, so the graph can look empty.
   - The Git-tracked `.cairn/` is the source of truth; a dedicated small vault is enough.
3. After indexing, open **Graph view** (command palette: `Graph view`).
   - **Global graph**: entire trail under `nodes/`.
   - **Local graph**: open any `nodes/exp-….md` to see one hop of neighbors.
4. Each saved note ends with a machine-maintained block, for example:
   ```markdown
   <!-- cairn:relations -->
   - 属于方向: [dir-cache](dir-cache.md)
   - 撞到卡点: [blk-ci-quota](blk-ci-quota.md)
   <!-- /cairn:relations -->
   ```
   (Relation labels may be localized; links stay `[id](id.md)`.) Clicks navigate; the graph draws the same links as edges.
5. Search **`aliases`** in YAML frontmatter like any Obsidian property.
6. **Labels on the graph** often show file ids (`exp-261204-01-a1b2`); human titles live in `title` and the `#` heading. Use `--id exp-sourcemap-off` when recording for cleaner filenames.

**If the graph has few or no edges**, check:

- Vault root is exactly the folder that contains `nodes/` (`.cairn/`);
- **Settings → Files & Links**: do not restrict links to wikilinks only;
- Nodes were saved at least once via CLI so relations blocks exist;
- Cross-root `../` links outside the vault are omitted (see ADR 0006).

> M0 validated Mermaid in Chromium but **did not live-test Obsidian GUI**. If `[id](id.md)` links do not appear in the graph, see [ADR 0006](decisions/0006-gui-compatibility.md) (future `--wikilinks` or vault mirror export).

#### B. Mermaid topology (preview)

1. From the **project root** (parent of `.cairn/`):
   ```bash
   # When vault IS .cairn/, write graphs inside it
   cairn render --out .cairn/trail-graph.md
   cairn render --direction dir-cache --out .cairn/cache-graph.md
   cairn render --blocker blk-ci-quota --out .cairn/quota-graph.md

   # When vault is the whole repo
   cairn render --direction dir-cache --out docs/cairn-cache.md
   ```
2. Open the `.md` file in Obsidian and switch to **Reading / Live preview**.
3. The fenced `mermaid` block renders as a colored flowchart (direction / hypothesis / experiment / blocker / finding).
4. Re-run `cairn render --out …` after data changes; the file is a snapshot, not live-linked to `log`.

Prefer `--direction` or `--blocker` when the full graph is too dense.

#### C. Quick try (this repo)

```bash
cd /path/to/cairn
bun src/cli.ts --root test/fixtures/neutral \
  render --direction dir-cache --out test/fixtures/neutral/.cairn/cache-graph.md
```

Open vault: `test/fixtures/neutral/.cairn` → preview `cache-graph.md` and Graph view on `nodes/`.

#### D. Alongside a main vault

- **Recommended**: separate small vault for `.cairn/`; do not duplicate `nodes/` into a personal knowledge base.
- **Compromise**: main vault = project root; keep read-only Mermaid pages under `docs/`; use CLI or the `.cairn` vault for note-level navigation.

### Gitea / GitHub / VS Code

- Browse `.cairn/nodes/*.md` in the repo.
- Or export renderable Markdown (same files work in Obsidian preview):

```bash
cairn render --out docs/trail.md
cairn render --direction dir-cache --out docs/cache.md
```

### Raw Mermaid

```bash
cairn render > graph.mmd
cairn render --blocker blk-ci-quota
```

---

## 5. Claude Code / agents

**Bundled skill** (canonical): [`.claude/skills/cairn/`](../.claude/skills/cairn/SKILL.md)

```bash
cd /path/to/cairn && bun link
cp -r .claude/skills/cairn /path/to/your-research-project/.claude/skills/
```

- If `.cairn/` exists, run **`cairn check` before trying a path**; record with **`cairn log`**; respect exit codes `3` and `4`.
- A copy under `~/.claude/skills/cairn/` is optional; treat the repo path as source of truth.

### cairn-hook (Claude Code hook adapter)

`cairn-hook` is a sibling binary, not a `cairn` subcommand; it imports no graph modules and never writes `.cairn/`. See [0036](decisions/0036-a-hook-is-not-a-node.md).

```bash
cairn-hook pre-tool-use     # stdin PreToolUse JSON, stdout one decision JSON, always exit 0
cairn-hook session-start    # stdin SessionStart JSON; runs cairn brief when available and returns additionalContext, always exit 0
cairn-hook print-settings   # prints the project-level .claude/settings.json snippet; writes no files
```

- `pre-tool-use`: for `Bash`, any segment whose program basename is `cairn` / `cairn.exe` and whose first subcommand is `log` (supports full paths, `FOO=bar` prefixes, global flags such as `--root <value>`, multi-segment commands, and quotes) must carry a non-empty `--hyp <value>` or `--hyp=<value>`; otherwise the whole command is denied with a hint to run `cairn hyp ...` then `cairn log --hyp ...` (or `--hyp new:<title>`). Any violating segment denies. Bash redirections (`>` / `>>` / `2>` / `&>`) or `tee` / `sed -i` / `cp` / `mv` / `rm` that clearly write under `.cairn/nodes/` are also denied; reading nodes, writing elsewhere, and quoted literals are left alone. For `Write` / `Edit` / `MultiEdit`, a normalized `file_path` under `.cairn/nodes/` is denied with a hint to use the cairn CLI. Other tools, bad JSON, missing fields, and uncertain parses (`$()`, backticks, heredocs, subshells, unclosed quotes) or non-cairn commands are silent exit 0 (fail open).
- **Two independent switches**: installing this hook enables the Claude Code checks above. The hook does not read `.cairn/config.json`, so even with `requireHypothesis` off, `cairn log` without `--hyp` is still denied in Claude Code. `requireHypothesis` is the CLI-side rule: without the hook installed, `cairn log` exits 1 by itself. Either can be on alone or both together. The hook is a guardrail, not a security boundary: indirect writes (for example a script writing files internally) are out of scope.
- `session-start`: runs `cairn brief` with the hook's `cwd` / `project_dir` and returns `<hookSpecificOutput hookEventName="SessionStart" additionalContext="...">`. When cairn is not on `PATH`, the project is uninitialized, or brief fails, it is silent exit 0 and never runs `init`.
- Merge the output of `cairn-hook print-settings` into the **project-level** `.claude/settings.json`; to run it alongside the older dedupe example hook ([`docs/examples/claude-code-check-hook.md`](examples/claude-code-check-hook.md); copy `cairn-check.ts` into the project's `.claude/hooks/` first), put both PreToolUse entries side by side (drop the second if unused):

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|Edit|Write|MultiEdit",
        "hooks": [
          { "type": "command", "command": "cairn-hook pre-tool-use" }
        ]
      },
      {
        "matcher": "Edit|Write|MultiEdit",
        "hooks": [
          {
            "type": "command",
            "command": "bun \"${CLAUDE_PROJECT_DIR}/.claude/hooks/cairn-check.ts\" cairn check"
          }
        ]
      }
    ],
    "SessionStart": [
      {
        "hooks": [
          { "type": "command", "command": "cairn-hook session-start" }
        ]
      }
    ]
  }
}
```

**Project `.claude/settings.json` only; do not install into global `~/.claude/settings.json`.** The hook is a safety net, not a replacement for `cairn check` / `cairn log`; when parsing is uncertain it stays out of the way.

### MCP server

`cairn mcp` exposes six tools over stdio JSON-RPC: `check` / `log` / `verdict` / `frontier` / `why` / `brief`. It has zero runtime dependencies, and tool arguments mirror the CLI `--json` output.

```json
{
  "mcpServers": {
    "cairn": {
      "command": "cairn",
      "args": ["mcp", "--root", "/path/to/research-project"]
    }
  }
}
```

- Tool calls return `structuredContent` matching the corresponding CLI `--json` payload.
- `check` exit 3/4 is not a tool error; only exit 1 sets `isError`.
- Write tools (`log` / `verdict`) keep the CLI validation and immutability rules.

---

## 6. Pair with [beads](https://github.com/gastownhall/beads) (recommended)

**Split of duties**: beads (`bd`) = executable task queue; cairn = research memory and verdicts.

```bash
bd init
bd create "Verify cache-key salting" -p 1
bd ready                     # before claiming
cairn check "cache-key salting"
cairn log "Cache-key salt experiment" --verdict refute --final --bead bd-a1b2 \
  --conditions runner=small --evidence runs://2026-12-09/salt.json
bd close bd-a1b2
```

**Why**:

1. No overlap: `bd` answers “what next?”, cairn answers “was it tried / why did it die / can it reopen?”;
2. `bd ready` releases blocked work; cairn merges blockers across branches — task-level and knowledge-level blocking;
3. beads runs on Dolt (transactions, sync); cairn is Git-friendly Markdown. `.beads/` and `.cairn/` coexist.

On `cairn log` / `cairn verdict` / `cairn edit`, `--bead` only stores the id (only `bd-` plus letters, digits, and dots; same rules as `log`). cairn does not call `bd`, read `.beads/`, or put the id in evidence.

## 7. Pitfalls

1. **No hit ≠ green field** — coverage tells you how much is still untriaged.
2. **`blocked` ≠ hypothesis false** — clear the blocker and retry.
3. **Do not fork data into Obsidian or SQLite** — `.cairn/` is the source of truth.
4. **Final refutes need conditions + evidence** — that powers reopen detection later.

---

## 8. Development

```bash
bun test
bun run typecheck
bun run bench
bun run test:binary  # compile the host binary and smoke-test it (slow, run separately)
```

Fixture: `test/fixtures/neutral/.cairn/` (49-node neutral CI speedup scenario).

---

## 9. Doc index

| Doc | Contents |
|---|---|
| [README.md](../README.md) | Overview (links to both guides) |
| [USAGE.zh-CN.md](USAGE.zh-CN.md) | 中文使用说明 |
| [plan.md](plan.md) | Product plan |
| [M0.md](M0.md) | Model validation A1–A10 |
| [decisions/](decisions/) | ADRs |
