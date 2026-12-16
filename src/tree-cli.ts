#!/usr/bin/env bun
/**
 * cairn-tree CLI：所在项目 .cairn/ → thesis-tree 单亲树。
 *
 * 独立实现：只读所在项目的 `.cairn/nodes/*.md` 并生成当前开发进度树；
 * 不 import cairn 的 Session / Store / Graph / model。写 `.cairn/` 只有两条显式路径：
 * `add` 以子进程调用本机 `cairn dir` 建方向；`plan`/`unplan`（含 `add --plan`）只在
 * 方向节点 frontmatter 增删一行 `plan: true`（cairn 把未识别字段原样保留在 extra 里）。
 * 有 `plan: true` 标记时，默认视图只导出这个「开发计划方向」的文件夹。
 * 默认落点：<项目根>/cairn-tree/Research Tree/ 整个 cairn-tree/ 当 Obsidian vault 打开。
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_NODE_FOLDER,
  DEFAULT_VAULT_DIR,
  TREE_DATA_DIR,
  TreeError,
  errorMessage,
  isPlanDirection,
  RECENT_FINISHED_EXPERIMENTS,
  loadTreeGraph,
  defaultTreeOutDir,
  defaultVaultDir,
  exportTree,
  resolveTreeProjectRoot,
  setPlanMarker,
  type DirectionNode,
  type TreeGraph,
  type TreeSummary,
} from "./tree.ts";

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
    // 独立拷贝运行时没有仓库 package.json 时用内置版本。
  }
  return "0.3.0";
})();

// ---------------------------------------------------------------------------
// 本地参数解析（与 cairn args.ts 语义一致的子集：--flag value / --flag=value / --bool）
// ---------------------------------------------------------------------------

type FlagKind = "bool" | "value";
type FlagSpec = Record<string, FlagKind>;

interface ParsedArgs {
  positionals: string[];
  values: Map<string, string[]>;
  bools: Set<string>;
}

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
      if (!kind) throw new TreeError("unknown-flag", `未知选项: --${name}`);
      if (kind === "bool") {
        if (inline !== undefined) throw new TreeError("bad-flag", `--${name} 不接受值`);
        bools.add(name);
        continue;
      }
      let value = inline;
      if (value === undefined) {
        const next = argv[index + 1];
        if (next === undefined || (next.startsWith("--") && next !== "--")) {
          throw new TreeError("missing-value", `--${name} 需要一个值`);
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
      throw new TreeError("unknown-flag", `未知选项: ${arg}（只支持 --flag 形式）`);
    }
    positionals.push(arg);
  }

  return { positionals, values, bools };
}

function getValue(args: ParsedArgs, name: string): string | undefined {
  return args.values.get(name)?.at(-1);
}

function getValues(args: ParsedArgs, name: string): string[] {
  return args.values.get(name) ?? [];
}

function hasFlag(args: ParsedArgs, name: string): boolean {
  return args.bools.has(name);
}

const BASE_FLAGS: FlagSpec = {
  root: "value",
  json: "bool",
  help: "bool",
  version: "bool",
  "no-color": "bool",
};

const EXPORT_FLAGS: FlagSpec = {
  ...BASE_FLAGS,
  direction: "value",
  out: "value",
};

const INIT_FLAGS: FlagSpec = { ...BASE_FLAGS };

/** plan / unplan 只改一个方向节点的标记，随后刷新默认目录。 */
const PLAN_FLAGS: FlagSpec = { ...BASE_FLAGS };

/** 除 out / plan 外与 cairn dir 一致（goal/status/conditions/needs/hits/assumes/date/id/alias/body）。 */
const ADD_FLAGS: FlagSpec = {
  ...BASE_FLAGS,
  out: "value",
  plan: "bool",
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
};

const ALL_FLAGS: FlagSpec = {
  ...BASE_FLAGS,
  direction: "value",
  out: "value",
  plan: "bool",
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
};

function printHelp(io: IO): void {
  io.out("cairn-tree — 把所在项目 .cairn/ 的开发计划与进度投影成 thesis-tree 单亲树");
  io.out("");
  io.out("用法:");
  io.out("  cairn-tree [--root <项目根>] [--direction <方向引用>] [--out <目录>] [--json]");
  io.out("  cairn-tree init [--root <项目根>] [--json]");
  io.out('  cairn-tree add "<方向标题>" [--goal <目标>] [--plan] [cairn dir 选项] [--out <目录>] [--json]');
  io.out('  cairn-tree plan "<方向引用>" [--root <项目根>] [--json]');
  io.out('  cairn-tree unplan "<方向引用>" [--root <项目根>] [--json]');
  io.out("");
  io.out("命令:");
  io.out("  init   把当前开发进度写入 <项目根>/cairn-tree/Research Tree/，打印 Obsidian 打开步骤");
  io.out("  add    经 cairn dir 新建一个方向，并立即刷新当前进度树；标题完全相同的方向已存在则拒绝");
  io.out("  plan   把方向标记为「开发计划」（节点 frontmatter 写 plan: true）并刷新；默认视图只导出它");
  io.out("  unplan 取消「开发计划」标记并刷新");
  io.out("  （无子命令）默认目录只产出开发进度：有 plan 标记 → 只导出开发计划方向；没有 → 全部 active 方向；");
  io.out(
    `             两者都含全部未收尾节点，并额外保留每个方向最近 ${RECENT_FINISHED_EXPERIMENTS} 条已收尾实验。显式 --out 则导出全量。`,
  );
  io.out("");
  io.out("选项:");
  io.out("  --root <值>        项目根目录（默认向上查找 .cairn/）");
  io.out("  --direction <值>   只导出单个方向子项目的全量（必须配合显式 --out）");
  io.out(`  --out <值>         生成目录（显式指定时导出全量；默认 <项目根>/${DEFAULT_VAULT_DIR}/${DEFAULT_NODE_FOLDER}/ 只导出当前开发进度）`);
  io.out("  --plan             新建后把该方向标记为开发计划（add）");
  io.out("  --goal <值>        方向目标（add）");
  io.out("  --status <值>      方向状态 active|paused|dead|done（add）");
  io.out("  --conditions <值>  条件 轴=值，可重复（add）");
  io.out("  --needs <值>       前置结论，可重复（add）");
  io.out("  --hits <值>        撞到的卡点，可重复；new:<标题> 新建（add）");
  io.out("  --assumes <值>     依赖的前提结论，可重复（add）");
  io.out("  --date <值>        日期 YYYY-MM-DD（add）");
  io.out("  --id <值>          指定可读 id（add）");
  io.out("  --alias <值>       别名，可重复（add）");
  io.out("  --body <值>        正文；--body - 从 stdin 读取（add）");
  io.out("  --json             输出结构化摘要 JSON");
  io.out("  --help             显示帮助");
  io.out("  --version          显示版本");
}

function printTextSummary(summary: TreeSummary, io: IO): void {
  const scopeLabel = summary.scope === "progress" ? "当前开发进度视图" : "全量视图";
  io.out(`cairn-tree: 已导出 ${summary.totals.files} 个文件到 ${summary.out}（${scopeLabel}）`);
  for (const project of summary.projects) {
    const label = project.directionId ?? "未归属方向";
    io.out(
      `${label} ${project.title}: ${project.nodes} 节点` +
        `（motivation ${project.motivation}, constraint ${project.constraint}, objective ${project.objective}, method ${project.method}, experiment ${project.experiment}）`,
    );
    if (project.buckets > 0) {
      io.out(`  未挂假设的实验桶: ${project.buckets} 个（${project.bucketExperiments} 个实验）`);
    }
  }
  if (summary.scope === "progress") {
    if (summary.planDirections.length > 0) {
      for (const direction of summary.planDirections) {
        const project = summary.projects.find((item) => item.directionId === direction.id);
        io.out(
          `开发计划方向: ${direction.id} ${direction.title}` +
            (project ? `（所在子文件夹: ${project.folder}）` : ""),
        );
      }
    } else {
      io.out(
        "开发计划方向: 未标记（当前导出全部 active 方向；cairn-tree plan <方向> 可指定唯一的开发计划方向）",
      );
    }
    io.out(
      `进度视图过滤: 方向 ${summary.filtered.directions} 个, 假设 ${summary.filtered.hypotheses} 个, ` +
        `实验 ${summary.filtered.experiments} 个, 卡点 ${summary.filtered.blockers} 个` +
        `（${summary.selection === "plan" ? "只含开发计划方向" : "只含 active 方向"}的未收尾节点，另保留每方向最近 ${RECENT_FINISHED_EXPERIMENTS} 条已收尾实验；全量用显式 --out）`,
    );
    io.out(
      `缺口（全图口径）: 无方向 ${summary.orphans.experimentsWithoutDirection} · 无假设 ${summary.orphans.experimentsWithoutHypothesis} · 未放置卡点 ${summary.orphans.blockersNotPlaced}`,
    );
    io.out(
      `导出实验: ${summary.exportedExperiments.total} = 未收尾 ${summary.exportedExperiments.unfinished} + 保留已收尾 ${summary.exportedExperiments.recentFinished}`,
    );
    io.out(`结论 finding: ${summary.filtered.findings}（不进树）`);
  } else {
    io.out(`结论 finding: ${summary.filtered.findings}（不进树）`);
    io.out(`实验无方向归属: ${summary.orphans.experimentsWithoutDirection} 个`);
    io.out(`实验未挂假设（进桶）: ${summary.orphans.experimentsWithoutHypothesis} 个`);
    io.out(`假设无方向归属: ${summary.orphans.hypothesesWithoutDirection} 个`);
    io.out(`卡点未放置: ${summary.orphans.blockersNotPlaced} 个`);
    if (summary.unowned.projectCreated) {
      io.out(
        `未归属方向项目: 实验 ${summary.unowned.experiments} 个, 假设 ${summary.unowned.hypotheses} 个, 卡点 ${summary.unowned.blockers} 个`,
      );
    }
  }
  if (summary.preservedNext > 0) io.out(`保留人工填写的 next: ${summary.preservedNext} 个`);
  if (summary.deletedStale > 0) io.out(`清理过期生成文件: ${summary.deletedStale} 个`);
  for (const warning of summary.warnings) io.err(`⚠ ${warning}`);
}

function reportError(error: unknown, json: boolean, io: IO): number {
  const cairn = error instanceof TreeError ? error : new TreeError("internal", errorMessage(error));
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

function resolveRootOrThrow(rootFlag: string | undefined): string {
  const root = resolveTreeProjectRoot(rootFlag);
  if (!root) {
    throw new TreeError(
      "not-initialized",
      `未找到 ${TREE_DATA_DIR}/。不跨项目向上查找：Git 仓库只找到最近的仓库根，没有 .git 时只看当前目录。在项目根运行，或使用 --root <项目根>`,
    );
  }
  return root;
}

function assertAllowedFlags(args: ParsedArgs, allowed: FlagSpec): void {
  for (const name of [...args.values.keys(), ...args.bools]) {
    if (!Object.prototype.hasOwnProperty.call(allowed, name)) {
      throw new TreeError("unknown-flag", `未知选项: --${name}`);
    }
  }
}

/** --direction 引用解析：id / 标题 / 别名精确匹配（归一化后）；非方向或多义时明确报错。 */
function findDirection(graph: TreeGraph, input: string): DirectionNode {
  const raw = input.trim();
  if (!raw) throw new TreeError("empty-ref", "方向引用不能为空");
  const candidates = graph.findExact(raw);
  if (candidates.length === 0) {
    throw new TreeError("not-found", `找不到节点: “${raw}”`, { candidates: [] });
  }
  if (candidates.length > 1) {
    throw new TreeError(
      "ambiguous-ref",
      `引用不唯一: “${raw}”\n候选:\n${candidates.map((node) => `  - ${node.id}  ${node.kind}  ${node.title}`).join("\n")}`,
      { candidates: candidates.map((node) => node.id) },
    );
  }
  const node = candidates[0]!;
  if (node.kind !== "direction") {
    throw new TreeError("wrong-kind", `“${raw}” 是${node.kind}（${node.id}），这里需要 direction`);
  }
  return node;
}

function directionView(node: DirectionNode, root: string): Record<string, unknown> {
  const { file, ...rest } = node;
  return { ...rest, ...(file ? { file: relative(root, file) } : {}) };
}

function cairnCliCandidates(): string[][] {
  const candidates: string[][] = [];
  const envBin = process.env.CAIRN_BIN?.trim();
  if (envBin) candidates.push([envBin]);
  candidates.push(["cairn"]);
  try {
    const sibling = join(dirname(fileURLToPath(import.meta.url)), "cli.ts");
    if (existsSync(sibling)) candidates.push([process.execPath, sibling]);
  } catch {
    // 忽略：没有同仓 cli.ts 时只用 PATH 上的 cairn。
  }
  return candidates;
}

/**
 * add 的唯一写图路径：以子进程调用本机 `cairn dir`（不 import cairn 代码）。
 * cwd 固定为项目根；--body - 时把已读入的 stdin 文本喂给子进程。
 */
function runCairnDir(
  root: string,
  title: string,
  args: ParsedArgs,
  stdinText: string | undefined,
): { stdout: string; stderr: string } {
  const flagNames = [
    "goal",
    "status",
    "conditions",
    "needs",
    "hits",
    "assumes",
    "date",
    "id",
    "alias",
    "body",
  ] as const;
  const cliArgs: string[] = ["dir", title];
  for (const name of flagNames) {
    for (const value of getValues(args, name)) cliArgs.push(`--${name}`, value);
  }

  let lastError: string | undefined;
  for (const command of cairnCliCandidates()) {
    const result = Bun.spawnSync({
      cmd: [...command, ...cliArgs],
      cwd: root,
      // cairn-tree add 自己随后会导出；禁止子进程里的 cairn dir 再触发自动刷新钩子（防重复）。
      env: { ...process.env, CAIRN_NO_TREE_REFRESH: "1" },
      stdout: "pipe",
      stderr: "pipe",
      ...(stdinText !== undefined ? { stdin: new Blob([stdinText]) } : {}),
    }) as unknown as {
      exitCode: number | null;
      stdout: Uint8Array;
      stderr: Uint8Array;
      error?: Error & { code?: string };
    };
    const spawnError = result.error;
    if (spawnError) {
      lastError = spawnError.message;
      // 命令不存在时试下一个候选；其它启动错误直接报出。
      if (spawnError.code === "ENOENT" || /ENOENT|not found|No such file/i.test(spawnError.message)) continue;
      throw new TreeError("cairn-dir-unavailable", `无法运行 cairn dir: ${spawnError.message}`);
    }
    const stdout = new TextDecoder().decode(result.stdout);
    const stderr = new TextDecoder().decode(result.stderr);
    if ((result.exitCode ?? 1) !== 0) {
      const detail = (stderr.trim() || stdout.trim() || `exit ${result.exitCode ?? 1}`);
      throw new TreeError("cairn-dir-failed", `cairn dir 失败: ${detail}`, {
        exitCode: result.exitCode ?? 1,
      });
    }
    return { stdout, stderr };
  }
  throw new TreeError(
    "cairn-dir-unavailable",
    `找不到 cairn 命令，无法新建方向（只读导出不受影响）。请安装 cairn 或设置 CAIRN_BIN。${lastError ? ` 最后错误: ${lastError}` : ""}`,
  );
}

/** 旧布局：manifest 直接躺在 cairn-tree/ 根。提示一句，不自动删。 */
function warnOldLayout(root: string, io: IO): void {
  const legacyManifest = join(defaultVaultDir(root), ".cairn-tree-manifest.json");
  if (existsSync(legacyManifest)) {
    io.err(
      `⚠ 检测到旧布局：${legacyManifest} 在 cairn-tree/ 根目录；新布局在 cairn-tree/${DEFAULT_NODE_FOLDER}/，旧生成文件未自动删除。`,
    );
  }
}

/** 把此刻 .cairn/ 的当前开发进度写到默认目录（裸跑与 init 共用同一导出路径）。 */
function exportDefaultProgress(root: string, io: IO): TreeSummary {
  const graph = loadTreeGraph(root);
  warnOldLayout(root, io);
  return exportTree(graph, {
    outDir: defaultTreeOutDir(root),
    projectRoot: root,
    directionId: null,
    scope: "progress",
  });
}

function commandInit(root: string, _args: ParsedArgs, json: boolean, io: IO): number {
  const vaultDir = defaultVaultDir(root);
  const outDir = defaultTreeOutDir(root);
  const summary = exportDefaultProgress(root, io);
  const instructions = [
    `用 Obsidian 打开 vault：${DEFAULT_VAULT_DIR}/（${vaultDir}）`,
    "安装并启用 Research Notes Tree 插件（id: thesis-tree）",
    `把插件设置的节点文件夹（Node folder）设为 ${DEFAULT_NODE_FOLDER}（中文界面首次默认叫「研究樹」，要手动改成 ${DEFAULT_NODE_FOLDER}）`,
  ];
  if (json) {
    io.out(
      JSON.stringify(
        {
          ...summary,
          command: "cairn-tree-init",
          vault: vaultDir,
          nodeFolder: DEFAULT_NODE_FOLDER,
          instructions,
        },
        null,
        2,
      ),
    );
    return 0;
  }
  printTextSummary(summary, io);
  io.out("下一步（查看树）：");
  io.out(`  1. ${instructions[0]}`);
  io.out(`  2. ${instructions[1]}`);
  io.out(`  3. ${instructions[2]}`);
  return 0;
}

async function commandAdd(root: string, args: ParsedArgs, json: boolean, io: IO): Promise<number> {
  const positionals = args.positionals.slice(1);
  const title = positionals.join(" ").trim();
  if (!title) {
    throw new TreeError(
      "usage",
      '用法: cairn-tree add "<方向标题>" [--goal <目标>] [--plan] [cairn dir 选项] [--out <目录>] [--json]',
    );
  }
  const graphBefore = loadTreeGraph(root);
  const existingIds = graphBefore
    .directions()
    .filter((direction) => direction.title === title)
    .map((direction) => direction.id)
    .sort();
  if (existingIds.length > 0) {
    throw new TreeError(
      "title-exists",
      `方向标题已存在: "${title}"（已有 id: ${existingIds.join(", ")}）；未新建、未导出`,
      { id: existingIds[0], ids: existingIds, title },
    );
  }

  const outFlag = getValue(args, "out");
  const usingDefault = outFlag === undefined;
  const outDir = outFlag === undefined ? defaultTreeOutDir(root) : resolve(outFlag);

  let stdinText: string | undefined;
  if (getValue(args, "body") === "-") stdinText = await Bun.stdin.text();

  const beforeIds = new Set(graphBefore.directions().map((direction) => direction.id));
  // 只经本机 `cairn dir` 子进程建节点（不 import cairn 代码）；校验、id 分配、落盘都在那条路里。
  const createdRun = runCairnDir(root, title, args, stdinText);
  if (!json && createdRun.stdout.trim()) io.out(createdRun.stdout.trim());
  let graph = loadTreeGraph(root);
  const created = graph.directions().find((direction) => !beforeIds.has(direction.id));
  if (!created) throw new TreeError("internal", "方向节点已创建但无法在图中找到");

  // --plan：只在新建方向的 frontmatter 加一行 plan: true（原子写、其余字节不变）。
  if (hasFlag(args, "plan") && !isPlanDirection(created)) {
    try {
      setPlanMarker(root, created, true);
    } catch (error) {
      throw new TreeError(
        "plan-mark-failed",
        `方向已建（${created.id}），但没标记为开发计划：${errorMessage(error)}`,
        { directionId: created.id, title: created.title, created: true, planMarked: false },
      );
    }
    graph = loadTreeGraph(root);
  }
  const planMarked = isPlanDirection(graph.node(created.id));
  // 已有开发计划标记时，默认视图只含带标记的方向；没有标记时才强制纳入新方向（即使 paused）。
  const planMode = graph.directions().some(isPlanDirection);

  let summary: TreeSummary;
  try {
    if (usingDefault) warnOldLayout(root, io);
    summary = exportTree(graph, usingDefault
      ? {
          outDir,
          projectRoot: root,
          directionId: null,
          scope: "progress",
          includeDirectionIds: planMode ? [] : [created.id],
        }
      : { outDir, projectRoot: root, directionId: null, scope: "full" });
  } catch (error) {
    throw new TreeError(
      "tree-refresh-failed",
      `方向已建（${created.id}），树没刷新：${errorMessage(error)}`,
      { directionId: created.id, title: created.title, out: outDir, created: true },
    );
  }

  const project = summary.projects.find((item) => item.directionId === created.id);
  const projectFolder = project?.folder ?? null;
  const hint =
    projectFolder === null
      ? `该方向未标记为开发计划，不在默认开发计划视图内；cairn-tree plan ${created.id} 可把它设为开发计划方向`
      : null;
  if (json) {
    io.out(
      JSON.stringify(
        {
          ok: true,
          command: "cairn-tree-add",
          directionId: created.id,
          title: created.title,
          planMarked,
          direction: directionView(created, root),
          out: outDir,
          projectFolder,
          ...(hint ? { hint } : {}),
          summary,
        },
        null,
        2,
      ),
    );
    return 0;
  }
  printTextSummary(summary, io);
  io.out(`新方向 id: ${created.id}`);
  io.out(`导出目录: ${outDir}`);
  io.out(`所在子文件夹: ${projectFolder ?? "（不在开发计划视图内）"}`);
  if (hint) io.out(`提示: ${hint}`);
  return 0;
}

/** plan / unplan：改一个方向节点的开发计划标记，然后刷新默认目录。 */
function commandPlan(root: string, args: ParsedArgs, json: boolean, io: IO, enabled: boolean): number {
  const name = enabled ? "plan" : "unplan";
  const ref = args.positionals.slice(1).join(" ").trim();
  if (!ref) {
    throw new TreeError("usage", `用法: cairn-tree ${name} "<方向引用>" [--root <项目根>] [--json]`);
  }
  const direction = findDirection(loadTreeGraph(root), ref);
  const marker = setPlanMarker(root, direction, enabled);

  let summary: TreeSummary;
  try {
    warnOldLayout(root, io);
    summary = exportTree(loadTreeGraph(root), {
      outDir: defaultTreeOutDir(root),
      projectRoot: root,
      directionId: null,
      scope: "progress",
    });
  } catch (error) {
    throw new TreeError(
      "tree-refresh-failed",
      `${enabled ? "开发计划方向已标记" : "开发计划标记已取消"}（${direction.id}），树没刷新：${errorMessage(error)}`,
      { directionId: direction.id, title: direction.title, out: defaultTreeOutDir(root), planMarked: enabled },
    );
  }

  const project = summary.projects.find((item) => item.directionId === direction.id);
  const projectFolder = project?.folder ?? null;
  if (json) {
    io.out(
      JSON.stringify(
        {
          ok: true,
          command: `cairn-tree-${name}`,
          directionId: direction.id,
          title: direction.title,
          planMarked: enabled,
          changed: marker.changed,
          out: summary.out,
          projectFolder,
          summary,
        },
        null,
        2,
      ),
    );
    return 0;
  }
  if (!enabled) io.out(`已取消开发计划标记: ${direction.id} ${direction.title}`);
  printTextSummary(summary, io);
  io.out(`所在子文件夹: ${projectFolder ?? "（不在默认视图内）"}`);
  return 0;
}

function commandExport(root: string, args: ParsedArgs, json: boolean, io: IO): number {
  const directionRef = getValue(args, "direction");
  const outFlag = getValue(args, "out");
  if (directionRef !== undefined && outFlag === undefined) {
    throw new TreeError(
      "direction-requires-out",
      "--direction 必须配合显式 --out：单方向的清单会把默认目录里其他方向的生成文件当过期文件删掉",
    );
  }
  let summary: TreeSummary;
  if (outFlag === undefined) {
    // 守卫已保证不带 --out 时没有 --direction：默认目录只产出当前开发进度。
    summary = exportDefaultProgress(root, io);
  } else {
    const graph = loadTreeGraph(root);
    const directionId =
      directionRef !== undefined ? findDirection(graph, directionRef).id : null;
    summary = exportTree(graph, {
      outDir: resolve(outFlag),
      projectRoot: root,
      directionId,
      scope: "full",
    });
  }
  if (json) io.out(JSON.stringify(summary, null, 2));
  else printTextSummary(summary, io);
  return 0;
}

export async function main(argv: readonly string[], io: IO = defaultIO): Promise<number> {
  let json = false;
  try {
    json = argv.includes("--json") || argv.some((arg) => arg.startsWith("--json="));
    if (argv[0] === "-h") {
      printHelp(io);
      return 0;
    }
    const args = parseArgs(argv, ALL_FLAGS);
    json = json || hasFlag(args, "json");
    if (hasFlag(args, "help")) {
      printHelp(io);
      return 0;
    }
    if (hasFlag(args, "version")) {
      io.out(`cairn-tree ${VERSION}`);
      return 0;
    }

    const command = args.positionals[0];
    if (command === "init") {
      assertAllowedFlags(args, INIT_FLAGS);
      const root = resolveRootOrThrow(getValue(args, "root"));
      return commandInit(root, args, json, io);
    }
    if (command === "add") {
      assertAllowedFlags(args, ADD_FLAGS);
      const root = resolveRootOrThrow(getValue(args, "root"));
      return await commandAdd(root, args, json, io);
    }
    if (command === "plan" || command === "unplan") {
      assertAllowedFlags(args, PLAN_FLAGS);
      const root = resolveRootOrThrow(getValue(args, "root"));
      return commandPlan(root, args, json, io, command === "plan");
    }
    if (command !== undefined) {
      throw new TreeError("usage", `未知参数: ${args.positionals.join(" ")}\n运行 cairn-tree --help 查看用法`);
    }
    assertAllowedFlags(args, EXPORT_FLAGS);
    const root = resolveRootOrThrow(getValue(args, "root"));
    return commandExport(root, args, json, io);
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
