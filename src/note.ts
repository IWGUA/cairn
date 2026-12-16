/**
 * 实验记录的正文。给 cairn-record 用，不进 cairn 的图。
 * 不 import Session / Store / Graph / model。不读、不写 `.cairn/`。
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export class NoteError extends Error {
  readonly code: string;
  readonly details?: unknown;

  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.name = "NoteError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

/** 章节顺序固定。缺了也留标题，不按这次有没有内容改结构。 */
export const NOTE_SECTIONS = [
  "窗配置",
  "关键数字",
  "阶段表",
  "日志分析",
  "进展",
  "判决段",
  "阻塞点 / 未决问题",
  "产物行",
  "已核 / 未核",
] as const;

export type NoteSection = (typeof NOTE_SECTIONS)[number];

/** 命令行旗标。值是章节正文，不是 cairn 的判决。 */
export const SECTION_FLAGS: Record<NoteSection, string> = {
  窗配置: "setup",
  关键数字: "numbers",
  阶段表: "stages",
  日志分析: "log",
  进展: "progress",
  判决段: "reading",
  "阻塞点 / 未决问题": "stuck",
  产物行: "outputs",
  "已核 / 未核": "checked",
};

const SECTION_SET = new Set<string>(NOTE_SECTIONS);

export interface NoteFields {
  title: string;
  date: string;
  branch: string;
  commit: string;
  strategy: string;
  result: string;
  sections: Record<NoteSection, string>;
}

export interface LedgerFields {
  file: string;
  op: "start" | "end";
  date: string;
  span: string;
  device: string;
  runner: string;
  pid: string;
  auth: string;
  status: string;
  note: string;
}

export interface AppendFields {
  file: string;
  text: string;
}

export interface PreflightInput {
  manifest: string;
  prereg: string;
  gate: string;
}

/** 空的 manifest / prereg 留给 runPreflight 报失败项，不在这里抛。 */
export function parsePreflightInput(raw: unknown): PreflightInput | null {
  if (raw === null || raw === undefined) return null;
  const object = asObject(raw, "preflight");
  const known = new Set(["manifest", "prereg", "gate"]);
  const extra = Object.keys(object).filter((key) => !known.has(key));
  if (extra.length > 0) throw new NoteError("bad-json", `preflight 不认识的字段: ${extra.join(", ")}`);
  const read = (key: string): string => {
    const value = object[key];
    if (value === undefined) return "";
    if (typeof value !== "string") throw new NoteError("bad-json", `preflight.${key} 必须是字符串`);
    return value;
  };
  return { manifest: read("manifest"), prereg: read("prereg"), gate: read("gate") };
}

const MONTH_LENGTHS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** 空串合法。其余必须是存在的公历日。 */
export function dateError(value: string): string | null {
  if (value === "") return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return `日期须为 YYYY-MM-DD: ${value}`;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (month < 1 || month > 12) return `日期 ${value} 不存在：月须为 01–12`;
  const length = month === 2 && isLeapYear(year) ? 29 : (MONTH_LENGTHS[month] ?? 0);
  if (day < 1 || day > length) return `日期 ${value} 不存在：日须落在该月（${month} 月只有 ${length} 天）`;
  return null;
}

export function todayIso(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function nowTime(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

export function blankSections(): Record<NoteSection, string> {
  return {
    窗配置: "",
    关键数字: "",
    阶段表: "",
    日志分析: "",
    进展: "",
    判决段: "",
    "阻塞点 / 未决问题": "",
    产物行: "",
    "已核 / 未核": "",
  };
}

export function assertOneLine(value: string, field: string): string {
  const text = value.trim();
  if (/[\r\n]/.test(text)) throw new NoteError("bad-note", `${field} 只能写一行`);
  return text;
}

/** 章节正文里再开标题，九段结构就散了。表格和列表不算。 */
export function assertSectionBody(value: string): string {
  const text = value.replace(/\r\n/g, "\n").trim();
  if (/^\s{0,3}#{1,6}/m.test(text)) {
    throw new NoteError("bad-note", "章节正文里不要再写标题，标题由记录自己排");
  }
  return text;
}

export function assertTime(value: string): string {
  const text = value.trim();
  if (!/^\d{4}$/.test(text) && !/^\d{6}$/.test(text)) {
    throw new NoteError("bad-note", `时间要 4 位或 6 位数字: ${value}`);
  }
  return text;
}

/** 去掉路径里不能出现的字，压空白，截到 80。中文留下。 */
export function slug(title: string): string {
  const stripped = title.replace(/[\\/:*?"<>|\r\n]/g, "");
  const compressed = stripped
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return compressed.slice(0, 80) || "note";
}

export function defaultNotePath(date: string, time: string, title: string): string {
  return `test_records/${date.replaceAll("-", "")}_${time}_${slug(title)}.md`;
}

/** 收成项目根下的相对路径，用 / 。空串表示还没给。 */
export function noteRelativePath(root: string, file: string): string {
  const text = file.trim();
  if (!text) return "";
  if (text.includes("\0")) throw new NoteError("bad-note", "路径不能含空字符");
  const rootAbs = resolve(root);
  const absolute = isAbsolute(text) ? resolve(text) : resolve(rootAbs, text);
  const rel = relative(rootAbs, absolute);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new NoteError("bad-note", `路径必须落在项目里: ${text}`);
  }
  const posix = rel.split(sep).join("/");
  if (posix === ".cairn" || posix.startsWith(".cairn/")) {
    throw new NoteError("bad-note", "不写进 .cairn/。那是图，不是记录");
  }
  return posix;
}

export function assertMarkdownFile(relativePath: string): void {
  if (!relativePath.endsWith(".md")) throw new NoteError("bad-note", "记录文件要以 .md 结尾");
}

/** 固定 frontmatter 和九个章节。空章节留标题。冒号进双引号，不拒绝。 */
export function renderNote(fields: NoteFields, relativePath: string): string {
  const lines = [
    "---",
    `title: ${JSON.stringify(fields.title)}`,
    `date: ${JSON.stringify(fields.date)}`,
    `branch: ${JSON.stringify(fields.branch)}`,
    `commit: ${JSON.stringify(fields.commit)}`,
    `strategy: ${JSON.stringify(fields.strategy)}`,
    `result: ${JSON.stringify(fields.result)}`,
    "---",
    "",
    `# ${fields.title}`,
    "",
  ];
  for (const name of NOTE_SECTIONS) {
    lines.push(`## ${name}`, "");
    const text = fields.sections[name];
    if (text) lines.push(text, "");
  }
  lines.push(`记录文件: ${relativePath}`, "");
  return lines.join("\n");
}

/** 竖线写成 \|，表格不会被切开。空单元格写「未记录」，不猜。 */
function cell(value: string, field: string): string {
  const text = value.trim();
  if (/[\r\n]/.test(text)) throw new NoteError("bad-ledger", `${field} 只能写一行`);
  return (text || "未记录").replaceAll("|", "\\|");
}

/** 一行八列，只追加。空单元格写「未记录」，不猜。 */
export function ledgerRow(fields: LedgerFields): string {
  if (fields.op !== "start" && fields.op !== "end") {
    throw new NoteError("bad-ledger", "账本只接受 start 或 end");
  }
  const date = fields.date.trim();
  const badDate = dateError(date);
  if (!date || badDate) throw new NoteError("bad-date", badDate ?? "账本日期不能为空");
  const span = fields.span.trim();
  if (!span) throw new NoteError("bad-ledger", "时段不能为空");
  if (/[\r\n]/.test(span)) throw new NoteError("bad-ledger", "时段只能写一行");
  let status = fields.status.trim();
  if (!status && fields.op === "start") status = "进行中";
  if (!status) throw new NoteError("bad-ledger", "end 要写状态，不猜是完成、中断还是失败");
  const cells = [
    cell(date, "日期"),
    cell(span, "时段"),
    cell(fields.device, "设备"),
    cell(fields.runner, "runner"),
    cell(fields.pid, "PID"),
    cell(fields.auth, "授权来源"),
    cell(status, "状态"),
    cell(fields.note, "产物"),
  ];
  return `| ${cells.join(" | ")} |`;
}

const LEDGER_HEADER = "| 日期 | 时段 | 设备 | runner | PID | 授权来源 | end 状态 | 产物/读数 |";
const LEDGER_RULE = "|------|------|------|--------|-----|----------|----------|-----------|";

function isHeading(line: string): boolean {
  return /^\s{0,3}#{1,6}(\s|$)/.test(line);
}

function isRuleRow(line: string): boolean {
  return /^\|[\s|:-]+\|$/.test(line.trim());
}

function isDataRow(line: string): boolean {
  const text = line.trim();
  return text.startsWith("|") && text.endsWith("|") && !isRuleRow(text);
}

/**
 * 插到「日期」表的最后一行数据后面。
 * 空行不断开这张表。非表格正文或下一个标题才停。
 * 没有这张表就在文末加一段。同一行已在则不再加。
 */
export function insertLedgerRow(original: string, row: string): { text: string; appended: boolean } {
  const trimmed = row.trim();
  const newline = original.includes("\r\n") ? "\r\n" : "\n";
  const lines = original.split(/\r?\n/);
  if (lines.some((line) => line.trim() === trimmed)) {
    return { text: original, appended: false };
  }
  let header = -1;
  for (let index = 0; index < lines.length; index++) {
    if (/^\|\s*日期\s*\|/.test(lines[index] ?? "")) header = index;
  }
  if (header < 0) {
    const block = ["", "## 窗口记录", "", LEDGER_HEADER, LEDGER_RULE, trimmed, ""].join(newline);
    if (original === "") {
      return {
        text: [`# 设备运行账本`, "", "## 窗口记录", "", LEDGER_HEADER, LEDGER_RULE, trimmed, ""].join(newline),
        appended: true,
      };
    }
    const base = /\n$/.test(original) ? original : `${original}${newline}`;
    return { text: `${base}${block}`, appended: true };
  }
  let cursor = header + 1;
  if (isRuleRow(lines[cursor] ?? "")) cursor++;
  let lastData = cursor - 1;
  for (let index = cursor; index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (line.trim() === "") continue;
    if (isHeading(line)) break;
    if (isDataRow(line)) {
      lastData = index;
      continue;
    }
    if (isRuleRow(line)) continue;
    break;
  }
  lines.splice(lastData + 1, 0, trimmed);
  return { text: lines.join(newline), appended: true };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 同一天、同一标题、不同 time 的记录。不含这次要写的那一条。 */
export function sameDayNotes(root: string, date: string, title: string, except: string): string[] {
  const dir = join(root, "test_records");
  if (!existsSync(dir)) return [];
  const stamp = date.replaceAll("-", "");
  const pattern = new RegExp(`^${stamp}_(?:\\d{4}|\\d{6})_${escapeRegExp(slug(title))}\.md$`);
  return readdirSync(dir)
    .filter((name) => pattern.test(name))
    .map((name) => `test_records/${name}`)
    .filter((path) => path !== except)
    .sort();
}

/** 文末已经是这一段就不再加。 */
export function appendBlock(original: string, block: string): { text: string; appended: boolean } {
  const piece = block.replace(/\r\n/g, "\n").trim();
  if (!piece) throw new NoteError("bad-append", "追加正文不能为空");
  const normalized = original.replace(/\r\n/g, "\n").trim();
  const haystack = `\n${normalized}\n`;
  if (haystack.includes(`\n${piece}\n`)) return { text: original, appended: false };
  const newline = original.includes("\r\n") ? "\r\n" : "\n";
  const body = piece.replace(/\n/g, newline);
  if (original === "") return { text: `${body}${newline}`, appended: true };
  const sep = original.endsWith("\n") ? "" : newline;
  return { text: `${original}${sep}${body}${newline}`, appended: true };
}

export function readProjectFile(root: string, relativePath: string): string | null {
  const absolute = join(root, ...relativePath.split("/"));
  if (!existsSync(absolute)) return null;
  return readFileSync(absolute, "utf8");
}

export function writeProjectFile(root: string, relativePath: string, content: string): void {
  const absolute = join(root, ...relativePath.split("/"));
  mkdirSync(join(absolute, ".."), { recursive: true });
  const temporary = `${absolute}.tmp-${process.pid}`;
  try {
    writeFileSync(temporary, content);
    renameSync(temporary, absolute);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      // 临时文件可能还没写出来。
    }
    throw error;
  }
}

function asObject(raw: unknown, label: string): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new NoteError("bad-json", `${label} 必须是 JSON 对象`);
  return raw as Record<string, unknown>;
}

function optionalString(object: Record<string, unknown>, key: string): string | undefined {
  const value = object[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new NoteError("bad-json", `${key} 必须是字符串`);
  return value;
}

export function parseSections(raw: unknown): Record<NoteSection, string> {
  const sections = blankSections();
  if (raw === undefined) return sections;
  const object = asObject(raw, "sections");
  for (const [key, value] of Object.entries(object)) {
    if (!SECTION_SET.has(key)) throw new NoteError("bad-json", `不认识的章节: ${key}`);
    if (typeof value !== "string") throw new NoteError("bad-json", `${key} 必须是字符串`);
    sections[key as NoteSection] = assertSectionBody(value);
  }
  return sections;
}

const WINDOW_KEYS = new Set([
  "title",
  "date",
  "time",
  "branch",
  "commit",
  "strategy",
  "result",
  "file",
  "experiment",
  "label",
  "sections",
  "ledger",
  "appends",
  "preflight",
]);

export interface WindowInput {
  title: string;
  date: string;
  time: string;
  branch: string;
  commit: string;
  strategy: string;
  result: string;
  file: string;
  /** 调用方给了 time。缺省时间不能靠分钟差再开一份同标题记录。 */
  timeGiven: boolean;
  experiment: string;
  label: string;
  sections: Record<NoteSection, string>;
  ledger: LedgerFields | null;
  appends: AppendFields[];
  preflight: PreflightInput | null;
}

function parseAppends(raw: unknown): AppendFields[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new NoteError("bad-json", "appends 必须是数组");
  return raw.map((item, index) => {
    const object = asObject(item, `appends[${index}]`);
    const file = optionalString(object, "file");
    const text = optionalString(object, "text");
    if (!file?.trim()) throw new NoteError("bad-json", `appends[${index}] 缺文件路径`);
    if (text === undefined) throw new NoteError("bad-json", `appends[${index}] 缺正文`);
    const extra = Object.keys(object).filter((key) => key !== "file" && key !== "text");
    if (extra.length > 0) throw new NoteError("bad-json", `appends[${index}] 不认识的字段: ${extra.join(", ")}`);
    return { file: assertOneLine(file, "追加路径"), text };
  });
}

function parseLedger(raw: unknown, fallbackDate: string, fallbackNote: string): LedgerFields | null {
  if (raw === null || raw === undefined) return null;
  const object = asObject(raw, "ledger");
  const known = new Set(["file", "op", "date", "span", "device", "runner", "pid", "auth", "status", "note"]);
  const extra = Object.keys(object).filter((key) => !known.has(key));
  if (extra.length > 0) throw new NoteError("bad-json", `账本不认识的字段: ${extra.join(", ")}`);
  const file = optionalString(object, "file") ?? "";
  const op = optionalString(object, "op") ?? "";
  if (!file.trim()) throw new NoteError("bad-ledger", "账本要写文件路径");
  if (op !== "start" && op !== "end") throw new NoteError("bad-ledger", "账本 op 只能是 start 或 end");
  const date = (optionalString(object, "date") ?? fallbackDate).trim();
  return {
    file: assertOneLine(file, "账本路径"),
    op,
    date,
    span: optionalString(object, "span") ?? "",
    device: optionalString(object, "device") ?? "",
    runner: optionalString(object, "runner") ?? "",
    pid: optionalString(object, "pid") ?? "",
    auth: optionalString(object, "auth") ?? "",
    status: optionalString(object, "status") ?? "",
    note: optionalString(object, "note") ?? fallbackNote,
  };
}

export function parseWindow(raw: unknown, now = new Date()): WindowInput {
  const object = asObject(raw, "记录");
  const extra = Object.keys(object).filter((key) => !WINDOW_KEYS.has(key));
  if (extra.length > 0) throw new NoteError("bad-json", `不认识的字段: ${extra.join(", ")}`);
  const title = assertOneLine(optionalString(object, "title") ?? "", "标题");
  if (!title) throw new NoteError("usage", "标题不能为空");
  const dateText = optionalString(object, "date");
  const date = (dateText === undefined ? todayIso(now) : dateText).trim();
  if (!date) throw new NoteError("bad-date", "日期不能为空");
  const badDate = dateError(date);
  if (badDate) throw new NoteError("bad-date", badDate);
  const timeText = optionalString(object, "time");
  const timeGiven = timeText !== undefined;
  const time = assertTime(timeText === undefined ? nowTime(now) : timeText);
  const file = assertOneLine(optionalString(object, "file") ?? "", "记录路径");
  const experiment = assertOneLine(optionalString(object, "experiment") ?? "", "实验");
  const label = assertOneLine(optionalString(object, "label") ?? "", "产物名");
  const linkName = label || title;
  if (experiment && linkName.includes("|")) {
    throw new NoteError("bad-note", "挂到实验上的产物名不能含竖线");
  }
  return {
    title,
    date,
    time,
    branch: assertOneLine(optionalString(object, "branch") ?? "", "branch"),
    commit: assertOneLine(optionalString(object, "commit") ?? "", "commit"),
    strategy: assertOneLine(optionalString(object, "strategy") ?? "", "strategy"),
    result: assertOneLine(optionalString(object, "result") ?? "", "result"),
    file,
    timeGiven,
    experiment,
    label,
    sections: parseSections(object.sections),
    ledger: parseLedger(object.ledger, date, ""),
    appends: parseAppends(object.appends),
    preflight: parsePreflightInput(object.preflight),
  };
}
