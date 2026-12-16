/** 查看类命令：check / why / frontier / path / ls / stats / doctor。 */

import { getValue, getValues, hasFlag, hasValue } from "../args.ts";
import { CairnError } from "../errors.ts";
import {
  BEAD_ID_RE,
  calendarDateError,
  BLOCKER_TYPE_LABEL,
  DIRECTION_STATUS_LABEL,
  evidencePointers,
  formatArtifactRecord,
  formatRunRecord,
  HYPOTHESIS_STATUS_LABEL,
  isKindValue,
  isVerdictValue,
  KIND_LABEL,
  VERDICT_LABEL,
  VERDICTS,
  type AnyNode,
  type BlockerNode,
  type BlockerType,
  type DirectionNode,
  type ExperimentNode,
  type FindingNode,
  type HypothesisNode,
  type Kind,
} from "../model.ts";
import { filterConditionsFromArgs, nodeMatchesConditionFilter } from "../conditions.ts";
import { evidenceCandidateRoots, evidenceIssues, type EvidenceCheckOptions } from "../evidence.ts";
import { searchNodes, splitQueryArgs } from "../search.ts";
import { displayWidth, padEndDisplay, truncateDisplay } from "../ui.ts";
import {
  findOne,
  nodeState,
  nodeView,
  printJson,
  reopenReasons,
  type Ctx,
} from "./context.ts";
import type { Graph, ObservationRead, ReopenSignals } from "../graph.ts";
import type { LoadIssue } from "../store.ts";
import { previousRevision, type FieldChange, type PreviousRevision } from "./previous.ts";

export interface HealthReport {
  issues: LoadIssue[];
  errors: LoadIssue[];
  warnings: LoadIssue[];
  evidenceIssues: LoadIssue[];
  openNoMethod: string[];
}

export interface DoctorIssue extends LoadIssue {
  id: string;
  evidence: string;
  reason: string;
  field: string;
  repo: string;
  suggestedCommand: string | null;
  suggestedCommands?: string[];
  suggestedPointer?: string;
  candidates?: string[];
}

function issueId(issue: LoadIssue): string {
  if (issue.details?.id) return issue.details.id;
  const match = /^([^\s:]+):/.exec(issue.message);
  return match?.[1] ?? "";
}

function enrichIssue(issue: LoadIssue, projectRoot: string, openNoMethod: string[]): DoctorIssue {
  const details = issue.details ?? {};
  const id = issueId(issue);
  let field = details.field ?? "graph";
  let suggestedCommand = details.suggestedCommand ?? null;
  let suggestedCommands = details.suggestedCommands;

  if (issue.code === "open-no-method") {
    field = "method";
    suggestedCommands = openNoMethod.map((experiment) => `cairn edit ${experiment} --method "<方法>"`);
    suggestedCommand = suggestedCommands[0] ?? null;
  } else if (issue.code === "orphan-hypothesis") {
    field = "hits/yields";
    suggestedCommand = `cairn log "<实验标题>" --hyp ${id} --verdict open`;
  }

  return {
    ...issue,
    id,
    evidence: details.evidence ?? "",
    reason: details.reason ?? issue.code,
    field,
    repo: details.repo ?? projectRoot,
    suggestedCommand,
    ...(details.suggestedPointer ? { suggestedPointer: details.suggestedPointer } : {}),
    ...(details.candidates ? { candidates: details.candidates } : {}),
    ...(suggestedCommands ? { suggestedCommands } : {}),
  };
}

export function collectHealth(graph: Ctx["session"]["graph"], evidenceOptions: EvidenceCheckOptions): HealthReport {
  const evidence = evidenceIssues(graph.nodes.values(), evidenceOptions);
  const openNoMethod = graph
    .experiments()
    .filter((experiment) => (experiment.verdict === "open" || experiment.verdict === "blocked") && !experiment.method.trim())
    .map((experiment) => experiment.id);
  const methodWarnings: LoadIssue[] =
    openNoMethod.length === 0
      ? []
      : [
          {
            severity: "warning",
            code: "open-no-method",
            message: `${openNoMethod.length} 个 open/blocked 实验缺 method: ${openNoMethod.slice(0, 20).join(", ")}${openNoMethod.length > 20 ? " …" : ""}`,
          },
        ];
  // 只报格式，不改节点、不读 .beads/、不调用 bd。空串表示没记，不报。
  const beadWarnings: LoadIssue[] = graph
    .experiments()
    .filter((experiment) => experiment.bead !== "" && !BEAD_ID_RE.test(experiment.bead))
    .map((experiment) => ({
      severity: "warning" as const,
      code: "bead-format",
      message: `${experiment.id}: bead "${experiment.bead}" 不合法（须字母/数字开头，只含字母、数字、点、下划线、连字符），例如 bd-a1b2、bd-a3f8.1、new_muse_1_3-bmk`,
      ...(experiment.file ? { file: experiment.file } : {}),
      details: { id: experiment.id, field: "bead", reason: "bead-format" },
    }));
  // 手改文件里的非法公历日只警告，不改节点。空串表示未填，不报。
  const dateWarnings: LoadIssue[] = [];
  for (const node of graph.nodes.values()) {
    const dateError = calendarDateError(node.date);
    if (!dateError) continue;
    dateWarnings.push({
      severity: "warning",
      code: "bad-date",
      message: `${node.id}: ${dateError}`,
      ...(node.file ? { file: node.file } : {}),
      details: { id: node.id, field: "date", reason: "bad-date" },
    });
  }
  // 只有 config 显式开启 requireHypothesis 才报；旧节点不自动回填。
  const hypothesisWarnings: LoadIssue[] =
    evidenceOptions.config.requireHypothesis === true
      ? graph
          .experiments()
          .filter((experiment) => experiment.hypothesis.length === 0)
          .map((experiment) => ({
            severity: "warning" as const,
            code: "experiment-no-hypothesis",
            message: `${experiment.id}: 没有挂假设（已开启 requireHypothesis）。用 cairn edit ${experiment.id} --hyp <假设> 补挂`,
            ...(experiment.file ? { file: experiment.file } : {}),
            details: { id: experiment.id, field: "hypothesis", reason: "experiment-no-hypothesis" },
          }))
      : [];

  const seen = new Set<string>();
  const issues = [
    ...graph.issues,
    ...graph.invariantIssues(),
    ...evidence,
    ...methodWarnings,
    ...beadWarnings,
    ...dateWarnings,
    ...hypothesisWarnings,
  ]
    .filter((item) => {
      const key = `${item.code}\u0000${item.message}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((left, right) => {
      const severity = left.severity === right.severity ? 0 : left.severity === "error" ? -1 : 1;
      return severity || left.code.localeCompare(right.code) || left.message.localeCompare(right.message);
    });

  return {
    issues,
    errors: issues.filter((item) => item.severity === "error"),
    warnings: issues.filter((item) => item.severity === "warning"),
    evidenceIssues: evidence,
    openNoMethod,
  };
}

type Role = "dead" | "retryable" | "blocker" | "blocked" | "related";

interface CheckItem {
  node: AnyNode;
  score: number;
  field: string;
  role: Role;
  deadEnd: boolean;
  reopenable: boolean;
  signals: ReopenSignals;
}

function classify(ctx: Ctx, node: AnyNode): { role: Role; deadEnd: boolean; reopenable: boolean; signals: ReopenSignals } {
  const graph = ctx.session.graph;
  const signals = graph.reopenSignals(node);
  const hasSignal = graph.hasReopenSignal(node);

  if (node.kind === "experiment" && node.verdict === "refute" && node.final) {
    return { deadEnd: true, reopenable: hasSignal, role: hasSignal ? "retryable" : "dead", signals };
  }
  if (node.kind === "direction" && node.status === "dead") {
    return { deadEnd: true, reopenable: hasSignal, role: hasSignal ? "retryable" : "dead", signals };
  }
  if (node.kind === "experiment" && node.verdict === "blocked") {
    return {
      deadEnd: false,
      reopenable: signals.retryable,
      role: signals.retryable ? "retryable" : "blocked",
      signals,
    };
  }
  if (node.kind === "hypothesis" && node.of.length > 0 && graph.hypothesisStatus(node.id) === "refuted") {
    const refutations = graph
      .experimentsForHypothesis(node.id)
      .filter((experiment) => experiment.final && experiment.verdict === "refute" && !graph.poisonHit(experiment.id));
    const reopenable = refutations.some((experiment) => graph.hasReopenSignal(experiment));
    return { deadEnd: true, reopenable, role: reopenable ? "retryable" : "dead", signals };
  }
  if (node.kind === "blocker") return { deadEnd: false, reopenable: false, role: "blocker", signals };
  return { deadEnd: false, reopenable: false, role: "related", signals };
}

function observationIds(graph: Graph, node: AnyNode): string[] {
  const ids: string[] = [];
  if (node.kind === "hypothesis") ids.push(...node.of);
  if (node.kind === "experiment") {
    for (const hypothesisId of node.hypothesis) {
      const hypothesis = graph.node(hypothesisId);
      if (hypothesis?.kind === "hypothesis") ids.push(...hypothesis.of);
    }
  }
  if ((node.kind === "experiment" || node.kind === "direction") && graph.alternativesOf(node.id).length > 0) {
    ids.push(node.id);
  }
  return [...new Set(ids)];
}

function alternativeReads(graph: Graph, node: AnyNode): ObservationRead[] {
  return observationIds(graph, node)
    .map((id) => graph.observationRead(id))
    .filter((read): read is ObservationRead => read !== null);
}

function alternativeLines(graph: Graph, node: AnyNode): string[] {
  const lines: string[] = [];
  for (const read of alternativeReads(graph, node)) {
    lines.push(`   同一观察 ${read.observationId} 的解释:`);
    for (const alternative of read.alternatives) {
      lines.push(`     - ${alternative.id}  ${alternative.title} · ${HYPOTHESIS_STATUS_LABEL[alternative.status]}`);
    }
    if (read.winnerId) {
      lines.push(`   当前读法: ${read.winnerId}。其余解释已证伪。这条解释别再试，整件事没有被判死。`);
    } else if (read.exhausted) {
      lines.push("   这些解释都已证伪。观察还开着，不是整条路已死。");
    } else {
      lines.push("   还有解释未收束。不要因为其中一支定案否定就把整件事判死。");
    }
  }
  return lines;
}

const ROLE_ORDER: Record<Role, number> = { dead: 0, retryable: 1, blocker: 2, blocked: 3, related: 4 };

function roleIcon(ctx: Ctx, item: CheckItem): string {
  if (item.role === "dead") return "⛔";
  if (item.role === "retryable") return "♻";
  if (item.role === "blocker") {
    const node = item.node;
    if (node.kind === "blocker") {
      const state = ctx.session.graph.blockerState(node.id);
      if (state.effective === "resolved") return "✅";
      if (state.effective === "dubious") return "⚠";
    }
    return "🧱";
  }
  if (item.role === "blocked") return "⏸";
  const node = item.node;
  if (node.kind === "finding" && ctx.session.graph.isSuperseded(node.id)) return "⚠";
  if (node.kind === "experiment" && node.verdict === "support" && node.final) return "✅";
  if (node.kind === "direction" && node.status === "dead") return "☠";
  return "•";
}

/** 实验或结论写下的适用范围。空串表示没写，也不表示到处成立。 */
function recordedScope(node: AnyNode): string {
  if (node.kind !== "experiment" && node.kind !== "finding") return "";
  return node.scope.trim();
}

/** 实验写下的把握。空串表示没写，也不表示 medium。结论的置信度不从这里走。 */
function recordedConfidence(node: AnyNode): string {
  if (node.kind !== "experiment") return "";
  return node.confidence.trim();
}

function experimentVerdictMark(experiment: ExperimentNode): string {
  return `${VERDICT_LABEL[experiment.verdict]}${experiment.final ? "·定案" : ""}`;
}

/** 异议。只给 check 看，不改退出码：结论还在，提出异议的实验也按它自己的判决算。 */
function objectionLines(graph: Ctx["session"]["graph"], node: AnyNode): string[] {
  const lines: string[] = [];
  if (node.kind === "finding" && node.objects.length > 0) {
    const bits = node.objects.map((id) => {
      const target = graph.node(id);
      if (target?.kind === "experiment") return `${id}（${experimentVerdictMark(target)}）`;
      return id;
    });
    lines.push(`   异议: ${bits.join(" · ")}`);
  }
  if (node.kind === "experiment") {
    const incoming = graph.objectedBy(node.id);
    if (incoming.length > 0) {
      lines.push(`   被记为异议: ${incoming.map((finding) => finding.id).join(" · ")}`);
    }
  }
  return lines;
}

/** 收宽。只给 check 看，不改退出码：局部结果仍按它自己的判决和范围算。 */
function boundLabel(scope: string): string {
  const text = scope.trim();
  return text ? `范围: ${text}` : "范围未写";
}

function generalizeLines(graph: Ctx["session"]["graph"], node: AnyNode): string[] {
  const lines: string[] = [];
  if (node.kind === "finding" && node.generalizes.length > 0) {
    const bits = node.generalizes.map((id) => {
      const target = graph.node(id);
      if (target?.kind === "experiment") {
        return `${id}（${experimentVerdictMark(target)}，${boundLabel(target.scope)}）`;
      }
      if (target?.kind === "finding") {
        const voided = graph.isSuperseded(target.id) ? "已作废，" : "";
        return `${id}（${voided}${boundLabel(target.scope)}）`;
      }
      return id;
    });
    lines.push(`   收宽: ${bits.join(" · ")}`);
  }
  if (node.kind === "experiment" || node.kind === "finding") {
    const incoming = graph.generalizedBy(node.id);
    if (incoming.length > 0) {
      lines.push(
        `   被收宽: ${incoming.map((finding) => `${finding.id}（${boundLabel(finding.scope)}）`).join(" · ")}`,
      );
    }
  }
  return lines;
}

function generalizeJson(graph: Ctx["session"]["graph"], node: AnyNode): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  if (node.kind === "finding" && node.generalizes.length > 0) {
    extra.generalizes = node.generalizes.map((id) => {
      const target = graph.node(id);
      if (target?.kind === "experiment") {
        return {
          id,
          kind: "experiment",
          verdict: target.verdict,
          final: target.final,
          scope: target.scope.trim(),
        };
      }
      if (target?.kind === "finding") {
        return {
          id,
          kind: "finding",
          scope: target.scope.trim(),
          superseded: graph.isSuperseded(target.id),
        };
      }
      return { id, kind: target?.kind ?? "missing", scope: "" };
    });
  }
  if (node.kind === "experiment" || node.kind === "finding") {
    const incoming = graph.generalizedBy(node.id);
    if (incoming.length > 0) {
      extra.generalizedBy = incoming.map((finding) => ({ id: finding.id, scope: finding.scope.trim() }));
    }
  }
  return extra;
}

/** 收窄。只给 check 看，不改退出码：被收窄的主张仍按它自己的判决算，没写范围也不是到处成立。 */
function narrowLines(graph: Ctx["session"]["graph"], node: AnyNode): string[] {
  const lines: string[] = [];
  if (node.kind === "finding" && node.narrows.length > 0) {
    const bits = node.narrows.map((id) => {
      const target = graph.node(id);
      if (target?.kind === "experiment") {
        return `${id}（${experimentVerdictMark(target)}，${boundLabel(target.scope)}）`;
      }
      if (target?.kind === "finding") {
        const voided = graph.isSuperseded(target.id) ? "已作废，" : "";
        return `${id}（${voided}${boundLabel(target.scope)}）`;
      }
      return id;
    });
    lines.push(`   收窄: ${bits.join(" · ")}`);
  }
  if (node.kind === "experiment" || node.kind === "finding") {
    const incoming = graph.narrowedBy(node.id);
    if (incoming.length > 0) {
      lines.push(
        `   被收窄: ${incoming.map((finding) => `${finding.id}（${boundLabel(finding.scope)}）`).join(" · ")}`,
      );
    }
  }
  return lines;
}

function narrowJson(graph: Ctx["session"]["graph"], node: AnyNode): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  if (node.kind === "finding" && node.narrows.length > 0) {
    extra.narrows = node.narrows.map((id) => {
      const target = graph.node(id);
      if (target?.kind === "experiment") {
        return {
          id,
          kind: "experiment",
          verdict: target.verdict,
          final: target.final,
          scope: target.scope.trim(),
        };
      }
      if (target?.kind === "finding") {
        return {
          id,
          kind: "finding",
          scope: target.scope.trim(),
          superseded: graph.isSuperseded(target.id),
        };
      }
      return { id, kind: target?.kind ?? "missing", scope: "" };
    });
  }
  if (node.kind === "experiment" || node.kind === "finding") {
    const incoming = graph.narrowedBy(node.id);
    if (incoming.length > 0) {
      extra.narrowedBy = incoming.map((finding) => ({ id: finding.id, scope: finding.scope.trim() }));
    }
  }
  return extra;
}

/** 顶住的反证。只给 check 看，不改退出码：结论还在，反证实验也按它自己的判决算。 */
function withstandLines(graph: Ctx["session"]["graph"], node: AnyNode): string[] {
  const lines: string[] = [];
  if (node.kind === "finding" && node.withstands.length > 0) {
    const bits = node.withstands.map((id) => {
      const target = graph.node(id);
      if (target?.kind === "experiment") return `${id}（${experimentVerdictMark(target)}）`;
      return id;
    });
    lines.push(`   顶住: ${bits.join(" · ")}`);
  }
  if (node.kind === "experiment") {
    const incoming = graph.withstoodBy(node.id);
    if (incoming.length > 0) {
      lines.push(`   被顶住: ${incoming.map((finding) => finding.id).join(" · ")}`);
    }
  }
  return lines;
}

function withstandJson(graph: Ctx["session"]["graph"], node: AnyNode): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  if (node.kind === "finding" && node.withstands.length > 0) {
    extra.withstands = node.withstands.map((id) => {
      const target = graph.node(id);
      if (target?.kind === "experiment") {
        return { id, kind: "experiment", verdict: target.verdict, final: target.final };
      }
      return { id, kind: target?.kind ?? "missing" };
    });
  }
  if (node.kind === "experiment") {
    const incoming = graph.withstoodBy(node.id);
    if (incoming.length > 0) extra.withstoodBy = incoming.map((finding) => finding.id);
  }
  return extra;
}

/** 打破旧结论的实验。只给 check 看，不改退出码：旧结论作废仍只看 supersedes，实验仍按自己的判决算。 */
function brokenLines(graph: Ctx["session"]["graph"], node: AnyNode): string[] {
  const lines: string[] = [];
  if (node.kind === "finding" && node.brokenBy.length > 0) {
    const bits = node.brokenBy.map((id) => {
      const target = graph.node(id);
      if (target?.kind === "experiment") return `${id}（${experimentVerdictMark(target)}）`;
      return id;
    });
    lines.push(`   打破: ${bits.join(" · ")}`);
  }
  if (node.kind === "finding") {
    const incoming = graph.brokenFor(node.id);
    if (incoming.length > 0) {
      lines.push(
        `   被打破: ${incoming.map((item) => `${item.experimentId}（经 ${item.findingId}）`).join(" · ")}`,
      );
    }
  }
  if (node.kind === "experiment") {
    const incoming = graph.brokenByFindings(node.id);
    if (incoming.length > 0) {
      lines.push(`   被记为打破: ${incoming.map((finding) => finding.id).join(" · ")}`);
    }
  }
  return lines;
}

/** 别再走的死路。只给 check 看，不改退出码：死路实验仍按它自己的判决算，结论也不作废。 */
function rulesOutMark(graph: Ctx["session"]["graph"], id: string): string {
  const target = graph.node(id);
  if (target?.kind !== "experiment") return id;
  const scope = target.scope.trim() || "范围未写";
  const confidence = target.confidence.trim();
  const confidenceBit = confidence ? `；把握 ${confidence}` : "";
  const poison = graph.poisonHit(target.id) ? "；测量不可信" : "";
  return `${id}（${experimentVerdictMark(target)}；${scope}${confidenceBit}${poison}）`;
}

function rulesOutLines(graph: Ctx["session"]["graph"], node: AnyNode): string[] {
  const lines: string[] = [];
  if (node.kind === "finding" && node.rulesOut.length > 0) {
    lines.push(`   排除: ${node.rulesOut.map((id) => rulesOutMark(graph, id)).join(" · ")}`);
  }
  if (node.kind === "experiment") {
    const incoming = graph.ruledOutBy(node.id);
    if (incoming.length > 0) {
      lines.push(`   被排除: ${incoming.map((finding) => finding.id).join(" · ")}`);
    }
  }
  return lines;
}

function rulesOutJson(graph: Ctx["session"]["graph"], node: AnyNode): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  if (node.kind === "finding" && node.rulesOut.length > 0) {
    extra.rulesOut = node.rulesOut.map((id) => {
      const target = graph.node(id);
      if (target?.kind === "experiment") {
        return {
          id,
          kind: "experiment",
          verdict: target.verdict,
          final: target.final,
          scope: target.scope.trim(),
          confidence: target.confidence.trim(),
          poisoned: graph.poisonHit(target.id) !== null,
        };
      }
      return { id, kind: target?.kind ?? "missing" };
    });
  }
  if (node.kind === "experiment") {
    const incoming = graph.ruledOutBy(node.id);
    if (incoming.length > 0) extra.ruledOutBy = incoming.map((finding) => finding.id);
  }
  return extra;
}

function brokenJson(graph: Ctx["session"]["graph"], node: AnyNode): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  if (node.kind === "finding" && node.brokenBy.length > 0) {
    extra.brokenBy = node.brokenBy.map((id) => {
      const target = graph.node(id);
      if (target?.kind === "experiment") {
        return { id, kind: "experiment", verdict: target.verdict, final: target.final };
      }
      return { id, kind: target?.kind ?? "missing" };
    });
  }
  if (node.kind === "finding") {
    const incoming = graph.brokenFor(node.id);
    if (incoming.length > 0) extra.brokenFor = incoming;
  }
  if (node.kind === "experiment") {
    const incoming = graph.brokenByFindings(node.id);
    if (incoming.length > 0) extra.brokenByFindings = incoming.map((finding) => finding.id);
  }
  return extra;
}

function objectionJson(graph: Ctx["session"]["graph"], node: AnyNode): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  if (node.kind === "finding" && node.objects.length > 0) {
    extra.objects = node.objects.map((id) => {
      const target = graph.node(id);
      if (target?.kind === "experiment") {
        return { id, kind: "experiment", verdict: target.verdict, final: target.final };
      }
      return { id, kind: target?.kind ?? "missing" };
    });
  }
  if (node.kind === "experiment") {
    const incoming = graph.objectedBy(node.id);
    if (incoming.length > 0) extra.objectedBy = incoming.map((finding) => finding.id);
  }
  return extra;
}

/** 接着做。只给 check 看，不改退出码：上次的判决还是它自己的。 */
function continuationLines(graph: Ctx["session"]["graph"], node: AnyNode): string[] {
  const lines: string[] = [];
  if (node.kind === "experiment" && node.continues.length > 0) {
    const bits = node.continues.map((id) => {
      const target = graph.node(id);
      if (target?.kind === "experiment") return `${id}（${experimentVerdictMark(target)}）`;
      if (target?.kind === "finding" && graph.isSuperseded(target.id)) return `${id}（已作废）`;
      return id;
    });
    lines.push(`   接着做: ${bits.join(" · ")}`);
  }
  if (node.kind === "experiment" || node.kind === "finding") {
    const incoming = graph.resumedBy(node.id);
    if (incoming.length > 0) {
      lines.push(
        `   被接着做: ${incoming.map((experiment) => `${experiment.id}（${experimentVerdictMark(experiment)}）`).join(" · ")}`,
      );
    }
  }
  return lines;
}

function continuationJson(graph: Ctx["session"]["graph"], node: AnyNode): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  if (node.kind === "experiment" && node.continues.length > 0) {
    extra.continues = node.continues.map((id) => {
      const target = graph.node(id);
      if (target?.kind === "experiment") {
        return { id, kind: "experiment", verdict: target.verdict, final: target.final };
      }
      if (target?.kind === "finding") return { id, kind: "finding", superseded: graph.isSuperseded(id) };
      return { id, kind: target?.kind ?? "missing" };
    });
  }
  if (node.kind === "experiment" || node.kind === "finding") {
    const incoming = graph.resumedBy(node.id);
    if (incoming.length > 0) {
      extra.resumedBy = incoming.map((experiment) => ({
        id: experiment.id,
        verdict: experiment.verdict,
        final: experiment.final,
      }));
    }
  }
  return extra;
}

/** 复现关系。只给 check 看，不改退出码：原节点的判决还是它自己的。 */
function replicationLines(graph: Ctx["session"]["graph"], node: AnyNode): string[] {
  const lines: string[] = [];
  if (node.kind === "experiment" && node.replicates.length > 0) {
    const bits = node.replicates.map((id) => {
      const target = graph.node(id);
      if (target?.kind === "experiment") return `${id}（${experimentVerdictMark(target)}）`;
      return id;
    });
    lines.push(`   复现: ${bits.join(" · ")}`);
  }
  if (node.kind === "experiment" || node.kind === "finding") {
    const incoming = graph.replicatedBy(node.id);
    if (incoming.length > 0) {
      lines.push(
        `   被复现: ${incoming.map((experiment) => `${experiment.id}（${experimentVerdictMark(experiment)}）`).join(" · ")}`,
      );
    }
  }
  return lines;
}

/** 做工依靠谁还成立。只给 check 看，不改退出码：对方作废也不让这次重开。 */
function relianceLines(graph: Ctx["session"]["graph"], node: AnyNode): string[] {
  const lines: string[] = [];
  if (node.kind === "experiment" && node.reliesOn.length > 0) {
    const bits = node.reliesOn.map((id) => {
      const target = graph.node(id);
      if (target?.kind === "experiment") return `${id}（${experimentVerdictMark(target)}）`;
      if (target?.kind === "finding" && graph.isSuperseded(target.id)) return `${id}（已作废）`;
      return id;
    });
    lines.push(`   依靠: ${bits.join(" · ")}`);
  }
  if (node.kind === "experiment" || node.kind === "finding") {
    const incoming = graph.reliedBy(node.id);
    if (incoming.length > 0) {
      lines.push(`   被这些实验依靠: ${incoming.map((experiment) => experiment.id).join(" · ")}`);
    }
  }
  return lines;
}

function relianceJson(graph: Ctx["session"]["graph"], node: AnyNode): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  if (node.kind === "experiment" && node.reliesOn.length > 0) {
    extra.reliesOn = node.reliesOn.map((id) => {
      const target = graph.node(id);
      if (target?.kind === "experiment") {
        return { id, kind: "experiment", verdict: target.verdict, final: target.final };
      }
      if (target?.kind === "finding") return { id, kind: "finding", superseded: graph.isSuperseded(id) };
      return { id, kind: target?.kind ?? "missing" };
    });
  }
  if (node.kind === "experiment" || node.kind === "finding") {
    const incoming = graph.reliedBy(node.id);
    if (incoming.length > 0) extra.reliedBy = incoming.map((experiment) => experiment.id);
  }
  return extra;
}

/** 用过谁的结果。只给 check 看，不改退出码：对方作废也不让这次重开。 */
function usageLines(graph: Ctx["session"]["graph"], node: AnyNode): string[] {
  const lines: string[] = [];
  if (node.kind === "experiment" && node.uses.length > 0) {
    const bits = node.uses.map((id) => {
      const target = graph.node(id);
      if (target?.kind === "experiment") return `${id}（${experimentVerdictMark(target)}）`;
      if (target?.kind === "finding" && graph.isSuperseded(target.id)) return `${id}（已作废）`;
      return id;
    });
    lines.push(`   用过: ${bits.join(" · ")}`);
  }
  if (node.kind === "experiment" || node.kind === "finding") {
    const incoming = graph.usedBy(node.id);
    if (incoming.length > 0) {
      lines.push(`   被这些实验用过: ${incoming.map((experiment) => experiment.id).join(" · ")}`);
    }
  }
  return lines;
}

function usageJson(graph: Ctx["session"]["graph"], node: AnyNode): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  if (node.kind === "experiment" && node.uses.length > 0) {
    extra.uses = node.uses.map((id) => {
      const target = graph.node(id);
      if (target?.kind === "experiment") {
        return { id, kind: "experiment", verdict: target.verdict, final: target.final };
      }
      if (target?.kind === "finding") return { id, kind: "finding", superseded: graph.isSuperseded(id) };
      return { id, kind: target?.kind ?? "missing" };
    });
  }
  if (node.kind === "experiment" || node.kind === "finding") {
    const incoming = graph.usedBy(node.id);
    if (incoming.length > 0) extra.usedBy = incoming.map((experiment) => experiment.id);
  }
  return extra;
}

function replicationJson(graph: Ctx["session"]["graph"], node: AnyNode): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  if (node.kind === "experiment" && node.replicates.length > 0) {
    extra.replicates = node.replicates.map((id) => {
      const target = graph.node(id);
      if (target?.kind === "experiment") {
        return { id, kind: "experiment", verdict: target.verdict, final: target.final };
      }
      return { id, kind: target?.kind ?? "missing" };
    });
  }
  if (node.kind === "experiment" || node.kind === "finding") {
    const incoming = graph.replicatedBy(node.id);
    if (incoming.length > 0) {
      extra.replicatedBy = incoming.map((experiment) => ({
        id: experiment.id,
        verdict: experiment.verdict,
        final: experiment.final,
      }));
    }
  }
  return extra;
}

/** 命中时只把「这一次的数字不算」写出来。没有这句话就不提跑的记录。 */
function voidedRunLines(node: AnyNode): string[] {
  if (node.kind !== "experiment") return [];
  return node.runs
    .filter((run) => run.invalidReason.trim())
    .map((run) => `   这次跑的数字不算: ${formatRunRecord(run)}`);
}

/** 命中时只把写了种子的那几条写出来。没写种子不提，也不当成 seed 0。 */
function seededRunLines(node: AnyNode): string[] {
  if (node.kind !== "experiment") return [];
  return node.runs
    .filter((run) => run.seed.trim())
    .map((run) => `   这次的种子: ${formatRunRecord(run)}`);
}

/** 命中时只把写了命令的那几条写出来。没写命令不提，也不当成空命令。 */
function commandedRunLines(node: AnyNode): string[] {
  if (node.kind !== "experiment") return [];
  return node.runs
    .filter((run) => run.command.trim())
    .map((run) => `   这次的命令: ${formatRunRecord(run)}`);
}

/** 命中时只把写了产物目录的那几条写出来。没写目录不提，也不当成空目录。 */
function outdirRunLines(node: AnyNode): string[] {
  if (node.kind !== "experiment") return [];
  return node.runs
    .filter((run) => run.outdir.trim())
    .map((run) => `   这次的产物目录: ${formatRunRecord(run)}`);
}

function checkItemLines(ctx: Ctx, item: CheckItem): string[] {
  const graph = ctx.session.graph;
  const node = item.node;
  const state = nodeState(graph, node);
  const fieldLabel =
    item.field === "mixed" ? "mixed" : item.field === "alias" ? "alias" : item.field;
  const scope = recordedScope(node);
  const confidence = recordedConfidence(node);
  const lines: string[] = [
    `${roleIcon(ctx, item)} ${node.id}  ${ctx.session.store.label(node.kind)} · ${state.label}${node.date ? ` · ${node.date}` : ""}`,
    `   ${node.title}`,
    `   命中: field=${fieldLabel}`,
  ];
  if (scope) lines.push(`   范围: ${scope}`);
  if (confidence) lines.push(`   置信度: ${confidence}`);
  const poisonScope = item.signals.poisonedEvidence?.poisonScope?.trim() ?? "";
  if (poisonScope) lines.push(`   测量范围: ${poisonScope}`);
  lines.push(...seededRunLines(node));
  lines.push(...commandedRunLines(node));
  lines.push(...outdirRunLines(node));
  lines.push(...voidedRunLines(node));
  lines.push(...continuationLines(graph, node));
  lines.push(...replicationLines(graph, node));
  lines.push(...usageLines(graph, node));
  lines.push(...relianceLines(graph, node));
  lines.push(...objectionLines(graph, node));
  lines.push(...withstandLines(graph, node));
  lines.push(...brokenLines(graph, node));
  lines.push(...rulesOutLines(graph, node));
  lines.push(...generalizeLines(graph, node));
  lines.push(...narrowLines(graph, node));

  if (node.kind === "experiment") {
    const bits: string[] = [];
    if (node.bead) bits.push(`beads: ${node.bead}`);
    if (node.conditions.length > 0) bits.push(`条件: ${node.conditions.join(" · ")}`);
    bits.push(`证据 ${evidencePointers(node).length} 条`);
    if (node.assumes.length > 0) {
      bits.push(`前提: ${node.assumes.map((id) => `${id} ${graph.isSuperseded(id) ? "⚠" : "✅"}`).join(" · ")}`);
    }
    lines.push(`   ${bits.join("   ")}`);
  } else if (node.kind === "blocker") {
    const blockerState = graph.blockerState(node.id);
    const bits = [`类型: ${BLOCKER_TYPE_LABEL[node.type]}`];
    if (blockerState.effective === "resolved") {
      bits.push(`已由 ${blockerState.resolvers.map((resolver) => resolver.id).join(", ") || "(未记录)"} 解掉`);
    } else if (blockerState.effective === "dubious") {
      bits.push(`⚠ ${blockerState.note ?? "解药失效"}`);
    } else {
      bits.push("未解");
    }
    lines.push(`   ${bits.join("   ")}`);
  } else if (node.kind === "finding" && graph.isSuperseded(node.id)) {
    lines.push(`   ⚠ 已作废（被 ${graph.supersededBy(node.id).join(", ")} 推翻）`);
  } else if (node.kind === "hypothesis") {
    lines.push(`   状态: ${HYPOTHESIS_STATUS_LABEL[graph.hypothesisStatus(node.id)]}`);
    const ignored = graph.experimentsForHypothesis(node.id).filter((experiment) => graph.poisonHit(experiment.id));
    if (ignored.length > 0) {
      lines.push(`   测量不可信、不计入状态: ${ignored.map((experiment) => experiment.id).join(", ")}`);
    }
  } else if (node.kind === "direction" && node.status === "dead") {
    lines.push(`   已判死；撞到的卡点: ${node.hits.join(", ") || "(未记录)"}`);
  }

  for (const reason of reopenReasons(graph, node)) lines.push(`   ${reason}`);
  lines.push(...alternativeLines(graph, node));
  return lines;
}

export function cmdCheck(ctx: Ctx): number {
  const terms = splitQueryArgs(ctx.args.positionals);
  if (terms.length === 0) throw new CairnError("usage", `用法: cairn check <关键词…>`);

  const graph = ctx.session.graph;
  const query = ctx.args.positionals.join(" ");
  const coverage = graph.coverage();

  if (graph.experiments().length === 0) {
    if (ctx.json) {
      printJson(ctx, {
        ok: false,
        command: "check",
        query,
        graph: { nodes: graph.nodes.size, coverage },
        error: { code: "empty-graph", message: "图中没有任何实验节点，无法作为查重依据" },
        exitCode: 1,
      });
    } else {
      ctx.out(`🔍 check “${query}” · 图内无实验节点`);
      ctx.out("✗ 无效的 .cairn/：没有实验记录。请确认 --root 或先 cairn init / 导入数据。");
    }
    return 1;
  }

  const matches = searchNodes(graph.nodes.values(), terms);

  const items: CheckItem[] = matches.map((match) => {
    const classification = classify(ctx, match.node);
    return {
      node: match.node,
      score: match.score,
      field: match.field,
      ...classification,
    };
  });
  items.sort(
    (left, right) =>
      ROLE_ORDER[left.role] - ROLE_ORDER[right.role] ||
      right.score - left.score ||
      (right.node.date || "").localeCompare(left.node.date || "") ||
      left.node.id.localeCompare(right.node.id),
  );

  const deadEnds = items.filter((item) => item.deadEnd);
  const hardDeadEnds = deadEnds.filter((item) => !item.reopenable);
  const exitCode = hardDeadEnds.length > 0 ? 3 : deadEnds.length > 0 ? 4 : 0;
  const summary = {
    deadEnds: deadEnds.length,
    hardDeadEnds: hardDeadEnds.length,
    reopenable: items.filter((item) => item.role === "retryable").length,
    related: items.filter((item) => item.role === "blocked" || item.role === "blocker" || item.role === "related").length,
    exitCode,
  };

  if (ctx.json) {
    printJson(ctx, {
      ok: true,
      command: "check",
      query,
      graph: { nodes: graph.nodes.size, coverage },
      hits: items.slice(0, 50).map((item) => ({
        id: item.node.id,
        kind: item.node.kind,
        title: item.node.title,
        date: item.node.date,
        role: item.role,
        deadEnd: item.deadEnd,
        reopenable: item.reopenable,
        score: item.score,
        field: item.field,
        signals: item.signals,
        ...(item.node.kind === "experiment" && item.node.bead ? { bead: item.node.bead } : {}),
        ...(recordedScope(item.node) ? { scope: recordedScope(item.node) } : {}),
        ...(recordedConfidence(item.node) ? { confidence: recordedConfidence(item.node) } : {}),
        ...(item.signals.poisonedEvidence?.poisonScope
          ? { poisonScope: item.signals.poisonedEvidence.poisonScope }
          : {}),
        ...(item.node.kind === "experiment" && item.node.runs.some((run) => run.seed.trim())
          ? {
              seededRuns: item.node.runs
                .filter((run) => run.seed.trim())
                .map((run) => formatRunRecord(run)),
            }
          : {}),
        ...(item.node.kind === "experiment" && item.node.runs.some((run) => run.command.trim())
          ? {
              commandedRuns: item.node.runs
                .filter((run) => run.command.trim())
                .map((run) => formatRunRecord(run)),
            }
          : {}),
        ...(item.node.kind === "experiment" && item.node.runs.some((run) => run.outdir.trim())
          ? {
              outdirRuns: item.node.runs
                .filter((run) => run.outdir.trim())
                .map((run) => formatRunRecord(run)),
            }
          : {}),
        ...(item.node.kind === "experiment" && item.node.runs.some((run) => run.invalidReason.trim())
          ? {
              voidedRuns: item.node.runs
                .filter((run) => run.invalidReason.trim())
                .map((run) => formatRunRecord(run)),
            }
          : {}),
        ...continuationJson(graph, item.node),
        ...replicationJson(graph, item.node),
        ...usageJson(graph, item.node),
        ...relianceJson(graph, item.node),
        ...objectionJson(graph, item.node),
        ...withstandJson(graph, item.node),
        ...brokenJson(graph, item.node),
        ...rulesOutJson(graph, item.node),
        ...generalizeJson(graph, item.node),
        ...narrowJson(graph, item.node),
        ...(alternativeReads(graph, item.node).length > 0
          ? { alternatives: alternativeReads(graph, item.node) }
          : {}),
      })),
      summary,
      exitCode,
    });
    return exitCode;
  }

  ctx.out(
    `🔍 check “${query}” · 图内 ${graph.nodes.size} 节点 · 已判读 ${coverage.percent}%（${coverage.adjudicated}/${coverage.total} 实验）`,
  );
  const loadErrors = graph.issues.filter((issue) => issue.severity === "error").length;
  if (loadErrors > 0) {
    ctx.out(`⚠ 图内有 ${loadErrors} 个载入错误，结果可能不完整；运行 cairn doctor 查看。`);
  }
  ctx.out("");

  if (items.length === 0) {
    ctx.out("（没有命中记录）");
    ctx.out("这不等于没走过：图内可能还有未收录的路线，请继续查日志、笔记与提交历史。");
    ctx.out(
      `已判读 ${coverage.percent}%（${coverage.adjudicated}/${coverage.total} 实验）` +
        (coverage.total > coverage.adjudicated ? `，仍有 ${coverage.total - coverage.adjudicated} 条未判读。` : "。"),
    );
    return exitCode;
  }

  const shown = items.slice(0, 12);
  for (const item of shown) {
    for (const line of checkItemLines(ctx, item)) ctx.out(line);
  }
  if (items.length > shown.length) ctx.out(`… 另有 ${items.length - shown.length} 条相关记录未显示`);

  ctx.out("");
  const parts = [`${summary.deadEnds} 条定案否定`];
  if (summary.hardDeadEnds < summary.deadEnds) {
    parts.push(`其中 ${summary.deadEnds - summary.hardDeadEnds} 条带重开信号`);
  }
  parts.push(`${summary.reopenable} 条可重开`, `${summary.related} 条相关`);
  ctx.out(`结论: ${parts.join(" · ")}（exit ${exitCode}）`);
  if (exitCode === 0) {
    ctx.out("没有命中定案否定不代表可以放心开做；仍需结合日志、笔记与代码检索确认。");
  }
  return exitCode;
}

function refSummary(graph: NonNullable<Ctx["session"]>["graph"], id: string): string {
  const node = graph.node(id);
  if (!node) return `${id}（缺失）`;
  const state = nodeState(graph, node);
  return `${node.id}  ${KIND_LABEL[node.kind]} · ${state.label}  ${node.title}`;
}

function pushRefSection(lines: string[], label: string, graph: Ctx["session"]["graph"], ids: readonly string[]): void {
  if (ids.length === 0) return;
  lines.push(`   ${label}:`);
  for (const id of ids) lines.push(`     - ${refSummary(graph, id)}`);
}

function formatListSide(label: string, items: readonly string[]): string {
  if (items.length === 0) return "";
  return `${label} ${items.join(" · ")}`;
}

function formatFieldChange(field: string, change: FieldChange | undefined): string {
  if (!change) return field;
  if ("from" in change) return `${field}: ${change.from} -> ${change.to}`;
  const parts = [formatListSide("+", change.added), formatListSide("-", change.removed)].filter(Boolean);
  if (parts.length === 0) return field;
  return `${field}: ${parts.join(" ")}`;
}

function previousLines(previous: PreviousRevision): string[] {
  const shown = previous.changed.map((field) => formatFieldChange(field, previous.values?.[field]));
  return [`   相对提交 ${previous.commit.slice(0, 7)} 改了: ${shown.join("、")}`];
}

export function cmdWhy(ctx: Ctx): number {
  const refText = ctx.args.positionals.join(" ").trim();
  if (!refText) throw new CairnError("usage", `用法: cairn why <节点>`);
  const node = findOne(ctx, refText);
  const graph = ctx.session.graph;
  const state = nodeState(graph, node);
  // 只标非法公历日。空串表示未填，calendarDateError 认为合法，不加。不改节点。
  const badDate = node.date && calendarDateError(node.date) ? "  日期无效" : "";
  const lines: string[] = [
    `${node.kind === "experiment" ? "🧪" : node.kind === "finding" ? "📌" : node.kind === "blocker" ? "🧱" : node.kind === "direction" ? "🎯" : "💭"} ${node.id}  ${KIND_LABEL[node.kind]} · ${state.label}${node.date ? ` · ${node.date}` : ""}${badDate}`,
    `   ${node.title}`,
  ];

  if (node.kind === "experiment") {
    if (node.bead) lines.push(`   beads: ${node.bead}`);
    if (node.method) lines.push(`   方法: ${node.method}`);
    if (node.exitCriteria.trim()) lines.push(`   收尾: ${node.exitCriteria.trim()}`);
    if (node.scope.trim()) lines.push(`   范围: ${node.scope.trim()}`);
    if (node.confidence.trim()) lines.push(`   置信度: ${node.confidence.trim()}`);
    if (node.poisonScope.trim()) lines.push(`   测量范围: ${node.poisonScope.trim()}`);
    if (node.result) lines.push(`   结果: ${node.result}`);
    if (node.conditions.length > 0) lines.push(`   条件: ${node.conditions.join(" · ")}`);
    if (node.runs.length > 0) {
      lines.push("   跑过:");
      for (const run of node.runs) {
        const seed = run.seed.trim() ? "（种子，不是判决）" : "";
        const command = run.command.trim() ? "（命令，不是判决）" : "";
        const outdir = run.outdir.trim() ? "（产物目录，不是产物）" : "";
        const note = run.invalidReason.trim() ? "（数字不算，不是判决）" : "";
        lines.push(`     - ${formatRunRecord(run)}${seed}${command}${outdir}${note}`);
      }
    }
    if (node.artifacts.length > 0) {
      lines.push("   产物:");
      for (const artifact of node.artifacts) lines.push(`     - ${formatArtifactRecord(artifact)}`);
    }
    const pointers = evidencePointers(node);
    if (pointers.length > 0) {
      lines.push("   证据:");
      for (const pointer of pointers) lines.push(`     - ${pointer}`);
    } else {
      lines.push("   证据: (无)");
    }
    pushRefSection(lines, "属于方向", graph, node.direction);
    pushRefSection(lines, "检验假设", graph, node.hypothesis);
    pushRefSection(lines, "接续", graph, node.from);
    pushRefSection(lines, "对照", graph, node.against);
    const compared = graph.comparedBy(node.id);
    pushRefSection(lines, "被这些实验当作对照", graph, compared.map((experiment) => experiment.id));
    pushRefSection(lines, "来源", graph, node.inspiredBy);
    const sparked = graph.inspiredFrom(node.id);
    pushRefSection(lines, "被这些实验当来源", graph, sparked.map((experiment) => experiment.id));
    pushRefSection(lines, "接着做", graph, node.continues);
    pushRefSection(
      lines,
      "被这些实验接着做",
      graph,
      graph.resumedBy(node.id).map((experiment) => experiment.id),
    );
    pushRefSection(lines, "复现", graph, node.replicates);
    pushRefSection(
      lines,
      "被这些实验复现",
      graph,
      graph.replicatedBy(node.id).map((experiment) => experiment.id),
    );
    pushRefSection(lines, "用过", graph, node.uses);
    pushRefSection(
      lines,
      "被这些实验用过",
      graph,
      graph.usedBy(node.id).map((experiment) => experiment.id),
    );
    pushRefSection(lines, "依靠", graph, node.reliesOn);
    pushRefSection(
      lines,
      "被这些实验依靠",
      graph,
      graph.reliedBy(node.id).map((experiment) => experiment.id),
    );
    const incoming = graph.continuedBy(node.id);
    pushRefSection(lines, "被这些实验接续", graph, incoming.map((experiment) => experiment.id));
    if (incoming.length === 0) lines.push("   被这些实验接续: 无");
    pushRefSection(lines, "依赖前提", graph, node.assumes);
    pushRefSection(lines, "撞到卡点", graph, node.hits);
    pushRefSection(lines, "产出结论", graph, node.yields);
    pushRefSection(lines, "被这些结论汇总", graph, graph.gatheredBy(node.id).map((finding) => finding.id));
    pushRefSection(lines, "被这些结论记为异议", graph, graph.objectedBy(node.id).map((finding) => finding.id));
    pushRefSection(lines, "被这些结论顶住", graph, graph.withstoodBy(node.id).map((finding) => finding.id));
    pushRefSection(lines, "被这些结论记为打破", graph, graph.brokenByFindings(node.id).map((finding) => finding.id));
    pushRefSection(lines, "被这些结论排除", graph, graph.ruledOutBy(node.id).map((finding) => finding.id));
    pushRefSection(lines, "被这些结论收宽", graph, graph.generalizedBy(node.id).map((finding) => finding.id));
    pushRefSection(lines, "被这些结论收窄", graph, graph.narrowedBy(node.id).map((finding) => finding.id));
    lines.push(...alternativeLines(graph, node));
  } else if (node.kind === "finding") {
    lines.push(`   置信度: ${node.confidence}`);
    if (node.scope.trim()) lines.push(`   范围: ${node.scope.trim()}`);
    if (node.conditions.length > 0) lines.push(`   条件: ${node.conditions.join(" · ")}`);
    if (node.evidence.length > 0) {
      lines.push("   证据:");
      for (const pointer of node.evidence) lines.push(`     - ${pointer}`);
    }
    if (graph.isSuperseded(node.id)) {
      lines.push(`   ⚠ 已作废（被 ${graph.supersededBy(node.id).join(", ")} 推翻）`);
    } else {
      lines.push("   状态: 成立");
    }
    pushRefSection(lines, "推翻", graph, node.supersedes);
    pushRefSection(lines, "依赖前提", graph, node.assumes);
    pushRefSection(lines, "汇总实验", graph, node.gathers);
    pushRefSection(lines, "异议", graph, node.objects);
    pushRefSection(lines, "顶住", graph, node.withstands);
    pushRefSection(lines, "打破", graph, node.brokenBy);
    pushRefSection(lines, "排除", graph, node.rulesOut);
    const brokenFor = graph.brokenFor(node.id);
    if (brokenFor.length > 0) {
      lines.push(
        `   被打破: ${brokenFor.map((item) => `${item.experimentId}（经 ${item.findingId}）`).join(" · ")}`,
      );
    }
    pushRefSection(lines, "收宽", graph, node.generalizes);
    pushRefSection(lines, "收窄", graph, node.narrows);
    pushRefSection(
      lines,
      "被这些结论收宽",
      graph,
      graph.generalizedBy(node.id).map((finding) => finding.id),
    );
    pushRefSection(
      lines,
      "被这些结论收窄",
      graph,
      graph.narrowedBy(node.id).map((finding) => finding.id),
    );
    pushRefSection(lines, "由实验产出", graph, graph.yieldedBy(node.id).map((experiment) => experiment.id));
    pushRefSection(lines, "被这些实验当来源", graph, graph.inspiredFrom(node.id).map((experiment) => experiment.id));
    pushRefSection(
      lines,
      "被这些实验接着做",
      graph,
      graph.resumedBy(node.id).map((experiment) => experiment.id),
    );
    pushRefSection(
      lines,
      "被这些实验复现",
      graph,
      graph.replicatedBy(node.id).map((experiment) => experiment.id),
    );
    pushRefSection(
      lines,
      "被这些实验用过",
      graph,
      graph.usedBy(node.id).map((experiment) => experiment.id),
    );
    pushRefSection(
      lines,
      "被这些实验依靠",
      graph,
      graph.reliedBy(node.id).map((experiment) => experiment.id),
    );
    pushRefSection(lines, "被这些节点依赖", graph, graph.usersOfPremise(node.id).map((user) => user.id));
  } else if (node.kind === "blocker") {
    const blockerState = graph.blockerState(node.id);
    lines.push(`   类型: ${BLOCKER_TYPE_LABEL[node.type]}`);
    lines.push(`   状态: ${blockerState.effective === "resolved" ? "已解" : blockerState.effective === "dubious" ? "解药失效" : "未解"}`);
    if (blockerState.note) lines.push(`   说明: ${blockerState.note}`);
    pushRefSection(lines, "由这些节点解掉", graph, node.resolvedBy);
    const hits = graph.nodesHittingBlocker(node.id);
    pushRefSection(lines, "挡住实验", graph, hits.experiments.map((experiment) => experiment.id));
    pushRefSection(lines, "挡住方向", graph, hits.directions.map((direction) => direction.id));
    lines.push(`   挡住数量: ${graph.blockedCount(node.id)}（blocked 实验 + dead 方向）`);
  } else if (node.kind === "hypothesis") {
    lines.push(`   派生状态: ${HYPOTHESIS_STATUS_LABEL[graph.hypothesisStatus(node.id)]}`);
    pushRefSection(lines, "属于方向", graph, node.direction);
    pushRefSection(lines, "解释观察", graph, node.of);
    pushRefSection(lines, "检验实验", graph, graph.experimentsForHypothesis(node.id).map((experiment) => experiment.id));
    lines.push(...alternativeLines(graph, node));
  } else if (node.kind === "direction") {
    if (node.goal) lines.push(`   目标: ${node.goal}`);
    lines.push(`   状态: ${DIRECTION_STATUS_LABEL[node.status]}`);
    pushRefSection(lines, "需要前提", graph, node.needs);
    pushRefSection(lines, "依赖前提", graph, node.assumes);
    pushRefSection(lines, "撞到卡点", graph, node.hits);
    pushRefSection(lines, "方向内实验", graph, graph.experimentsForDirection(node.id).map((experiment) => experiment.id));
    lines.push(...alternativeLines(graph, node));
  }

  const reasons = graph.reopenSignals(node);
  const inheritedScope = reasons.poisonedEvidence?.poisonScope;
  if (inheritedScope && reasons.poisonedEvidence?.id !== node.id) {
    lines.push(`   测量范围: ${inheritedScope}`);
  }
  const hasSignal = graph.hasReopenSignal(node);
  const previous = previousRevision(node);
  if (previous) lines.push(...previousLines(previous));
  lines.push("");
  lines.push("   ── 重开信号 ──");
  if (hasSignal) {
    for (const reason of reopenReasons(graph, node)) lines.push(`   ${reason}`);
  } else {
    lines.push("   无（未发现卡点已解、前提作废或条件变化）");
  }
  if (node.kind === "experiment" && node.reopen.trim()) {
    lines.push(`   自述可重开: ${node.reopen.trim()}`);
  }

  if (ctx.json) {
    printJson(ctx, {
      ok: true,
      command: "why",
      node: nodeView(node, ctx.session.store),
      state,
      signals: reasons,
      previous,
    });
    return 0;
  }
  for (const line of lines) ctx.out(line);
  return 0;
}

export function cmdFrontier(ctx: Ctx): number {
  const graph = ctx.session.graph;
  const coverage = graph.coverage();

  const conditionFilter = filterConditionsFromArgs(getValues(ctx.args, "conditions"));
  const minBlockedRaw = getValue(ctx.args, "min-blocked");
  const minBlocked = minBlockedRaw === undefined ? 0 : Number(minBlockedRaw);
  if (!Number.isInteger(minBlocked) || minBlocked < 0) {
    throw new CairnError("bad-min-blocked", `--min-blocked 需要非负整数: ${minBlockedRaw}`);
  }
  const since = getValue(ctx.args, "since");
  if (since !== undefined && calendarDateError(since)) {
    throw new CairnError("bad-date", calendarDateError(since)!);
  }
  const lastHitDate = (blockerId: string): string | null => {
    const hits = graph.nodesHittingBlocker(blockerId);
    const dates = [...hits.experiments.map((item) => item.date), ...hits.directions.map((item) => item.date)].filter(Boolean).sort();
    return dates.length > 0 ? dates[dates.length - 1]! : null;
  };

  const openBlockers = graph
    .blockers()
    .filter((blocker) => graph.blockerState(blocker.id).effective !== "resolved")
    .filter((blocker) => nodeMatchesConditionFilter(blocker.conditions, conditionFilter))
    .filter((blocker) => graph.blockedCount(blocker.id) >= minBlocked)
    .filter((blocker) => since === undefined || (blocker.date || "") >= since);
  const typeRank: Record<BlockerType, number> = {
    environment: 0,
    tooling: 1,
    resource: 2,
    knowledge: 3,
    mechanism: 4,
    unknown: 5,
  };
  openBlockers.sort(
    (left, right) =>
      graph.blockedCount(right.id) - graph.blockedCount(left.id) ||
      typeRank[left.type] - typeRank[right.type] ||
      (right.date || "").localeCompare(left.date || "") ||
      left.id.localeCompare(right.id),
  );

  const inProgress = graph
    .experiments()
    .filter((experiment) => experiment.verdict === "open" || experiment.verdict === "untriaged")
    .filter((experiment) => nodeMatchesConditionFilter(experiment.conditions, conditionFilter))
    .sort((left, right) => (right.date || "").localeCompare(left.date || "") || left.id.localeCompare(right.id));

  const retryable: AnyNode[] = [];
  for (const experiment of graph.experiments()) {
    if (
      experiment.verdict === "blocked" &&
      graph.reopenSignals(experiment).retryable &&
      nodeMatchesConditionFilter(experiment.conditions, conditionFilter)
    ) {
      retryable.push(experiment);
    }
  }
  for (const direction of graph.directions()) {
    if (
      direction.status === "dead" &&
      graph.reopenSignals(direction).retryable &&
      nodeMatchesConditionFilter(direction.conditions, conditionFilter)
    ) {
      retryable.push(direction);
    }
  }

  const stale: AnyNode[] = [...graph.nodes.values()].filter(
    (node) => graph.reopenSignals(node).stalePremises.length > 0,
  );

  const poisoned = graph
    .experiments()
    .filter((experiment) => graph.poisonHit(experiment.id))
    .filter((experiment) => nodeMatchesConditionFilter(experiment.conditions, conditionFilter))
    .sort((left, right) => (right.date || "").localeCompare(left.date || "") || left.id.localeCompare(right.id));

  const statedReopen = graph
    .experiments()
    .filter(
      (experiment) =>
        experiment.verdict === "refute" &&
        experiment.final &&
        experiment.reopen.trim() !== "" &&
        !graph.hasReopenSignal(experiment) &&
        nodeMatchesConditionFilter(experiment.conditions, conditionFilter),
    )
    .sort((left, right) => (right.date || "").localeCompare(left.date || "") || left.id.localeCompare(right.id));

  const dubious = graph.blockers().filter((blocker) => graph.blockerState(blocker.id).effective === "dubious");

  if (ctx.json) {
    printJson(ctx, {
      ok: true,
      command: "frontier",
      graph: { nodes: graph.nodes.size, coverage },
      openBlockers: openBlockers.map((blocker) => ({
        id: blocker.id,
        title: blocker.title,
        type: blocker.type,
        date: blocker.date,
        lastHitDate: lastHitDate(blocker.id),
        blockedCount: graph.blockedCount(blocker.id),
        state: graph.blockerState(blocker.id),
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
      poisoned: poisoned.map((experiment) => {
        const hit = graph.poisonHit(experiment.id);
        return {
          id: experiment.id,
          title: experiment.title,
          source: hit?.id ?? experiment.id,
          reason: hit?.reason ?? "",
          via: hit?.via ?? [],
          ...(hit?.poisonScope ? { poisonScope: hit.poisonScope } : {}),
        };
      }),
      dubious: dubious.map((blocker) => ({ id: blocker.id, title: blocker.title, note: graph.blockerState(blocker.id).note })),
      statedReopen: statedReopen.map((experiment) => ({
        id: experiment.id,
        title: experiment.title,
        reopen: experiment.reopen.trim(),
      })),
    });
    return 0;
  }

  ctx.out(`🧭 当前前沿 · ${graph.nodes.size} 节点 · 已判读 ${coverage.percent}%（${coverage.adjudicated}/${coverage.total} 实验）`);
  ctx.out("");

  ctx.out(`🧱 立着的卡点（${openBlockers.length}）`);
  if (conditionFilter.size > 0) {
    ctx.out("   （--conditions：节点记录了该轴且值不一致时排除；未记录该轴的节点不排除）");
  }
  if (openBlockers.length === 0) {
    ctx.out("   （无）");
  } else {
    const blocking = openBlockers.filter((blocker) => graph.blockedCount(blocker.id) > 0);
    const idle = openBlockers.filter((blocker) => graph.blockedCount(blocker.id) === 0);
    blocking.forEach((blocker, index) => {
      const state = graph.blockerState(blocker.id);
      const hits = graph.nodesHittingBlocker(blocker.id);
      ctx.out(
        `  ${index + 1}. ${state.effective === "dubious" ? "⚠" : "🧱"} ${blocker.id}  ${BLOCKER_TYPE_LABEL[blocker.type]} · ${state.effective === "dubious" ? "解药失效" : "未解"} · 挡住 ${graph.blockedCount(blocker.id)} · 创建于 ${blocker.date || "—"} · 最近命中 ${lastHitDate(blocker.id) ?? "—"}`,
      );
      ctx.out(`     ${blocker.title}`);
      if (state.note) ctx.out(`     ⚠ ${state.note}`);
      const blocked: string[] = [];
      for (const experiment of hits.experiments) {
        if (experiment.verdict === "blocked") blocked.push(`${experiment.id}（被卡住）`);
      }
      for (const direction of hits.directions) {
        if (direction.status === "dead") blocked.push(`${direction.id}（已判死）`);
      }
      if (blocked.length > 0) ctx.out(`     挡住: ${blocked.join(" · ")}`);
    });
    if (idle.length > 0) {
      const shownIds = idle.slice(0, 20).map((blocker) => blocker.id).join(", ");
      ctx.out(
        `  另有 ${idle.length} 个未解卡点当前未挡任何实验（挡住 0，折叠；--json 展开全部${idle.length > 20 ? `，此处列前 20 个` : ""}）: ${shownIds}${idle.length > 20 ? " …" : ""}`,
      );
    }
  }

  ctx.out("");
  ctx.out(`▶ 进行中（${inProgress.length}）`);
  if (inProgress.length === 0) ctx.out("   （无）");
  for (const experiment of inProgress) {
    // 只显示实验 frontmatter 的 bead。空串不出现 bd-，也不读 .beads/、不调用 bd。
    const bead = experiment.bead ? `  beads: ${experiment.bead}` : "";
    // 只标非法公历日。空串表示未填，calendarDateError 认为合法，不加。不改节点。
    const badDate = calendarDateError(experiment.date) ? "  日期无效" : "";
    ctx.out(`  ${experiment.verdict === "untriaged" ? "◻" : "▶"} ${experiment.id}${bead}  ${experiment.title}${badDate}`);
    if (experiment.exitCriteria.trim()) ctx.out(`     收尾: ${experiment.exitCriteria.trim()}`);
    if (experiment.scope.trim()) ctx.out(`     范围: ${experiment.scope.trim()}`);
    if (experiment.confidence.trim()) ctx.out(`     置信度: ${experiment.confidence.trim()}`);
  }

  ctx.out("");
  ctx.out(`♻ 可重开（${retryable.length}）`);
  if (retryable.length === 0) ctx.out("   （无）");
  for (const node of retryable) {
    const reasons = reopenReasons(graph, node)
      .map((reason) => reason.replace(/^♻ /, ""))
      .join("；");
    ctx.out(`  ♻ ${node.id}  ${ctx.session.store.label(node.kind)} —— ${reasons}`);
  }

  if (statedReopen.length > 0) {
    ctx.out("");
    ctx.out(`✎ 自述可重开（${statedReopen.length}）`);
    for (const experiment of statedReopen) {
      ctx.out(`  ✎ ${experiment.id}  ${experiment.reopen.trim()}`);
    }
  }

  ctx.out("");
  ctx.out(`⚠ 测量不可信（${poisoned.length}）`);
  if (poisoned.length === 0) ctx.out("   （无）");
  for (const experiment of poisoned) {
    const hit = graph.poisonHit(experiment.id);
    const via = hit && hit.id !== experiment.id ? `  来自 ${hit.id}` : "";
    const scope = hit?.poisonScope ? `  测量范围: ${hit.poisonScope}` : "";
    ctx.out(`  ⚠ ${experiment.id}${via}  ${hit?.reason || experiment.title}${scope}`);
  }

  ctx.out("");
  ctx.out(`⚠ 前提失效（${stale.length}）`);
  if (stale.length === 0) ctx.out("   （无）");
  for (const node of stale) {
    const premises = graph
      .reopenSignals(node)
      .stalePremises.map((premise) => `${premise.id}（被 ${premise.supersededBy.join(", ")} 推翻）`)
      .join("；");
    ctx.out(`  ⚠ ${node.id}  依赖 ${premises}`);
  }

  if (dubious.length > 0) {
    ctx.out("");
    ctx.out(`⚠ 解药失效的卡点（${dubious.length}）`);
    for (const blocker of dubious) {
      ctx.out(`  ⚠ ${blocker.id}  ${blocker.title} —— ${graph.blockerState(blocker.id).note ?? "解药失效"}`);
    }
  }

  return 0;
}

export function cmdPath(ctx: Ctx): number {
  const refText = ctx.args.positionals.join(" ").trim();
  if (!refText) throw new CairnError("usage", `用法: cairn path <节点>`);
  const node = findOne(ctx, refText);
  const graph = ctx.session.graph;
  const chain = graph.pathTo(node.id);

  if (ctx.json) {
    printJson(ctx, {
      ok: true,
      command: "path",
      path: chain.map((item) => ({ id: item.id, kind: item.kind, title: item.title, state: nodeState(graph, item) })),
    });
    return 0;
  }

  ctx.out(`🧭 到 ${node.id} 的路线（${chain.length} 步）`);
  if (chain.length === 1) {
    ctx.out("   没有上游记录，可作为路线起点。");
    return 0;
  }
  chain.forEach((item, index) => {
    const state = nodeState(graph, item);
    const prefix = index === 0 ? "  " : "  → ";
    // 只显示实验 frontmatter 的 bead。空串不出现 bd-，也不读 .beads/、不调用 bd。
    const bead = item.kind === "experiment" && item.bead ? `  beads: ${item.bead}` : "";
    ctx.out(`${prefix}${item.id}${bead}  ${KIND_LABEL[item.kind]} · ${state.label}  ${item.title}`);
  });
  return 0;
}

export function cmdLs(ctx: Ctx): number {
  const graph = ctx.session.graph;
  const kindFilter = getValue(ctx.args, "kind");
  if (kindFilter && !isKindValue(kindFilter)) {
    throw new CairnError("bad-kind", `无效类型: ${kindFilter}（可选: ${Object.keys(KIND_LABEL).join(" / ")}）`);
  }
  const verdictFilter = getValue(ctx.args, "verdict");
  if (verdictFilter && !isVerdictValue(verdictFilter)) {
    throw new CairnError("bad-verdict", `无效判决: ${verdictFilter}（可选: ${VERDICTS.join(" / ")}）`);
  }
  const statusFilter = getValue(ctx.args, "status");
  const directionFilter = hasValue(ctx.args, "direction")
    ? findOne(ctx, getValue(ctx.args, "direction")!, ["direction"]).id
    : null;
  // 只比实验 frontmatter 的 bead 字段，不读 .beads/，也不调用 bd。空值表示没有过滤；没有匹配时列表为空，退出码仍为 0。
  const beadFilter = hasValue(ctx.args, "bead") ? (getValue(ctx.args, "bead") ?? "").trim() : null;
  // 只列 bead 非空、且不是 bd- 加字母数字和点的实验。不改节点，不调用 bd。没有匹配时列表为空，退出码仍为 0。
  const beadBad = hasFlag(ctx.args, "bead-bad");
  // 只列 date 不是合法公历日的节点。空串表示未填，calendarDateError 认为合法，不列。不改节点。没有匹配时列表为空，退出码仍为 0。
  const dateBad = hasFlag(ctx.args, "date-bad");
  // 只列实验中记录值与 config 默认条件任一轴不一致者（与 stats 的 conditionChanged 同口径）。没有匹配时列表为空，退出码仍为 0。
  const conditionChanged = hasFlag(ctx.args, "condition-changed");
  const sort = getValue(ctx.args, "sort") ?? "date";
  if (!["date", "id", "title"].includes(sort)) {
    throw new CairnError("bad-sort", `无效排序: ${sort}（可选: date / id / title）`);
  }
  const limitRaw = getValue(ctx.args, "limit") ?? "50";
  const limit = Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 0) throw new CairnError("bad-limit", `--limit 需要非负整数: ${limitRaw}`);

  let nodes = [...graph.nodes.values()];
  if (kindFilter) nodes = nodes.filter((node) => node.kind === kindFilter);
  if (verdictFilter) {
    nodes = nodes.filter((node) => node.kind === "experiment" && node.verdict === verdictFilter);
  }
  if (statusFilter) {
    nodes = nodes.filter((node) => nodeState(graph, node).detail === statusFilter);
  }
  if (directionFilter) {
    nodes = nodes.filter((node) => {
      if (node.kind === "experiment" || node.kind === "hypothesis") return node.direction.includes(directionFilter);
      return false;
    });
  }
  if (beadFilter !== null) {
    nodes = nodes.filter((node) => node.kind === "experiment" && node.bead === beadFilter);
  }
  if (beadBad) {
    nodes = nodes.filter((node) => node.kind === "experiment" && node.bead !== "" && !BEAD_ID_RE.test(node.bead));
  }
  if (dateBad) {
    nodes = nodes.filter((node) => calendarDateError(node.date) !== null);
  }
  if (conditionChanged) {
    nodes = nodes.filter(
      (node) =>
        node.kind === "experiment" &&
        graph.conditionDiffs(node.conditions).some((diff) => diff.status === "differs"),
    );
  }

  if (sort === "date") {
    nodes.sort((left, right) => (right.date || "").localeCompare(left.date || "") || left.id.localeCompare(right.id));
  } else if (sort === "title") {
    nodes.sort((left, right) => left.title.localeCompare(right.title, "zh") || left.id.localeCompare(right.id));
  } else {
    nodes.sort((left, right) => left.id.localeCompare(right.id));
  }

  const total = nodes.length;
  const shown = limit === 0 ? nodes : nodes.slice(0, limit);

  if (ctx.json) {
    printJson(ctx, {
      ok: true,
      command: "ls",
      total,
      nodes: shown.map((node) => ({ ...nodeView(node, ctx.session.store), state: nodeState(graph, node) })),
    });
    return 0;
  }

  ctx.out(`共 ${total} 个节点${shown.length < total ? `，显示前 ${shown.length} 条（--limit 0 显示全部）` : ""}`);
  if (shown.length === 0) return 0;

  const rows = shown.map((node) => ({
    id: node.id,
    kind: ctx.session.store.label(node.kind),
    state: nodeState(graph, node).label,
    date: node.date || "—",
    title: node.title,
  }));
  const idWidth = Math.min(Math.max(...rows.map((row) => row.id.length)) + 2, 30);
  const kindWidth = Math.max(4, ...rows.map((row) => displayWidth(row.kind))) + 2;
  const stateWidth = Math.max(4, ...rows.map((row) => displayWidth(row.state))) + 2;

  ctx.out(
    `${padEndDisplay("id", idWidth)}${padEndDisplay("类型", kindWidth)}${padEndDisplay("状态", stateWidth)}${padEndDisplay("日期", 12)}标题`,
  );
  for (const row of rows) {
    ctx.out(
      `${padEndDisplay(truncateDisplay(row.id, idWidth - 1), idWidth)}${padEndDisplay(row.kind, kindWidth)}${padEndDisplay(row.state, stateWidth)}${padEndDisplay(row.date, 12)}${row.title}`,
    );
  }
  return 0;
}

export function cmdStats(ctx: Ctx): number {
  const graph = ctx.session.graph;
  const experiments = graph.experiments();
  const coverage = graph.coverage();

  const kindCounts = Object.fromEntries(
    Object.keys(KIND_LABEL).map((kind) => [kind, graph.byKind(kind as Kind).length]),
  ) as Record<Kind, number>;
  const verdictCounts = Object.fromEntries(VERDICTS.map((verdict) => [verdict, 0])) as Record<string, number>;
  for (const experiment of experiments) verdictCounts[experiment.verdict] = (verdictCounts[experiment.verdict] ?? 0) + 1;

  const directionCounts = Object.fromEntries(
    ["active", "paused", "dead", "done"].map((status) => [status, 0]),
  ) as Record<string, number>;
  for (const direction of graph.directions()) directionCounts[direction.status] = (directionCounts[direction.status] ?? 0) + 1;

  const blockerStates = { open: 0, resolved: 0, dubious: 0 };
  for (const blocker of graph.blockers()) {
    const state = graph.blockerState(blocker.id);
    blockerStates[state.effective === "dubious" ? "dubious" : state.effective === "resolved" ? "resolved" : "open"]++;
  }

  const supersededFindings = graph.findings().filter((finding) => graph.isSuperseded(finding.id)).length;
  const retryable = [
    ...experiments.filter((experiment) => experiment.verdict === "blocked" && graph.reopenSignals(experiment).retryable),
    ...graph.directions().filter((direction) => direction.status === "dead" && graph.reopenSignals(direction).retryable),
  ];
  const stale = [...graph.nodes.values()].filter((node) => graph.reopenSignals(node).stalePremises.length > 0);
  const poisonedEvidence = experiments.filter((experiment) => graph.poisonHit(experiment.id)).length;

  const duplicateNew = graph.duplicateNewExperiments();
  const freshExperiments = experiments.filter(
    (experiment) => experiment.verdict === "open" || experiment.verdict === "untriaged",
  ).length;
  const duplicateRate = freshExperiments === 0 ? 0 : Math.round((duplicateNew.length / freshExperiments) * 100);

  const duplicateExperimentPairs = graph.duplicateExperimentPairs();
  const duplicateBlockerPairs = graph.duplicateBlockerPairs();
  // 与「重开」是两个口径：这里数全部实验中记录条件与 config 默认任一轴不同者（历史常态数，非待办）。
  const conditionChangedByAxis: Record<string, number> = {};
  for (const experiment of experiments) {
    for (const diff of graph.conditionDiffs(experiment.conditions)) {
      if (diff.status === "differs") conditionChangedByAxis[diff.axis] = (conditionChangedByAxis[diff.axis] ?? 0) + 1;
    }
  }
  const conditionChanged = experiments.filter(
    (experiment) => graph.conditionDiffs(experiment.conditions).some((diff) => diff.status === "differs"),
  ).length;
  // 只数实验 frontmatter 的 bead 字段非空。不读 .beads/，不调用 bd，也不列出 id。读入时已经 trim。
  const experimentsWithBead = experiments.filter((experiment) => experiment.bead !== "").length;

  const health = collectHealth(graph, {
    projectRoot: ctx.session.store.root,
    config: ctx.session.store.config,
    skipGit: process.env.CAIRN_SKIP_GIT === "1",
  });
  const errors = health.errors.length;
  const warnings = health.warnings.length;
  // 只拆 collectHealth 已经计入警告总数的 bad-date，不再扫一遍节点，也不改节点。
  const badDate = health.warnings.filter((item) => item.code === "bad-date").length;

  if (ctx.json) {
    printJson(ctx, {
      ok: errors === 0,
      command: "stats",
      graph: { nodes: graph.nodes.size, coverage },
      kindCounts,
      verdictCounts,
      directionCounts,
      blockerStates,
      supersededFindings,
      retryable: retryable.map((node) => node.id),
      stale: stale.map((node) => node.id),
      poisonedEvidence,
      duplicateNew,
      duplicateRate,
      duplicateExperimentPairs,
      duplicateBlockerPairs,
      conditionChanged,
      conditionChangedByAxis,
      experimentsWithBead,
      badDate,
      issues: { errors, warnings },
      health: {
        currentBlockingErrors: errors,
        nonBlockingIssues: warnings,
      },
    });
    return errors > 0 ? 1 : 0;
  }

  ctx.out(`📊 stats · ${graph.nodes.size} 节点`);
  ctx.out(
    `  方向 ${kindCounts.direction} · 假设 ${kindCounts.hypothesis} · 实验 ${kindCounts.experiment} · 卡点 ${kindCounts.blocker} · 结论 ${kindCounts.finding}`,
  );
  ctx.out(`  记了 beads id: ${experimentsWithBead}`);
  ctx.out(
    `  实验判决: ${VERDICTS.map((verdict) => `${VERDICT_LABEL[verdict]} ${verdictCounts[verdict]}`).join(" · ")}`,
  );
  ctx.out(`  已判读: ${coverage.adjudicated}/${coverage.total}（${coverage.percent}%）`);
  ctx.out(
    `  方向: 进行中 ${directionCounts.active} · 暂停 ${directionCounts.paused} · 已判死 ${directionCounts.dead} · 完成 ${directionCounts.done}`,
  );
  ctx.out(`  卡点: 未解 ${blockerStates.open} · 已解 ${blockerStates.resolved} · 解药失效 ${blockerStates.dubious}`);
  ctx.out(`  结论: ${supersededFindings} 条已作废`);
  ctx.out(`  重开: ${retryable.length} 可重试 · ${stale.length} 前提失效 · ${poisonedEvidence} 测量不可信`);
  const axisText = Object.entries(conditionChangedByAxis)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([axis, count]) => `${axis} ${count}`)
    .join(" · ");
  ctx.out(`  条件与现默认不一致（不等于可重开）: ${conditionChanged}${axisText ? `（${axisText}）` : ""}`);
  ctx.out(
    `  疑似重复实验: ${duplicateNew.length} 条新实验命中已有死路` +
      (freshExperiments > 0 ? `（新实验命中率 ${duplicateRate}%）` : "") +
      `，全库相似对 ${duplicateExperimentPairs.length}`,
  );
  ctx.out(`  疑似重复卡点: ${duplicateBlockerPairs.length} 对`);
  ctx.out(`  日期不是合法公历日: ${badDate}`);
  ctx.out(`  数据问题: ${errors} error · ${warnings} warning（cairn doctor 查看）`);
  return errors > 0 ? 1 : 0;
}

export function cmdDoctor(ctx: Ctx): number {
  const graph = ctx.session.graph;
  const health = collectHealth(graph, {
    projectRoot: ctx.session.store.root,
    config: ctx.session.store.config,
    skipGit: process.env.CAIRN_SKIP_GIT === "1",
  });
  const { issues, errors, warnings, openNoMethod: missingMethod } = health;
  const exitCode = errors.length > 0 ? 1 : 0;
  const projectRoot = ctx.session.store.root;
  const enriched = issues.map((item) => enrichIssue(item, projectRoot, missingMethod));
  const enrichedErrors = enriched.filter((item) => item.severity === "error");
  const enrichedWarnings = enriched.filter((item) => item.severity === "warning");
  const enrichedEvidence = enriched.filter((item) => item.code.startsWith("evidence-"));

  // evidence-unmapped 按 namespace 聚合：同一句 config set 只给一次，并附现有根命中预检。
  const unmappedByNamespace = new Map<string, DoctorIssue[]>();
  for (const item of enriched) {
    if (item.code !== "evidence-unmapped") continue;
    const namespace = item.details?.namespace ?? "namespace";
    const list = unmappedByNamespace.get(namespace) ?? [];
    list.push(item);
    unmappedByNamespace.set(namespace, list);
  }
  const relativeForPrecheck = (pointer: string, namespace: string): string => {
    const colon = pointer.indexOf(":");
    const rest = colon > 0 ? pointer.slice(colon + 1) : pointer;
    const withoutNs = rest.startsWith(`${namespace}/`) ? rest.slice(namespace.length + 1) : rest;
    const locator = /:\d+(?:-\d+)?$/.test(withoutNs) ? withoutNs.slice(0, withoutNs.lastIndexOf(":")) : withoutNs;
    return locator;
  };
  const fixHintGroups = [...unmappedByNamespace.entries()].map(([namespace, items]) => {
    const relPaths = items.map((item) => relativeForPrecheck(item.evidence, namespace)).filter(Boolean);
    const hits = relPaths.filter((rel) => evidenceCandidateRoots(ctx.session.store.config, rel).length > 0).length;
    return {
      namespace,
      count: items.length,
      suggestedCommand: `cairn config set evidenceRoots.${namespace} <path-to-${namespace}-root>`,
      existingRootHits: hits,
      examples: items.slice(0, 3).map((item) => item.evidence),
    };
  });

  if (ctx.json) {
    printJson(ctx, {
      ok: exitCode === 0,
      command: "doctor",
      nodes: graph.nodes.size,
      errors: enrichedErrors,
      warnings: enrichedWarnings,
      issues: enriched,
      evidenceIssues: enrichedEvidence,
      fixHintGroups,
      openNoMethod: missingMethod,
      health: {
        currentBlockingErrors: errors.length,
        nonBlockingIssues: warnings.length,
      },
    });
    return exitCode;
  }

  ctx.out(`🩺 doctor · ${graph.nodes.size} 节点 · ${errors.length} error · ${warnings.length} warning`);
  if (issues.length === 0) {
    ctx.out("✅ 结构检查通过");
    return exitCode;
  }
  const fixHints = hasFlag(ctx.args, "fix-hints");
  const shownUnmappedNamespaces = new Set<string>();
  const printIssue = (issue: DoctorIssue) => {
    ctx.out(`${issue.severity === "error" ? "❌" : "⚠"} [${issue.code}] ${issue.message}`);
    if (!fixHints) return;
    if (issue.code === "evidence-unmapped") {
      // 聚合在末尾统一给一次，这里逐条重复同一句 config set 只会刷屏。
      shownUnmappedNamespaces.add(issue.details?.namespace ?? "namespace");
      return;
    }
    if (issue.suggestedCommands && issue.suggestedCommands.length > 0) {
      for (const command of issue.suggestedCommands) ctx.out(`    fix: ${command}`);
    } else if (issue.suggestedCommand) {
      ctx.out(`    fix: ${issue.suggestedCommand}`);
    }
  };
  for (const issue of enrichedErrors) printIssue(issue);
  for (const issue of enrichedWarnings) printIssue(issue);
  if (fixHints) {
    for (const group of fixHintGroups) {
      ctx.out(`    fix（已聚合 ${group.count} 条 ${group.namespace} 指针，只需执行一次）: ${group.suggestedCommand}`);
      ctx.out(
        `    预检 ${group.namespace}: 共 ${group.count} 条指针，现有已注册根中同相对路径命中 ${group.existingRootHits} 条（例: ${group.examples.join(", ")}）；拟配根的真实命中率须填入真实路径后复跑 doctor 确认——配根后未命中的指针会由 warning 转为 error，失败文件多已迁出，请先按候选改写。`,
      );
    }
  }
  if (exitCode !== 0) ctx.out("有 error 需要修复；warning 不会阻断。");
  return exitCode;
}
