/**
 * cairn-record preflight：只读核对 freeze manifest / prereg，显式给出 gate 时才跑 shell。
 *
 * 不 import Session / Store / Graph / model，不写 `.cairn/`，不改判决。
 * 失败时零写入由调用方保证；这里只收集具体失败项。
 */

import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

import type { PreflightInput } from "./note.ts";

export interface PreflightFailure {
  code: string;
  message: string;
  path?: string;
  line?: number;
  exitCode?: number;
  outputTail?: string;
}

export interface GateResult {
  ran: boolean;
  command: string;
  exitCode: number | null;
  outputTail: string;
}

export interface PreflightReport {
  ok: boolean;
  command: "preflight";
  manifest: string;
  prereg: string;
  entries: number;
  verified: number;
  preregMd5: string | null;
  gate: GateResult | null;
  failures: PreflightFailure[];
}

interface ResolvedRelative {
  error?: string;
  relative?: string;
  absolute?: string;
}

function resolveProjectRelative(
  rootAbs: string,
  raw: string,
  field: string,
  forbidCairn: boolean,
): ResolvedRelative {
  const text = raw.trim();
  if (!text) return { error: `${field} 不能为空` };
  if (text.includes("\0")) return { error: `${field} 不能含空字符` };
  if (isAbsolute(text)) return { error: `${field} 必须是项目根内的相对路径: ${raw}` };
  const absolute = resolve(rootAbs, text);
  const rel = relative(rootAbs, absolute);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return { error: `${field} 逃出项目根: ${raw}` };
  }
  const posix = rel.split(sep).join("/");
  if (forbidCairn && (posix === ".cairn" || posix.startsWith(".cairn/"))) {
    return { error: `${field} 不能落在 .cairn/ 下: ${raw}` };
  }
  return { relative: posix, absolute };
}

function realpathProblem(rootAbs: string, absolute: string, forbidCairn: boolean): string | null {
  try {
    const rootReal = realpathSync(rootAbs);
    const targetReal = realpathSync(absolute);
    const rel = relative(rootReal, targetReal).split(sep).join("/");
    if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) return "解析后逃出项目根";
    if (forbidCairn && (rel === ".cairn" || rel.startsWith(".cairn/"))) return "解析后落在 .cairn/ 下";
    return null;
  } catch {
    return null;
  }
}

function md5File(absolute: string): string {
  return createHash("md5").update(readFileSync(absolute)).digest("hex");
}

function tailText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `…${text.slice(text.length - limit)}`;
}

interface ManifestEntry {
  path: string;
  md5: string;
  line: number;
}

function checkInputFile(
  rootAbs: string,
  raw: string,
  field: "manifest" | "prereg",
  forbidCairn: boolean,
  failures: PreflightFailure[],
): { relative: string; absolute: string } | null {
  const resolved = resolveProjectRelative(rootAbs, raw, field, forbidCairn);
  if (resolved.error) {
    failures.push({
      code: field === "manifest" ? "bad-manifest-path" : "bad-prereg-path",
      message: resolved.error,
      path: raw,
    });
    return null;
  }
  const target = { relative: resolved.relative!, absolute: resolved.absolute! };
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(target.absolute);
  } catch {
    failures.push({
      code: field === "manifest" ? "manifest-missing" : "prereg-missing",
      message: `${field} 文件不存在: ${target.relative}`,
      path: target.relative,
    });
    return null;
  }
  if (!stat.isFile()) {
    failures.push({
      code: field === "manifest" ? "manifest-not-file" : "prereg-not-file",
      message: `${field} 不是文件: ${target.relative}`,
      path: target.relative,
    });
    return null;
  }
  const realProblem = realpathProblem(rootAbs, target.absolute, forbidCairn);
  if (realProblem) {
    failures.push({
      code: field === "manifest" ? "bad-manifest-path" : "bad-prereg-path",
      message: `${field} ${realProblem}: ${target.relative}`,
      path: target.relative,
    });
    return null;
  }
  return target;
}

export function runPreflight(root: string, input: PreflightInput): PreflightReport {
  const rootAbs = resolve(root);
  const failures: PreflightFailure[] = [];
  const report: PreflightReport = {
    ok: false,
    command: "preflight",
    manifest: input.manifest.trim(),
    prereg: input.prereg.trim(),
    entries: 0,
    verified: 0,
    preregMd5: null,
    gate: null,
    failures,
  };

  if (!report.manifest) {
    failures.push({ code: "missing-manifest", message: "preflight 需要 manifest 路径（--manifest 或 JSON manifest）" });
  }
  if (!report.prereg) {
    failures.push({ code: "missing-prereg", message: "preflight 需要 prereg 路径（--prereg 或 JSON prereg）" });
  }

  // 1. manifest / prereg：项目根内相对路径、存在、不在 .cairn/ 下。
  const manifestTarget = report.manifest
    ? checkInputFile(rootAbs, report.manifest, "manifest", true, failures)
    : null;
  const preregTarget = report.prereg
    ? checkInputFile(rootAbs, report.prereg, "prereg", true, failures)
    : null;

  // 2–3. 解析 manifest 并逐行核对磁盘文件与 md5。
  const entries: ManifestEntry[] = [];
  let manifestText: string | null = null;
  if (manifestTarget) {
    try {
      manifestText = readFileSync(manifestTarget.absolute, "utf8");
    } catch (error) {
      failures.push({
        code: "manifest-missing",
        path: manifestTarget.relative,
        message: `读不到 manifest: ${manifestTarget.relative}（${error instanceof Error ? error.message : String(error)}）`,
      });
    }
  }

  if (manifestText !== null) {
    const lines = manifestText.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    for (let index = 0; index < lines.length; index++) {
      const rawLine = lines[index] ?? "";
      if (rawLine.trim() === "") continue;
      const lineNo = index + 1;
      const match = /^([0-9a-fA-F]{32})[ \t]+(.+)$/.exec(rawLine);
      if (!match) {
        failures.push({
          code: "bad-manifest-line",
          line: lineNo,
          message: `manifest 第 ${lineNo} 行不合法，应为 "<32位hex md5>   <相对路径>": ${rawLine}`,
        });
        continue;
      }
      const expected = match[1]!.toLowerCase();
      const rawPath = match[2]!.trim();
      if (!rawPath) {
        failures.push({
          code: "bad-manifest-line",
          line: lineNo,
          message: `manifest 第 ${lineNo} 行缺少相对路径: ${rawLine}`,
        });
        continue;
      }
      const resolved = resolveProjectRelative(rootAbs, rawPath, `manifest 第 ${lineNo} 行路径`, false);
      if (resolved.error) {
        failures.push({
          code: "bad-manifest-path",
          line: lineNo,
          path: rawPath,
          message: resolved.error,
        });
        continue;
      }
      const entry: ManifestEntry = { path: resolved.relative!, md5: expected, line: lineNo };
      entries.push(entry);

      let stat: ReturnType<typeof statSync>;
      try {
        stat = statSync(resolved.absolute!);
      } catch {
        failures.push({
          code: "manifest-file-missing",
          line: lineNo,
          path: entry.path,
          message: `manifest 第 ${lineNo} 行文件不存在: ${entry.path}`,
        });
        continue;
      }
      if (!stat.isFile()) {
        failures.push({
          code: "manifest-file-missing",
          line: lineNo,
          path: entry.path,
          message: `manifest 第 ${lineNo} 行不是文件: ${entry.path}`,
        });
        continue;
      }
      const realProblem = realpathProblem(rootAbs, resolved.absolute!, false);
      if (realProblem) {
        failures.push({
          code: "bad-manifest-path",
          line: lineNo,
          path: entry.path,
          message: `manifest 第 ${lineNo} 行${realProblem}: ${entry.path}`,
        });
        continue;
      }
      let actual: string;
      try {
        actual = md5File(resolved.absolute!);
      } catch (error) {
        failures.push({
          code: "manifest-file-missing",
          line: lineNo,
          path: entry.path,
          message: `manifest 第 ${lineNo} 行读不到文件: ${entry.path}（${error instanceof Error ? error.message : String(error)}）`,
        });
        continue;
      }
      if (actual !== entry.md5) {
        failures.push({
          code: "manifest-md5-mismatch",
          line: lineNo,
          path: entry.path,
          message: `manifest 第 ${lineNo} 行 md5 不符: ${entry.path}（manifest ${entry.md5}，磁盘 ${actual}）`,
        });
        continue;
      }
      report.verified++;
    }
  }
  report.entries = entries.length;

  // 4. prereg 必须在 manifest 里，且 md5 与磁盘一致。
  if (preregTarget) {
    try {
      report.preregMd5 = md5File(preregTarget.absolute);
    } catch {
      report.preregMd5 = null;
    }
    if (manifestText !== null) {
      const matched = entries.filter((entry) => entry.path === preregTarget.relative);
      if (matched.length === 0) {
        failures.push({
          code: "prereg-not-in-manifest",
          path: preregTarget.relative,
          message: `prereg 不在 manifest 里: ${preregTarget.relative}`,
        });
      } else if (report.preregMd5 !== null && matched.every((entry) => entry.md5 !== report.preregMd5)) {
        const alreadyReported = failures.some(
          (failure) => failure.code === "manifest-md5-mismatch" && failure.path === preregTarget.relative,
        );
        if (!alreadyReported) {
          failures.push({
            code: "prereg-md5-mismatch",
            path: preregTarget.relative,
            message: `prereg 的 md5 与 manifest 不符: ${preregTarget.relative}（manifest ${matched[0]!.md5}，磁盘 ${report.preregMd5}）`,
          });
        }
      }
    }
  }

  // 5. gate 只在显式给出、且前面没有失败时执行。
  const gateText = input.gate.trim();
  if (gateText) {
    const gateResult: GateResult = { ran: false, command: gateText, exitCode: null, outputTail: "" };
    report.gate = gateResult;
    if (failures.length === 0) {
      gateResult.ran = true;
      try {
        const proc = Bun.spawnSync({
          cmd: ["sh", "-c", gateText],
          cwd: rootAbs,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        });
        const exitCode = proc.exitCode ?? 1;
        const stdout = proc.stdout?.toString() ?? "";
        const stderr = proc.stderr?.toString() ?? "";
        const combined = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
        gateResult.exitCode = exitCode;
        gateResult.outputTail = tailText(combined, 1500);
        if (exitCode !== 0) {
          failures.push({
            code: "gate-failed",
            exitCode,
            ...(gateResult.outputTail ? { outputTail: gateResult.outputTail } : {}),
            message: `gate 命令失败（exit ${exitCode}）: ${gateText}${gateResult.outputTail ? `\n输出尾部:\n${gateResult.outputTail}` : ""}`,
          });
        }
      } catch (error) {
        failures.push({
          code: "gate-failed",
          message: `gate 命令无法执行: ${gateText}（${error instanceof Error ? error.message : String(error)}）`,
        });
      }
    }
  }

  report.ok = failures.length === 0;
  return report;
}
