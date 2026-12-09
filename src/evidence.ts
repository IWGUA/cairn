/** evidence 指针解析与 doctor 可达性检查。 */

import { existsSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

import type { AnyNode } from "./model.ts";
import { evidencePointers } from "./model.ts";
import type { TrailConfig } from "./store.ts";
import type { LoadIssue } from "./store.ts";

export interface EvidenceCheckOptions {
  projectRoot: string;
  config: TrailConfig;
  /** 跳过 git 检查（测试用） */
  skipGit?: boolean;
}

function collectPointers(node: AnyNode): string[] {
  if (node.kind === "experiment" || node.kind === "finding") return evidencePointers(node);
  return [];
}

function parsePointer(pointer: string):
  | { kind: "commit"; sha: string }
  | { kind: "prefixed"; prefix: string; rest: string }
  | { kind: "path"; path: string }
  | { kind: "opaque"; raw: string } {
  const raw = pointer.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return { kind: "opaque", raw };
  if (raw.startsWith("commit:")) return { kind: "commit", sha: raw.slice("commit:".length).trim() };
  const colon = raw.indexOf(":");
  if (colon > 0) {
    const prefix = raw.slice(0, colon);
    const rest = raw.slice(colon + 1);
    if (/^[a-zA-Z][a-zA-Z0-9+._-]*$/.test(prefix) && rest) return { kind: "prefixed", prefix, rest };
  }
  return { kind: "path", path: raw };
}

function resolvePath(root: string, config: TrailConfig, pointer: string): string | null {
  const parsed = parsePointer(pointer);
  if (parsed.kind === "commit") return null;
  if (parsed.kind === "opaque") return resolve(root, parsed.raw);
  if (parsed.kind === "prefixed") {
    const base = config.evidenceRoots?.[parsed.prefix];
    if (!base) return null;
    return isAbsolute(parsed.rest) ? parsed.rest : resolve(base, parsed.rest);
  }
  if (isAbsolute(parsed.path)) return parsed.path;
  return resolve(root, parsed.path);
}

function gitCommitExists(root: string, sha: string): boolean | null {
  try {
    const proc = Bun.spawnSync(["git", "-C", root, "cat-file", "-e", `${sha}^{commit}`], {
      stdout: "ignore",
      stderr: "ignore",
    });
    return proc.exitCode === 0;
  } catch {
    return null;
  }
}

function gitTracked(root: string, filePath: string): boolean | null {
  const rel = filePath.startsWith(root) ? filePath.slice(root.length).replace(/^\//, "") : filePath;
  try {
    const proc = Bun.spawnSync(["git", "-C", root, "ls-files", "--error-unmatch", rel], {
      stdout: "ignore",
      stderr: "ignore",
    });
    return proc.exitCode === 0;
  } catch {
    return null;
  }
}

export function evidenceIssues(nodes: Iterable<AnyNode>, options: EvidenceCheckOptions): LoadIssue[] {
  const issues: LoadIssue[] = [];
  const { projectRoot, config, skipGit } = options;

  for (const node of nodes) {
    for (const pointer of collectPointers(node)) {
      const parsed = parsePointer(pointer);

      if (parsed.kind === "opaque") continue;

      if (parsed.kind === "commit") {
        if (skipGit) continue;
        const exists = gitCommitExists(projectRoot, parsed.sha);
        if (exists === false) {
          issues.push({
            severity: "warning",
            code: "evidence-commit-missing",
            message: `${node.id}: evidence ${pointer} 提交不在仓库`,
            file: node.file,
            details: { id: node.id, evidence: pointer, reason: "commit-not-in-repo" },
          });
        }
        continue;
      }

      const resolved = resolvePath(projectRoot, config, pointer);
      if (resolved === null && parsed.kind === "prefixed") {
        issues.push({
          severity: "warning",
          code: "evidence-unmapped",
          message: `${node.id}: evidence ${pointer} 无 evidenceRoots 映射`,
          file: node.file,
          details: { id: node.id, evidence: pointer, reason: "unmapped-prefix" },
        });
        continue;
      }

      if (resolved && !existsSync(resolved)) {
        issues.push({
          severity: "error",
          code: "evidence-missing",
          message: `${node.id}: evidence ${pointer} 目标不存在`,
          file: node.file,
          details: { id: node.id, evidence: pointer, reason: "target-missing" },
        });
        continue;
      }

      if (!skipGit && resolved && resolved.includes("test_records")) {
        const tracked = gitTracked(projectRoot, resolved);
        if (tracked === false) {
          issues.push({
            severity: "warning",
            code: "evidence-not-tracked",
            message: `${node.id}: evidence ${pointer} 指向的 test_records 未 git 入库`,
            file: node.file,
            details: { id: node.id, evidence: pointer, reason: "not-tracked" },
          });
        }
      }
    }
  }
  return issues;
}

