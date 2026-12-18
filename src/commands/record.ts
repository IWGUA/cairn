/** 记录类命令：init / log / verdict / dir / hyp / blk / fnd / resolve。 */

import { getValue, getValues, hasFlag, hasValue } from "../args.ts";
import { mergeStringList } from "../list-fields.ts";
import { CairnError } from "../errors.ts";
import {
  BLOCKER_STATUSES,
  BLOCKER_TYPES,
  CONFIDENCES,
  blankNode,
  bodyWithHeading,
  calendarDateError,
  DIRECTION_STATUSES,
  evidencePointers,
  HYPOTHESIS_STATUS_LABEL,
  isBlockerStatusValue,
  isBlockerTypeValue,
  isConfidenceValue,
  isDirectionStatusValue,
  isValidId,
  isVerdictValue,
  newExperiment,
  parseArtifactRecord,
  parseRunRecord,
  validateExperiment,
  type ArtifactRecord,
  type RunRecord,
  VERDICT_LABEL,
  VERDICTS,
  type AnyNode,
  type BlockerNode,
  type ExperimentNode,
  type HypothesisNode,
  type Kind,
} from "../model.ts";
import { Store, todayIso } from "../store.ts";
import {
  formatEvidenceWriteWarning,
  guardEvidenceForWrite,
  type EvidenceWriteWarning,
} from "../evidence.ts";
import {
  assertComparisonLink,
  assertContinuationLink,
  assertExplanationLink,
  assertGatherLink,
  assertGeneralizesLink,
  assertNarrowsDistinct,
  assertNarrowsLink,
  assertObjectionLink,
  assertBrokenByLink,
  assertRulesOutLink,
  assertWithstandsDistinct,
  assertWithstandsLink,
  assertInspirationLink,
  assertRelianceLink,
  assertReplicationLink,
  assertUsageLink,
  findOne,
  nodeState,
  nodeView,
  printJson,
  resolveRefs,
  takeBead,
  type Ctx,
} from "./context.ts";

/** 新解释没有自己的方向时，跟实验的方向走；实验也没有，就跟观察走。 */
function explanationDirections(ctx: Ctx, explicit: readonly string[], observationIds: readonly string[]): string[] {
  if (explicit.length > 0) return [...explicit];
  const ids: string[] = [];
  for (const observationId of observationIds) {
    const observation = ctx.session.graph.node(observationId);
    if (!observation) continue;
    if (observation.kind === "direction") ids.push(observation.id);
    if (observation.kind === "experiment") ids.push(...observation.direction);
  }
  return [...new Set(ids)];
}

function titleArg(ctx: Ctx, command: string): string {
  const title = ctx.args.positionals.join(" ").trim();
  if (!title) throw new CairnError("usage", `用法: cairn ${command} "<标题>" [选项]`);
  return title;
}

function readBody(ctx: Ctx): string {
  const flag = getValue(ctx.args, "body");
  if (flag === undefined) return "";
  if (flag === "-") return ctx.stdinText ?? "";
  return flag;
}

/** 未传 --reopen 时返回 undefined；传入则 trim，空串表示没有。 */
function reopenArg(ctx: Ctx): string | undefined {
  if (!hasValue(ctx.args, "reopen")) return undefined;
  return (getValue(ctx.args, "reopen") ?? "").trim();
}

/** 未传 --exit 时返回 undefined；传入则 trim，空串表示没有。 */
export function exitCriteriaArg(ctx: Ctx): string | undefined {
  if (!hasValue(ctx.args, "exit")) return undefined;
  return (getValue(ctx.args, "exit") ?? "").trim();
}

/** 未传 --scope 时返回 undefined；传入则 trim，空串表示没有。 */
export function scopeArg(ctx: Ctx): string | undefined {
  if (!hasValue(ctx.args, "scope")) return undefined;
  return (getValue(ctx.args, "scope") ?? "").trim();
}

/** 未传 --confidence 时返回 undefined；传入则 trim。空串表示没写。不是 low/medium/high 就拒绝。 */
export function confidenceArg(ctx: Ctx): string | undefined {
  if (!hasValue(ctx.args, "confidence")) return undefined;
  const value = (getValue(ctx.args, "confidence") ?? "").trim();
  if (value !== "" && !isConfidenceValue(value)) {
    throw new CairnError(
      "bad-confidence",
      `无效的置信度: ${value}（可选: ${CONFIDENCES.join(" / ")}，或空字符串表示没写）`,
    );
  }
  return value;
}

function assertReopenAllowed(reopen: string | undefined, verdict: string, final: boolean): void {
  if (reopen === undefined) return;
  if (verdict === "refute" && final) return;
  throw new CairnError("usage", "--reopen 只能用于定案否定（--verdict refute --final）");
}

function applyCommon(node: AnyNode, ctx: Ctx): void {
  const id = getValue(ctx.args, "id");
  if (id !== undefined) {
    if (!isValidId(id)) throw new CairnError("bad-id", `id "${id}" 只能包含字母、数字、点、下划线、连字符`);
    if (ctx.session.store.nodes.has(id)) throw new CairnError("id-exists", `id 已存在: ${id}`);
    node.id = id;
  }
  const date = getValue(ctx.args, "date") ?? todayIso();
  const dateError = calendarDateError(date);
  if (dateError) throw new CairnError("bad-date", dateError);
  node.date = date;
  node.aliases = getValues(ctx.args, "alias");
  node.body = readBody(ctx);
}

function emitCreated(ctx: Ctx, node: AnyNode): AnyNode {
  const fresh = ctx.session.graph.node(node.id) ?? node;
  if (ctx.json) return fresh;
  const state = nodeState(ctx.session.graph, fresh);
  ctx.out(`✓ ${fresh.id}  ${ctx.session.store.label(fresh.kind)} · ${state.label}`);
  ctx.out(`   ${fresh.title}`);
  if (fresh.kind === "experiment") {
    const bits: string[] = [];
    if (fresh.conditions.length > 0) bits.push(`条件: ${fresh.conditions.join(" · ")}`);
    bits.push(`证据 ${evidencePointers(fresh).length} 条`);
    if (fresh.hits.length > 0) bits.push(`卡点: ${fresh.hits.join(", ")}`);
    ctx.out(`   ${bits.join("   ")}`);
  }
  for (const warning of warningsForNode(ctx, fresh)) ctx.out(`   ${warning}`);
  return fresh;
}

function warningsForNode(ctx: Ctx, node: AnyNode): string[] {
  const graph = ctx.session.graph;
  const warnings: string[] = [];

  if (node.kind === "experiment") {
    if (node.verdict === "refute" && node.final) {
      warnings.push("定案否定已记录；相同条件下重复尝试会被 check 拦截。");
    }
    for (const hypothesisId of node.hypothesis) {
      const hypothesis = graph.node(hypothesisId);
      if (hypothesis?.kind === "hypothesis") {
        warnings.push(`假设 ${hypothesis.id}: ${HYPOTHESIS_STATUS_LABEL[graph.hypothesisStatus(hypothesis.id)]}`);
      }
    }
    const seen = new Set<string>();
    for (const hypothesisId of node.hypothesis) {
      const hypothesis = graph.node(hypothesisId);
      if (hypothesis?.kind !== "hypothesis") continue;
      for (const observationId of hypothesis.of) {
        if (seen.has(observationId)) continue;
        seen.add(observationId);
        const read = graph.observationRead(observationId);
        if (!read) continue;
        const branches = read.alternatives
          .map((item) => `${item.id} ${HYPOTHESIS_STATUS_LABEL[item.status]}`)
          .join(" · ");
        if (read.winnerId) {
          warnings.push(`观察 ${observationId} 的当前读法: ${read.winnerId}（${branches}）`);
        } else if (read.exhausted) {
          warnings.push(`观察 ${observationId} 的解释都已证伪，观察本身还开着（${branches}）`);
        } else {
          warnings.push(`观察 ${observationId} 还有未收束的解释（${branches}）`);
        }
      }
    }
    for (const blockerId of node.hits) {
      const blocker = graph.node(blockerId);
      if (blocker?.kind !== "blocker") continue;
      const state = graph.blockerState(blockerId);
      if (state.effective === "resolved") {
        warnings.push(
          node.verdict === "blocked"
            ? `♻ 卡点 ${blockerId} 已解，这条实验可以直接重试。`
            : `卡点 ${blockerId} 已解（本实验已定案）。`,
        );
      } else if (state.effective === "dubious") {
        warnings.push(`⚠ 卡点 ${blockerId} 的解药已作废（${state.note ?? "未知"}）。`);
      }
    }
    for (const findingId of node.yields) {
      const finding = graph.node(findingId);
      if (finding?.kind !== "finding") continue;
      for (const targetId of finding.supersedes) {
        const users = graph.usersOfPremise(targetId);
        if (users.length > 0) {
          warnings.push(
            `⚠ 新结论 ${finding.id} 推翻了 ${targetId}；${users.length} 个依赖它的节点可能失效: ${users.map((user) => user.id).join(", ")}`,
          );
        }
      }
    }
    for (const diff of graph.reopenSignals(node).conditionDiffs) {
      if (diff.status === "differs") {
        warnings.push(`⚠ 条件与当前默认不同: ${diff.axis}=${diff.actual}（记录） / ${diff.axis}=${diff.expected}（当前）`);
      }
    }
  } else if (node.kind === "blocker") {
    const state = graph.blockerState(node.id);
    if (node.status === "resolved" && state.effective === "dubious") {
      warnings.push(`⚠ 解药失效: ${state.note ?? "resolvedBy 无效"}`);
    }
    if (node.status === "resolved" && node.resolvedBy.length === 0) {
      warnings.push("⚠ 已标为解掉，但没有记录 resolvedBy。");
    }
  }

  return warnings;
}

/** 命令行上的跑的记录。一行一条，坏格式当场拒绝，不写文件。 */
export function takeRuns(ctx: Ctx): RunRecord[] {
  const records: RunRecord[] = [];
  for (const value of getValues(ctx.args, "ran")) {
    const parsed = parseRunRecord(value);
    if (!parsed.record) throw new CairnError("bad-run", parsed.error ?? "跑的记录不合法");
    records.push(parsed.record);
  }
  return records;
}

/** 命令行上的产物。一行一条，坏格式当场拒绝，不写文件。 */
export function takeArtifacts(ctx: Ctx): ArtifactRecord[] {
  const records: ArtifactRecord[] = [];
  for (const value of getValues(ctx.args, "artifact")) {
    const parsed = parseArtifactRecord(value);
    if (!parsed.record) throw new CairnError("bad-artifact", parsed.error ?? "产物记录不合法");
    records.push(parsed.record);
  }
  return records;
}

export function cmdInit(root: string, ctx: Omit<Ctx, "session">): number {
  const name = getValue(ctx.args, "name");
  const force = hasFlag(ctx.args, "force");
  const store = Store.init(root, { ...(name ? { name } : {}), force });
  const dataDir = store.dataDir;
  if (ctx.json) {
    printJson(ctx, {
      ok: true,
      command: "init",
      root: store.root,
      dataDir,
      nodes: store.nodes.size,
    });
  } else {
    ctx.out(`✓ 已初始化 ${dataDir}`);
    ctx.out(`  节点目录: ${store.primaryNodesDir}`);
    ctx.out(`  已有节点: ${store.nodes.size}`);
  }
  return 0;
}

export function cmdLog(ctx: Ctx): number {
  const title = titleArg(ctx, "log");
  const bead = takeBead(ctx);
  const hypRaw = getValues(ctx.args, "hyp");
  const requireHypothesis = ctx.session.store.config.requireHypothesis === true;
  if (requireHypothesis && !hypRaw.some((value) => value.trim() !== "")) {
    throw new CairnError(
      "hypothesis-required",
      `已开启 requireHypothesis：cairn log 必须挂至少一条假设。先 cairn hyp "<标题>" --dir <方向> 建假设，再 cairn log "<实验>" --hyp <id>；或同一条命令写 --hyp new:<标题>`,
    );
  }
  const hasVerdict = hasValue(ctx.args, "verdict");
  const verdictRaw = getValue(ctx.args, "verdict") ?? "open";
  if (!isVerdictValue(verdictRaw)) {
    throw new CairnError("bad-verdict", `无效判决: ${verdictRaw}（可选: ${VERDICTS.join(" / ")}）`);
  }
  const final = hasFlag(ctx.args, "final");
  if (final && !hasVerdict) throw new CairnError("usage", "--final 需要配合 --verdict");
  const reopen = reopenArg(ctx);
  assertReopenAllowed(reopen, verdictRaw, final);
  const exitCriteria = exitCriteriaArg(ctx);
  const scope = scopeArg(ctx);
  const confidence = confidenceArg(ctx);

  const node = newExperiment("", title);
  node.verdict = verdictRaw;
  node.final = final;
  node.method = getValue(ctx.args, "method") ?? "";
  node.exitCriteria = exitCriteria ?? "";
  node.scope = scope ?? "";
  node.confidence = confidence ?? "";
  node.result = getValue(ctx.args, "result") ?? "";
  node.commit = getValue(ctx.args, "commit") ?? "";
  node.conditions = getValues(ctx.args, "conditions");
  node.evidence = getValues(ctx.args, "evidence");
  node.reopen = reopen ?? "";
  if (bead !== undefined) node.bead = bead;
  node.hits = getValues(ctx.args, "hits");
  node.yields = getValues(ctx.args, "yields");
  node.assumes = getValues(ctx.args, "assumes");

  // 先校验原始输入，避免新建了引用节点后才发现主记录非法。
  const rawErrors = validateExperiment(node);
  if (rawErrors.length > 0) throw new CairnError("validation", rawErrors.join("；"));
  // 证据写入守卫：占位符/裸节点 id 在创建任何引用节点之前硬拒；不存在只警告。
  const evidenceWarnings = guardEvidenceForWrite(
    ctx.session.store.root,
    ctx.session.store.config,
    node.evidence,
    new Set(ctx.session.store.nodes.keys()),
  );
  applyCommon(node, ctx);

  node.direction = resolveRefs(ctx, getValues(ctx.args, "dir"), {
    field: "--dir",
    expect: ["direction"],
  });
  const ofIds = resolveRefs(ctx, getValues(ctx.args, "of"), {
    field: "--of",
    expect: ["experiment", "direction"],
  });
  if (ofIds.length > 0 && hypRaw.every((value) => value.trim() === "")) {
    throw new CairnError("usage", "--of 需要至少一个 --hyp（已有假设，或 new:<解释标题>）");
  }
  for (const raw of hypRaw) {
    const value = raw.trim();
    if (!value || value.startsWith("new:")) continue;
    const hypothesis = findOne(ctx, value, ["hypothesis"]) as HypothesisNode;
    for (const observationId of ofIds) {
      if (!hypothesis.of.includes(observationId)) {
        throw new CairnError(
          "not-alternative",
          `假设 ${hypothesis.id} 没有解释 ${observationId}。` +
            `用 cairn edit ${hypothesis.id} --of ${observationId} 补上，或 --hyp new:<标题> 新建一支`,
        );
      }
      assertExplanationLink(ctx.session.graph, hypothesis.id, [observationId]);
    }
  }
  node.hypothesis = resolveRefs(ctx, hypRaw, {
    field: "--hyp",
    expect: ["hypothesis"],
    ...(requireHypothesis || ofIds.length > 0
      ? {
          create: "hypothesis" as const,
          onCreate(created: AnyNode) {
            if (created.kind !== "hypothesis") return;
            if (ofIds.length > 0) created.of = [...ofIds];
            if (created.direction.length === 0) {
              created.direction = explanationDirections(ctx, node.direction, ofIds);
            }
          },
        }
      : {}),
  });
  node.from = resolveRefs(ctx, getValues(ctx.args, "from"), {
    field: "--from",
    expect: ["experiment"],
  });
  node.against = resolveRefs(ctx, getValues(ctx.args, "against"), {
    field: "--against",
    expect: ["experiment"],
  });
  assertComparisonLink(ctx.session.graph, node.id, node.against);
  node.inspiredBy = resolveRefs(ctx, getValues(ctx.args, "inspired-by"), {
    field: "--inspired-by",
    expect: ["experiment", "finding"],
  });
  assertInspirationLink(ctx.session.graph, node.id, node.inspiredBy);
  node.continues = resolveRefs(ctx, getValues(ctx.args, "continues"), {
    field: "--continues",
    expect: ["experiment", "finding"],
  });
  assertContinuationLink(ctx.session.graph, node.id, node.continues);
  node.replicates = resolveRefs(ctx, getValues(ctx.args, "replicates"), {
    field: "--replicates",
    expect: ["experiment", "finding"],
  });
  assertReplicationLink(ctx.session.graph, node.id, node.replicates);
  node.uses = resolveRefs(ctx, getValues(ctx.args, "uses"), {
    field: "--uses",
    expect: ["experiment", "finding"],
  });
  assertUsageLink(ctx.session.graph, node.id, node.uses);
  node.reliesOn = resolveRefs(ctx, getValues(ctx.args, "relies-on"), {
    field: "--relies-on",
    expect: ["experiment", "finding"],
  });
  assertRelianceLink(ctx.session.graph, node.id, node.reliesOn, node.uses);
  node.runs = takeRuns(ctx);
  node.artifacts = takeArtifacts(ctx);
  node.hits = resolveRefs(ctx, node.hits, {
    field: "--hits",
    expect: ["blocker"],
    create: "blocker",
  });
  node.yields = resolveRefs(ctx, node.yields, {
    field: "--yields",
    expect: ["finding"],
    create: "finding",
  });
  node.assumes = resolveRefs(ctx, node.assumes, {
    field: "--assumes",
    expect: ["finding"],
  });

  ctx.session.store.create(node);
  ctx.session.reload();
  if (!ctx.json) {
    const freshForWarnings = ctx.session.graph.node(node.id) ?? node;
    for (const warning of evidenceWarnings) ctx.out(formatEvidenceWriteWarning(freshForWarnings.id, warning));
  }
  const fresh = emitCreated(ctx, node);

  if (ctx.json) {
    printJson(ctx, {
      ok: true,
      command: "log",
      ...(evidenceWarnings.length > 0 ? { warnings: evidenceWarnings } : {}),
      node: nodeView(fresh, ctx.session.store),
      derived: {
        hypotheses: Object.fromEntries(
          fresh.kind === "experiment"
            ? fresh.hypothesis.map((id) => [id, ctx.session.graph.hypothesisStatus(id)])
            : [],
        ),
        reopen: ctx.session.graph.reopenSignals(fresh),
      },
    });
  }
  return 0;
}

export function cmdVerdict(ctx: Ctx): number {
  const positionals = ctx.args.positionals;
  if (positionals.length < 2) {
    throw new CairnError(
      "usage",
      "用法: cairn verdict <实验> <判决> [--final] [--reopen \"<一句>\"] [--bead bd-…] [--hits …] [--yields …] …",
    );
  }
  const verdictRaw = positionals.at(-1)!;
  const refText = positionals.slice(0, -1).join(" ");
  if (!isVerdictValue(verdictRaw)) {
    throw new CairnError("bad-verdict", `无效判决: ${verdictRaw}（可选: ${VERDICTS.join(" / ")}）`);
  }
  // 非法 id 在解析引用、新建卡点之前拒绝，避免改到实验或留下孤儿节点。
  const bead = takeBead(ctx);

  const experiment = findOne(ctx, refText, ["experiment"]) as ExperimentNode;
  if (experiment.final) {
    throw new CairnError(
      "immutable",
      `${experiment.id} 已定案（${VERDICT_LABEL[experiment.verdict]}），判决不改写。` +
        `要反转请新建实验并用 --from ${experiment.id} 接续，或新建结论用 --supersedes 推翻旧结论。`,
    );
  }
  const draft: ExperimentNode = {
    ...experiment,
    direction: [...experiment.direction],
    hypothesis: [...experiment.hypothesis],
    from: [...experiment.from],
    against: [...experiment.against],
    inspiredBy: [...experiment.inspiredBy],
    continues: [...experiment.continues],
    replicates: [...experiment.replicates],
    uses: [...experiment.uses],
    reliesOn: [...experiment.reliesOn],
    hits: [...experiment.hits],
    yields: [...experiment.yields],
    assumes: [...experiment.assumes],
    conditions: [...experiment.conditions],
    evidence: [...experiment.evidence],
  };
  const force = hasFlag(ctx.args, "force");
  draft.verdict = verdictRaw;
  draft.final = hasFlag(ctx.args, "final");
  const reopen = reopenArg(ctx);
  assertReopenAllowed(reopen, draft.verdict, draft.final);
  if (reopen !== undefined) draft.reopen = reopen;
  if (bead !== undefined) draft.bead = bead;

  // 证据写入守卫：解析 hits/yields 等引用（可能新建卡点/结论）之前先分类本条证据。
  let evidenceWarnings: EvidenceWriteWarning[] = [];
  if (hasValue(ctx.args, "evidence") || hasValue(ctx.args, "evidence-append")) {
    evidenceWarnings = guardEvidenceForWrite(
      ctx.session.store.root,
      ctx.session.store.config,
      [...getValues(ctx.args, "evidence"), ...getValues(ctx.args, "evidence-append")],
      new Set(ctx.session.store.nodes.keys()),
    );
  }

  const mergeField = (current: readonly string[], name: "conditions" | "evidence" | "hits" | "yields" | "assumes") => {
    const merged = mergeStringList(current, {
      ...(getValues(ctx.args, `${name}-append`).length > 0 ? { append: getValues(ctx.args, `${name}-append`) } : {}),
      ...(hasValue(ctx.args, name) ? { replace: getValues(ctx.args, name) } : {}),
      force,
      field: `--${name}`,
    });
    if (merged.warning) ctx.out(merged.warning);
    return merged.next;
  };

  if (hasValue(ctx.args, "hits") || hasValue(ctx.args, "hits-append")) draft.hits = mergeField(draft.hits, "hits");
  if (hasValue(ctx.args, "yields") || hasValue(ctx.args, "yields-append")) draft.yields = mergeField(draft.yields, "yields");
  if (hasValue(ctx.args, "assumes") || hasValue(ctx.args, "assumes-append")) {
    draft.assumes = mergeField(draft.assumes, "assumes");
  }
  if (hasValue(ctx.args, "conditions") || hasValue(ctx.args, "conditions-append")) {
    draft.conditions = mergeField(draft.conditions, "conditions");
  }
  if (hasValue(ctx.args, "evidence") || hasValue(ctx.args, "evidence-append")) {
    draft.evidence = mergeField(draft.evidence, "evidence");
  }
  if (hasValue(ctx.args, "result")) draft.result = getValue(ctx.args, "result") ?? "";
  if (hasValue(ctx.args, "method")) draft.method = getValue(ctx.args, "method") ?? "";
  if (hasValue(ctx.args, "commit")) draft.commit = getValue(ctx.args, "commit") ?? "";
  if (hasValue(ctx.args, "body")) draft.body = bodyWithHeading(experiment.title, readBody(ctx));

  const errors = validateExperiment(draft);
  if (errors.length > 0) throw new CairnError("validation", errors.join("；"));

  experiment.verdict = draft.verdict;
  experiment.final = draft.final;
  experiment.result = draft.result;
  experiment.method = draft.method;
  experiment.commit = draft.commit;
  experiment.reopen = draft.reopen;
  experiment.bead = draft.bead;
  experiment.body = draft.body;
  experiment.conditions = draft.conditions;
  experiment.evidence = draft.evidence;
  experiment.hits = resolveRefs(ctx, draft.hits, {
    field: "--hits",
    expect: ["blocker"],
    create: "blocker",
  });
  experiment.yields = resolveRefs(ctx, draft.yields, {
    field: "--yields",
    expect: ["finding"],
    create: "finding",
  });
  experiment.assumes = resolveRefs(ctx, draft.assumes, {
    field: "--assumes",
    expect: ["finding"],
  });

  ctx.session.store.save(experiment);
  ctx.session.reload();
  if (!ctx.json) {
    for (const warning of evidenceWarnings) ctx.out(formatEvidenceWriteWarning(experiment.id, warning));
  }
  const fresh = emitCreated(ctx, experiment);

  if (ctx.json) {
    printJson(ctx, {
      ok: true,
      command: "verdict",
      ...(evidenceWarnings.length > 0 ? { warnings: evidenceWarnings } : {}),
      node: nodeView(fresh, ctx.session.store),
      derived: {
        hypotheses: Object.fromEntries(
          fresh.kind === "experiment"
            ? fresh.hypothesis.map((id) => [id, ctx.session.graph.hypothesisStatus(id)])
            : [],
        ),
        reopen: ctx.session.graph.reopenSignals(fresh),
      },
    });
  }
  return 0;
}

export function cmdCreate(ctx: Ctx, kind: Kind): number {
  const command = kind === "direction" ? "dir" : kind === "hypothesis" ? "hyp" : kind === "blocker" ? "blk" : "fnd";
  const title = titleArg(ctx, command);
  const node = blankNode(kind, title);
  applyCommon(node, ctx);
  let evidenceWarnings: EvidenceWriteWarning[] = [];

  switch (node.kind) {
    case "direction": {
      node.goal = getValue(ctx.args, "goal") ?? "";
      node.conditions = getValues(ctx.args, "conditions");
      const status = getValue(ctx.args, "status") ?? "active";
      if (!isDirectionStatusValue(status)) {
        throw new CairnError("bad-status", `无效的方向状态: ${status}（可选: ${DIRECTION_STATUSES.join(" / ")}）`);
      }
      node.status = status;
      node.needs = resolveRefs(ctx, getValues(ctx.args, "needs"), {
        field: "--needs",
        expect: ["finding"],
      });
      node.hits = resolveRefs(ctx, getValues(ctx.args, "hits"), {
        field: "--hits",
        expect: ["blocker"],
        create: "blocker",
      });
      node.assumes = resolveRefs(ctx, getValues(ctx.args, "assumes"), {
        field: "--assumes",
        expect: ["finding"],
      });
      break;
    }
    case "hypothesis": {
      node.direction = resolveRefs(ctx, getValues(ctx.args, "dir"), {
        field: "--dir",
        expect: ["direction"],
      });
      node.of = resolveRefs(ctx, getValues(ctx.args, "of"), {
        field: "--of",
        expect: ["experiment", "direction"],
      });
      if (node.direction.length === 0 && node.of.length > 0) {
        node.direction = explanationDirections(ctx, node.direction, node.of);
      }
      assertExplanationLink(ctx.session.graph, node.id, node.of);
      node.conditions = getValues(ctx.args, "conditions");
      break;
    }
    case "blocker": {
      const type = getValue(ctx.args, "type") ?? "unknown";
      if (!isBlockerTypeValue(type)) {
        throw new CairnError("bad-type", `无效的卡点类型: ${type}（可选: ${BLOCKER_TYPES.join(" / ")}）`);
      }
      node.type = type;
      node.conditions = getValues(ctx.args, "conditions");
      const status = getValue(ctx.args, "status") ?? "open";
      if (!isBlockerStatusValue(status)) {
        throw new CairnError("bad-status", `无效的卡点状态: ${status}（可选: ${BLOCKER_STATUSES.join(" / ")}）`);
      }
      node.status = status;
      node.resolvedBy = resolveRefs(ctx, getValues(ctx.args, "by"), {
        field: "--by",
        expect: ["experiment", "finding"],
      });
      break;
    }
    case "finding": {
      node.confidence = getValue(ctx.args, "confidence") ?? "medium";
      node.scope = scopeArg(ctx) ?? "";
      node.conditions = getValues(ctx.args, "conditions");
      node.evidence = getValues(ctx.args, "evidence");
      const commit = getValue(ctx.args, "commit");
      if (commit) node.evidence.push(commit.startsWith("commit:") ? commit : `commit:${commit}`);
      evidenceWarnings = guardEvidenceForWrite(
        ctx.session.store.root,
        ctx.session.store.config,
        node.evidence,
        new Set(ctx.session.store.nodes.keys()),
      );
      node.supersedes = resolveRefs(ctx, getValues(ctx.args, "supersedes"), {
        field: "--supersedes",
        expect: ["finding"],
      });
      node.assumes = resolveRefs(ctx, getValues(ctx.args, "assumes"), {
        field: "--assumes",
        expect: ["finding"],
      });
      node.gathers = resolveRefs(ctx, getValues(ctx.args, "gathers"), {
        field: "--gathers",
        expect: ["experiment"],
      });
      assertGatherLink(ctx.session.graph, node.id, node.gathers);
      node.objects = resolveRefs(ctx, getValues(ctx.args, "objects"), {
        field: "--objects",
        expect: ["experiment"],
      });
      assertObjectionLink(ctx.session.graph, node.id, node.objects);
      node.generalizes = resolveRefs(ctx, getValues(ctx.args, "generalizes"), {
        field: "--generalizes",
        expect: ["experiment", "finding"],
      });
      assertGeneralizesLink(ctx.session.graph, node.id, node.generalizes, node.scope);
      node.narrows = resolveRefs(ctx, getValues(ctx.args, "narrows"), {
        field: "--narrows",
        expect: ["experiment", "finding"],
      });
      assertNarrowsLink(ctx.session.graph, node.id, node.narrows, node.scope);
      assertNarrowsDistinct(node.narrows, node.generalizes, node.supersedes);
      node.withstands = resolveRefs(ctx, getValues(ctx.args, "withstands"), {
        field: "--withstands",
        expect: ["experiment"],
      });
      assertWithstandsLink(ctx.session.graph, node.id, node.withstands);
      assertWithstandsDistinct(node.withstands, node.objects);
      node.rulesOut = resolveRefs(ctx, getValues(ctx.args, "rules-out"), {
        field: "--rules-out",
        expect: ["experiment"],
      });
      assertRulesOutLink(ctx.session.graph, node.id, node.rulesOut, node.objects, node.withstands);
      node.brokenBy = resolveRefs(ctx, getValues(ctx.args, "broken-by"), {
        field: "--broken-by",
        expect: ["experiment"],
      });
      assertBrokenByLink(ctx.session.graph, node.brokenBy, node.supersedes, node.withstands, node.objects);
      break;
    }
  }

  ctx.session.store.create(node);
  ctx.session.reload();
  if (!ctx.json) {
    const freshForWarnings = ctx.session.graph.node(node.id) ?? node;
    for (const warning of evidenceWarnings) ctx.out(formatEvidenceWriteWarning(freshForWarnings.id, warning));
  }
  const fresh = emitCreated(ctx, node);

  if (ctx.json) {
    printJson(ctx, {
      ok: true,
      command: "new",
      kind,
      ...(evidenceWarnings.length > 0 ? { warnings: evidenceWarnings } : {}),
      node: nodeView(fresh, ctx.session.store),
    });
  }
  return 0;
}

export function cmdResolve(ctx: Ctx): number {
  const refText = ctx.args.positionals.join(" ").trim();
  if (!refText) throw new CairnError("usage", "用法: cairn resolve <卡点> --by <节点> [--by …]");
  const blocker = findOne(ctx, refText, ["blocker"]) as BlockerNode;

  const byValues = getValues(ctx.args, "by");
  if (byValues.length === 0) throw new CairnError("usage", "resolve 需要 --by <节点>（实验或结论）");
  const byIds = resolveRefs(ctx, byValues, {
    field: "--by",
    expect: ["experiment", "finding"],
  });

  blocker.status = "resolved";
  blocker.resolvedBy = [...new Set([...blocker.resolvedBy, ...byIds])];
  ctx.session.store.save(blocker);
  ctx.session.reload();

  const graph = ctx.session.graph;
  const fresh = graph.node(blocker.id) as BlockerNode;
  const state = graph.blockerState(blocker.id);
  const affected: AnyNode[] = [];
  for (const experiment of graph.experiments()) {
    if (experiment.verdict === "blocked" && experiment.hits.includes(blocker.id)) affected.push(experiment);
  }
  for (const direction of graph.directions()) {
    if (direction.status === "dead" && direction.hits.includes(blocker.id)) affected.push(direction);
  }

  if (ctx.json) {
    printJson(ctx, {
      ok: true,
      command: "resolve",
      blocker: { ...nodeView(fresh, ctx.session.store), state },
      affected: affected.map((node) => ({ id: node.id, kind: node.kind, title: node.title })),
    });
    return 0;
  }

  ctx.out(`♻ 已解 ${fresh.id}  卡点 · ${state.effective === "resolved" ? "已解" : "解药失效"}`);
  ctx.out(`   ${fresh.title}`);
  ctx.out(`   由: ${fresh.resolvedBy.join(" · ")}`);
  if (state.effective === "dubious") ctx.out(`   ⚠ ${state.note ?? "解药失效"}`);

  if (affected.length === 0) {
    ctx.out("   没有 blocked 实验或 dead 方向撞到它。");
  } else {
    ctx.out(`   可重开（${affected.length}）:`);
    for (const node of affected) {
      ctx.out(`     ♻ ${node.id}  ${ctx.session.store.label(node.kind)}  ${node.title}`);
    }
  }
  return 0;
}
