/** cairn import：把 JSONL 记录回填为未判读实验。已有 id 跳过，坏行记错不中断。 */

import { readFileSync } from "node:fs";

import { hasFlag } from "../args.ts";
import { CairnError } from "../errors.ts";
import { isValidId, newExperiment, validateNode } from "../model.ts";
import { todayIso } from "../store.ts";
import { printJson, type Ctx } from "./context.ts";

const STRING_FIELDS = ["id", "title", "date", "method", "result", "body"] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

interface ImportRecord {
  id?: string;
  title?: string;
  date?: string;
  method?: string;
  result?: string;
  conditions: string[];
  evidence: string[];
  dir: string[];
  hyp: string[];
  alias: string[];
  body?: string;
}

export interface ImportError {
  line: number;
  file: string;
  message: string;
}

export interface ImportSummary {
  ok: boolean;
  command: "import";
  files: number;
  created: string[];
  skipped: Array<{ id: string; reason: string }>;
  errors: ImportError[];
}

function asStringList(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${field} 必须是字符串数组`);
  }
  return value.map((item) => item.trim()).filter(Boolean);
}

function parseRecord(raw: unknown): ImportRecord {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("每行必须是 JSON 对象");
  const object = raw as Record<string, unknown>;
  const record: ImportRecord = {
    conditions: asStringList(object.conditions, "conditions"),
    evidence: asStringList(object.evidence, "evidence"),
    dir: asStringList(object.dir, "dir"),
    hyp: asStringList(object.hyp, "hyp"),
    alias: asStringList(object.alias, "alias"),
  };
  for (const key of STRING_FIELDS) {
    const value = object[key];
    if (value === undefined) continue;
    if (typeof value !== "string") throw new Error(`${key} 必须是字符串`);
    record[key] = value;
  }
  return record;
}

function isCalendarDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month! - 1 && date.getUTCDate() === day;
}

const STDIN_SOURCE = "<stdin>";

function readSourceText(file: string, stdinText: string | undefined): string {
  if (file === "-") {
    if (stdinText === undefined) throw new Error("未传入 stdin");
    return stdinText;
  }
  return readFileSync(file, "utf8");
}

export function cmdImport(ctx: Ctx): number {
  const files = ctx.args.positionals;
  if (files.length === 0) throw new CairnError("usage", "用法: cairn import <file.jsonl|->… [--dry-run]；- 表示从标准输入读 JSONL");
  const dryRun = hasFlag(ctx.args, "dry-run");
  const summary: ImportSummary = {
    ok: true,
    command: "import",
    files: files.length,
    created: [],
    skipped: [],
    errors: [],
  };
  // dry-run 不写盘，store.nodes 不会更新；用集合记住已“将要创建”的显式 id，
  // 让重复行在 dry-run 里也走 skipped，而不是 created。
  const planned = new Set<string>();

  for (const file of files) {
    const source = file === "-" ? STDIN_SOURCE : file;
    let text: string;
    try {
      text = readSourceText(file, ctx.stdinText);
    } catch (error) {
      summary.errors.push({
        line: 0,
        file: source,
        message: `读取失败: ${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }
    const lines = text.split(/\r?\n/);
    lines.forEach((line, index) => {
      const lineNo = index + 1;
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) return;

      let record: ImportRecord;
      try {
        record = parseRecord(JSON.parse(trimmed));
      } catch (error) {
        summary.errors.push({
          line: lineNo,
          file: source,
          message: `不是合法的 JSON 行: ${error instanceof Error ? error.message : String(error)}`,
        });
        return;
      }

      const title = record.title?.trim() ?? "";
      if (!title) {
        summary.errors.push({ line: lineNo, file: source, message: "title 不能为空" });
        return;
      }

      const id = record.id?.trim() ?? "";
      if (id && !isValidId(id)) {
        summary.errors.push({ line: lineNo, file: source, message: `id "${id}" 不合法` });
        return;
      }
      if (id && (ctx.session.store.nodes.has(id) || planned.has(id))) {
        summary.skipped.push({ id, reason: "exists" });
        return;
      }

      const date = record.date?.trim() ?? "";
      if (date && !isCalendarDate(date)) {
        summary.errors.push({ line: lineNo, file: source, message: `日期应为真实的 YYYY-MM-DD: ${date}` });
        return;
      }

      const node = newExperiment(id, title);
      node.verdict = "untriaged";
      node.date = date || todayIso();
      node.method = record.method?.trim() ?? "";
      node.result = record.result?.trim() ?? "";
      node.conditions = record.conditions;
      node.evidence = record.evidence;
      node.aliases = record.alias;
      node.body = record.body?.trim() ?? "";
      node.direction = record.dir;
      node.hypothesis = record.hyp;

      if (dryRun) {
        const errors = validateNode(node);
        if (errors.length > 0) {
          summary.errors.push({ line: lineNo, file: source, message: errors.join("；") });
          return;
        }
        if (id) planned.add(id);
        summary.created.push(id || title);
        return;
      }

      try {
        ctx.session.store.create(node);
      } catch (error) {
        if (error instanceof CairnError && error.code === "id-exists" && id) {
          summary.skipped.push({ id, reason: "exists" });
          return;
        }
        summary.errors.push({
          line: lineNo,
          file: source,
          message: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      if (id) planned.add(id);
      summary.created.push(node.id);
    });
  }

  summary.ok = summary.errors.length === 0;

  if (!dryRun && summary.created.length > 0) ctx.session.reload();
  if (ctx.json) {
    printJson(ctx, summary);
  } else {
    ctx.out(
      `import：新建 ${summary.created.length}，跳过 ${summary.skipped.length}，错误 ${summary.errors.length}${dryRun ? "（dry-run，未写文件）" : ""}`,
    );
    for (const item of summary.skipped) ctx.out(`  跳过 ${item.id}（已存在）`);
    for (const item of summary.errors) {
      ctx.out(item.line > 0 ? `  ${item.file}:${item.line} ${item.message}` : `  ${item.file} ${item.message}`);
    }
  }
  return summary.errors.length > 0 ? 1 : 0;
}
