/** 通用节点编辑（不改 verdict/final）。 */

import { getValue, getValues, hasFlag, hasValue } from "../args.ts";
import { CairnError } from "../errors.ts";
import { mergeStringList } from "../list-fields.ts";
import {
  bodyWithHeading,
  isBlockerStatusValue,
  isBlockerTypeValue,
  isDirectionStatusValue,
  parseArtifactRecord,
  parseRunRecord,
  sameArtifactRecord,
  sameRunRecord,
  validateNode,
  type AnyNode,
  type BlockerNode,
  type ArtifactRecord,
  type RunRecord,
  type DirectionNode,
  type ExperimentNode,
  type FindingNode,
  type HypothesisNode,
} from "../model.ts";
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
  assertScopeRetainedIfWidened,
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
import { confidenceArg, exitCriteriaArg, scopeArg, takeArtifacts, takeRuns } from "./record.ts";
import {
  formatEvidenceWriteWarning,
  guardEvidenceForWrite,
  type EvidenceWriteWarning,
} from "../evidence.ts";

function readBody(ctx: Ctx): string | undefined {
  const flag = getValue(ctx.args, "body");
  if (flag === undefined) return undefined;
  if (flag === "-") return ctx.stdinText ?? "";
  return flag;
}

function parseAliasOps(values: readonly string[]): { add: string[]; remove: string[] } {
  const add: string[] = [];
  const remove: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed.startsWith("+") && trimmed.length > 1) add.push(trimmed.slice(1).trim());
    else if (trimmed.startsWith("-") && trimmed.length > 1) remove.push(trimmed.slice(1).trim());
    else if (trimmed) add.push(trimmed);
  }
  return { add, remove };
}

function takeRemovedRuns(ctx: Ctx): RunRecord[] {
  const records: RunRecord[] = [];
  for (const value of getValues(ctx.args, "ran-remove")) {
    const parsed = parseRunRecord(value);
    if (!parsed.record) throw new CairnError("bad-run", parsed.error ?? "跑的记录不合法");
    records.push(parsed.record);
  }
  return records;
}

/** 先摘除再追加。同一条（状态、在哪、指针都相同）只留一次。 */
function mergeRuns(current: readonly RunRecord[], add: readonly RunRecord[], remove: readonly RunRecord[]): RunRecord[] {
  const kept = current.filter((run) => !remove.some((gone) => sameRunRecord(run, gone)));
  const next = [...kept];
  for (const run of add) {
    if (!next.some((have) => sameRunRecord(have, run))) next.push(run);
  }
  return next;
}

function takeRemovedArtifacts(ctx: Ctx): ArtifactRecord[] {
  const records: ArtifactRecord[] = [];
  for (const value of getValues(ctx.args, "artifact-remove")) {
    const parsed = parseArtifactRecord(value);
    if (!parsed.record) throw new CairnError("bad-artifact", parsed.error ?? "产物记录不合法");
    records.push(parsed.record);
  }
  return records;
}

/** 先摘除再追加。同一行（产物名和指针都相同）只留一次。 */
function mergeArtifacts(
  current: readonly ArtifactRecord[],
  add: readonly ArtifactRecord[],
  remove: readonly ArtifactRecord[],
): ArtifactRecord[] {
  const kept = current.filter((artifact) => !remove.some((gone) => sameArtifactRecord(artifact, gone)));
  const next = [...kept];
  for (const artifact of add) {
    if (!next.some((have) => sameArtifactRecord(have, artifact))) next.push(artifact);
  }
  return next;
}

function applyListField(
  current: readonly string[],
  ctx: Ctx,
  baseName: "conditions" | "evidence",
  force: boolean,
): string[] {
  const append = getValues(ctx.args, `${baseName}-append`);
  const replace = hasValue(ctx.args, baseName) ? getValues(ctx.args, baseName) : undefined;
  const merged = mergeStringList(current, {
    ...(append.length > 0 ? { append } : {}),
    ...(replace !== undefined ? { replace } : {}),
    force,
    field: `--${baseName}`,
  });
  if (merged.warning) ctx.out(merged.warning);
  return merged.next;
}

export function cmdEdit(ctx: Ctx): number {
  const refText = ctx.args.positionals.join(" ").trim();
  if (!refText) throw new CairnError("usage", '用法: cairn edit <id> [--title …] [--bead …] [--hyp …] [--dir …] [--alias +a/−a …] [--body …] …');

  const node = findOne(ctx, refText);
  const bead = takeBead(ctx);
  if (bead !== undefined && node.kind !== "experiment") {
    throw new CairnError("bad-bead", "--bead 只用于实验节点");
  }
  // 事后补挂：--hyp/--dir 追加（并集），--hyp-remove/--dir-remove 摘除；不支持 new:，不改变 verdict/final。
  const hypAdd = getValues(ctx.args, "hyp");
  const hypRemove = getValues(ctx.args, "hyp-remove");
  const dirAdd = getValues(ctx.args, "dir");
  const dirRemove = getValues(ctx.args, "dir-remove");
  const ofAdd = getValues(ctx.args, "of");
  const ofRemove = getValues(ctx.args, "of-remove");
  const againstAdd = getValues(ctx.args, "against");
  const againstRemove = getValues(ctx.args, "against-remove");
  const inspiredAdd = getValues(ctx.args, "inspired-by");
  const inspiredRemove = getValues(ctx.args, "inspired-by-remove");
  const continuesAdd = getValues(ctx.args, "continues");
  const continuesRemove = getValues(ctx.args, "continues-remove");
  const replicatesAdd = getValues(ctx.args, "replicates");
  const replicatesRemove = getValues(ctx.args, "replicates-remove");
  const usesAdd = getValues(ctx.args, "uses");
  const usesRemove = getValues(ctx.args, "uses-remove");
  const reliesAdd = getValues(ctx.args, "relies-on");
  const reliesRemove = getValues(ctx.args, "relies-on-remove");
  const gathersAdd = getValues(ctx.args, "gathers");
  const gathersRemove = getValues(ctx.args, "gathers-remove");
  const objectsAdd = getValues(ctx.args, "objects");
  const objectsRemove = getValues(ctx.args, "objects-remove");
  const generalizesAdd = getValues(ctx.args, "generalizes");
  const generalizesRemove = getValues(ctx.args, "generalizes-remove");
  const narrowsAdd = getValues(ctx.args, "narrows");
  const narrowsRemove = getValues(ctx.args, "narrows-remove");
  const withstandsAdd = getValues(ctx.args, "withstands");
  const withstandsRemove = getValues(ctx.args, "withstands-remove");
  const brokenByAdd = getValues(ctx.args, "broken-by");
  const brokenByRemove = getValues(ctx.args, "broken-by-remove");
  const rulesOutAdd = getValues(ctx.args, "rules-out");
  const rulesOutRemove = getValues(ctx.args, "rules-out-remove");
  const ranAdd = getValues(ctx.args, "ran");
  const ranRemove = getValues(ctx.args, "ran-remove");
  const artifactAdd = getValues(ctx.args, "artifact");
  const artifactRemove = getValues(ctx.args, "artifact-remove");
  const poisonBy = getValues(ctx.args, "poison-by");
  const poisonReason = hasValue(ctx.args, "poison-reason") ? (getValue(ctx.args, "poison-reason") ?? "").trim() : undefined;
  const poisonScope = hasValue(ctx.args, "poison-scope") ? (getValue(ctx.args, "poison-scope") ?? "").trim() : undefined;
  const poisonClear = hasFlag(ctx.args, "poison-clear");
  if ((poisonBy.length > 0 || poisonReason !== undefined || poisonScope !== undefined || poisonClear) && node.kind !== "experiment") {
    throw new CairnError("wrong-kind", `--poison-by / --poison-scope 只用于实验节点（${node.id} 是${node.kind}）`);
  }
  if (poisonClear && (poisonBy.length > 0 || poisonReason !== undefined || poisonScope !== undefined)) {
    throw new CairnError("usage", "--poison-clear 不能和 --poison-by / --poison-reason / --poison-scope 一起用");
  }
  const poisonByIds =
    poisonBy.length > 0 ? resolveRefs(ctx, poisonBy, { field: "--poison-by", expect: ["finding"] }) : [];
  if ((hypAdd.length > 0 || hypRemove.length > 0) && node.kind !== "experiment") {
    throw new CairnError("wrong-kind", `--hyp 只用于实验节点（${node.id} 是${node.kind}）`);
  }
  if ((dirAdd.length > 0 || dirRemove.length > 0) && node.kind !== "experiment" && node.kind !== "hypothesis") {
    throw new CairnError("wrong-kind", `--dir 只用于实验/假设节点（${node.id} 是${node.kind}）`);
  }
  if ((ofAdd.length > 0 || ofRemove.length > 0) && node.kind !== "hypothesis") {
    throw new CairnError("wrong-kind", `--of 只用于假设节点（${node.id} 是${node.kind}）`);
  }
  if ((againstAdd.length > 0 || againstRemove.length > 0) && node.kind !== "experiment") {
    throw new CairnError("wrong-kind", `--against 只用于实验节点（${node.id} 是${node.kind}）`);
  }
  if ((inspiredAdd.length > 0 || inspiredRemove.length > 0) && node.kind !== "experiment") {
    throw new CairnError("wrong-kind", `--inspired-by 只用于实验节点（${node.id} 是${node.kind}）`);
  }
  if ((continuesAdd.length > 0 || continuesRemove.length > 0) && node.kind !== "experiment") {
    throw new CairnError("wrong-kind", `--continues 只用于实验节点（${node.id} 是${node.kind}）`);
  }
  if ((replicatesAdd.length > 0 || replicatesRemove.length > 0) && node.kind !== "experiment") {
    throw new CairnError("wrong-kind", `--replicates 只用于实验节点（${node.id} 是${node.kind}）`);
  }
  if ((usesAdd.length > 0 || usesRemove.length > 0) && node.kind !== "experiment") {
    throw new CairnError("wrong-kind", `--uses 只用于实验节点（${node.id} 是${node.kind}）`);
  }
  if ((reliesAdd.length > 0 || reliesRemove.length > 0) && node.kind !== "experiment") {
    throw new CairnError("wrong-kind", `--relies-on 只用于实验节点（${node.id} 是${node.kind}）`);
  }
  if ((gathersAdd.length > 0 || gathersRemove.length > 0) && node.kind !== "finding") {
    throw new CairnError("wrong-kind", `--gathers 只用于结论节点（${node.id} 是${node.kind}）`);
  }
  if ((objectsAdd.length > 0 || objectsRemove.length > 0) && node.kind !== "finding") {
    throw new CairnError("wrong-kind", `--objects 只用于结论节点（${node.id} 是${node.kind}）`);
  }
  if ((generalizesAdd.length > 0 || generalizesRemove.length > 0) && node.kind !== "finding") {
    throw new CairnError("wrong-kind", `--generalizes 只用于结论节点（${node.id} 是${node.kind}）`);
  }
  if ((narrowsAdd.length > 0 || narrowsRemove.length > 0) && node.kind !== "finding") {
    throw new CairnError("wrong-kind", `--narrows 只用于结论节点（${node.id} 是${node.kind}）`);
  }
  if ((withstandsAdd.length > 0 || withstandsRemove.length > 0) && node.kind !== "finding") {
    throw new CairnError("wrong-kind", `--withstands 只用于结论节点（${node.id} 是${node.kind}）`);
  }
  if ((brokenByAdd.length > 0 || brokenByRemove.length > 0) && node.kind !== "finding") {
    throw new CairnError("wrong-kind", `--broken-by 只用于结论节点（${node.id} 是${node.kind}）`);
  }
  if ((rulesOutAdd.length > 0 || rulesOutRemove.length > 0) && node.kind !== "finding") {
    throw new CairnError("wrong-kind", `--rules-out 只用于结论节点（${node.id} 是${node.kind}）`);
  }
  if ((ranAdd.length > 0 || ranRemove.length > 0) && node.kind !== "experiment") {
    throw new CairnError("wrong-kind", `--ran 只用于实验节点（${node.id} 是${node.kind}）`);
  }
  if ((artifactAdd.length > 0 || artifactRemove.length > 0) && node.kind !== "experiment") {
    throw new CairnError("wrong-kind", `--artifact 只用于实验节点（${node.id} 是${node.kind}）`);
  }
  const exitCriteria = exitCriteriaArg(ctx);
  if (exitCriteria !== undefined && node.kind !== "experiment") {
    throw new CairnError("wrong-kind", `--exit 只用于实验节点（${node.id} 是${node.kind}）`);
  }
  const scope = scopeArg(ctx);
  if (scope !== undefined && node.kind !== "experiment" && node.kind !== "finding") {
    throw new CairnError("wrong-kind", `--scope 只用于实验或结论（${node.id} 是${node.kind}）`);
  }
  if (node.kind === "experiment" || node.kind === "finding") {
    assertScopeRetainedIfWidened(ctx.session.graph, node.id, scope);
  }
  const confidence = confidenceArg(ctx);
  if (confidence !== undefined && node.kind !== "experiment") {
    throw new CairnError(
      "wrong-kind",
      `--confidence 在 edit 里只用于实验（${node.id} 是${node.kind}）。结论的置信度在 fnd 时写，缺省 medium`,
    );
  }
  const ranAdded = ranAdd.length > 0 || ranRemove.length > 0 ? takeRuns(ctx) : [];
  const ranRemoved = takeRemovedRuns(ctx);
  const artifactsAdded = artifactAdd.length > 0 || artifactRemove.length > 0 ? takeArtifacts(ctx) : [];
  const artifactsRemoved = takeRemovedArtifacts(ctx);
  const hypAddIds = hypAdd.length > 0 ? resolveRefs(ctx, hypAdd, { field: "--hyp", expect: ["hypothesis"] }) : [];
  const hypRemoveIds = hypRemove.length > 0 ? resolveRefs(ctx, hypRemove, { field: "--hyp-remove", expect: ["hypothesis"] }) : [];
  const dirAddIds = dirAdd.length > 0 ? resolveRefs(ctx, dirAdd, { field: "--dir", expect: ["direction"] }) : [];
  const dirRemoveIds = dirRemove.length > 0 ? resolveRefs(ctx, dirRemove, { field: "--dir-remove", expect: ["direction"] }) : [];
  const ofAddIds = ofAdd.length > 0 ? resolveRefs(ctx, ofAdd, { field: "--of", expect: ["experiment", "direction"] }) : [];
  const ofRemoveIds =
    ofRemove.length > 0 ? resolveRefs(ctx, ofRemove, { field: "--of-remove", expect: ["experiment", "direction"] }) : [];
  const againstAddIds =
    againstAdd.length > 0 ? resolveRefs(ctx, againstAdd, { field: "--against", expect: ["experiment"] }) : [];
  const againstRemoveIds =
    againstRemove.length > 0
      ? resolveRefs(ctx, againstRemove, { field: "--against-remove", expect: ["experiment"] })
      : [];
  const inspiredAddIds =
    inspiredAdd.length > 0
      ? resolveRefs(ctx, inspiredAdd, { field: "--inspired-by", expect: ["experiment", "finding"] })
      : [];
  const inspiredRemoveIds =
    inspiredRemove.length > 0
      ? resolveRefs(ctx, inspiredRemove, { field: "--inspired-by-remove", expect: ["experiment", "finding"] })
      : [];
  const continuesAddIds =
    continuesAdd.length > 0
      ? resolveRefs(ctx, continuesAdd, { field: "--continues", expect: ["experiment", "finding"] })
      : [];
  const continuesRemoveIds =
    continuesRemove.length > 0
      ? resolveRefs(ctx, continuesRemove, { field: "--continues-remove", expect: ["experiment", "finding"] })
      : [];
  const replicatesAddIds =
    replicatesAdd.length > 0
      ? resolveRefs(ctx, replicatesAdd, { field: "--replicates", expect: ["experiment", "finding"] })
      : [];
  const replicatesRemoveIds =
    replicatesRemove.length > 0
      ? resolveRefs(ctx, replicatesRemove, { field: "--replicates-remove", expect: ["experiment", "finding"] })
      : [];
  const usesAddIds =
    usesAdd.length > 0 ? resolveRefs(ctx, usesAdd, { field: "--uses", expect: ["experiment", "finding"] }) : [];
  const usesRemoveIds =
    usesRemove.length > 0
      ? resolveRefs(ctx, usesRemove, { field: "--uses-remove", expect: ["experiment", "finding"] })
      : [];
  const reliesAddIds =
    reliesAdd.length > 0
      ? resolveRefs(ctx, reliesAdd, { field: "--relies-on", expect: ["experiment", "finding"] })
      : [];
  const reliesRemoveIds =
    reliesRemove.length > 0
      ? resolveRefs(ctx, reliesRemove, { field: "--relies-on-remove", expect: ["experiment", "finding"] })
      : [];
  const gathersAddIds =
    gathersAdd.length > 0 ? resolveRefs(ctx, gathersAdd, { field: "--gathers", expect: ["experiment"] }) : [];
  const gathersRemoveIds =
    gathersRemove.length > 0
      ? resolveRefs(ctx, gathersRemove, { field: "--gathers-remove", expect: ["experiment"] })
      : [];
  const objectsAddIds =
    objectsAdd.length > 0 ? resolveRefs(ctx, objectsAdd, { field: "--objects", expect: ["experiment"] }) : [];
  const objectsRemoveIds =
    objectsRemove.length > 0
      ? resolveRefs(ctx, objectsRemove, { field: "--objects-remove", expect: ["experiment"] })
      : [];
  const generalizesAddIds =
    generalizesAdd.length > 0
      ? resolveRefs(ctx, generalizesAdd, { field: "--generalizes", expect: ["experiment", "finding"] })
      : [];
  const generalizesRemoveIds =
    generalizesRemove.length > 0
      ? resolveRefs(ctx, generalizesRemove, { field: "--generalizes-remove", expect: ["experiment", "finding"] })
      : [];
  const narrowsAddIds =
    narrowsAdd.length > 0
      ? resolveRefs(ctx, narrowsAdd, { field: "--narrows", expect: ["experiment", "finding"] })
      : [];
  const narrowsRemoveIds =
    narrowsRemove.length > 0
      ? resolveRefs(ctx, narrowsRemove, { field: "--narrows-remove", expect: ["experiment", "finding"] })
      : [];
  const withstandsAddIds =
    withstandsAdd.length > 0 ? resolveRefs(ctx, withstandsAdd, { field: "--withstands", expect: ["experiment"] }) : [];
  const withstandsRemoveIds =
    withstandsRemove.length > 0
      ? resolveRefs(ctx, withstandsRemove, { field: "--withstands-remove", expect: ["experiment"] })
      : [];
  const brokenByAddIds =
    brokenByAdd.length > 0 ? resolveRefs(ctx, brokenByAdd, { field: "--broken-by", expect: ["experiment"] }) : [];
  const brokenByRemoveIds =
    brokenByRemove.length > 0
      ? resolveRefs(ctx, brokenByRemove, { field: "--broken-by-remove", expect: ["experiment"] })
      : [];
  const rulesOutAddIds =
    rulesOutAdd.length > 0 ? resolveRefs(ctx, rulesOutAdd, { field: "--rules-out", expect: ["experiment"] }) : [];
  const rulesOutRemoveIds =
    rulesOutRemove.length > 0
      ? resolveRefs(ctx, rulesOutRemove, { field: "--rules-out-remove", expect: ["experiment"] })
      : [];
  if (node.kind === "experiment" && node.final && (hasValue(ctx.args, "verdict") || hasFlag(ctx.args, "final"))) {
    throw new CairnError(
      "immutable",
      `${node.id} 已定案，verdict/final 不可改写；可追加 evidence（--evidence-append）或 --commit`,
    );
  }

  const force = hasFlag(ctx.args, "force");

  // 证据写入守卫（定案守卫已在上面通过；本条只管这一次新写的 evidence 指针）。
  let evidenceWarnings: EvidenceWriteWarning[] = [];
  if (
    (node.kind === "experiment" || node.kind === "finding") &&
    (hasValue(ctx.args, "evidence") || hasValue(ctx.args, "evidence-append"))
  ) {
    evidenceWarnings = guardEvidenceForWrite(
      ctx.session.store.root,
      ctx.session.store.config,
      [...getValues(ctx.args, "evidence"), ...getValues(ctx.args, "evidence-append")],
      new Set(ctx.session.store.nodes.keys()),
    );
  }

  const title = getValue(ctx.args, "title");
  if (title !== undefined) node.title = title.trim();

  const aliasOps = parseAliasOps(getValues(ctx.args, "alias"));
  if (aliasOps.add.length > 0 || aliasOps.remove.length > 0) {
    const set = new Set(node.aliases);
    for (const item of aliasOps.remove) set.delete(item);
    for (const item of aliasOps.add) set.add(item);
    node.aliases = [...set];
  }

  const body = readBody(ctx);
  if (body !== undefined) node.body = bodyWithHeading(node.title, body);

  switch (node.kind) {
    case "direction": {
      const direction = node as DirectionNode;
      const goal = getValue(ctx.args, "goal");
      if (goal !== undefined) direction.goal = goal;
      const status = getValue(ctx.args, "status");
      if (status !== undefined) {
        if (!isDirectionStatusValue(status)) {
          throw new CairnError("bad-status", `无效方向状态: ${status}`);
        }
        direction.status = status;
      }
      if (hasValue(ctx.args, "conditions") || hasValue(ctx.args, "conditions-append")) {
        direction.conditions = applyListField(direction.conditions, ctx, "conditions", force);
      }
      break;
    }
    case "hypothesis": {
      const hypothesis = node as HypothesisNode;
      if (dirAddIds.length > 0 || dirRemoveIds.length > 0) {
        hypothesis.direction = [...new Set([
          ...hypothesis.direction.filter((id) => !dirRemoveIds.includes(id)),
          ...dirAddIds.filter((id) => !dirRemoveIds.includes(id)),
        ])];
      }
      if (ofAddIds.length > 0 || ofRemoveIds.length > 0) {
        hypothesis.of = [
          ...new Set([
            ...hypothesis.of.filter((id) => !ofRemoveIds.includes(id)),
            ...ofAddIds.filter((id) => !ofRemoveIds.includes(id)),
          ]),
        ];
        assertExplanationLink(ctx.session.graph, hypothesis.id, hypothesis.of);
      }
      if (hasValue(ctx.args, "conditions") || hasValue(ctx.args, "conditions-append")) {
        hypothesis.conditions = applyListField(hypothesis.conditions, ctx, "conditions", force);
      }
      break;
    }
    case "experiment": {
      const experiment = node as ExperimentNode;
      if (hypAddIds.length > 0 || hypRemoveIds.length > 0) {
        const nextHypothesis = [...new Set([
          ...experiment.hypothesis.filter((id) => !hypRemoveIds.includes(id)),
          ...hypAddIds.filter((id) => !hypRemoveIds.includes(id)),
        ])];
        if (
          ctx.session.store.config.requireHypothesis === true &&
          experiment.hypothesis.length > 0 &&
          nextHypothesis.length === 0
        ) {
          throw new CairnError(
            "hypothesis-required",
            `已开启 requireHypothesis：实验 ${experiment.id} 至少要保留一条假设，不能把最后一个假设摘掉。先 cairn edit ${experiment.id} --hyp <新假设> 挂上别的，再摘这一条`,
          );
        }
        experiment.hypothesis = nextHypothesis;
      }
      if (dirAddIds.length > 0 || dirRemoveIds.length > 0) {
        experiment.direction = [...new Set([
          ...experiment.direction.filter((id) => !dirRemoveIds.includes(id)),
          ...dirAddIds.filter((id) => !dirRemoveIds.includes(id)),
        ])];
      }
      if (againstAddIds.length > 0 || againstRemoveIds.length > 0) {
        experiment.against = [
          ...new Set([
            ...experiment.against.filter((id) => !againstRemoveIds.includes(id)),
            ...againstAddIds.filter((id) => !againstRemoveIds.includes(id)),
          ]),
        ];
        assertComparisonLink(ctx.session.graph, experiment.id, experiment.against);
      }
      if (inspiredAddIds.length > 0 || inspiredRemoveIds.length > 0) {
        experiment.inspiredBy = [
          ...new Set([
            ...experiment.inspiredBy.filter((id) => !inspiredRemoveIds.includes(id)),
            ...inspiredAddIds.filter((id) => !inspiredRemoveIds.includes(id)),
          ]),
        ];
        assertInspirationLink(ctx.session.graph, experiment.id, experiment.inspiredBy);
      }
      if (continuesAddIds.length > 0 || continuesRemoveIds.length > 0) {
        experiment.continues = [
          ...new Set([
            ...experiment.continues.filter((id) => !continuesRemoveIds.includes(id)),
            ...continuesAddIds.filter((id) => !continuesRemoveIds.includes(id)),
          ]),
        ];
        assertContinuationLink(ctx.session.graph, experiment.id, experiment.continues);
      }
      if (replicatesAddIds.length > 0 || replicatesRemoveIds.length > 0) {
        experiment.replicates = [
          ...new Set([
            ...experiment.replicates.filter((id) => !replicatesRemoveIds.includes(id)),
            ...replicatesAddIds.filter((id) => !replicatesRemoveIds.includes(id)),
          ]),
        ];
        assertReplicationLink(ctx.session.graph, experiment.id, experiment.replicates);
      }
      if (usesAddIds.length > 0 || usesRemoveIds.length > 0) {
        experiment.uses = [
          ...new Set([
            ...experiment.uses.filter((id) => !usesRemoveIds.includes(id)),
            ...usesAddIds.filter((id) => !usesRemoveIds.includes(id)),
          ]),
        ];
        assertUsageLink(ctx.session.graph, experiment.id, experiment.uses);
      }
      if (reliesAddIds.length > 0 || reliesRemoveIds.length > 0) {
        experiment.reliesOn = [
          ...new Set([
            ...experiment.reliesOn.filter((id) => !reliesRemoveIds.includes(id)),
            ...reliesAddIds.filter((id) => !reliesRemoveIds.includes(id)),
          ]),
        ];
      }
      if (
        usesAddIds.length > 0 ||
        usesRemoveIds.length > 0 ||
        reliesAddIds.length > 0 ||
        reliesRemoveIds.length > 0
      ) {
        assertRelianceLink(ctx.session.graph, experiment.id, experiment.reliesOn, experiment.uses);
      }
      if (ranAdded.length > 0 || ranRemoved.length > 0) {
        experiment.runs = mergeRuns(experiment.runs, ranAdded, ranRemoved);
      }
      if (artifactsAdded.length > 0 || artifactsRemoved.length > 0) {
        experiment.artifacts = mergeArtifacts(experiment.artifacts, artifactsAdded, artifactsRemoved);
      }
      if (hasValue(ctx.args, "result")) experiment.result = getValue(ctx.args, "result") ?? "";
      if (hasValue(ctx.args, "method")) experiment.method = getValue(ctx.args, "method") ?? "";
      if (exitCriteria !== undefined) experiment.exitCriteria = exitCriteria;
      if (scope !== undefined) experiment.scope = scope;
      if (confidence !== undefined) experiment.confidence = confidence;
      if (hasValue(ctx.args, "commit")) experiment.commit = getValue(ctx.args, "commit") ?? "";
      if (bead !== undefined) experiment.bead = bead;
      if (hasValue(ctx.args, "conditions") || hasValue(ctx.args, "conditions-append")) {
        experiment.conditions = applyListField(experiment.conditions, ctx, "conditions", force);
      }
      if (hasValue(ctx.args, "evidence") || hasValue(ctx.args, "evidence-append")) {
        experiment.evidence = applyListField(experiment.evidence, ctx, "evidence", force);
      }
      if (poisonClear) {
        experiment.evidenceStatus = "clean";
        experiment.poisonedBy = [];
        experiment.poisonReason = "";
        experiment.poisonScope = "";
      } else if (poisonByIds.length > 0 || poisonReason !== undefined || poisonScope !== undefined) {
        if (poisonByIds.length > 0 || poisonReason !== undefined) {
          experiment.evidenceStatus = "poisoned";
          if (poisonByIds.length > 0) experiment.poisonedBy = poisonByIds;
          if (poisonReason !== undefined) experiment.poisonReason = poisonReason;
        }
        if (poisonScope !== undefined) {
          if (experiment.evidenceStatus !== "poisoned") {
            throw new CairnError("usage", "--poison-scope 只记在测量不可信的实验上");
          }
          experiment.poisonScope = poisonScope;
        }
      }
      break;
    }
    case "blocker": {
      const blocker = node as BlockerNode;
      const type = getValue(ctx.args, "type");
      if (type !== undefined) {
        if (!isBlockerTypeValue(type)) throw new CairnError("bad-type", `无效卡点类型: ${type}`);
        blocker.type = type;
      }
      const status = getValue(ctx.args, "status");
      if (status !== undefined) {
        if (!isBlockerStatusValue(status)) throw new CairnError("bad-status", `无效卡点状态: ${status}`);
        blocker.status = status;
      }
      if (hasValue(ctx.args, "conditions") || hasValue(ctx.args, "conditions-append")) {
        blocker.conditions = applyListField(blocker.conditions, ctx, "conditions", force);
      }
      break;
    }
    case "finding": {
      const finding = node as FindingNode;
      if (scope !== undefined) finding.scope = scope;
      if (gathersAddIds.length > 0 || gathersRemoveIds.length > 0) {
        finding.gathers = [
          ...new Set([
            ...finding.gathers.filter((id) => !gathersRemoveIds.includes(id)),
            ...gathersAddIds.filter((id) => !gathersRemoveIds.includes(id)),
          ]),
        ];
        assertGatherLink(ctx.session.graph, finding.id, finding.gathers);
      }
      if (objectsAddIds.length > 0 || objectsRemoveIds.length > 0) {
        finding.objects = [
          ...new Set([
            ...finding.objects.filter((id) => !objectsRemoveIds.includes(id)),
            ...objectsAddIds.filter((id) => !objectsRemoveIds.includes(id)),
          ]),
        ];
        assertObjectionLink(ctx.session.graph, finding.id, finding.objects);
      }
      if (generalizesAddIds.length > 0 || generalizesRemoveIds.length > 0) {
        finding.generalizes = [
          ...new Set([
            ...finding.generalizes.filter((id) => !generalizesRemoveIds.includes(id)),
            ...generalizesAddIds.filter((id) => !generalizesRemoveIds.includes(id)),
          ]),
        ];
      }
      if (finding.generalizes.length > 0) {
        assertGeneralizesLink(ctx.session.graph, finding.id, finding.generalizes, finding.scope);
      }
      if (narrowsAddIds.length > 0 || narrowsRemoveIds.length > 0) {
        finding.narrows = [
          ...new Set([
            ...finding.narrows.filter((id) => !narrowsRemoveIds.includes(id)),
            ...narrowsAddIds.filter((id) => !narrowsRemoveIds.includes(id)),
          ]),
        ];
      }
      if (finding.narrows.length > 0) {
        assertNarrowsLink(ctx.session.graph, finding.id, finding.narrows, finding.scope);
      }
      assertNarrowsDistinct(finding.narrows, finding.generalizes, finding.supersedes);
      if (withstandsAddIds.length > 0 || withstandsRemoveIds.length > 0) {
        finding.withstands = [
          ...new Set([
            ...finding.withstands.filter((id) => !withstandsRemoveIds.includes(id)),
            ...withstandsAddIds.filter((id) => !withstandsRemoveIds.includes(id)),
          ]),
        ];
      }
      if (finding.withstands.length > 0) {
        assertWithstandsLink(ctx.session.graph, finding.id, finding.withstands);
      }
      assertWithstandsDistinct(finding.withstands, finding.objects);
      if (brokenByAddIds.length > 0 || brokenByRemoveIds.length > 0) {
        finding.brokenBy = [
          ...new Set([
            ...finding.brokenBy.filter((id) => !brokenByRemoveIds.includes(id)),
            ...brokenByAddIds.filter((id) => !brokenByRemoveIds.includes(id)),
          ]),
        ];
      }
      assertBrokenByLink(
        ctx.session.graph,
        finding.brokenBy,
        finding.supersedes,
        finding.withstands,
        finding.objects,
      );
      if (rulesOutAddIds.length > 0 || rulesOutRemoveIds.length > 0) {
        finding.rulesOut = [
          ...new Set([
            ...finding.rulesOut.filter((id) => !rulesOutRemoveIds.includes(id)),
            ...rulesOutAddIds.filter((id) => !rulesOutRemoveIds.includes(id)),
          ]),
        ];
      }
      assertRulesOutLink(
        ctx.session.graph,
        finding.id,
        finding.rulesOut,
        finding.objects,
        finding.withstands,
      );
      if (hasValue(ctx.args, "conditions") || hasValue(ctx.args, "conditions-append")) {
        finding.conditions = applyListField(finding.conditions, ctx, "conditions", force);
      }
      if (hasValue(ctx.args, "evidence") || hasValue(ctx.args, "evidence-append")) {
        finding.evidence = applyListField(finding.evidence, ctx, "evidence", force);
      }
      const commit = getValue(ctx.args, "commit");
      if (commit) {
        const ref = commit.startsWith("commit:") ? commit : `commit:${commit}`;
        finding.evidence = [...new Set([...finding.evidence, ref])];
      }
      break;
    }
  }

  const errors = validateNode(node);
  if (errors.length > 0) throw new CairnError("validation", errors.join("；"));

  ctx.session.store.save(node);
  ctx.session.reload();
  const fresh = ctx.session.graph.node(node.id)!;
  const state = nodeState(ctx.session.graph, fresh);
  if (!ctx.json) {
    for (const warning of evidenceWarnings) ctx.out(formatEvidenceWriteWarning(fresh.id, warning));
    ctx.out(`✓ 已更新 ${fresh.id}  ${ctx.session.store.label(fresh.kind)} · ${state.label}`);
    ctx.out(`   ${fresh.title}`);
  }

  if (ctx.json) {
    printJson(ctx, {
      ok: true,
      command: "edit",
      ...(evidenceWarnings.length > 0 ? { warnings: evidenceWarnings } : {}),
      node: nodeView(fresh, ctx.session.store),
    });
  }
  return 0;
}

