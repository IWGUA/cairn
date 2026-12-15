/** 给新会话 / agent 的 ~1KB 前沿摘要。 */

import { basename } from "node:path";

import { getValue } from "../args.ts";
import { CairnError } from "../errors.ts";
import { BLOCKER_TYPE_LABEL, type BlockerType, type ExperimentNode } from "../model.ts";
import { truncateDisplay } from "../ui.ts";
import { printJson, type Ctx } from "./context.ts";

const TYPE_RANK: Record<BlockerType, number> = {
  environment: 0,
  tooling: 1,
  resource: 2,
  knowledge: 3,
  mechanism: 4,
  unknown: 5,
};

function line(text: string): string {
  return truncateDisplay(text.replace(/\s+/g, " ").trim(), 100);
}

/** 截断时与「最近定案否定」节同口径标注「，显示 M」。 */
function sectionTitle(name: string, total: number, shown: number): string {
  return `## ${name}（${total}${total > shown ? `，显示 ${shown}` : ""}）`;
}

export function cmdBrief(ctx: Ctx): number {
  const graph = ctx.session.graph;
  const limitRaw = getValue(ctx.args, "limit") ?? "5";
  const limit = Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new CairnError("bad-limit", `--limit 需要 1–50 的整数: ${limitRaw}`);
  }

  const coverage = graph.coverage();
  const project = ctx.session.store.config.name ?? basename(ctx.session.store.root);

  const openBlockersAll = graph
    .blockers()
    .filter((blocker) => graph.blockerState(blocker.id).effective !== "resolved")
    .sort(
      (left, right) =>
        graph.blockedCount(right.id) - graph.blockedCount(left.id) ||
        TYPE_RANK[left.type] - TYPE_RANK[right.type] ||
        left.id.localeCompare(right.id),
    );
  const openBlockers = openBlockersAll.slice(0, limit);

  const inProgressAll = graph
    .experiments()
    .filter((experiment) => experiment.verdict === "open" || experiment.verdict === "untriaged")
    .sort((left, right) => (right.date || "").localeCompare(left.date || "") || left.id.localeCompare(right.id));
  const inProgress = inProgressAll.slice(0, limit);

  const retryableAll = [
    ...graph.experiments().filter(
      (experiment) => experiment.verdict === "blocked" && graph.reopenSignals(experiment).retryable,
    ),
    ...graph.directions().filter(
      (direction) => direction.status === "dead" && graph.reopenSignals(direction).retryable,
    ),
  ];
  const retryable = retryableAll.slice(0, limit);

  const staleAll = [...graph.nodes.values()].filter(
    (node) => graph.reopenSignals(node).stalePremises.length > 0,
  );
  const stale = staleAll.slice(0, limit);

  const recentDeadAll = graph
    .experiments()
    .filter((experiment) => experiment.verdict === "refute" && experiment.final)
    .sort((left, right) => (right.date || "").localeCompare(left.date || "") || left.id.localeCompare(right.id));
  const recentDeadEnds = recentDeadAll.slice(0, limit);

  const payload = {
    ok: true,
    command: "brief",
    project,
    graph: { nodes: graph.nodes.size, coverage },
    totals: {
      openBlockers: openBlockersAll.length,
      inProgress: inProgressAll.length,
      retryable: retryableAll.length,
      stale: staleAll.length,
      deadEnds: recentDeadAll.length,
    },
    openBlockers: openBlockers.map((blocker) => ({
      id: blocker.id,
      title: blocker.title,
      type: blocker.type,
      blockedCount: graph.blockedCount(blocker.id),
    })),
    inProgress: inProgress.map((experiment) => ({
      id: experiment.id,
      title: experiment.title,
      verdict: experiment.verdict,
      ...(experiment.bead ? { bead: experiment.bead } : {}),
      ...(experiment.exitCriteria.trim() ? { exitCriteria: experiment.exitCriteria.trim() } : {}),
      ...(experiment.scope.trim() ? { scope: experiment.scope.trim() } : {}),
      ...(experiment.confidence.trim() ? { confidence: experiment.confidence.trim() } : {}),
    })),
    retryable: retryable.map((node) => ({ id: node.id, kind: node.kind, title: node.title })),
    stale: stale.map((node) => ({
      id: node.id,
      kind: node.kind,
      title: node.title,
      premises: graph.reopenSignals(node).stalePremises,
    })),
    recentDeadEnds: recentDeadEnds.map((experiment) => ({
      id: experiment.id,
      title: experiment.title,
      date: experiment.date,
      conditions: experiment.conditions,
      ...(experiment.scope.trim() ? { scope: experiment.scope.trim() } : {}),
      ...(experiment.confidence.trim() ? { confidence: experiment.confidence.trim() } : {}),
    })),
  };

  if (ctx.json) {
    printJson(ctx, payload);
    return 0;
  }

  const out: string[] = [];
  out.push(`# cairn brief · ${project}`);
  out.push(
    `${graph.nodes.size} 节点 · 已判读 ${coverage.percent}%（${coverage.adjudicated}/${coverage.total} 实验）` +
      ` · ${openBlockersAll.length} 立着卡点 · ${inProgressAll.length} 进行中`,
  );

  out.push("");
  out.push(sectionTitle("立着的卡点", openBlockersAll.length, openBlockers.length));
  if (openBlockers.length === 0) out.push("- （无）");
  for (const blocker of openBlockers) {
    out.push(
      line(
        `- ${blocker.id}  ${BLOCKER_TYPE_LABEL[blocker.type]} · 挡住 ${graph.blockedCount(blocker.id)} · ${blocker.date || "—"} ｜ ${blocker.title}`,
      ),
    );
  }

  out.push("");
  out.push(sectionTitle("进行中", inProgressAll.length, inProgress.length));
  if (inProgress.length === 0) out.push("- （无）");
  for (const experiment of inProgress) {
    const bead = experiment.bead ? ` · beads: ${experiment.bead}` : "";
    const exitCriteria = experiment.exitCriteria.trim() ? ` · 收尾: ${experiment.exitCriteria.trim()}` : "";
    const scope = experiment.scope.trim() ? ` · 范围: ${experiment.scope.trim()}` : "";
    const confidence = experiment.confidence.trim() ? ` · 置信度: ${experiment.confidence.trim()}` : "";
    out.push(
      line(
        `- ${experiment.id}${experiment.verdict === "untriaged" ? "（未判读）" : ""}${bead}${exitCriteria}${scope}${confidence} ｜ ${experiment.title}`,
      ),
    );
  }

  out.push("");
  out.push(sectionTitle("可重开", retryableAll.length, retryable.length));
  if (retryable.length === 0) out.push("- （无）");
  for (const node of retryable) {
    const blockers = graph
      .reopenSignals(node)
      .resolvedBlockers.map((blocker) => `${blocker.id} 已由 ${blocker.by.join(", ")} 解掉`)
      .join("；");
    out.push(line(`- ${node.id} ｜ ${blockers}`));
  }

  out.push("");
  out.push(sectionTitle("前提失效", staleAll.length, stale.length));
  if (stale.length === 0) out.push("- （无）");
  for (const node of stale) {
    const premises = graph
      .reopenSignals(node)
      .stalePremises.map((premise) => `${premise.id} 已被 ${premise.supersededBy.join(", ")} 推翻`)
      .join("；");
    out.push(line(`- ${node.id} ｜ ${premises}`));
  }

  out.push("");
  out.push(sectionTitle("最近定案否定", recentDeadAll.length, recentDeadEnds.length));
  if (recentDeadEnds.length === 0) out.push("- （无）");
  for (const experiment of recentDeadEnds as ExperimentNode[]) {
    const conditions = experiment.conditions.length > 0 ? ` ［${experiment.conditions.join(", ")}］` : "";
    const scope = experiment.scope.trim() ? ` · 范围: ${experiment.scope.trim()}` : "";
    const confidence = experiment.confidence.trim() ? ` · 置信度: ${experiment.confidence.trim()}` : "";
    out.push(line(`- ${experiment.date || "—"} ${experiment.id} ｜ ${experiment.title}${conditions}${scope}${confidence}`));
  }

  out.push("");
  out.push("## 用法");
  out.push('- 开工前查重: cairn check "<关键词>"');
  out.push('- 记录一轮: cairn log "<标题>" --verdict refute --final --conditions 轴=值 --evidence runs://…');
  out.push("- 看证据链: cairn why <id>");

  for (const text of out) ctx.out(text);
  return 0;
}
