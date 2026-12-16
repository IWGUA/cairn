#!/usr/bin/env bun
/**
 * cairn-record：在项目里写实验记录、账本一行、调用方点名的追加。
 *
 * 独立于 cairn。不写 `.cairn/`，不改判决，也不改 check 的退出码。
 * 要挂到实验上时，落盘前只读那个节点；写完再子进程调用本机 `cairn edit --artifact`。那不是证据。
 * preflight 只读核对 manifest / prereg；gate 是调用方显式给的 shell 命令，不给不跑。
 */

import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  NOTE_SECTIONS,
  NoteError,
  SECTION_FLAGS,
  appendBlock,
  assertMarkdownFile,
  assertOneLine,
  assertSectionBody,
  assertTime,
  blankSections,
  dateError,
  defaultNotePath,
  insertLedgerRow,
  ledgerRow,
  noteRelativePath,
  nowTime,
  parsePreflightInput,
  parseWindow,
  readProjectFile,
  renderNote,
  sameDayNotes,
  todayIso,
  writeProjectFile,
  type AppendFields,
  type LedgerFields,
  type NoteFields,
  type NoteSection,
  type PreflightInput,
  type WindowInput,
} from "./note.ts";
import { runPreflight, type PreflightReport } from "./preflight.ts";

export interface IO {
  out(text: string): void;
  err(text: string): void;
}

function safeWrite(stream: { write(chunk: string): unknown }, text: string): void {
  try {
    stream.write(text);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPIPE") process.exit(0);
    throw error;
  }
}

export const defaultIO: IO = {
  out: (text) => safeWrite(process.stdout, `${text}\n`),
  err: (text) => safeWrite(process.stderr, `${text}\n`),
};

const VERSION: string = (() => {
  try {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      version?: unknown;
    };
    if (typeof pkg.version === "string" && pkg.version.trim()) return pkg.version;
  } catch {
    // 独立拷贝运行时没有仓库 package.json。
  }
  return "0.3.1";
})();

type FlagKind = "bool" | "value";
type FlagSpec = Record<string, FlagKind>;

interface ParsedArgs {
  positionals: string[];
  values: Map<string, string[]>;
  bools: Set<string>;
}

const OUTPUT_FLAGS: FlagSpec = {
  root: "value",
  "dry-run": "bool",
  force: "bool",
  json: "bool",
  help: "bool",
  version: "bool",
  "no-color": "bool",
};

const WRITE_FLAGS: FlagSpec = {
  ...OUTPUT_FLAGS,
  date: "value",
  time: "value",
  branch: "value",
  commit: "value",
  strategy: "value",
  result: "value",
  file: "value",
  label: "value",
  experiment: "value",
  setup: "value",
  numbers: "value",
  stages: "value",
  log: "value",
  progress: "value",
  reading: "value",
  stuck: "value",
  outputs: "value",
  checked: "value",
};

const LEDGER_FLAGS: FlagSpec = {
  ...OUTPUT_FLAGS,
  op: "value",
  file: "value",
  date: "value",
  span: "value",
  device: "value",
  runner: "value",
  pid: "value",
  auth: "value",
  status: "value",
  note: "value",
};

const PREFLIGHT_FLAGS: FlagSpec = {
  ...OUTPUT_FLAGS,
  manifest: "value",
  prereg: "value",
  gate: "value",
};

function parseArgs(argv: readonly string[], spec: FlagSpec): ParsedArgs {
  const positionals: string[] = [];
  const values = new Map<string, string[]>();
  const bools = new Set<string>();
  let stopped = false;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (stopped) {
      positionals.push(arg);
      continue;
    }
    if (arg === "--") {
      stopped = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const equals = arg.indexOf("=");
      const name = equals >= 0 ? arg.slice(2, equals) : arg.slice(2);
      const inline = equals >= 0 ? arg.slice(equals + 1) : undefined;
      const kind = spec[name];
      if (!kind) throw new NoteError("unknown-flag", `未知选项: --${name}`);
      if (kind === "bool") {
        if (inline !== undefined && inline !== "true") throw new NoteError("bad-flag", `--${name} 不接受值`);
        bools.add(name);
        continue;
      }
      let value = inline;
      if (value === undefined) {
        const next = argv[index + 1];
        if (next === undefined || (next.startsWith("--") && next !== "--")) {
          throw new NoteError("missing-value", `--${name} 需要一个值`);
        }
        value = next;
        index++;
      }
      const list = values.get(name);
      if (list) list.push(value);
      else values.set(name, [value]);
      continue;
    }
    if (arg.startsWith("-") && arg !== "-" && arg.length > 1) {
      throw new NoteError("unknown-flag", `未知选项: ${arg}（只支持 --flag 形式）`);
    }
    positionals.push(arg);
  }
  return { positionals, values, bools };
}

function last(args: ParsedArgs, name: string): string | undefined {
  return args.values.get(name)?.at(-1);
}

const WINDOW_EXAMPLE = `{
  "title": "窗108 落地门",
  "date": "2026-12-16",
  "time": "205539",
  "branch": "guava/new_muse_1.3-fork",
  "commit": "ac5c7566（可以有冒号）",
  "strategy": "同包续泵",
  "result": "INCONCLUSIVE（首样本即停）",
  "file": "",
  "experiment": "",
  "label": "",
  "sections": {
    "窗配置": "",
    "关键数字": "",
    "阶段表": "| 阶段 | 本窗 |\\n|---|---|\\n| trig | 0 |",
    "日志分析": "",
    "进展": "",
    "判决段": "不得判臂活或死",
    "阻塞点 / 未决问题": "",
    "产物行": "",
    "已核 / 未核": ""
  },
  "ledger": {
    "file": "doc/ledger.md",
    "op": "end",
    "span": "20:41–20:55",
    "device": "14,7/26.0",
    "runner": "probe.sh",
    "pid": "3010952",
    "auth": "L2 同机制",
    "status": "完成",
    "note": ""
  },
  "appends": [{ "file": "progress.md", "text": "窗108：不得判臂" }],
  "preflight": {
    "manifest": "freeze/113/manifest.txt",
    "prereg": "doc/ios26_research/window113-prereg-20261216.md",
    "gate": "bash m13n_gate_check_chain36.sh"
  }
}`;

function helpText(command?: string): string {
  const common = [
    "不改判决，也不改 check 的退出码。退出码只有 0 和 1。",
    "路径都由调用方给，命令不认 v18、progress、findings 的固定位置。",
    "带了实验 id 时，落盘前先确认 PATH 上有 cairn、该节点是实验。对不上就不写文件。",
    "写完再调用 cairn edit <id> --artifact。那是产物指针，不是证据。挂接失败会把这次写下的文件改回去。",
  ];
  if (command === "window") {
    return [
      "cairn-record window — 一次写下记录、账本一行和追加",
      "",
      "用法:",
      "  cairn-record window [--dry-run] [--force] [--json]",
      "  cairn-record window --json -          标准输入就是那份 JSON，- 不是标题",
      "",
      ...common,
      "",
      "time 缺省是现在的 HHMMSS。同一天同一标题已经有记录、又没给 time 和 file 时拒绝，避免账本多一行。--force 才另开一份。",
      "账本插在「日期」那张表的最后一行数据后面。表中间的空行不会把表切断。单元格里的竖线写成 \\|。",
      "preflight（可选）在任何写入前先跑：只读核对 manifest / prereg，gate 只在显式给出时执行。失败就零写入。",
      "",
      "JSON 范例（空字符串的键可以省略；不需要 preflight 就省略或写 null）:",
      WINDOW_EXAMPLE,
    ].join("\n");
  }
  if (command === "preflight") {
    return [
      "cairn-record preflight — 写入前只读核对 manifest / prereg（可选 gate）",
      "",
      "用法:",
      "  cairn-record preflight --manifest <相对路径> --prereg <相对路径> [--gate <shell命令>] [--json]",
      "  cairn-record preflight --json -          标准输入读 JSON：{ manifest, prereg, gate? }",
      "",
      "只读检查，不写文件、不改图、不改判决。退出码只有 0 和 1。",
      "manifest / prereg 必须是项目根内相对路径、文件存在，不能逃出项目根，也不能落在 .cairn/ 下。",
      "manifest 每个非空行是 \"<32位hex md5>   <相对路径>\"（空白分隔）；逐行核对文件存在且 md5 一致。",
      "prereg 必须出现在 manifest 里且 md5 匹配。",
      "gate 是调用方显式提供的 shell 命令，在项目根用 sh -c 执行；只在显式给出、且前面检查都通过时执行。不给不跑。",
      "",
      "JSON 输入范例:",
      `{ "manifest": "freeze/113/manifest.txt", "prereg": "doc/ios26_research/window113-prereg-20261216.md", "gate": "bash m13n_gate_check_chain36.sh" }`,
    ].join("\n");
  }
  if (command === "write") {
    const sectionLines = NOTE_SECTIONS.map((name) => `  --${SECTION_FLAGS[name].padEnd(12)}${name}`).join("\n");
    return [
      "cairn-record write — 只写记录文件",
      "",
      "用法:",
      '  cairn-record write "<标题>" [--date YYYY-MM-DD] [--time HHMMSS] [--file 路径]',
      "    [--branch …] [--commit …] [--strategy …] [--result …]",
      "    [--experiment <id>] [--label <名字>] [--dry-run] [--force]",
      "  cairn-record write --json -          长正文走这份 JSON，不要塞进参数",
      "",
      ...common,
      "write 不写账本、不写追加。那两样用 window。",
      "",
      "章节（缺的也会写出标题）:",
      sectionLines,
    ].join("\n");
  }
  if (command === "ledger") {
    return [
      "cairn-record ledger — 只在账本表末尾加一行",
      "",
      "用法:",
      "  cairn-record ledger --op start|end --file <路径> --span <时段>",
      "    [--date YYYY-MM-DD] [--device …] [--runner …] [--pid …] [--auth …] [--status …] [--note …]",
      "  cairn-record ledger --json -",
      "",
      "不改旧行。空单元格写「未记录」。start 没写状态时用「进行中」。end 必须自己写状态。",
      "插在「日期」表最后一行数据后面，空行不断开这张表。竖线写成 \\|。",
      "同一行已经在表里就不再加。",
      "",
      "JSON 范例:",
      `{ "file": "doc/ledger.md", "op": "end", "date": "2026-12-16", "span": "20:41–20:55", "device": "14,7/26.0", "runner": "probe.sh", "pid": "3010952", "auth": "L2 同机制", "status": "完成", "note": "test_records/w.md" }`,
    ].join("\n");
  }
  return [
    "cairn-record — 写实验记录（不是 cairn 的子命令）",
    "",
    ...common,
    "",
    "用法:",
    "  cairn-record window [--json -]          标准输入一份 JSON。cairn-record window --help 看范例",
    '  cairn-record write "<标题>"             只写记录。长正文用 --json -',
    "  cairn-record ledger --op start|end --file <路径>",
    "  cairn-record preflight --manifest <相对路径> --prereg <相对路径> [--gate <shell命令>]",
    "",
    "各子命令的旗标和范例：cairn-record <命令> --help",
  ].join("\n");
}

function report(error: unknown, json: boolean, io: IO): number {
  const note =
    error instanceof NoteError
      ? error
      : new NoteError("internal", error instanceof Error ? error.message : String(error));
  if (json) {
    io.out(
      JSON.stringify(
        {
          ok: false,
          error: {
            code: note.code,
            message: note.message,
            ...(note.details !== undefined ? { details: note.details } : {}),
          },
        },
        null,
        2,
      ),
    );
  } else {
    io.err(`✗ ${note.message}`);
  }
  return 1;
}

/** `--json -` 或 `--json <文件>` 是输入。单独的 `--json` 留给输出。 */
function splitJsonInput(argv: readonly string[]): { rest: string[]; jsonIn?: string } {
  const rest: string[] = [];
  let jsonIn: string | undefined;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (arg === "--json") {
      const next = argv[index + 1];
      if (next !== undefined && !next.startsWith("--")) {
        if (jsonIn !== undefined) throw new NoteError("bad-json", "--json 只能指定一份输入");
        jsonIn = next;
        index++;
        continue;
      }
    }
    if (arg.startsWith("--json=")) {
      const value = arg.slice("--json=".length);
      if (value && value !== "true") {
        if (jsonIn !== undefined) throw new NoteError("bad-json", "--json 只能指定一份输入");
        jsonIn = value;
        continue;
      }
    }
    rest.push(arg);
  }
  return { rest, ...(jsonIn !== undefined ? { jsonIn } : {}) };
}

async function readJsonText(source: string, stdinText: string | undefined): Promise<string> {
  if (source === "-") {
    if (stdinText !== undefined) return stdinText;
    return Bun.stdin.text();
  }
  try {
    return readFileSync(source, "utf8");
  } catch (error) {
    throw new NoteError("bad-json", `读不到 JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function parseJson(text: string): unknown {
  if (!text.trim()) throw new NoteError("bad-json", "没有读到 JSON");
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new NoteError("bad-json", `JSON 读不下来: ${error instanceof Error ? error.message : String(error)}`);
  }
}

interface FilePlan {
  relative: string;
  before: string | null;
  after: string;
  preview?: string;
}

function planRecord(root: string, input: WindowInput, force: boolean): { relative: string; markdown: string; plan: FilePlan } {
  const relativePath = input.file ? noteRelativePath(root, input.file) : defaultNotePath(input.date, input.time, input.title);
  assertMarkdownFile(relativePath);
  const fields: NoteFields = {
    title: input.title,
    date: input.date,
    branch: input.branch,
    commit: input.commit,
    strategy: input.strategy,
    result: input.result,
    sections: input.sections,
  };
  const markdown = renderNote(fields, relativePath);
  if (!input.file && !input.timeGiven && !force) {
    const found = sameDayNotes(root, input.date, input.title, relativePath);
    if (found.length > 0) {
      throw new NoteError(
        "note-exists",
        `同一天同一标题已有记录: ${found.join("、")}。缺省时间会另开一份，账本也会多一行。要另写请给出 time 或 file，或加 --force；要改已有的那份请把 file 指过去。`,
      );
    }
  }
  const before = readProjectFile(root, relativePath);
  if (before !== null && before !== markdown && !force) {
    throw new NoteError("note-exists", `记录已存在: ${relativePath}。内容相同可以再写；要覆盖加 --force`);
  }
  return { relative: relativePath, markdown, plan: { relative: relativePath, before, after: markdown } };
}

function planLedger(root: string, fields: LedgerFields, recordPath: string): FilePlan {
  const relativePath = noteRelativePath(root, fields.file);
  if (!relativePath) throw new NoteError("bad-ledger", "账本要写文件路径");
  if (relativePath === recordPath) throw new NoteError("bad-ledger", "账本不能写进记录文件本身");
  const note = fields.note.trim() || recordPath || "";
  const row = ledgerRow({ ...fields, note });
  const before = readProjectFile(root, relativePath);
  const inserted = insertLedgerRow(before ?? "", row);
  return { relative: relativePath, before, after: inserted.text };
}

function planAppend(root: string, item: AppendFields, occupied: readonly string[], current: string | null): FilePlan {
  const relativePath = noteRelativePath(root, item.file);
  if (!relativePath) throw new NoteError("bad-append", "追加要写文件路径");
  if (occupied.includes(relativePath)) throw new NoteError("bad-append", `追加不要写进 ${relativePath}`);
  const before = current ?? readProjectFile(root, relativePath);
  const appended = appendBlock(before ?? "", item.text);
  return { relative: relativePath, before, after: appended.text, preview: item.text };
}

function changed(plan: FilePlan): boolean {
  return (plan.before ?? "") !== plan.after;
}

interface WrittenFile {
  relative: string;
  before: string | null;
}

function restoreFile(root: string, item: WrittenFile): void {
  const absolute = join(root, ...item.relative.split("/"));
  if (item.before === null) {
    if (existsSync(absolute)) unlinkSync(absolute);
    return;
  }
  writeProjectFile(root, item.relative, item.before);
}

function rollback(root: string, written: readonly WrittenFile[]): { restored: string[]; left: string[] } {
  const restored: string[] = [];
  const left: string[] = [];
  for (const item of [...written].reverse()) {
    try {
      restoreFile(root, item);
      restored.push(item.relative);
    } catch {
      left.push(item.relative);
    }
  }
  return { restored, left };
}

function commit(root: string, plans: readonly FilePlan[], dryRun: boolean): WrittenFile[] {
  if (dryRun) return [];
  const written: WrittenFile[] = [];
  const seen = new Set<string>();
  try {
    for (const plan of plans) {
      if (seen.has(plan.relative)) continue;
      seen.add(plan.relative);
      const last = [...plans].reverse().find((item) => item.relative === plan.relative)!;
      if ((last.before ?? "") === last.after) continue;
      writeProjectFile(root, last.relative, last.after);
      written.push({ relative: last.relative, before: last.before });
    }
  } catch (error) {
    const undone = rollback(root, written);
    const reason = error instanceof Error ? error.message : String(error);
    const left = undone.left.length > 0 ? ` 没能改回: ${undone.left.join("、")}。` : "";
    throw new NoteError(
      "write-failed",
      `写入中断，已改回：${undone.restored.join("、") || "无"}。${reason}${left}`,
      { rolledBack: undone.restored, left: undone.left },
    );
  }
  return written;
}

/** 按当前 PATH 找。不用 Bun.which：它记住进程启动时的 PATH。 */
function findCairn(): string | null {
  const override = process.env.CAIRN_BIN?.trim();
  if (override) return override;
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (!dir) continue;
    const candidate = join(dir, "cairn");
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function experimentKind(root: string, id: string): string | null {
  if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new NoteError("bad-note", `实验 id 不合法: ${id}`);
  const text = readProjectFile(root, `.cairn/nodes/${id}.md`);
  if (text === null) return null;
  const fence = text.indexOf("\n---", text.startsWith("---") ? 3 : 0);
  const head = fence >= 0 ? text.slice(0, fence) : text;
  const match = head.match(/^kind:\s*"?([A-Za-z]+)"?\s*$/m);
  return match?.[1] ?? "";
}

/** 落盘前只读确认。对不上就不写记录、账本和追加。 */
function assertCanLink(root: string, experiment: string): void {
  if (!findCairn()) {
    throw new NoteError("link-failed", `还没写文件。PATH 上没有 cairn，实验 ${experiment} 挂不上`);
  }
  const kind = experimentKind(root, experiment);
  if (kind === null) throw new NoteError("link-failed", `还没写文件。没有实验 ${experiment}`);
  if (kind !== "experiment") {
    throw new NoteError("link-failed", `还没写文件。${experiment} 不是实验（${kind || "读不到类型"}）`);
  }
}

function linkArtifact(root: string, experiment: string, label: string, relativePath: string): void {
  const bin = findCairn();
  if (!bin) throw new NoteError("link-failed", `PATH 上没有 cairn`);
  const proc = Bun.spawnSync({
    cmd: [bin, "edit", experiment, "--artifact", `${label}|${relativePath}`, "--root", root],
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  if ((proc.exitCode ?? 1) !== 0) {
    const detail = (proc.stderr.toString() || proc.stdout.toString()).trim().split("\n").filter(Boolean).at(-1) ?? "cairn edit 失败";
    throw new NoteError("link-failed", detail);
  }
}

interface RunSummary {
  ok: true;
  command: "window" | "write" | "ledger";
  dryRun: boolean;
  record: { relative: string; created: boolean; markdown?: string } | null;
  ledger: { relative: string; appended: boolean; row: string } | null;
  appends: Array<{ relative: string; appended: boolean; text?: string }>;
  link: { experiment: string; artifact: string; linked: boolean } | null;
}

function printPreflight(report: PreflightReport, json: boolean, io: IO): void {
  if (json) {
    io.out(JSON.stringify(report, null, 2));
    return;
  }
  if (report.ok) {
    const gate = report.gate?.ran ? ` · gate exit ${report.gate.exitCode}` : "";
    io.out(
      `✓ preflight 通过：manifest ${report.manifest}（${report.verified}/${report.entries} 项）· prereg ${report.prereg}${gate}`,
    );
    return;
  }
  io.out(`✗ preflight 没通过（${report.failures.length} 项）`);
  for (const failure of report.failures) io.out(`  - [${failure.code}] ${failure.message}`);
}

function printSummary(io: IO, json: boolean, summary: RunSummary): void {
  if (json) {
    io.out(JSON.stringify(summary, null, 2));
    return;
  }
  if (summary.record) {
    const verb = summary.dryRun ? "将写" : summary.record.created ? "已写" : "未改";
    io.out(`${verb} ${summary.record.relative}`);
    if (summary.dryRun && summary.record.markdown) {
      io.out(summary.record.markdown.trimEnd());
    }
  }
  if (summary.ledger) {
    const verb = summary.dryRun ? "将追加账本" : summary.ledger.appended ? "已追加账本" : "账本已有";
    io.out(`${verb} ${summary.ledger.relative}`);
    io.out(summary.ledger.row);
  }
  for (const item of summary.appends) {
    const verb = summary.dryRun ? "将追加" : item.appended ? "已追加" : "追加已在";
    io.out(`${verb} ${item.relative}`);
    if (summary.dryRun && item.text) io.out(item.text.trimEnd());
  }
  if (summary.link) {
    io.out(
      summary.dryRun
        ? `将挂 ${summary.link.experiment}：${summary.link.artifact}（产物，不是证据）`
        : `已挂 ${summary.link.experiment}：${summary.link.artifact}（产物，不是证据，不改判决）`,
    );
  }
}

function finish(
  root: string,
  command: RunSummary["command"],
  dryRun: boolean,
  json: boolean,
  io: IO,
  record: { relative: string; markdown: string; plan: FilePlan } | null,
  ledger: { plan: FilePlan; row: string } | null,
  appends: FilePlan[],
  link: { experiment: string; label: string } | null,
): number {
  const plans = [record?.plan, ledger?.plan, ...appends].filter((item): item is FilePlan => item !== undefined);
  if (link) assertCanLink(root, link.experiment);
  const written = commit(root, plans, dryRun);
  if (!dryRun && link && record) {
    try {
      linkArtifact(root, link.experiment, link.label, record.relative);
    } catch (error) {
      const undone = rollback(root, written);
      const detail = error instanceof Error ? error.message : String(error);
      const left = undone.left.length > 0 ? ` 没能改回: ${undone.left.join("、")}。` : "";
      throw new NoteError(
        "link-failed",
        `挂到实验 ${link.experiment} 失败：${detail}。这次写过的文件已改回：${undone.restored.join("、") || "无"}。${left}`,
        { rolledBack: undone.restored, left: undone.left },
      );
    }
  }
  const summary: RunSummary = {
    ok: true,
    command,
    dryRun,
    record: record
      ? {
          relative: record.relative,
          created: changed(record.plan),
          ...(dryRun ? { markdown: record.markdown } : {}),
        }
      : null,
    ledger: ledger
      ? { relative: ledger.plan.relative, appended: changed(ledger.plan), row: ledger.row }
      : null,
    appends: appends.map((plan) => ({
      relative: plan.relative,
      appended: changed(plan),
      ...(dryRun && plan.preview ? { text: plan.preview } : {}),
    })),
    link: link ? { experiment: link.experiment, artifact: `${link.label}|${record?.relative ?? ""}`, linked: !dryRun } : null,
  };
  printSummary(io, json, summary);
  return 0;
}

function rootOf(args: ParsedArgs): string {
  return resolve(last(args, "root") ?? process.cwd());
}

function flagWindow(args: ParsedArgs, now: Date): WindowInput {
  const title = assertOneLine(args.positionals.join(" ").trim(), "标题");
  if (!title) throw new NoteError("usage", '用法: cairn-record write "<标题>"');
  const dateText = last(args, "date");
  const date = (dateText === undefined ? todayIso(now) : dateText).trim();
  if (!date) throw new NoteError("bad-date", "日期不能为空");
  const badDate = dateError(date);
  if (badDate) throw new NoteError("bad-date", badDate);
  const timeText = last(args, "time");
  const time = assertTime(timeText === undefined ? nowTime(now) : timeText);
  const sections = blankSections();
  for (const name of NOTE_SECTIONS) {
    const value = last(args, SECTION_FLAGS[name]);
    if (value !== undefined) sections[name] = assertSectionBody(value);
  }
  const experiment = assertOneLine(last(args, "experiment") ?? "", "实验");
  const label = assertOneLine(last(args, "label") ?? "", "产物名");
  const linkName = label || title;
  if (experiment && linkName.includes("|")) throw new NoteError("bad-note", "挂到实验上的产物名不能含竖线");
  return {
    title,
    date,
    time,
    branch: assertOneLine(last(args, "branch") ?? "", "branch"),
    commit: assertOneLine(last(args, "commit") ?? "", "commit"),
    strategy: assertOneLine(last(args, "strategy") ?? "", "strategy"),
    result: assertOneLine(last(args, "result") ?? "", "result"),
    file: assertOneLine(last(args, "file") ?? "", "记录路径"),
    timeGiven: timeText !== undefined,
    experiment,
    label,
    sections,
    ledger: null,
    appends: [],
    preflight: null,
  };
}

function flagLedger(args: ParsedArgs, now: Date): LedgerFields {
  const op = (last(args, "op") ?? "").trim();
  if (op !== "start" && op !== "end") throw new NoteError("usage", "用法: cairn-record ledger --op start|end --file <路径>");
  const dateText = last(args, "date");
  const date = (dateText === undefined ? todayIso(now) : dateText).trim();
  return {
    file: assertOneLine(last(args, "file") ?? "", "账本路径"),
    op,
    date,
    span: last(args, "span") ?? "",
    device: last(args, "device") ?? "",
    runner: last(args, "runner") ?? "",
    pid: last(args, "pid") ?? "",
    auth: last(args, "auth") ?? "",
    status: last(args, "status") ?? "",
    note: last(args, "note") ?? "",
  };
}

const WRITE_VALUE_FLAGS = [
  "date",
  "time",
  "branch",
  "commit",
  "strategy",
  "result",
  "file",
  "label",
  "experiment",
  "setup",
  "numbers",
  "stages",
  "log",
  "progress",
  "reading",
  "stuck",
  "outputs",
  "checked",
];

function assertNoWriteFlags(args: ParsedArgs): void {
  const used = WRITE_VALUE_FLAGS.filter((name) => args.values.has(name));
  if (used.length > 0) throw new NoteError("usage", `已经用 --json 读入了，不要再写 --${used[0]}`);
}

function runWindow(root: string, input: WindowInput, dryRun: boolean, force: boolean, json: boolean, io: IO): number {
  if (input.preflight) {
    const report = runPreflight(root, input.preflight);
    if (!report.ok) {
      const detail = report.failures.map((failure) => `[${failure.code}] ${failure.message}`).join("；");
      throw new NoteError("preflight-failed", `preflight 没通过，没有写任何文件：${detail}`, { preflight: report });
    }
  }
  const record = planRecord(root, input, force);
  const ledgerFields = input.ledger
    ? { ...input.ledger, note: input.ledger.note.trim() || record.relative }
    : null;
  const ledger = ledgerFields
    ? { plan: planLedger(root, ledgerFields, record.relative), row: ledgerRow({ ...ledgerFields, note: ledgerFields.note }) }
    : null;
  const occupied = [record.relative, ledger?.plan.relative].filter((item): item is string => Boolean(item));
  const appends: FilePlan[] = [];
  const staged = new Map<string, string | null>();
  for (const item of input.appends) {
    const relativePath = noteRelativePath(root, item.file);
    const current = staged.has(relativePath) ? staged.get(relativePath)! : null;
    const plan = planAppend(root, item, occupied, staged.has(relativePath) ? current : null);
    staged.set(plan.relative, plan.after);
    const earlier = appends.find((have) => have.relative === plan.relative);
    appends.push({ ...plan, before: earlier ? earlier.before : plan.before });
  }
  if (input.experiment && record.relative.includes("|")) {
    throw new NoteError("bad-note", "记录路径含竖线，挂不到产物上");
  }
  const link = input.experiment ? { experiment: input.experiment, label: input.label || input.title } : null;
  return finish(root, "window", dryRun, json, io, record, ledger, appends, link);
}

function ledgerOnly(root: string, fields: LedgerFields, dryRun: boolean, json: boolean, io: IO): number {
  const plan = planLedger(root, fields, "");
  const row = ledgerRow(fields);
  return finish(root, "ledger", dryRun, json, io, null, { plan, row }, [], null);
}

const VALUE_FLAGS = new Set([
  "root",
  "date",
  "time",
  "branch",
  "commit",
  "strategy",
  "result",
  "file",
  "label",
  "experiment",
  "setup",
  "numbers",
  "stages",
  "log",
  "progress",
  "reading",
  "stuck",
  "outputs",
  "checked",
  "op",
  "span",
  "device",
  "runner",
  "pid",
  "auth",
  "status",
  "note",
  "manifest",
  "prereg",
  "gate",
]);

/** 子命令可以写在全局选项后面，和 cairn 一样。`--json -` 仍是输入，不把后面的子命令吃掉。 */
function splitCommand(argv: readonly string[]): { command?: string; rest: string[] } {
  const rest: string[] = [];
  let command: string | undefined;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (arg === "--") {
      rest.push(...argv.slice(index));
      break;
    }
    if (arg.startsWith("--")) {
      rest.push(arg);
      const equals = arg.indexOf("=");
      const name = equals >= 0 ? arg.slice(2, equals) : arg.slice(2);
      if (equals >= 0 || !VALUE_FLAGS.has(name) && name !== "json") continue;
      const next = argv[index + 1];
      if (next === undefined) continue;
      if (name === "json") {
        if (next === "-" || next.endsWith(".json") || next.includes("/")) {
          rest.push(next);
          index++;
        }
        continue;
      }
      rest.push(next);
      index++;
      continue;
    }
    if (!command && !arg.startsWith("-")) {
      command = arg;
      continue;
    }
    rest.push(arg);
  }
  return { rest, ...(command !== undefined ? { command } : {}) };
}

export async function main(argv: readonly string[], io: IO = defaultIO, stdinText?: string): Promise<number> {
  let json = argv.includes("--json") || argv.some((arg) => arg.startsWith("--json="));
  try {
    const split = splitCommand(argv);
    const command = split.command;
    const argsAfter = split.rest;
    if (!command && (argsAfter.includes("--version") || argsAfter.includes("version"))) {
      io.out(`cairn-record ${VERSION}`);
      return 0;
    }
    if (!command || command === "help" || command === "--help" || command === "-h") {
      io.out(helpText());
      return 0;
    }
    if (command === "version" || command === "--version") {
      io.out(`cairn-record ${VERSION}`);
      return 0;
    }
    const now = new Date();
    if (command === "window") {
      const inputSplit = splitJsonInput(argsAfter);
      const args = parseArgs(inputSplit.rest, OUTPUT_FLAGS);
      json = args.bools.has("json") || inputSplit.jsonIn !== undefined;
      if (args.bools.has("help")) {
        io.out(helpText("window"));
        return 0;
      }
      if (args.bools.has("version")) {
        io.out(`cairn-record ${VERSION}`);
        return 0;
      }
      if (args.positionals.length > 0) throw new NoteError("usage", "window 只从标准输入读 JSON，不收标题");
      const text =
        inputSplit.jsonIn !== undefined
          ? await readJsonText(inputSplit.jsonIn, stdinText)
          : stdinText !== undefined
            ? stdinText
            : await Bun.stdin.text();
      const input = parseWindow(parseJson(text), now);
      return runWindow(rootOf(args), input, args.bools.has("dry-run"), args.bools.has("force"), json, io);
    }
    if (command === "write") {
      const inputSplit = splitJsonInput(argsAfter);
      const args = parseArgs(inputSplit.rest, WRITE_FLAGS);
      json = args.bools.has("json");
      if (args.bools.has("help")) {
        io.out(helpText("write"));
        return 0;
      }
      let input: WindowInput;
      if (inputSplit.jsonIn !== undefined) {
        assertNoWriteFlags(args);
        input = parseWindow(parseJson(await readJsonText(inputSplit.jsonIn, stdinText)), now);
        if (input.ledger || input.appends.length > 0) {
          throw new NoteError("usage", "write 只写记录。账本和追加用 window");
        }
        const positional = assertOneLine(args.positionals.join(" ").trim(), "标题");
        if (positional) input = { ...input, title: positional };
      } else {
        input = flagWindow(args, now);
      }
      return runWindow(rootOf(args), input, args.bools.has("dry-run"), args.bools.has("force"), json, io);
    }
    if (command === "ledger") {
      const inputSplit = splitJsonInput(argsAfter);
      const args = parseArgs(inputSplit.rest, LEDGER_FLAGS);
      json = args.bools.has("json");
      if (args.bools.has("help")) {
        io.out(helpText("ledger"));
        return 0;
      }
      let fields: LedgerFields;
      if (inputSplit.jsonIn !== undefined) {
        const used = ["op", "file", "date", "span", "device", "runner", "pid", "auth", "status", "note"].filter((name) =>
          args.values.has(name),
        );
        if (used.length > 0) throw new NoteError("usage", `已经用 --json 读入了，不要再写 --${used[0]}`);
        const raw = parseJson(await readJsonText(inputSplit.jsonIn, stdinText));
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new NoteError("bad-json", "账本必须是 JSON 对象");
        const object = raw as Record<string, unknown>;
        const wrapped = object.ledger && typeof object.ledger === "object" ? object.ledger : object;
        const input = parseWindow(
          {
            title: "账本",
            date: typeof (wrapped as { date?: unknown }).date === "string" ? (wrapped as { date: string }).date : todayIso(now),
            ledger: wrapped,
          },
          now,
        );
        if (!input.ledger) throw new NoteError("bad-ledger", "账本要写文件路径");
        fields = input.ledger;
      } else {
        fields = flagLedger(args, now);
      }
      return ledgerOnly(rootOf(args), fields, args.bools.has("dry-run"), json, io);
    }
    if (command === "preflight") {
      const inputSplit = splitJsonInput(argsAfter);
      const args = parseArgs(inputSplit.rest, PREFLIGHT_FLAGS);
      json = args.bools.has("json") || inputSplit.jsonIn !== undefined;
      if (args.bools.has("help")) {
        io.out(helpText("preflight"));
        return 0;
      }
      if (args.bools.has("version")) {
        io.out(`cairn-record ${VERSION}`);
        return 0;
      }
      if (args.positionals.length > 0) throw new NoteError("usage", "preflight 不收位置参数");
      let input: PreflightInput;
      if (inputSplit.jsonIn !== undefined) {
        const used = ["manifest", "prereg", "gate"].filter((name) => args.values.has(name));
        if (used.length > 0) throw new NoteError("usage", `已经用 --json 读入了，不要再写 --${used[0]}`);
        const raw = parseJson(await readJsonText(inputSplit.jsonIn, stdinText));
        const parsed = parsePreflightInput(raw);
        if (!parsed) throw new NoteError("bad-json", "preflight 需要 JSON 对象");
        input = parsed;
      } else {
        input = {
          manifest: last(args, "manifest") ?? "",
          prereg: last(args, "prereg") ?? "",
          gate: last(args, "gate") ?? "",
        };
      }
      const report = runPreflight(rootOf(args), input);
      printPreflight(report, json, io);
      return report.ok ? 0 : 1;
    }
    throw new NoteError("unknown-command", `未知命令: ${command}\n运行 cairn-record --help 查看命令`);
  } catch (error) {
    return report(error, json, io);
  }
}

if (import.meta.main) {
  const ignoreBrokenPipe = (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE") process.exit(0);
  };
  process.stdout.on("error", ignoreBrokenPipe);
  process.stderr.on("error", ignoreBrokenPipe);
  process.exitCode = await main(Bun.argv.slice(2));
}
