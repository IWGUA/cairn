/** evidence 指针解析与可达性检查。 */

import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { CairnError } from "./errors.ts";
import type { AnyNode } from "./model.ts";
import { evidencePointers } from "./model.ts";
import type { LoadIssue, TrailConfig } from "./store.ts";

export interface EvidenceCheckOptions {
  projectRoot: string;
  config: TrailConfig;
  /** 跳过 git 检查（测试用） */
  skipGit?: boolean;
}

export interface EvidenceResolution {
  kind: "uri" | "commit" | "namespace" | "path";
  pointer: string;
  namespace?: string;
  path?: string;
  relativePath?: string;
  locator?: string;
  mappedRoot?: string;
  scope: "project" | "configured-external" | "unmapped" | "absolute-external" | "none";
}

const URI_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;
const NAMESPACE_PATTERN = /^[A-Za-z][A-Za-z0-9+._-]*$/;
const LOCATOR_PATTERN = /:(\d+(?:-\d+)?)$/;
const PROJECT_DIR_HINTS = new Set([
  "src",
  "lib",
  "app",
  "test",
  "tests",
  "doc",
  "docs",
  "test_records",
  "scripts",
  "config",
  "data",
  "assets",
  "public",
  "build",
  "dist",
  "node_modules",
  ".git",
  ".cairn",
]);

function collectPointers(node: AnyNode): string[] {
  if (node.kind === "experiment" || node.kind === "finding") return evidencePointers(node);
  return [];
}

function stripLocator(value: string): { path: string; locator?: string } {
  const match = LOCATOR_PATTERN.exec(value);
  if (!match) return { path: value };
  const start = Number(match[1].split("-", 1)[0]);
  const endText = match[1].includes("-") ? match[1].slice(match[1].indexOf("-") + 1) : undefined;
  const end = endText === undefined ? start : Number(endText);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) return { path: value };
  return { path: value.slice(0, match.index), locator: match[1] };
}

function insideRoot(root: string, candidate: string): boolean {
  const rootReal = realpathSync(root);
  const candidateReal = realpathSync(candidate);
  const rel = relative(rootReal, candidateReal);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function firstSegment(path: string): string | null {
  const first = path.split(/[\\/]/, 1)[0];
  if (!first || first === "." || first === ".." || !NAMESPACE_PATTERN.test(first)) return null;
  return first;
}

/**
 * 未映射 namespace 的保守诊断：首段像 namespace、项目根下没有同名路径，
 * 或同名目录里引用的文件全部缺失且数量足够多时，提示配置 evidenceRoots。
 * 这里只给建议，不把 `memory/...` 隐式改写成 `memory:...`。
 */
function unmappedNamespace(
  projectRoot: string,
  relativePath: string | undefined,
  stats: Map<string, { missing: number; existing: number }>,
): string | null {
  if (!relativePath) return null;
  if (!/[\\/]/.test(relativePath)) return null;
  const first = firstSegment(relativePath);
  if (!first || PROJECT_DIR_HINTS.has(first)) return null;
  if (!existsSync(resolve(projectRoot, first))) return first;
  const counts = stats.get(first);
  if (counts && counts.missing >= 5 && counts.existing === 0) return first;
  return null;
}

/** 解析一条 evidence。显式 namespace 或已配置的首段前缀才走 evidenceRoots。 */
export function resolveEvidencePointer(projectRoot: string, config: TrailConfig, pointer: string): EvidenceResolution {
  const raw = pointer.trim();
  if (URI_PATTERN.test(raw)) return { kind: "uri", pointer: raw, scope: "none" };
  if (raw.startsWith("commit:")) return { kind: "commit", pointer: raw, path: raw.slice("commit:".length).trim(), scope: "project" };

  const colon = raw.indexOf(":");
  const suffix = colon > 0 ? raw.slice(colon + 1) : "";
  const suffixIsPath = /[\\/]/.test(suffix);
  const bareLocator = colon > 0 && LOCATOR_PATTERN.test(`:${suffix}`) && !suffixIsPath;
  if (colon > 0 && !bareLocator) {
    const namespace = raw.slice(0, colon);
    const rest = raw.slice(colon + 1);
    if (NAMESPACE_PATTERN.test(namespace) && rest && !isAbsolute(rest)) {
      const { path, locator } = stripLocator(rest);
      const mapped = config.evidenceRoots?.[namespace];
      if (!mapped) {
        return {
          kind: "namespace",
          pointer: raw,
          namespace,
          path,
          relativePath: path,
          ...(locator ? { locator } : {}),
          scope: "unmapped",
        };
      }
      const mappedRoot = resolve(mapped);
      return {
        kind: "namespace",
        pointer: raw,
        namespace,
        path: resolve(mappedRoot, path),
        relativePath: path,
        ...(locator ? { locator } : {}),
        mappedRoot,
        scope: "configured-external",
      };
    }
  }

  const { path, locator } = stripLocator(raw);
  const absolute = isAbsolute(path);
  if (!absolute) {
    const first = firstSegment(path);
    const mapped = first ? config.evidenceRoots?.[first] : undefined;
    if (first && mapped && path !== first) {
      const mappedRoot = resolve(mapped);
      return {
        kind: "path",
        pointer: raw,
        namespace: first,
        path: resolve(mappedRoot, path.slice(first.length + 1)),
        relativePath: path,
        ...(locator ? { locator } : {}),
        mappedRoot,
        scope: "configured-external",
      };
    }
  }

  const resolved = absolute ? resolve(path) : resolve(projectRoot, path);
  let scope: EvidenceResolution["scope"] = "project";
  if (absolute) {
    try {
      scope = insideRoot(projectRoot, resolved) ? "project" : "absolute-external";
    } catch {
      scope = "absolute-external";
    }
  }
  return {
    kind: "path",
    pointer: raw,
    path: resolved,
    ...(absolute ? {} : { relativePath: path }),
    ...(locator ? { locator } : {}),
    scope,
  };
}

function gitOutput(args: string[]): { ok: boolean; text: string } | null {
  try {
    const proc = Bun.spawnSync(["git", ...args], { stdout: "pipe", stderr: "ignore" });
    if (proc.exitCode !== 0) return { ok: false, text: "" };
    return { ok: true, text: proc.stdout.toString().trim() };
  } catch {
    return null;
  }
}

const topLevelCache = new Map<string, string | null>();

function gitCommitsExist(root: string, shas: string[]): Map<string, boolean | null> {
  const result = new Map<string, boolean | null>();
  const valid = [...new Set(shas.filter((sha) => /^[0-9a-f]{7,64}$/i.test(sha)))];
  const validSet = new Set(valid);
  for (const sha of shas) if (!validSet.has(sha)) result.set(sha, false);
  if (valid.length === 0) return result;
  try {
    const proc = Bun.spawnSync({
      cmd: ["git", "-C", root, "cat-file", "--batch-check=%(objectname) %(objecttype)"],
      stdin: new TextEncoder().encode(`${valid.join("\n")}\n`),
      stdout: "pipe",
      stderr: "ignore",
    });
    if (proc.exitCode !== 0) {
      for (const sha of valid) result.set(sha, null);
      return result;
    }
    const lines = proc.stdout.toString().trimEnd().split("\n");
    valid.forEach((sha, index) => {
      const line = lines[index] ?? "";
      result.set(sha, line.endsWith(" commit"));
    });
  } catch {
    for (const sha of valid) result.set(sha, null);
  }
  return result;
}

function gitTopLevel(path: string): string | null {
  let current = path;
  try {
    if (!statSync(current).isDirectory()) current = dirname(current);
  } catch {
    current = dirname(current);
  }
  const visited: string[] = [];
  for (;;) {
    if (topLevelCache.has(current)) {
      const cached = topLevelCache.get(current) ?? null;
      for (const item of visited) topLevelCache.set(item, cached);
      return cached;
    }
    visited.push(current);
    const top = gitOutput(["-C", current, "rev-parse", "--show-toplevel"]);
    if (top?.ok) {
      for (const item of visited) topLevelCache.set(item, top.text);
      return top.text;
    }
    const parent = dirname(current);
    if (parent === current) {
      for (const item of visited) topLevelCache.set(item, null);
      return null;
    }
    current = parent;
  }
}

function gitTrackedMany(paths: string[]): Map<string, boolean | null> {
  const result = new Map<string, boolean | null>();
  const groups = new Map<string, Array<{ path: string; relativePath: string }>>();
  for (const path of [...new Set(paths)]) {
    const top = gitTopLevel(path);
    if (!top) {
      result.set(path, null);
      continue;
    }
    const relativePath = relative(top, path);
    const group = groups.get(top) ?? [];
    group.push({ path, relativePath });
    groups.set(top, group);
  }

  for (const [top, group] of groups) {
    const proc = Bun.spawnSync({
      cmd: ["git", "-C", top, "ls-files", "-z", "--", ...group.map((item) => item.relativePath)],
      stdout: "pipe",
      stderr: "ignore",
    });
    if (proc.exitCode !== 0) {
      for (const item of group) result.set(item.path, null);
      continue;
    }
    const tracked = new Set(proc.stdout.toString().split("\0").filter(Boolean));
    for (const item of group) result.set(item.path, tracked.has(item.relativePath));
  }
  return result;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

const MISSING_EVIDENCE_PLACEHOLDER = "<核对后的路径>";

/**
 * 把 stored evidence 里的一条坏指针换成 replacement，生成整体替换命令。
 * 其余条目原样保留，所以替换只动这一条；命令里的每个值都显式列出，不会静默丢证据。
 * 不用 evidencePointers：它会把 experiment.commit 派生成 commit:sha，照抄会把 commit 重复写进 evidence。
 */
function replacedEvidenceCommand(node: AnyNode, pointer: string, replacement: string): string {
  const stored = node.kind === "experiment" || node.kind === "finding" ? node.evidence : [];
  let replaced = false;
  const next = stored.map((item) => {
    if (item !== pointer) return item;
    replaced = true;
    return replacement;
  });
  if (!replaced) next.push(replacement);
  const flags = next.map((item) => `--evidence ${shellQuote(item)}`).join(" ");
  return `cairn edit ${shellQuote(node.id)} ${flags}`;
}

/** 找不到候选时只建议追加正确路径（不删既有清单）；删坏指针须显式 --force 整体替换。 */
function appendEvidenceCommand(node: AnyNode): string {
  return `cairn edit ${shellQuote(node.id)} --evidence-append ${shellQuote(MISSING_EVIDENCE_PLACEHOLDER)}`;
}

export interface EvidenceCandidate {
  namespace: string;
  root: string;
  path: string;
}

/** 在已注册 evidenceRoots 里找同相对路径存在的根（按 namespace 排序，确定性）。 */
export function evidenceCandidateRoots(config: TrailConfig, relativePath: string): EvidenceCandidate[] {
  const roots = config.evidenceRoots ?? {};
  const out: EvidenceCandidate[] = [];
  for (const namespace of Object.keys(roots).sort()) {
    const root = resolve(roots[namespace]!);
    const candidate = resolve(root, relativePath);
    if (existsSync(candidate)) out.push({ namespace, root, path: candidate });
  }
  return out;
}

const BASENAME_SEARCH_SKIP_DIRS = new Set([
  "node_modules", ".git", ".cairn", "cairn-tree", "dist", "build", ".playwright-mcp",
]);

/** 绝对路径指针找不到时，在已注册根下按文件名有界搜索（深度 ≤4、跳过构建/隐藏目录）。 */
export function evidenceBasenameCandidates(config: TrailConfig, absolutePath: string): EvidenceCandidate[] {
  const target = basename(absolutePath);
  if (!target) return [];
  const roots = config.evidenceRoots ?? {};
  const out: EvidenceCandidate[] = [];
  for (const namespace of Object.keys(roots).sort()) {
    const root = resolve(roots[namespace]!);
    let visited = 0;
    const walk = (dir: string, depth: number): void => {
      if (out.some((item) => item.namespace === namespace) || visited > 20000) return;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        visited++;
        if (visited > 20000) return;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (depth < 4 && !BASENAME_SEARCH_SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")) walk(full, depth + 1);
        } else if (entry.name === target && existsSync(full)) {
          out.push({ namespace, root, path: full });
          return;
        }
      }
    };
    walk(root, 0);
  }
  return out;
}

/**
 * 裸相对路径证据在项目根下不存在、但在某个已注册根下存在时的改写提示（log/import 时用）。
 * 只在有确切候选时返回，找不到候选不吭声，避免对正常项目路径噪音。
 */
export function bareEvidenceCrossRootHints(
  projectRoot: string,
  config: TrailConfig,
  pointers: readonly string[],
): string[] {
  const hints: string[] = [];
  for (const pointer of pointers) {
    const resolved = resolveEvidencePointer(projectRoot, config, pointer);
    if (resolved.scope !== "project" || !resolved.relativePath) continue;
    if (resolved.path && existsSync(resolved.path)) continue;
    const candidates = evidenceCandidateRoots(config, resolved.relativePath);
    if (candidates.length === 0) continue;
    const locator = resolved.locator ? `:${resolved.locator}` : "";
    const suggestions = candidates.map((candidate) => `${candidate.namespace}:${resolved.relativePath}${locator}`).join(" / ");
    hints.push(
      candidates.length === 1
        ? `evidence "${pointer}" 在项目根下不存在，但在已注册根 ${candidates[0]!.namespace} 下存在，建议改写为 ${suggestions}`
        : `evidence "${pointer}" 在项目根下不存在，在多个已注册根下同名存在（${candidates.map((c) => c.namespace).join(", ")}），请确认后改写为其一: ${suggestions}`,
    );
  }
  return hints;
}

function repoForPath(path: string, fallbackRoot: string): string {
  return gitTopLevel(path) ?? gitTopLevel(fallbackRoot) ?? fallbackRoot;
}

// ---------------------------------------------------------------------------
// 写入时证据分类：log/edit/verdict/fnd 共用，doctor 审计仍以 resolveEvidencePointer 为准。
// 硬拒只收「模板占位」与「裸节点 id」两类零误伤形态；目标不存在只警告、命令照常成功。
// ---------------------------------------------------------------------------

export type EvidenceWriteStatus = "ok" | "warn" | "reject";

export interface EvidenceWriteCheck {
  pointer: string;
  status: EvidenceWriteStatus;
  reason?: string;
}

export interface EvidenceWriteWarning {
  code: "evidence-write-warn";
  evidence: string;
  reason: string;
}

const PLACEHOLDER_SEGMENT = /<[^<>]+>/;
const TMPDIR_HINT = "该路径位于临时目录，重启可能丢失，建议归档到项目内或 ~/logs";

function hasPlaceholderSegment(pointer: string): boolean {
  return pointer.split(/[\\/]/).some((segment) => PLACEHOLDER_SEGMENT.test(segment));
}

function isUnderTmpdir(absolutePath: string): boolean {
  let tmp: string;
  try {
    tmp = realpathSync(tmpdir());
  } catch {
    tmp = resolve(tmpdir());
  }
  let target: string;
  try {
    target = realpathSync(absolutePath);
  } catch {
    target = resolve(absolutePath);
  }
  const rel = relative(tmp, target);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

/** 分类一条准备写入的 evidence 指针。knownNodeIds 给出时，整串等于已存在节点 id 的按误填硬拒。 */
export function classifyEvidenceForWrite(
  projectRoot: string,
  config: TrailConfig,
  pointer: string,
  knownNodeIds?: ReadonlySet<string>,
): EvidenceWriteCheck {
  const raw = pointer.trim();
  if (!raw) return { pointer, status: "ok" };

  if (hasPlaceholderSegment(raw)) {
    return {
      pointer,
      status: "reject",
      reason: `证据 "${raw}" 疑似模板占位未替换（路径段含 <...>），请填入真实落盘文件路径`,
    };
  }
  if (knownNodeIds?.has(raw)) {
    return {
      pointer,
      status: "reject",
      reason:
        `证据 "${raw}" 是已存在的节点 id，不是文件证据；节点间关系请用关系字段` +
        `（实验: --replicates/--continues/--against/--inspired-by；结论: --gathers/--objects/--generalizes/--narrows/--withstands/--rules-out）` +
        `或正文链接表达，不要填进 evidence`,
    };
  }

  const resolved = resolveEvidencePointer(projectRoot, config, raw);
  // commit: 与 scheme URI 不在写入时判断存在性（commit 仍由 doctor 做 warning 级审计）。
  if (resolved.kind === "uri" || resolved.kind === "commit") return { pointer, status: "ok" };

  if (resolved.kind === "namespace") {
    if (resolved.scope === "unmapped") {
      const namespace = resolved.namespace ?? "namespace";
      return {
        pointer,
        status: "warn",
        reason: `namespace ${namespace} 未配置 evidenceRoots，本条指针无法解析（doctor 将报 evidence-unmapped）；先配 ${namespace} 根，或改用项目内相对路径: ${raw}`,
      };
    }
    const hit =
      (resolved.path !== undefined && existsSync(resolved.path)) ||
      (resolved.relativePath !== undefined && evidenceCandidateRoots(config, resolved.relativePath).length > 0);
    if (hit) return { pointer, status: "ok" };
    return {
      pointer,
      status: "warn",
      reason: `证据目标不存在（已查项目根与 evidenceRoots 配置根）: ${raw}；建议先落盘该文件，或改用 artifacts 栏的真实路径`,
    };
  }

  // 本地相对/绝对路径：项目根、已注册根命中即放行。
  const hitAtResolved = resolved.path !== undefined && existsSync(resolved.path);
  let hitInRoots = false;
  if (!hitAtResolved && resolved.relativePath) {
    hitInRoots = evidenceCandidateRoots(config, resolved.relativePath).length > 0;
    if (!hitInRoots) {
      const first = firstSegment(resolved.relativePath);
      const rest =
        first && resolved.relativePath.length > first.length + 1
          ? resolved.relativePath.slice(first.length + 1)
          : null;
      if (rest) hitInRoots = evidenceCandidateRoots(config, rest).length > 0;
    }
  }
  // tmpdir 提示只对绝对路径指针生效（相对路径解析后落在临时目录不算，项目本身可能就在临时区）。
  const underTmp =
    resolved.relativePath === undefined &&
    resolved.path !== undefined &&
    isUnderTmpdir(resolved.path);
  if (hitAtResolved || hitInRoots) {
    return underTmp
      ? { pointer, status: "warn", reason: TMPDIR_HINT }
      : { pointer, status: "ok" };
  }
  return {
    pointer,
    status: "warn",
    reason:
      `证据目标不存在（已查项目根与 evidenceRoots 配置根）: ${raw}；建议核对落盘文件名后重填，或先落盘该文件` +
      (underTmp ? `；${TMPDIR_HINT}` : ""),
  };
}

/**
 * 写入前守卫：任一指针命中硬拒形态就抛 validation（调用方须在创建任何引用节点之前调用），
 * 其余警告原样返回，由调用方在成功行之前打印。
 */
export function guardEvidenceForWrite(
  projectRoot: string,
  config: TrailConfig,
  pointers: readonly string[],
  knownNodeIds?: ReadonlySet<string>,
): EvidenceWriteWarning[] {
  const checks = pointers.map((pointer) => classifyEvidenceForWrite(projectRoot, config, pointer, knownNodeIds));
  const rejections = checks.filter((item) => item.status === "reject");
  if (rejections.length > 0) {
    throw new CairnError("validation", rejections.map((item) => item.reason ?? item.pointer).join("；"));
  }
  return checks
    .filter((item) => item.status === "warn")
    .map((item) => ({ code: "evidence-write-warn" as const, evidence: item.pointer, reason: item.reason ?? "" }));
}

export function formatEvidenceWriteWarning(nodeId: string, warning: EvidenceWriteWarning): string {
  return `⚠ [evidence-write-warn] ${nodeId}: ${warning.evidence} — ${warning.reason}`;
}

// ---------------------------------------------------------------------------
// doctor 近邻提示：本地相对路径缺失时在同目录找形近实文件（通用算法，无专有词匹配）。
// ---------------------------------------------------------------------------

function commonPrefixLength(left: readonly string[], right: readonly string[]): number {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left[index] === right[index]) index++;
  return index;
}

function editDistance(left: readonly string[], right: readonly string[]): number {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    const current = [i];
    for (let j = 1; j <= right.length; j++) {
      current.push(
        Math.min(
          previous[j]! + 1,
          current[j - 1]! + 1,
          previous[j - 1]! + (left[i - 1] === right[j - 1] ? 0 : 1),
        ),
      );
    }
    previous = current;
  }
  return previous[right.length]!;
}

/** 最长公共子序列长度（文件名都很短，直接 DP）。 */
function commonSubsequenceLength(left: readonly string[], right: readonly string[]): number {
  let previous = new Array<number>(right.length + 1).fill(0);
  for (let i = 1; i <= left.length; i++) {
    const current = new Array<number>(right.length + 1).fill(0);
    for (let j = 1; j <= right.length; j++) {
      current[j] =
        left[i - 1] === right[j - 1]
          ? previous[j - 1]! + 1
          : Math.max(previous[j]!, current[j - 1]!);
    }
    previous = current;
  }
  return previous[right.length]!;
}

function stripExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

const NEAR_THRESHOLD = 0.6;

/**
 * 在目标父目录内找与缺失 basename 形近的实文件，返回相对项目根的路径（最多 3 个）。
 * 打分 = max(编辑相似度, 最长公共前缀占比, 最长公共子序列 Dice, 一方包含另一方时的包含分)；
 * 低于 0.6 或目录不可读时返回空。
 */
export function evidenceNearCandidates(projectRoot: string, relativePath: string, limit = 3): string[] {
  const dirRelative = dirname(relativePath);
  const absoluteDir = resolve(projectRoot, dirRelative);
  let entries;
  try {
    entries = readdirSync(absoluteDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const targetName = basename(relativePath);
  const targetChars = [...targetName];
  const targetStem = stripExtension(targetName);
  const scored: Array<{ name: string; score: number }> = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const name = entry.name;
    const nameChars = [...name];
    const maxLength = Math.max(targetChars.length, nameChars.length) || 1;
    const minLength = Math.min(targetChars.length, nameChars.length) || 1;
    const editSimilarity = 1 - editDistance(targetChars, nameChars) / maxLength;
    const prefixRatio = commonPrefixLength(targetChars, nameChars) / minLength;
    const dice =
      (2 * commonSubsequenceLength(targetChars, nameChars)) / (targetChars.length + nameChars.length || 1);
    const stem = stripExtension(name);
    const contains =
      targetStem !== "" &&
      stem !== "" &&
      (stem.includes(targetStem) || targetStem.includes(stem))
        ? 0.75 + 0.2 * (Math.min(targetStem.length, stem.length) / Math.max(targetStem.length, stem.length))
        : 0;
    const score = Math.max(editSimilarity, prefixRatio, dice, contains);
    if (score >= NEAR_THRESHOLD) scored.push({ name, score });
  }
  scored.sort((left, right) => right.score - left.score || left.name.localeCompare(right.name));
  return scored
    .slice(0, limit)
    .map((item) => (dirRelative === "." ? item.name : `${dirRelative.split(sep).join("/")}/${item.name}`));
}

function issue(
  node: AnyNode,
  severity: LoadIssue["severity"],
  code: string,
  pointer: string,
  reason: string,
  message: string,
  details: Omit<NonNullable<LoadIssue["details"]>, "id" | "evidence" | "reason"> = {},
): LoadIssue {
  return {
    severity,
    code,
    message: `${node.id}: evidence ${pointer} ${message}`,
    ...(node.file ? { file: node.file } : {}),
    details: { id: node.id, evidence: pointer, reason, field: "evidence", ...details },
  };
}

export function evidenceIssues(nodes: Iterable<AnyNode>, options: EvidenceCheckOptions): LoadIssue[] {
  const issues: LoadIssue[] = [];
  const { projectRoot, config, skipGit } = options;
  const entries: Array<{ node: AnyNode; pointer: string; resolved: EvidenceResolution }> = [];

  for (const node of nodes) {
    for (const pointer of collectPointers(node)) {
      entries.push({ node, pointer, resolved: resolveEvidencePointer(projectRoot, config, pointer) });
    }
  }

  const prefixStats = new Map<string, { missing: number; existing: number }>();
  for (const { resolved } of entries) {
    if (resolved.scope !== "project" || !resolved.relativePath) continue;
    const first = firstSegment(resolved.relativePath);
    if (!first) continue;
    const counts = prefixStats.get(first) ?? { missing: 0, existing: 0 };
    if (resolved.path && existsSync(resolved.path)) counts.existing++;
    else counts.missing++;
    prefixStats.set(first, counts);
  }

  const commitShas = entries
    .filter((entry) => entry.resolved.kind === "commit")
    .map((entry) => entry.resolved.path ?? "");
  const commitExists = skipGit ? new Map<string, boolean | null>() : gitCommitsExist(projectRoot, commitShas);
  const testRecordPaths = entries
    .filter(
      (entry) =>
        entry.resolved.path &&
        entry.resolved.path.includes(`${sep}test_records${sep}`) &&
        existsSync(entry.resolved.path),
    )
    .map((entry) => entry.resolved.path!);
  const trackedFiles = skipGit ? new Map<string, boolean | null>() : gitTrackedMany(testRecordPaths);

  for (const { node, pointer, resolved } of entries) {
    if (resolved.kind === "uri") continue;

    if (resolved.kind === "commit") {
      if (skipGit) continue;
      const sha = resolved.path ?? "";
      const exists = commitExists.get(sha) ?? null;
      if (exists === false) {
        const repo = repoForPath(projectRoot, projectRoot);
        // 只建议查看，不 fetch、不改节点。非 hex 的指针给 git log 没有诊断价值。
        const suggestedCommand = /^[0-9a-f]{7,64}$/i.test(sha)
          ? `git -C ${shellQuote(repo)} log -1 ${shellQuote(sha)}`
          : undefined;
        issues.push(
          issue(
            node,
            "warning",
            "evidence-commit-missing",
            pointer,
            "commit-not-in-repo",
            "提交不在仓库。指针名不改，只核对目标。",
            {
            repo,
            ...(suggestedCommand ? { suggestedCommand } : {}),
          }),
        );
      }
      continue;
    }

    if (resolved.scope === "unmapped") {
      const namespace = resolved.namespace ?? "namespace";
      issues.push(
        issue(node, "warning", "evidence-unmapped", pointer, "unmapped-namespace", `namespace ${namespace} 未配置 evidenceRoots`, {
          namespace,
          repo: repoForPath(projectRoot, projectRoot),
          suggestedCommand: `cairn config set evidenceRoots.${namespace} <path-to-${namespace}-root>`,
        }),
      );
      continue;
    }

    if (!resolved.path || !existsSync(resolved.path)) {
      // 跨根定位：指针在声明根下未命中时，在已注册 evidenceRoots 里找同相对路径。
      // 唯一候选 → relocated(warning) 并给可直接执行的改写命令；多候选 → ambiguous(error)，
      // 不静默任选一根（跨分支同名文件内容可能已分叉，取错根等于引错证据）。
      const slashNamespace =
        resolved.kind === "path" && resolved.namespace && resolved.relativePath &&
        !resolved.pointer.includes(":") && /[\\/]/.test(resolved.pointer)
          ? resolved.namespace
          : null;
      const searchRelative = slashNamespace && resolved.relativePath
        ? resolved.relativePath.slice(slashNamespace.length + 1)
        : resolved.relativePath;
      const isAbsolutePointer = resolved.path !== undefined && isAbsolute(resolved.path) && !resolved.relativePath;
      const candidates = isAbsolutePointer && resolved.path
        ? evidenceBasenameCandidates(config, resolved.path)
        : searchRelative
          ? evidenceCandidateRoots(config, searchRelative)
          : [];
      // 斜杠形态（<根名>/…）且在声明根同相对路径本就不存在时，候选要包含「按裸相对路径在各根找」：
      // 声明根解析已失败，改在全部根下找去掉前缀后的相对路径。
      const slashHint = slashNamespace
        ? `指针写成 ${slashNamespace}/… 斜杠形态，可能想写 ${slashNamespace}:…`
        : null;
      if (candidates.length === 1) {
        const candidate = candidates[0]!;
        const relForSuggestion = isAbsolutePointer ? relative(candidate.root, candidate.path) : searchRelative!;
        const locator = resolved.locator ? `:${resolved.locator}` : "";
        const suggestedPointer = `${candidate.namespace}:${relForSuggestion.split(sep).join("/")}${locator}`;
        issues.push(
          issue(
            node,
            "warning",
            "evidence-relocated",
            pointer,
            "relocated-other-root",
            `目标在本项目根下不存在，但在已注册根 ${candidate.namespace} 下存在（${candidate.path}）。建议改写为 ${suggestedPointer}；命令为整体替换，仅把这条坏指针换成建议值，其余证据原样保留。${slashHint ? slashHint + "。" : ""}`,
            {
              resolvedPath: resolved.path,
              repo: repoForPath(resolved.path ?? projectRoot, projectRoot),
              candidates: candidates.map((item) => item.path),
              suggestedPointer,
              suggestedCommand: replacedEvidenceCommand(node, pointer, suggestedPointer),
            },
          ),
        );
        continue;
      }
      if (candidates.length > 1) {
        issues.push(
          issue(
            node,
            "error",
            "evidence-ambiguous",
            pointer,
            "ambiguous-other-roots",
            `目标在本项目根下不存在，且在多个已注册根下同名存在（${candidates.map((item) => `${item.namespace}: ${item.path}`).join("；")}）。不要任选一根，请确认后改写指针。${slashHint ? slashHint + "。" : ""}`,
            {
              resolvedPath: resolved.path,
              repo: repoForPath(resolved.path ?? projectRoot, projectRoot),
              candidates: candidates.map((item) => item.path),
            },
          ),
        );
        continue;
      }

      const namespace = resolved.scope === "project" ? unmappedNamespace(projectRoot, resolved.relativePath, prefixStats) : null;
      if (namespace) {
        issues.push(
          issue(node, "warning", "evidence-unmapped", pointer, "unmapped-namespace", `namespace ${namespace} 未配置 evidenceRoots`, {
            namespace,
            repo: repoForPath(projectRoot, projectRoot),
            suggestedCommand: `cairn config set evidenceRoots.${namespace} <path-to-${namespace}-root>`,
          }),
        );
        continue;
      }
      // 同目录近邻提示（加法）：本地相对路径缺失时找形近实文件，严重度与退出码不变。
      const nearCandidates =
        resolved.kind === "path" && resolved.relativePath
          ? evidenceNearCandidates(projectRoot, resolved.relativePath)
          : [];
      const nearHint =
        nearCandidates.length > 0 ? ` 疑似实文件：${nearCandidates.join("、")}。` : "";
      issues.push(
        issue(node, "error", "evidence-missing", pointer, "target-missing", `目标不存在，也不在已注册 evidenceRoots 中找到同名文件。指针名不改，只核对目标；${slashHint ? slashHint + "；" : ""}fix 用 --evidence-append 追加正确路径，不会删既有证据（删坏指针须 --force 整体替换）。${nearHint}`, {
          resolvedPath: resolved.path,
          repo: repoForPath(resolved.path ?? projectRoot, projectRoot),
          suggestedCommand: appendEvidenceCommand(node),
          ...(nearCandidates.length > 0 ? { candidates: nearCandidates } : {}),
        }),
      );
      continue;
    }

    if (!skipGit && resolved.path.includes(`${sep}test_records${sep}`)) {
      const tracked = trackedFiles.get(resolved.path) ?? null;
      if (tracked === false) {
        const repo = repoForPath(resolved.path, projectRoot);
        issues.push(
          issue(node, "warning", "evidence-not-tracked", pointer, "not-tracked", "指向的 test_records 未 git 入库", {
            resolvedPath: resolved.path,
            repo,
            suggestedCommand: `git -C ${shellQuote(repo)} add -f ${shellQuote(resolved.path)}`,
          }),
        );
      }
    }
  }
  return issues;
}
