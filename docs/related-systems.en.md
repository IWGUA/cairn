# Related systems and positioning

> Survey date: 2026-12-16  
> Purpose: products and paradigms **close in spirit** to cairn, and what cairn **deliberately is not**.  
> See also: [beads pairing](../README.md#recommended-pairing-beads) · Flywheel vs competing hypotheses: [decisions/0010-competing-explanations.md](decisions/0010-competing-explanations.md)

---

## 1. Where cairn sits

cairn is not a ticket system, generic KG, ELN, or hosted auto-research platform. It focuses on **dedup** (`cairn check`), **convergence** (blockers/findings), and **reopen** signals (verdicts with conditions and evidence). See [README](../README.md).

| Role | Examples | vs cairn |
|------|----------|----------|
| Task queue | [beads](https://github.com/gastownhall/beads) (`bd`) | **Recommended**: beads = what to do next; cairn = was this route tried / why dead |
| Round working memory | [planning-with-files](https://github.com/OthmanAdi/planning-with-files) | Pair for one session; cairn for cross-session verdicts |
| Research verdict graph | **cairn** | Typed nodes, Markdown in Git, `doctor` on evidence |
| Hosted research DAG | [Flywheel](https://docs.flywheel.paradigma.inc/) (Paradigma) | Closest **product**; §4 |
| Architecture case law | ADR / MADR / Log4brains | Tech decisions only |
| Lab notebooks | ELNs | Compliance/samples; weak route+verdict CLI |
| Linked notes | Obsidian, Roam | Narrative; no `cairn check` workflow |
| Single-parent tree view (downstream) | [Research Notes Tree](https://github.com/bangyou0912/obsidian-research-notes-tree) (`thesis-tree`) | **cairn-tree projection target**: cairn stays source of truth; §3 |

**Survey conclusion (Dec 2025)**: No mature SaaS matches cairn’s bundle (typed exploration graph + Git Markdown + lightweight CLI + check exit codes + blocker hub). Nearest: **Flywheel** and **MemoryGraph**.

---

## 2. Comparison axes

| Axis | cairn | Many “similar” tools |
|------|--------|----------------------|
| Source of truth | `.cairn/nodes/*.md` in Git | DB, cloud, or untyped Markdown |
| Verdict | `verdict`, `final`, `reopen` | tags, summary, prose |
| Pre-flight | `cairn check` (exit 3/4) | search / browse only |
| Evidence | namespaced pointers + `doctor` | artifacts / attachments |
| Competing explanations | `hypothesis` + `of` ([0010](decisions/0010-competing-explanations.md)) | branches |
| Scheduling | **out of scope** (use beads) | sometimes “next step” on nodes |

---

## 3. Categories (short)

- **MemoryGraph** ([repo](https://github.com/alteavane/memory-graph)): “Git for knowledge”, `DeadEnd` nodes — like cairn on failed routes; unlike on typed layers, `check`, beads split.
- **Experiment knowledge graphs** (industry): A/B experiment graphs to avoid repeated failures — like relationship model; unlike repo-local exploit research.
- **ADR** ([adr.github.io](https://adr.github.io/)): Git decision records — like precedent; unlike experiment chains.
- **ELN**: provenance — like lab log; unlike verdict graph.
- **Notes**: linking — like memory; unlike enforced verdict workflow.
- **Single-parent tree views**: split by what happens to dead branches. Exploration trees keep them with a reason (Research Notes Tree `abandoned` requires one; GitHub `DarkPyonix/researchtree` tracks verdicts via PR state). Decomposition/WBS tools (Branchify, TreeProjectPlan, Obsidian Task Tree, …) roll progress percentages up and delete unfinished work — no place for “why it died”. Research Notes Tree is **downstream of cairn-tree**, not a competitor: format-only dependency (no package dependency, no vendoring/import; generated Markdown follows its frontmatter contract). Upstream was notified via [issue #2](https://github.com/bangyou0912/obsidian-research-notes-tree/issues/2) (2026-12-17) asking to treat that contract (types, required fields, four statuses, file-name sanitizing) as a compatibility surface; verified against v0.5.0. See zh-CN §3.8.
- **Negative-results publishing** ([Nature overview](https://www.nature.com/articles/d41586-024-01389-7)): journal-scale, not `cairn log`.

Full zh-CN detail: [related-systems.zh-CN.md](related-systems.zh-CN.md).

---

## 4. Flywheel (Paradigma)

**Product**: research as a **directed graph**; [Encoding the Scientific Method](https://docs.flywheel.paradigma.inc/how-to-use-flywheel/encoding-the-scientific-method) recommends nodes answer: claim, evidence for/against, next step; use **artifacts**, **executions**, **tags** (`supported` / `rejected` / …), **branches** for competing hypotheses.

**vs cairn**: Flywheel = flexible Markdown + hosted repo + MCP at scale; cairn = **strong types**, **verdict enum**, **evidenceRoots/doctor**, **beads** for queue. cairn does **not** copy Flywheel’s untyped nodes or hosted SQLite model; branching → `of` edges per [0010](decisions/0010-competing-explanations.md).

**Field example**: [Field-scale Flywheel graph for mathematics](https://paradigma.inc/blog/field-scale-research/).

---

## 5. beads

Documented in [README](../README.md#recommended-pairing-beads). beads ≈ work orders; cairn ≈ case law + trail map. Link experiments with frontmatter `bead:` only; cairn never calls `bd`.

---

## 6. Maintenance

Landscape doc; product details belong in `docs/decisions/`. Update via PR when the ecosystem shifts materially.

### References

- <https://docs.flywheel.paradigma.inc/>
- <https://github.com/alteavane/memory-graph>
- <https://adr.github.io/adr-tooling/>
- <https://github.com/gastownhall/beads>
- <https://github.com/bangyou0912/obsidian-research-notes-tree> · downstream notice [issue #2](https://github.com/bangyou0912/obsidian-research-notes-tree/issues/2)
