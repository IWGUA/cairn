/**
 * DarKSward fork 反馈（2026-12-15）回归：跨根证据定位、fix-hints 聚合、edit 补挂、
 * bead 前缀式 id、tree 人读透明度、frontier 折叠、stats 条件分口径、treeAutoRefresh。
 */

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { main } from "../src/cli.ts";
import { evidenceIssues, resolveEvidencePointer } from "../src/evidence.ts";
import { newExperiment, newFinding } from "../src/model.ts";
import { Store } from "../src/store.ts";
import { runInProcess, tempDir } from "./helpers.ts";

function writeConfig(root: string, extra: Record<string, unknown>): void {
  writeFileSync(
    join(root, ".cairn", "config.json"),
    `${JSON.stringify({ version: 1, name: "feedback", conditions: { ios: "26.0" }, ...extra }, null, 2)}\n`,
  );
}

describe("bead 前缀式 id（P1-3）", () => {
  test("log/edit 接受仓库前缀式 id，ls 与 stats 可查回", async () => {
    const project = tempDir("cairn-bead-prefix-");
    try {
      await runInProcess(["--root", project.root, "init", "--name", "bead-prefix"]);
      const logged = await runInProcess([
        "--root", project.root, "log", "前缀 bead", "--id", "exp-prefix-bead",
        "--bead", "new_muse_1_3-bmk",
      ]);
      expect(logged.code, logged.err).toBe(0);
      const node = Store.open(project.root).nodes.get("exp-prefix-bead");
      if (node?.kind !== "experiment") throw new Error("unexpected");
      expect(node.bead).toBe("new_muse_1_3-bmk");

      const edited = await runInProcess([
        "--root", project.root, "edit", "exp-prefix-bead", "--bead", "new_muse_1_3-3h9",
      ]);
      expect(edited.code, edited.err).toBe(0);

      const listed = await runInProcess([
        "--root", project.root, "--json", "ls", "--bead", "new_muse_1_3-3h9",
      ]);
      expect(listed.code, listed.err).toBe(0);
      const data = JSON.parse(listed.out) as { total: number };
      expect(data.total).toBe(1);

      const stats = await runInProcess(["--root", project.root, "--json", "stats"]);
      const statsJson = JSON.parse(stats.out) as { experimentsWithBead: number };
      expect(statsJson.experimentsWithBead).toBe(1);

      const badListed = await runInProcess(["--root", project.root, "--json", "ls", "--bead-bad"]);
      expect((JSON.parse(badListed.out) as { total: number }).total).toBe(0);
    } finally {
      project.cleanup();
    }
  });
});

describe("edit 事后补挂 --hyp/--dir（P1-2）", () => {
  test("无假设实验可补挂，摘除可逆，定案 verdict 不变", async () => {
    const project = tempDir("cairn-edit-attach-");
    try {
      await runInProcess(["--root", project.root, "init", "--name", "attach"]);
      await runInProcess(["--root", project.root, "dir", "原生调用", "--id", "d-native"]);
      await runInProcess(["--root", project.root, "hyp", "读预算假设", "--id", "h-budget", "--dir", "d-native"]);
      const logged = await runInProcess([
        "--root", project.root, "log", "无归属实验", "--id", "exp-orphan", "--verdict", "open",
      ]);
      expect(logged.code, logged.err).toBe(0);

      const attach = await runInProcess([
        "--root", project.root, "edit", "exp-orphan", "--hyp", "h-budget", "--dir", "d-native",
      ]);
      expect(attach.code, attach.err).toBe(0);
      let node = Store.open(project.root).nodes.get("exp-orphan");
      if (node?.kind !== "experiment") throw new Error("unexpected");
      expect(node.hypothesis).toEqual(["h-budget"]);
      expect(node.direction).toEqual(["d-native"]);
      expect(node.verdict).toBe("open");

      const detach = await runInProcess([
        "--root", project.root, "edit", "exp-orphan", "--hyp-remove", "h-budget", "--dir-remove", "d-native",
      ]);
      expect(detach.code, detach.err).toBe(0);
      node = Store.open(project.root).nodes.get("exp-orphan");
      if (node?.kind !== "experiment") throw new Error("unexpected");
      expect(node.hypothesis).toEqual([]);
      expect(node.direction).toEqual([]);

      // 给假设本身补挂方向
      const hyp2 = await runInProcess(["--root", project.root, "hyp", "无方向假设", "--id", "h-nodir"]);
      expect(hyp2.code, hyp2.err).toBe(0);
      const hypAttach = await runInProcess(["--root", project.root, "edit", "h-nodir", "--dir", "d-native"]);
      expect(hypAttach.code, hypAttach.err).toBe(0);
      const hypNode = Store.open(project.root).nodes.get("h-nodir");
      if (hypNode?.kind !== "hypothesis") throw new Error("unexpected");
      expect(hypNode.direction).toEqual(["d-native"]);

      // 错误类型拒绝
      const wrongKind = await runInProcess(["--root", project.root, "edit", "d-native", "--hyp", "h-budget"]);
      expect(wrongKind.code).toBe(1);
    } finally {
      project.cleanup();
    }
  });
});

describe("doctor 证据跨根定位（P0-1）", () => {
  test("唯一候选降为 relocated 并给出可直接执行的改写命令", async () => {
    const project = tempDir("cairn-xroot-");
    const external = tempDir("cairn-xroot-ext-");
    try {
      await runInProcess(["--root", project.root, "init", "--name", "xroot"]);
      writeConfig(project.root, { evidenceRoots: { i26: external.root } });
      mkdirSync(join(external.root, "test_records"), { recursive: true });
      writeFileSync(join(external.root, "test_records", "moved.md"), "evidence\n");
      const logged = await runInProcess([
        "--root", project.root, "log", "跨根实验", "--id", "exp-xroot", "--verdict", "open",
        "--evidence", "test_records/moved.md",
      ]);
      expect(logged.code, logged.err).toBe(0);

      const doctor = await runInProcess(["--root", project.root, "doctor", "--json"]);
      const parsed = JSON.parse(doctor.out) as {
        errors: Array<{ code: string }>;
        evidenceIssues: Array<{
          code: string;
          evidence: string;
          suggestedCommand: string | null;
          suggestedPointer?: string;
          candidates?: string[];
        }>;
      };
      const issue = parsed.evidenceIssues.find((item) => item.evidence === "test_records/moved.md");
      expect(issue?.code).toBe("evidence-relocated");
      expect(issue?.suggestedPointer).toBe("i26:test_records/moved.md");
      expect(parsed.errors.some((item) => item.code === "evidence-missing")).toBe(false);

      // fix 命令可直接粘贴执行且不误删既有证据
      const command = issue!.suggestedCommand!;
      expect(command).toContain("--evidence 'i26:test_records/moved.md'");
      const parts = (command.match(/'[^']*'|\S+/g) ?? []).map((token) => token.replace(/^'|'$/g, ""));
      expect(parts[0]).toBe("cairn");
      const executed = await runInProcess(["--root", project.root, ...parts.slice(1)]);
      expect(executed.code, executed.err).toBe(0);
      const node = Store.open(project.root).nodes.get("exp-xroot");
      if (node?.kind !== "experiment") throw new Error("unexpected");
      expect(node.evidence).toEqual(["i26:test_records/moved.md"]);
    } finally {
      project.cleanup();
      external.cleanup();
    }
  });

  test("多根同名报歧义 error，不静默任选", () => {
    const project = tempDir("cairn-xroot-amb-");
    const extA = tempDir("cairn-xroot-a-");
    const extB = tempDir("cairn-xroot-b-");
    try {
      for (const ext of [extA, extB]) {
        mkdirSync(join(ext.root, "test_records"), { recursive: true });
        writeFileSync(join(ext.root, "test_records", "shared.md"), "x\n");
      }
      const experiment = newExperiment("exp-amb", "歧义实验");
      experiment.evidence = ["test_records/shared.md"];
      const issues = evidenceIssues([experiment], {
        projectRoot: project.root,
        config: { version: 1, conditions: {}, evidenceRoots: { aroot: extA.root, broot: extB.root } },
        skipGit: true,
      });
      const ambiguous = issues.find((item) => item.code === "evidence-ambiguous");
      expect(ambiguous?.severity).toBe("error");
      expect(ambiguous?.details?.candidates).toHaveLength(2);
      expect(ambiguous?.message).toContain("多个已注册根");
    } finally {
      project.cleanup();
      extA.cleanup();
      extB.cleanup();
    }
  });

  test("斜杠形态根名前缀被识别并提示冒号写法", () => {
    const project = tempDir("cairn-xroot-slash-");
    const external = tempDir("cairn-xroot-slash-ext-");
    try {
      mkdirSync(join(external.root, "test_records"), { recursive: true });
      writeFileSync(join(external.root, "test_records", "prefixed.md"), "x\n");
      const config = { version: 1, conditions: {}, evidenceRoots: { ds_rescue: external.root } } as const;
      const resolved = resolveEvidencePointer(project.root, config, "ds_rescue/test_records/prefixed.md");
      expect(resolved.scope).toBe("configured-external");

      const experiment = newExperiment("exp-slash", "斜杠实验");
      experiment.evidence = ["ds_rescue/test_records/prefixed.md"];
      const issues = evidenceIssues([experiment], {
        projectRoot: project.root,
        config,
        skipGit: true,
      });
      // 配置了 ds_rescue 根时解析在外部根命中，不报问题
      expect(issues.some((item) => item.code === "evidence-missing")).toBe(false);
    } finally {
      project.cleanup();
      external.cleanup();
    }
  });

  test("含行号指针的跨根建议保留行号", () => {
    const project = tempDir("cairn-xroot-line-");
    const external = tempDir("cairn-xroot-line-ext-");
    try {
      writeFileSync(join(external.root, "findings.md"), "a\nb\nc\nd\ne\n");
      const finding = newFinding("fnd-line", "行号结论");
      finding.evidence = ["findings.md:5-13"];
      const issues = evidenceIssues([finding], {
        projectRoot: project.root,
        config: { version: 1, conditions: {}, evidenceRoots: { i26: external.root } },
        skipGit: true,
      });
      const relocated = issues.find((item) => item.code === "evidence-relocated");
      expect(relocated?.details?.suggestedPointer).toBe("i26:findings.md:5-13");
    } finally {
      project.cleanup();
      external.cleanup();
    }
  });
});

describe("doctor --fix-hints 聚合（P1-1）", () => {
  test("同 namespace 的 config set 只出现一次并附预检", async () => {
    const project = tempDir("cairn-fixagg-");
    try {
      await runInProcess(["--root", project.root, "init", "--name", "fixagg"]);
      await runInProcess([
        "--root", project.root, "log", "未映射实验", "--id", "exp-unmapped", "--verdict", "open",
        "--evidence", "memory:a.md", "--evidence", "memory:b.md", "--evidence", "memory:c.md",
      ]);
      const hints = await runInProcess(["--root", project.root, "doctor", "--fix-hints"]);
      expect(hints.code).toBe(0);
      const occurrences = hints.out.split("cairn config set evidenceRoots.memory").length - 1;
      expect(occurrences).toBe(1);
      expect(hints.out).toContain("已聚合 3 条 memory 指针");
      expect(hints.out).toContain("预检 memory");
    } finally {
      project.cleanup();
    }
  });
});

describe("stats 条件口径与 ls 下钻（P2-2）", () => {
  test("stats 分轴计数，ls --condition-changed 只列不一致实验", async () => {
    const project = tempDir("cairn-cond-");
    try {
      await runInProcess(["--root", project.root, "init", "--name", "cond"]);
      writeConfig(project.root, {});
      await runInProcess([
        "--root", project.root, "log", "默认条件实验", "--id", "exp-default", "--verdict", "support",
        "--conditions", "ios=26.0",
      ]);
      await runInProcess([
        "--root", project.root, "log", "旧条件实验", "--id", "exp-old", "--verdict", "support",
        "--conditions", "ios=18.6.1",
      ]);

      const stats = await runInProcess(["--root", project.root, "--json", "stats"]);
      const parsed = JSON.parse(stats.out) as { conditionChanged: number; conditionChangedByAxis: Record<string, number> };
      expect(parsed.conditionChanged).toBe(1);
      expect(parsed.conditionChangedByAxis.ios).toBe(1);

      const human = await runInProcess(["--root", project.root, "stats"]);
      expect(human.out).toContain("条件与现默认不一致（不等于可重开）: 1");

      const listed = await runInProcess(["--root", project.root, "--json", "ls", "--condition-changed"]);
      const listedJson = JSON.parse(listed.out) as { total: number; nodes: Array<{ id: string }> };
      expect(listedJson.total).toBe(1);
      expect(listedJson.nodes[0]?.id).toBe("exp-old");
    } finally {
      project.cleanup();
    }
  });
});

describe("frontier 折叠与日期（P2-1）", () => {
  test("挡住 0 卡点折叠一行，--min-blocked/--since 可过滤，brief 截断标注统一", async () => {
    const project = tempDir("cairn-frontier-");
    try {
      await runInProcess(["--root", project.root, "init", "--name", "frontier"]);
      await runInProcess(["--root", project.root, "blk", "正在挡人的卡点", "--id", "blk-active", "--date", "2026-12-01"]);
      await runInProcess(["--root", project.root, "blk", "没挡住的卡点", "--id", "blk-idle", "--date", "2026-12-10"]);
      await runInProcess([
        "--root", project.root, "log", "被卡实验", "--id", "exp-blocked", "--verdict", "blocked",
        "--hits", "blk-active",
      ]);

      const frontier = await runInProcess(["--root", project.root, "frontier"]);
      expect(frontier.out).toContain("另有 1 个未解卡点当前未挡任何实验");
      expect(frontier.out).toContain("blk-idle");
      expect(frontier.out).toContain("创建于 2026-12-01");

      const filtered = await runInProcess(["--root", project.root, "--json", "frontier", "--min-blocked", "1"]);
      const filteredJson = JSON.parse(filtered.out) as { openBlockers: Array<{ id: string }> };
      expect(filteredJson.openBlockers.map((item) => item.id)).toEqual(["blk-active"]);

      const since = await runInProcess(["--root", project.root, "--json", "frontier", "--since", "2026-12-05"]);
      const sinceJson = JSON.parse(since.out) as { openBlockers: Array<{ id: string; date: string; lastHitDate: string | null }> };
      expect(sinceJson.openBlockers.map((item) => item.id)).toEqual(["blk-idle"]);
      expect(sinceJson.openBlockers[0]?.date).toBe("2026-12-10");

      const brief = await runInProcess(["--root", project.root, "brief", "--limit", "1"]);
      expect(brief.out).toContain("立着的卡点（2，显示 1）");
    } finally {
      project.cleanup();
    }
  });
});

describe("tree 人读透明度（P1-4）", () => {
  test("进度视图人读输出含缺口、导出构成与 finding 说明，json 含 findings", async () => {
    const project = tempDir("cairn-tree-human-");
    try {
      await runInProcess(["--root", project.root, "init", "--name", "tree-human"]);
      await runInProcess(["--root", project.root, "dir", "主线方向", "--id", "d-main"]);
      await runInProcess(["--root", project.root, "log", "未挂假设实验", "--id", "exp-nohyp", "--verdict", "open", "--dir", "d-main"]);
      await runInProcess(["--root", project.root, "fnd", "一条结论", "--id", "fnd-one"]);

      const outDir = join(project.root, "out-tree");
      const run = Bun.spawnSync({
        cmd: [process.execPath, join(import.meta.dir, "../src/tree-cli.ts"), "--root", project.root, "--out", outDir],
        stdout: "pipe",
        stderr: "pipe",
      });
      const text = run.stdout.toString();
      expect(run.exitCode, text).toBe(0);
      expect(text).toContain("结论 finding: 1（不进树）");

      const jsonRun = Bun.spawnSync({
        cmd: [process.execPath, join(import.meta.dir, "../src/tree-cli.ts"), "--root", project.root, "--out", join(project.root, "out-tree2"), "--json"],
        stdout: "pipe",
        stderr: "pipe",
      });
      const parsed = JSON.parse(jsonRun.stdout.toString()) as {
        filtered: { findings: number };
        totals: { findings: number };
        exportedExperiments: { total: number };
      };
      expect(parsed.filtered.findings).toBe(1);
      expect(parsed.totals.findings).toBe(1);
      expect(parsed.exportedExperiments.total).toBeGreaterThanOrEqual(1);
    } finally {
      project.cleanup();
    }
  });
});

describe("treeAutoRefresh 写后自动刷新", () => {
  test("开启后 log 自动生成树文件；未开启不生成；环境变量可关", async () => {
    const project = tempDir("cairn-autofresh-");
    try {
      await runInProcess(["--root", project.root, "init", "--name", "autofresh"]);
      writeConfig(project.root, { treeAutoRefresh: true });
      const logged = await runInProcess(["--root", project.root, "log", "自动刷新实验", "--id", "exp-auto", "--verdict", "open"]);
      expect(logged.code, logged.err).toBe(0);
      const treeDir = join(project.root, "cairn-tree", "Research Tree");
      expect(existsSync(treeDir)).toBe(true);

      const offProject = tempDir("cairn-autofresh-off-");
      try {
        await runInProcess(["--root", offProject.root, "init", "--name", "autofresh-off"]);
        const offLogged = await runInProcess(["--root", offProject.root, "log", "不刷新实验", "--id", "exp-off", "--verdict", "open"]);
        expect(offLogged.code, offLogged.err).toBe(0);
        expect(existsSync(join(offProject.root, "cairn-tree"))).toBe(false);
      } finally {
        offProject.cleanup();
      }

      // CAIRN_NO_TREE_REFRESH=1 时不刷新（删除已生成树后验证）
      const { rmSync } = await import("node:fs");
      rmSync(join(project.root, "cairn-tree"), { recursive: true, force: true });
      const prev = process.env.CAIRN_NO_TREE_REFRESH;
      process.env.CAIRN_NO_TREE_REFRESH = "1";
      try {
        const suppressed = await runInProcess(["--root", project.root, "log", "被抑制实验", "--id", "exp-supp", "--verdict", "open"]);
        expect(suppressed.code, suppressed.err).toBe(0);
        expect(existsSync(join(project.root, "cairn-tree"))).toBe(false);
      } finally {
        if (prev === undefined) delete process.env.CAIRN_NO_TREE_REFRESH;
        else process.env.CAIRN_NO_TREE_REFRESH = prev;
      }
    } finally {
      project.cleanup();
    }
  });

  test("treeRefreshCommand 被执行且注入防递归环境变量", async () => {
    const project = tempDir("cairn-autofresh-cmd-");
    try {
      await runInProcess(["--root", project.root, "init", "--name", "autofresh-cmd"]);
      writeConfig(project.root, {
        treeAutoRefresh: true,
        treeRefreshCommand: `printf %s "$CAIRN_TREE_REFRESHING" > refresh-marker.txt`,
      });
      const logged = await runInProcess(["--root", project.root, "log", "钩子命令实验", "--id", "exp-hook", "--verdict", "open"]);
      expect(logged.code, logged.err).toBe(0);
      expect(readFileSync(join(project.root, "refresh-marker.txt"), "utf8")).toBe("1");
    } finally {
      project.cleanup();
    }
  });

  test("刷新失败只 warn 且不改退出码", async () => {
    const project = tempDir("cairn-autofresh-fail-");
    try {
      await runInProcess(["--root", project.root, "init", "--name", "autofresh-fail"]);
      writeConfig(project.root, {
        treeAutoRefresh: true,
        treeRefreshCommand: "exit 3",
      });
      const logged = await runInProcess(["--root", project.root, "log", "失败不阻断", "--id", "exp-fail", "--verdict", "open"]);
      expect(logged.code).toBe(0);
      expect(logged.err).toContain("自动刷新命令失败");
    } finally {
      project.cleanup();
    }
  });

  test("config set/get treeAutoRefresh 与 treeRefreshCommand", async () => {
    const project = tempDir("cairn-autofresh-cfg-");
    try {
      await runInProcess(["--root", project.root, "init", "--name", "autofresh-cfg"]);
      const setOn = await runInProcess(["--root", project.root, "config", "set", "treeAutoRefresh", "true"]);
      expect(setOn.code, setOn.err).toBe(0);
      const setCmd = await runInProcess(["--root", project.root, "config", "set", "treeRefreshCommand", "bun scripts/refresh.ts"]);
      expect(setCmd.code, setCmd.err).toBe(0);
      const got = await runInProcess(["--root", project.root, "--json", "config", "get", "treeAutoRefresh"]);
      expect((JSON.parse(got.out) as { value: unknown }).value).toBe(true);
      const bad = await runInProcess(["--root", project.root, "config", "set", "treeAutoRefresh", "yes"]);
      expect(bad.code).toBe(1);
    } finally {
      project.cleanup();
    }
  });

  test("同进程导出不回写 .cairn（manifest 在 Research Tree 下）", async () => {
    const project = tempDir("cairn-autofresh-manifest-");
    try {
      await runInProcess(["--root", project.root, "init", "--name", "manifest"]);
      writeConfig(project.root, { treeAutoRefresh: true });
      await runInProcess(["--root", project.root, "log", "清单实验", "--id", "exp-manifest", "--verdict", "open"]);
      expect(existsSync(join(project.root, "cairn-tree", "Research Tree", ".cairn-tree-manifest.json"))).toBe(true);
      // 经 main 入口（子进程同入口）再确认一次 json 模式不被刷新输出污染
      const jsonOut: string[] = [];
      const code2 = await main(
        ["--root", project.root, "--json", "log", "第二条实验", "--id", "exp-manifest2", "--verdict", "open"],
        { out: (t) => jsonOut.push(t), err: () => {} },
      );
      expect(code2).toBe(0);
      const parsed = JSON.parse(jsonOut.join("\n")) as { ok: boolean; command: string };
      expect(parsed.ok).toBe(true);
      expect(parsed.command).toBe("log");
    } finally {
      project.cleanup();
    }
  });
});
