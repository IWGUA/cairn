/** evidence 指针解析与可达性检查。 */

import { existsSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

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

const MISSING_EVIDENCE_PLACEHOLDER = "<核对或修正后的路径>";

/**
 * 缺失证据只给建议命令，不写 .cairn。
 * 列出节点实际保存的 evidence，把缺失项换成占位符，供用户核对路径或改指针。
 * 不用 evidencePointers：它会把 experiment.commit 派生成 commit:sha，照抄会把 commit 重复写进 evidence。
 */
function missingEvidenceCommand(node: AnyNode, pointer: string): string {
  const stored = node.kind === "experiment" || node.kind === "finding" ? node.evidence : [];
  let replaced = false;
  const next = stored.map((item) => {
    if (item !== pointer) return item;
    replaced = true;
    return MISSING_EVIDENCE_PLACEHOLDER;
  });
  if (!replaced) next.push(MISSING_EVIDENCE_PLACEHOLDER);
  const flags = next.map((item) => `--evidence ${shellQuote(item)}`).join(" ");
  return `cairn edit ${shellQuote(node.id)} ${flags}`;
}

function repoForPath(path: string, fallbackRoot: string): string {
  return gitTopLevel(path) ?? gitTopLevel(fallbackRoot) ?? fallbackRoot;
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
      issues.push(
        issue(node, "error", "evidence-missing", pointer, "target-missing", "目标不存在。指针名不改，只核对目标。", {
          resolvedPath: resolved.path,
          repo: repoForPath(resolved.path ?? projectRoot, projectRoot),
          suggestedCommand: missingEvidenceCommand(node, pointer),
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
