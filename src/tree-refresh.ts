/**
 * 写命令成功后的 cairn-tree 自动刷新钩子（project opt-in，见 config.treeAutoRefresh）。
 * 导出走与裸 `cairn-tree` 默认导出完全相同的代码路径（loadTreeGraph + exportTree，progress 视图）；
 * 可选的 treeRefreshCommand 在项目根以 shell 执行，并注入 CAIRN_TREE_REFRESHING=1 防递归。
 * 失败只打一行 warning 到 stderr，不改原命令的退出码。
 */

import { defaultTreeOutDir, exportTree, loadTreeGraph } from "./tree.ts";
import type { TrailConfig } from "./store.ts";

export interface RefreshIO {
  out(text: string): void;
  err(text: string): void;
}

export const WRITE_COMMANDS = new Set([
  "log",
  "edit",
  "verdict",
  "dir",
  "hyp",
  "blk",
  "fnd",
  "resolve",
  "import",
]);

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 300);
}

export function maybeRefreshTreeAfterWrite(
  command: string,
  root: string,
  config: TrailConfig,
  io: RefreshIO,
  json: boolean,
): void {
  if (!WRITE_COMMANDS.has(command)) return;
  if (config.treeAutoRefresh !== true) return;
  if (process.env.CAIRN_NO_TREE_REFRESH === "1" || process.env.CAIRN_TREE_REFRESHING === "1") return;

  try {
    const graph = loadTreeGraph(root);
    exportTree(graph, {
      outDir: defaultTreeOutDir(root),
      projectRoot: root,
      directionId: null,
      scope: "progress",
    });
  } catch (error) {
    io.err(`⚠ cairn-tree 自动刷新失败: ${oneLine(error instanceof Error ? error.message : String(error))}`);
    return;
  }

  const commandLine = config.treeRefreshCommand;
  if (!commandLine) return;
  try {
    const proc = Bun.spawnSync({
      cmd: ["sh", "-c", commandLine],
      cwd: root,
      env: { ...process.env, CAIRN_TREE_REFRESHING: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = proc.stdout.toString().trim();
    const stderr = proc.stderr.toString().trim();
    if (proc.exitCode !== 0) {
      io.err(
        `⚠ cairn-tree 自动刷新命令失败 (exit ${proc.exitCode ?? 1}): ${oneLine(stderr || stdout || commandLine)}`,
      );
      return;
    }
    // 非 JSON 模式把附属命令的汇总输出转发出来；JSON 模式丢弃，避免污染结构化输出。
    if (!json && stdout) {
      for (const line of stdout.split("\n")) if (line.trim()) io.out(line);
    }
  } catch (error) {
    io.err(`⚠ cairn-tree 自动刷新命令失败: ${oneLine(error instanceof Error ? error.message : String(error))}`);
  }
}
