/** evidence 指针解析与可达性检查。 */

import { existsSync, realpathSync } from "node:fs";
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
  locator?: string;
  mappedRoot?: string;
  scope: "project" | "configured-external" | "unmapped" | "absolute-external" | "none";
}

const URI_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;
const NAMESPACE_PATTERN = /^[A-Za-z][A-Za-z0-9+._-]*$/;
const LOCATOR_PATTERN = /:(\d+(?:-\d+)?)$/;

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

/** 解析一条 evidence。未映射 namespace 不会回退到项目根拼接。 */
export function resolveEvidencePointer(projectRoot: string, config: TrailConfig, pointer: string): EvidenceResolution {
  const raw = pointer.trim();
  if (URI_PATTERN.test(raw)) return { kind: "uri", pointer: raw, scope: "none" };
  if (raw.startsWith("commit:")) return { kind: "commit", pointer: raw, path: raw.slice("commit:".length).trim(), scope: "project" };

  const colon = raw.indexOf(":");
  const prefix = colon > 0 ? raw.slice(0, colon) : "";
  const suffix = colon > 0 ? raw.slice(colon + 1) : "";
  const suffixIsPath = /[\\/]/.test(suffix);
  const bareLocator = colon > 0 && LOCATOR_PATTERN.test(`:${suffix}`) && !suffixIsPath;
  if (colon > 0 && !bareLocator) {
    const namespace = raw.slice(0, colon);
    const rest = raw.slice(colon + 1);
    if (NAMESPACE_PATTERN.test(namespace) && rest && !isAbsolute(rest)) {
      const { path, locator } = stripLocator(rest);
      const mapped = config.evidenceRoots?.[namespace];
      if (!mapped) return { kind: "namespace", pointer: raw, namespace, path, ...(locator ? { locator } : {}), scope: "unmapped" };
      const mappedRoot = resolve(mapped);
      return {
        kind: "namespace",
        pointer: raw,
        namespace,
        path: resolve(mappedRoot, path),
        ...(locator ? { locator } : {}),
        mappedRoot,
        scope: "configured-external",
      };
    }
  }

  const { path, locator } = stripLocator(raw);
  const absolute = isAbsolute(path);
  const resolved = absolute ? resolve(path) : resolve(projectRoot, path);
  let scope: EvidenceResolution["scope"] = "project";
  if (absolute) {
    try {
      scope = insideRoot(projectRoot, resolved) ? "project" : "absolute-external";
    } catch {
      scope = "absolute-external";
    }
  }
  return { kind: "path", pointer: raw, path: resolved, ...(locator ? { locator } : {}), scope };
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

function gitCommitExists(root: string, sha: string): boolean | null {
  if (!/^[0-9a-f]{7,64}$/i.test(sha)) return false;
  const result = gitOutput(["-C", root, "cat-file", "-e", `${sha}^{commit}`]);
  return result === null ? null : result.ok;
}

function gitTracked(filePath: string): boolean | null {
  const top = gitOutput(["-C", dirname(filePath), "rev-parse", "--show-toplevel"]);
  if (top === null || !top.ok) return null;
  const relativePath = relative(top.text, filePath);
  const tracked = gitOutput(["-C", top.text, "ls-files", "--error-unmatch", "--", relativePath]);
  return tracked === null ? null : tracked.ok;
}

function issue(
  node: AnyNode,
  severity: LoadIssue["severity"],
  code: string,
  pointer: string,
  reason: string,
  message: string,
): LoadIssue {
  return {
    severity,
    code,
    message: `${node.id}: evidence ${pointer} ${message}`,
    ...(node.file ? { file: node.file } : {}),
    details: { id: node.id, evidence: pointer, reason },
  };
}

export function evidenceIssues(nodes: Iterable<AnyNode>, options: EvidenceCheckOptions): LoadIssue[] {
  const issues: LoadIssue[] = [];
  const { projectRoot, config, skipGit } = options;

  for (const node of nodes) {
    for (const pointer of collectPointers(node)) {
      const resolved = resolveEvidencePointer(projectRoot, config, pointer);

      if (resolved.kind === "uri") continue;

      if (resolved.kind === "commit") {
        if (skipGit) continue;
        const exists = gitCommitExists(projectRoot, resolved.path ?? "");
        if (exists === false) {
          issues.push(issue(node, "warning", "evidence-commit-missing", pointer, "commit-not-in-repo", "提交不在仓库"));
        }
        continue;
      }

      if (resolved.scope === "unmapped") {
        issues.push(issue(node, "warning", "evidence-unmapped", pointer, "unmapped-prefix", "无 evidenceRoots 映射"));
        continue;
      }

      if (!resolved.path || !existsSync(resolved.path)) {
        issues.push(issue(node, "error", "evidence-missing", pointer, "target-missing", "目标不存在"));
        continue;
      }

      if (!skipGit && resolved.path.includes(`${sep}test_records${sep}`)) {
        const tracked = gitTracked(resolved.path);
        if (tracked === false) {
          issues.push(issue(node, "warning", "evidence-not-tracked", pointer, "not-tracked", "指向的 test_records 未 git 入库"));
        }
      }
    }
  }
  return issues;
}
