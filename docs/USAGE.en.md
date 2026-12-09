# cairn Usage Guide (English)

> A research trail CLI: a Markdown graph that answers **Was this path tried? Why did it die? Is that conclusion still valid?**
> Background: [plan.md](plan.md) · Validation: [M0.md](M0.md)

---

## 1. Install and initialize

**Requires** [Bun](https://bun.sh) ≥ 1.2.

```bash
git clone https://github.com/gguava-blip/cairn.git
cd cairn
bun install
bun src/cli.ts --help

# Optional: put `cairn` on PATH
bun link
```

**Initialize in a research repo** (creates `.cairn/config.json` and `.cairn/nodes/`):

```bash
cd /path/to/your-project
cairn init
```

- The CLI walks **upward** from the current directory to find `.cairn/`, or use `--root /path/to/project`.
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
| `4` | Only reopenable negatives | Explain resolved blockers / superseded premises / condition drift |
| `1` | Error | Fix data or arguments |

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
cairn stats
cairn doctor
```

---

## 3. Where data lives

```
.cairn/
  config.json
  nodes/
    exp-261209-01-a1b2.md
    blk-ci-quota.md
```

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

**Reopen signals**: blocker `resolved`; assumed finding `supersedes`’d; `conditions` differ from `.cairn/config.json` defaults.

**Ids**: auto `exp-261209-01-a1b2` (random suffix for merge-safe Git); human ids: `--id exp-sourcemap-off`.

---

## 4. View in popular GUIs (no custom app)

### Obsidian

1. Open **the `.cairn/` folder itself** as a vault.
2. Relation links at the bottom of each note show up in the graph.
3. `aliases` in frontmatter work with Obsidian search.

> In-repo validation used Mermaid 11 in Chromium; **Obsidian GUI was not live-tested** in M0. See [ADR 0006](decisions/0006-gui-compatibility.md) if links do not appear in the graph.

### Gitea / GitHub / VS Code

- Browse `.cairn/nodes/*.md` in the repo.
- Or export renderable Markdown:

```bash
cairn render --out docs/trail.md
cairn render --direction dir-cache --out docs/cache.md
```

### Raw Mermaid

```bash
cairn render > graph.mmd
```

---

## 5. Claude Code / agents

Install the global **cairn** skill (`~/.claude/skills/cairn/`) or copy it to `.claude/skills/cairn/` for cloud sessions.

- If `.cairn/` exists, run **`cairn check` before trying a path**;
- Record with **`cairn log`**; respect exit codes `3` and `4`;
- Optional pointer in project `CLAUDE.md`.

`cairn mcp` (MCP server) is planned for M3.

---

## 6. Pitfalls

1. **No hit ≠ green field** — coverage tells you how much is still untriaged.
2. **`blocked` ≠ hypothesis false** — clear the blocker and retry.
3. **Do not fork data into Obsidian or SQLite** — `.cairn/` is the source of truth.
4. **Final refutes need conditions + evidence** — that powers reopen detection later.

---

## 7. Development

```bash
bun test
bun run typecheck
bun run bench
```

Fixture: `test/fixtures/neutral/.cairn/` (49-node neutral CI speedup scenario).

---

## 8. Doc index

| Doc | Contents |
|---|---|
| [README.md](../README.md) | Overview (links to both guides) |
| [USAGE.zh-CN.md](USAGE.zh-CN.md) | 中文使用说明 |
| [plan.md](plan.md) | Product plan |
| [M0.md](M0.md) | Model validation A1–A10 |
| [decisions/](decisions/) | ADRs |
