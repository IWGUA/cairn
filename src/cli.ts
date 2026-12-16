#!/usr/bin/env bun
/** CLI 入口：参数解析、命令分发、退出码。 */

import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { getValue, hasFlag, parseArgs, type FlagSpec } from "./args.ts";
import { cmdEdit } from "./commands/edit.ts";
import { cmdConfig } from "./commands/config.ts";
import { cmdMcp } from "./commands/mcp.ts";
import { cmdImport } from "./commands/import.ts";
import { cmdInit, cmdCreate, cmdLog, cmdResolve, cmdVerdict } from "./commands/record.ts";
import { cmdCheck, cmdDoctor, cmdFrontier, cmdLs, cmdPath, cmdStats, cmdWhy } from "./commands/views.ts";
import { cmdBrief } from "./commands/brief.ts";
import { cmdRender } from "./commands/render.ts";
import type { Ctx } from "./commands/context.ts";
import { CairnError, errorMessage } from "./errors.ts";
import { Session } from "./session.ts";
import { DATA_DIR, Store } from "./store.ts";
import { maybeRefreshTreeAfterWrite } from "./tree-refresh.ts";
import { setColorEnabled } from "./ui.ts";
import { VERSION } from "./version.ts";

export { VERSION };

export interface IO {
  out(text: string): void;
  err(text: string): void;
}

function safeWrite(stream: { write(chunk: string): unknown }, text: string): void {
  try {
    stream.write(text);
  } catch (error) {
    // `cairn --help | head` 这类管道提前关闭是正常行为，不要吐堆栈。
    if ((error as NodeJS.ErrnoException).code === "EPIPE") process.exit(0);
    throw error;
  }
}

export const defaultIO: IO = {
  out: (text) => safeWrite(process.stdout, `${text}\n`),
  err: (text) => safeWrite(process.stderr, `${text}\n`),
};

const GLOBAL_FLAGS: FlagSpec = {
  root: "value",
  json: "bool",
  help: "bool",
  version: "bool",
  "no-color": "bool",
};

const FLAG_HELP: Record<string, string> = {
  root: "项目根目录（默认向上查找 .cairn/）",
  json: "输出 JSON",
  help: "显示帮助",
  version: "显示版本",
  "no-color": "关闭颜色",
  verdict: "判决: support / refute / inconclusive / blocked / open / untriaged",
  final: "定案（refute 定案必须带 conditions 与 evidence）",
  dir: "方向引用（可重复）",
  hyp: "假设引用（可重复）",
  from: "接续的实验（可重复）",
  against: "这次比的是哪次实验（可重复）。不是 --from：对照不是父节点",
  "against-remove": "edit 摘除对照实验（可重复）",
  "inspired-by": "看见谁才做的这次（实验或结论，可重复）。不是 --from：来源没有产出这次，也不改判决",
  "inspired-by-remove": "edit 摘除来源（可重复）",
  continues:
    "这次接着做谁（实验或结论，可重复）。不是 --from：接续是下次从上次长出来；接着做是上次还没做完，这次把同一条线拿起来。不改上次的判决，也不改 check 退出码",
  "continues-remove": "edit 摘除接着做（可重复）",
  replicates:
    "这次在复现谁（实验或结论，可重复）。不是 --from，也不是对照或来源：把那次主张再做一遍，不改判决，也不改 check 退出码",
  "replicates-remove": "edit 摘除复现（可重复）",
  uses:
    "这次用了谁的结果（实验或结论，可重复）。不是 --assumes：用过不是前提，对方作废也不重开，不改 check 退出码",
  "uses-remove": "edit 摘除用过（可重复）",
  "relies-on":
    "这次做工依靠谁的结果还成立（实验或结论，可重复）。不是 --assumes：依靠不是前提，对方作废也不重开，也不改 check 退出码。也不是 --uses：用过只说数字进了这次，依靠说对方不再成立时这次要重看",
  "relies-on-remove": "edit 摘除依靠（可重复）",
  gathers: "这条结论收进来的实验（可重复）。不是 --yields：汇总不是产出，不改判决",
  "gathers-remove": "edit 摘除汇总的实验（可重复）",
  objects:
    "这条结论还没回答的反对意见，指向提出它的实验（可重复）。不是 --supersedes：异议不把结论作废，也不改 check 退出码",
  "objects-remove": "edit 摘除异议（可重复）",
  generalizes:
    "这条结论把哪些已经写了范围的局部结果收得更宽（实验或结论，可重复）。不是 --supersedes，也不是 --gathers：对象不作废，退出码也不改。结论自己也要先写范围",
  "generalizes-remove": "edit 摘除收宽（可重复）",
  narrows:
    "这条结论把哪条更宽的主张收得更窄（实验或结论，可重复）。不是 --supersedes，也不是 --generalizes：对象不作废，退出码也不改。结论自己要先写范围；对象没写范围不是到处成立",
  "narrows-remove": "edit 摘除收窄（可重复）",
  withstands:
    "这条结论已经顶住的反证，指向那次实验（可重复）。不是 --objects：异议还没回答；顶住是反证还在，结论仍然成立。也不改 check 退出码",
  "withstands-remove": "edit 摘除顶住的反证（可重复）",
  "broken-by":
    "这条结论推翻旧结论时，打破旧结论的是哪次实验（可重复）。不是 --supersedes 本身，也不是 --objects 或 --withstands。不改 check 退出码。要先推翻一条旧结论",
  "broken-by-remove": "edit 摘除打破（可重复）",
  "rules-out":
    "这条还成立的结论旁边，哪次已经定案否定的实验是别再走的死路（可重复）。不是 --withstands：顶住是反证在质疑这条结论。也不是 --objects 或 --broken-by。不改 check 退出码。对象的范围不会被收成到处都不行",
  "rules-out-remove": "edit 摘除排除（可重复）",
  ran: "一次跑的存档，格式 状态@在哪|指针（可重复）。种子写成 状态@在哪|指针~seed，没写不是 seed 0。这一次的命令写成 状态@在哪|指针~~命令，没写不是空命令，也不是 method。这一次的产物目录写成 状态@在哪|指针~~~目录，没写不是空目录，也不是产物。这一次的数字不算写成 状态#原因。只记记录，不启动进程，也不改判决",
  "ran-remove": "edit 摘除一条跑的记录（可重复，须与写入时同一行）",
  artifact: "一份产物，格式 产物|指针（可重复）。不是 --evidence：只记文件在哪，不改判决",
  "artifact-remove": "edit 摘除一份产物（可重复，须与写入时同一行）",
  hits: "撞到的卡点（可重复；new:<标题> 新建）",
  yields: "产出的结论（可重复；new:<标题> 新建）",
  assumes: "依赖的前提结论（可重复）",
  conditions: "条件 轴=值（可重复）",
  evidence: "证据指针，如 runs://id / commit:sha / 路径:行（可重复）",
  method: "实验方法",
  result: "实验结果 / 不确定原因",
  commit: "提交号（也算一条证据）",
  bead: "beads issue id（字母/数字开头，只含字母、数字、点、下划线、连字符，如 bd-a1b2 或仓库前缀式 new_muse_1_3-bmk；只记录，不调用 bd）",
  "bead-bad": "ls 只列 bead 非空且不符合上述字符集的实验（不改节点，不调用 bd）",
  "hyp-remove": "edit 摘除假设引用（可重复）",
  "dir-remove": "edit 摘除方向引用（可重复）",
  of: "假设要解释的观察（实验或方向，可重复）。同级竞争解释，不是 --from 接续",
  "of-remove": "edit 摘除假设的观察引用（可重复）",
  "poison-by": "把实验标成测量不可信，指向说明原因的结论（可重复）。不改判决",
  "poison-reason": "测量为什么不可信。和 --poison-by 一起用",
  "poison-scope":
    "坏测量落在哪一段（一句）。不是结果的适用范围，不缩小「测量不可信」，也不改 check 退出码。空字符串等于没有；没写不等于坏测量到处都算数。只用于已经标成测量不可信的实验",
  "poison-clear": "去掉测量不可信标记。不改判决",
  "condition-changed": "ls 只列实验中记录条件与 config 默认任一轴不一致者（与 stats 的 conditionChanged 同口径）",
  "min-blocked": "frontier 只显示挡住实验数 ≥ N 的未解卡点（默认 0 = 全部；挡住 0 组在文本中折叠一行）",
  since: "frontier 只显示创建日期 ≥ 该日期（YYYY-MM-DD）的未解卡点",
  "date-bad": "ls 只列 date 不是合法公历日的节点（空日期不列，不改节点）",
  date: "日期 YYYY-MM-DD（默认今天）",
  id: "指定可读 id",
  alias: "别名（可重复）",
  body: "正文；--body - 从 stdin 读取",
  reopen: "定案否定的人写重开条件（一句）。空字符串等于没有；不改变 check 退出码",
  exit: "收尾标准（一句）：什么情况算这次做完。空字符串等于没有；不改判决，也不改 check 退出码",
  scope: "适用范围（一句）：这次结果或这条结论在哪一段成立。空字符串等于没有；不是条件轴，不改判决，也不改 check 退出码。没写不等于到处成立",
  confidence:
    "置信度 low/medium/high。结论在 fnd 时缺省 medium。实验不缺省：没写不等于 medium，也不改判决和 check 退出码；空字符串等于没写",
  goal: "方向目标",
  status: "状态（方向: active/paused/dead/done；卡点: open/resolved）",
  needs: "前置结论（可重复）",
  type: "卡点类型: mechanism/environment/resource/tooling/knowledge/unknown",
  by: "解掉卡点的节点（可重复）",
  supersedes: "被新结论推翻的旧结论（可重复）",
  kind: "按类型过滤",
  direction: "按方向过滤 / 渲染方向子图",
  sort: "排序: date / id / title",
  limit: "显示条数（0 = 全部）",
  blocker: "渲染卡点邻域",
  out: "Markdown 输出路径（- = stdout；Gitea/GitHub/Obsidian 可直接渲染）",
  name: "项目名",
  force: "重写 config.json；列表字段缩短时允许替换；init 时允许在已有上级库的子目录另建",
  title: "新标题（edit）",
  "conditions-append": "在现有 conditions 后追加",
  "evidence-append": "在现有 evidence 后追加",
  "hits-append": "在现有 hits 后追加",
  "yields-append": "在现有 yields 后追加",
  "assumes-append": "在现有 assumes 后追加",
  "fix-hints": "doctor 文本输出附带修复命令（只打印，不执行）",
  "dry-run": "只预览，不写文件",
};

interface CommandSpec {
  summary: string;
  usage: string;
  flags: FlagSpec;
}

const COMMANDS: Record<string, CommandSpec> = {
  init: {
    summary: "初始化 .cairn/",
    usage: "cairn init [--name 名称] [--force]",
    flags: { name: "value", force: "bool" },
  },
  check: {
    summary: "开工前查重（exit 3 = 定案否定，4 = 只有可重开的否定）",
    usage: "cairn check <关键词…>",
    flags: {},
  },
  log: {
    summary: "记录一次实验，可一步到定案",
    usage:
      'cairn log "<标题>" [--verdict …] [--final] [--reopen "<一句>"] [--exit "<一句>"] [--scope "<一句>"] [--confidence low|medium|high] [--of <观察>] [--hyp new:<解释>] [--against <实验>] [--inspired-by <实验或结论>] [--continues <实验或结论>] [--replicates <实验或结论>] [--uses <实验或结论>] [--relies-on <实验或结论>] [--ran 状态@在哪|指针~seed~~命令~~~目录] [--artifact 产物|指针] [--bead bd-…] [--hits …] [--yields …] …',
    flags: {
      verdict: "value",
      final: "bool",
      reopen: "value",
      exit: "value",
      scope: "value",
      confidence: "value",
      bead: "value",
      dir: "value",
      hyp: "value",
      from: "value",
      against: "value",
      "inspired-by": "value",
      continues: "value",
      replicates: "value",
      uses: "value",
      "relies-on": "value",
      ran: "value",
      artifact: "value",
      of: "value",
      hits: "value",
      yields: "value",
      assumes: "value",
      conditions: "value",
      evidence: "value",
      method: "value",
      result: "value",
      commit: "value",
      date: "value",
      id: "value",
      alias: "value",
      body: "value",
    },
  },
  verdict: {
    summary: "给已开实验定判决",
    usage: "cairn verdict <实验> <判决> [--final] [--reopen \"<一句>\"] [--bead bd-…] [--hits …] [--conditions …] [--evidence …]",
    flags: {
      final: "bool",
      reopen: "value",
      bead: "value",
      hits: "value",
      yields: "value",
      assumes: "value",
      conditions: "value",
      evidence: "value",
      method: "value",
      result: "value",
      commit: "value",
      body: "value",
      force: "bool",
      "conditions-append": "value",
      "evidence-append": "value",
      "hits-append": "value",
      "yields-append": "value",
      "assumes-append": "value",
    },
  },
  edit: {
    summary: "编辑节点（不改已定案 verdict）；可追加 evidence，可用 --hyp/--dir 事后补挂，可标测量不可信",
    usage:
      'cairn edit <id> [--title …] [--bead …] [--exit "<一句>"] [--scope "<一句>"] [--confidence low|medium|high] [--hyp …] [--dir …] [--of …] [--of-remove …] [--against …] [--against-remove …] [--inspired-by …] [--inspired-by-remove …] [--continues …] [--continues-remove …] [--replicates …] [--replicates-remove …] [--uses …] [--uses-remove …] [--relies-on …] [--relies-on-remove …] [--gathers …] [--gathers-remove …] [--objects …] [--objects-remove …] [--generalizes …] [--generalizes-remove …] [--narrows …] [--narrows-remove …] [--withstands …] [--withstands-remove …] [--broken-by …] [--broken-by-remove …] [--rules-out …] [--rules-out-remove …] [--ran …] [--ran-remove …] [--artifact …] [--artifact-remove …] [--poison-by …] [--poison-reason …] [--poison-scope "<一句>"] [--poison-clear] [--alias +a/−a …] [--status …] [--type …] [--conditions-append …]',
    flags: {
      title: "value",
      bead: "value",
      hyp: "value",
      "hyp-remove": "value",
      dir: "value",
      "dir-remove": "value",
      of: "value",
      "of-remove": "value",
      against: "value",
      "against-remove": "value",
      "inspired-by": "value",
      "inspired-by-remove": "value",
      continues: "value",
      "continues-remove": "value",
      replicates: "value",
      "replicates-remove": "value",
      uses: "value",
      "uses-remove": "value",
      "relies-on": "value",
      "relies-on-remove": "value",
      gathers: "value",
      "gathers-remove": "value",
      objects: "value",
      "objects-remove": "value",
      generalizes: "value",
      "generalizes-remove": "value",
      narrows: "value",
      "narrows-remove": "value",
      withstands: "value",
      "withstands-remove": "value",
      "broken-by": "value",
      "broken-by-remove": "value",
      "rules-out": "value",
      "rules-out-remove": "value",
      ran: "value",
      "ran-remove": "value",
      artifact: "value",
      "artifact-remove": "value",
      "poison-by": "value",
      "poison-reason": "value",
      "poison-scope": "value",
      "poison-clear": "bool",
      alias: "value",
      body: "value",
      goal: "value",
      status: "value",
      type: "value",
      result: "value",
      method: "value",
      exit: "value",
      scope: "value",
      confidence: "value",
      commit: "value",
      conditions: "value",
      "conditions-append": "value",
      evidence: "value",
      "evidence-append": "value",
      force: "bool",
    },
  },
  dir: {
    summary: "新建方向",
    usage: 'cairn dir "<标题>" [--goal …] [--status active|paused|dead|done] [--conditions …] [--needs …] [--hits …]',
    flags: {
      goal: "value",
      status: "value",
      conditions: "value",
      needs: "value",
      hits: "value",
      assumes: "value",
      date: "value",
      id: "value",
      alias: "value",
      body: "value",
    },
  },
  hyp: {
    summary: "新建假设",
    usage: 'cairn hyp "<标题>" [--dir …] [--of <观察>] [--conditions …]',
    flags: {
      dir: "value",
      of: "value",
      conditions: "value",
      date: "value",
      id: "value",
      alias: "value",
      body: "value",
    },
  },
  blk: {
    summary: "新建卡点",
    usage: 'cairn blk "<标题>" [--type …] [--conditions …]',
    flags: {
      type: "value",
      status: "value",
      conditions: "value",
      by: "value",
      date: "value",
      id: "value",
      alias: "value",
      body: "value",
    },
  },
  fnd: {
    summary: "新建结论",
    usage:
      'cairn fnd "<标题>" [--confidence high] [--scope "<一句>"] [--conditions …] [--evidence …] [--supersedes …] [--gathers <实验>] [--objects <实验>] [--generalizes <实验或结论>] [--narrows <实验或结论>] [--withstands <实验>] [--broken-by <实验>] [--rules-out <实验>]',
    flags: {
      confidence: "value",
      scope: "value",
      conditions: "value",
      evidence: "value",
      commit: "value",
      supersedes: "value",
      assumes: "value",
      gathers: "value",
      objects: "value",
      generalizes: "value",
      narrows: "value",
      withstands: "value",
      "broken-by": "value",
      "rules-out": "value",
      date: "value",
      id: "value",
      alias: "value",
      body: "value",
    },
  },
  resolve: {
    summary: "标记卡点已解，并列出可重开的实验/方向",
    usage: 'cairn resolve <卡点> --by <节点> [--by …]',
    flags: { by: "value" },
  },
  why: {
    summary: "证据链：判决从哪来、靠什么前提、挡在哪",
    usage: "cairn why <节点>",
    flags: {},
  },
  frontier: {
    summary: "当前前沿：立着的卡点、进行中、可重开、前提失效（--conditions：节点记录了该轴且值不一致时排除，未记录该轴不排除）",
    usage: "cairn frontier [--conditions ios=26.0] [--min-blocked N] [--since YYYY-MM-DD]",
    flags: { conditions: "value", "min-blocked": "value", since: "value" },
  },
  path: {
    summary: "起点到该节点的路线",
    usage: "cairn path <节点>",
    flags: {},
  },
  ls: {
    summary: "列表",
    usage:
      "cairn ls [--kind …] [--verdict …] [--status …] [--direction …] [--bead …] [--bead-bad] [--condition-changed] [--date-bad] [--sort date|id|title] [--limit N]",
    flags: {
      kind: "value",
      verdict: "value",
      status: "value",
      direction: "value",
      bead: "value",
      "bead-bad": "bool",
      "condition-changed": "bool",
      "date-bad": "bool",
      sort: "value",
      limit: "value",
    },
  },
  stats: {
    summary:
      "统计、覆盖率、疑似重复与健康问题；输出含 badDate（日期不是合法公历日的节点数）和 experimentsWithBead（记了 bead id 的实验数）",
    usage: "cairn stats",
    flags: {},
  },
  doctor: {
    summary: "健康检查：悬空引用、缺失证据、疑似重复；bad-date（日期不是合法公历日）与 bead-format（bead 不符合 id 字符集）只报 warning，不自动改节点；证据在本项目根缺失但在已注册根存在时报 evidence-relocated（唯一候选，warning）或 evidence-ambiguous（多根同名，error）",
    usage: "cairn doctor [--fix-hints]",
    flags: { "fix-hints": "bool" },
  },
  config: {
    summary:
      "读取 / 修改 .cairn/config.json（evidenceRoots、conditions、name、requireHypothesis、treeAutoRefresh、treeRefreshCommand）",
    usage: "cairn config get [键] | cairn config set <键> <值>",
    flags: {},
  },
  render: {
    summary: "导出 Mermaid 子图（可写成 Markdown 供 GUI 渲染）",
    usage: "cairn render [--direction <方向> | --blocker <卡点>] [--out <file.md>]",
    flags: { direction: "value", blocker: "value", out: "value" },
  },
  brief: {
    summary: "给新会话 / agent 的 ~1KB 前沿摘要",
    usage: "cairn brief [--limit 5]",
    flags: { limit: "value" },
  },
  import: {
    summary: "从 JSONL 回填为未判读实验；- 表示从标准输入读 JSONL；已有 id 跳过",
    usage: "cairn import <file.jsonl|->… [--dry-run]；- 表示从标准输入读 JSONL",
    flags: { "dry-run": "bool" },
  },
  mcp: {
    summary: "MCP stdio server：check / log / verdict / frontier / why / brief",
    usage: "cairn mcp [--root 项目根]",
    flags: {},
  },
};

function printTopHelp(io: IO): void {
  io.out("cairn — 探索路线图（两层属性图）");
  io.out("");
  io.out("用法:");
  io.out("  cairn <命令> [参数] [--root 项目根] [--json]");
  io.out("");
  io.out("命令:");
  const names = Object.keys(COMMANDS);
  const width = Math.max(...names.map((name) => name.length)) + 2;
  for (const name of names) {
    io.out(`  ${name.padEnd(width)}${COMMANDS[name]!.summary}`);
  }
  io.out("");
  io.out("判决: support 支持 | refute 否定 | inconclusive 不确定 | blocked 被卡住 | open 进行中 | untriaged 未判读");
  io.out("链接: --hits <卡点>；--hits \"new:<标题>\" 新建；--yields 同理");
  io.out("退出码: 0 无定案否定 | 3 命中定案否定 | 4 只命中可重开的否定 | 1 出错");
  io.out("");
  io.out("数据目录: .cairn/（随项目进 Git）；运行 cairn init 初始化。");
}

function printCommandHelp(name: string, spec: CommandSpec, io: IO): void {
  io.out(`cairn ${name} — ${spec.summary}`);
  io.out("");
  io.out("用法:");
  io.out(`  ${spec.usage}`);
  const flags = [...new Set([...Object.keys(spec.flags), ...Object.keys(GLOBAL_FLAGS)])];
  io.out("");
  io.out("选项:");
  for (const flag of flags) {
    const kind = spec.flags[flag] ?? GLOBAL_FLAGS[flag]!;
    const value = kind === "value" ? " <值>" : "";
    io.out(`  --${flag}${value}`.padEnd(26) + (FLAG_HELP[flag] ?? ""));
  }
}

/** 允许全局选项出现在命令前后；命令是第一个非全局选项 token。 */
function splitGlobalFlags(argv: readonly string[]): { globals: string[]; rest: string[] } {
  const globals: string[] = [];
  const rest: string[] = [];
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    const name = arg.startsWith("--") ? arg.slice(2).split("=")[0]! : "";
    if (name && GLOBAL_FLAGS[name]) {
      globals.push(arg);
      if (GLOBAL_FLAGS[name] === "value" && !arg.includes("=")) {
        const next = argv[index + 1];
        if (next !== undefined) {
          globals.push(next);
          index++;
        }
      }
    } else {
      rest.push(arg);
    }
  }
  return { globals, rest };
}

function reportError(error: unknown, json: boolean, io: IO): number {
  const cairn = error instanceof CairnError ? error : new CairnError("internal", errorMessage(error));
  if (json) {
    io.out(
      JSON.stringify(
        {
          ok: false,
          error: {
            code: cairn.code,
            message: cairn.message,
            ...(cairn.details !== undefined ? { details: cairn.details } : {}),
          },
        },
        null,
        2,
      ),
    );
  } else {
    io.err(`✗ ${cairn.message}`);
    if (process.env.CAIRN_DEBUG && error instanceof Error && error.stack) io.err(error.stack);
  }
  return cairn.exitCode;
}

export async function main(argv: readonly string[], io: IO = defaultIO): Promise<number> {
  let json = false;
  try {
    // 先扫描原始参数：即使后续参数解析失败，--json 也必须输出 JSON 错误。
    json = argv.includes("--json") || argv.some((arg) => arg.startsWith("--json="));
    if (argv[0] === "-h") {
      printTopHelp(io);
      return 0;
    }
    const { globals, rest } = splitGlobalFlags(argv);
    const commandName = rest[0];
    if (!commandName) {
      const globalArgs = parseArgs(globals, GLOBAL_FLAGS);
      if (hasFlag(globalArgs, "version")) {
        io.out(`cairn ${VERSION}`);
        return 0;
      }
      printTopHelp(io);
      return 0;
    }
    if (commandName === "help") {
      printTopHelp(io);
      return 0;
    }
    if (commandName === "version") {
      io.out(`cairn ${VERSION}`);
      return 0;
    }

    const spec = COMMANDS[commandName];
    if (!spec) {
      throw new CairnError("unknown-command", `未知命令: ${commandName}\n运行 cairn --help 查看命令列表`);
    }

    const args = parseArgs([...globals, ...rest.slice(1)], { ...GLOBAL_FLAGS, ...spec.flags });
    json = json || hasFlag(args, "json");
    if (json || hasFlag(args, "no-color") || process.env.NO_COLOR) setColorEnabled(false);
    if (hasFlag(args, "help")) {
      printCommandHelp(commandName, spec, io);
      return 0;
    }
    if (hasFlag(args, "version")) {
      io.out(`cairn ${VERSION}`);
      return 0;
    }

    const rootFlag = getValue(args, "root");
    if (commandName === "init") {
      const target = rootFlag ?? process.cwd();
      const absolute = resolve(target);
      const project = basename(absolute) === DATA_DIR ? dirname(absolute) : absolute;
      if (!hasFlag(args, "force") && !existsSync(join(project, DATA_DIR, "config.json"))) {
        // 与查找规则一致：只有 Git 仓库内向上能发现的上级库才阻止另建。
        // 没有 .git 时不把祖先目录（例如 /tmp/.cairn）当成当前项目。
        const enclosing = Store.findRoot(project);
        if (enclosing && enclosing !== project) {
          throw new CairnError(
            "enclosing-trail",
            `${project} 的上级已有 ${DATA_DIR}/（${enclosing}）。不在子目录另建一张图。用 --root ${enclosing}，或加 --force`,
          );
        }
      }
      const ctx = { args, json, out: io.out } as Omit<Ctx, "session">;
      return cmdInit(target, ctx);
    }
    if (commandName === "mcp") {
      return cmdMcp(io, rootFlag);
    }

    const root = Store.resolveProjectRoot(rootFlag);
    if (!root) {
      throw new CairnError(
        "not-initialized",
        `未找到 ${DATA_DIR}/。不跨项目向上查找：Git 仓库只找到最近的仓库根，没有 .git 时只看当前目录。在项目根运行，或使用 --root <项目根>`,
      );
    }

    let stdinText: string | undefined;
    if (getValue(args, "body") === "-" || (commandName === "import" && args.positionals.includes("-"))) {
      stdinText = await Bun.stdin.text();
    }

    const session = new Session(root);
    const ctx: Ctx = { session, args, json, out: io.out, ...(stdinText !== undefined ? { stdinText } : {}) };

    let code: number;
    switch (commandName) {
      case "check":
        code = cmdCheck(ctx);
        break;
      case "log":
        code = cmdLog(ctx);
        break;
      case "verdict":
        code = cmdVerdict(ctx);
        break;
      case "edit":
        code = cmdEdit(ctx);
        break;
      case "dir":
        code = cmdCreate(ctx, "direction");
        break;
      case "hyp":
        code = cmdCreate(ctx, "hypothesis");
        break;
      case "blk":
        code = cmdCreate(ctx, "blocker");
        break;
      case "fnd":
        code = cmdCreate(ctx, "finding");
        break;
      case "resolve":
        code = cmdResolve(ctx);
        break;
      case "why":
        code = cmdWhy(ctx);
        break;
      case "frontier":
        code = cmdFrontier(ctx);
        break;
      case "path":
        code = cmdPath(ctx);
        break;
      case "ls":
        code = cmdLs(ctx);
        break;
      case "stats":
        code = cmdStats(ctx);
        break;
      case "doctor":
        code = cmdDoctor(ctx);
        break;
      case "config":
        code = cmdConfig(ctx);
        break;
      case "render":
        code = cmdRender(ctx);
        break;
      case "brief":
        code = cmdBrief(ctx);
        break;
      case "import":
        code = cmdImport(ctx);
        break;
      default:
        throw new CairnError("unknown-command", `未知命令: ${commandName}`);
    }
    // 写命令成功后按 config opt-in 刷新 cairn-tree（失败只 warn，不改退出码）。
    if (code === 0) {
      maybeRefreshTreeAfterWrite(commandName, root, ctx.session.store.config, io, json);
    }
    return code;
  } catch (error) {
    return reportError(error, json, io);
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
