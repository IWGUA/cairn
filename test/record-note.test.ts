import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { NOTE_SECTIONS } from "../src/note.ts";
import { main, type IO } from "../src/record-cli.ts";
import { CLI, runInProcess, tempDir } from "./helpers.ts";

async function runRecord(args: string[], stdin?: string): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const io: IO = {
    out: (text) => out.push(text),
    err: (text) => err.push(text),
  };
  const code = await main(args, io, stdin);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

const WINDOW = {
  title: "窗108 落地门 lb 单读异常",
  date: "2026-12-16",
  time: "205539",
  branch: "guava/new_muse_1.3-fork",
  commit: "ac5c7566（窗107同包：续泵）",
  strategy: "窗108 L2 同机制同包续泵",
  result: "INCONCLUSIVE（首样本即停）",
  sections: {
    判决段: "不得判臂活或死",
    阶段表: "| 阶段 | 本窗 |\n|---|---|\n| trig | 0 |",
  },
};

describe("cairn-record", () => {
  test("cairn 不收 record 子命令", async () => {
    const project = tempDir("cairn-record-not-cairn-");
    try {
      const result = await runInProcess(["--root", project.root, "record", "窗"]);
      expect(result.code).toBe(1);
      expect(result.err).toContain("未知命令");
      expect(result.code).not.toBe(3);
      expect(result.code).not.toBe(4);
    } finally {
      project.cleanup();
    }
  });

  test("window 写出固定九段，冒号留在双引号里，空段也在", async () => {
    const project = tempDir("cairn-record-window-");
    try {
      const result = await runRecord(["--root", project.root, "window", "--json"], JSON.stringify(WINDOW));
      expect(result.code).toBe(0);
      const summary = JSON.parse(result.out) as { command: string; record: { relative: string; created: boolean } };
      expect(summary.command).toBe("window");
      expect(summary.record.created).toBe(true);
      expect(summary.record.relative).toBe("test_records/20261216_205539_窗108-落地门-lb-单读异常.md");
      const text = readFileSync(join(project.root, summary.record.relative), "utf8");
      expect(text).toContain('commit: "ac5c7566（窗107同包：续泵）"');
      expect(text).not.toContain("verdict:");
      const indexes = NOTE_SECTIONS.map((name) => text.indexOf(`## ${name}`));
      expect(indexes.every((index) => index >= 0)).toBe(true);
      for (let i = 1; i < indexes.length; i++) expect(indexes[i]!).toBeGreaterThan(indexes[i - 1]!);
      expect(text).toContain("阻塞点 / 未决问题");
      expect(text).toContain("不得判臂活或死");
      expect(text).toContain("| trig | 0 |");
      expect(text.trimEnd().endsWith(`记录文件: ${summary.record.relative}`)).toBe(true);

      const again = await runRecord(["--root", project.root, "window", "--json"], JSON.stringify(WINDOW));
      expect(again.code).toBe(0);
      expect((JSON.parse(again.out) as { record: { created: boolean } }).record.created).toBe(false);
    } finally {
      project.cleanup();
    }
  });

  test("内容不同要 --force；干跑不落盘；拒绝逃出项目、写进图、坏日期、章节标题", async () => {
    const project = tempDir("cairn-record-guard-");
    try {
      const first = await runRecord(
        ["--root", project.root, "write", "--file", "test_records/keep.md", "--result", "第一次", "同一标题"],
      );
      expect(first.code).toBe(0);
      const blocked = await runRecord(
        ["--root", project.root, "write", "--file", "test_records/keep.md", "--result", "第二次", "同一标题"],
      );
      expect(blocked.code).toBe(1);
      expect(blocked.err).toContain("--force");
      expect(readFileSync(join(project.root, "test_records/keep.md"), "utf8")).toContain("第一次");

      const forced = await runRecord([
        "--root",
        project.root,
        "write",
        "--force",
        "--file",
        "test_records/keep.md",
        "--result",
        "第二次",
        "同一标题",
      ]);
      expect(forced.code).toBe(0);
      expect(readFileSync(join(project.root, "test_records/keep.md"), "utf8")).toContain("第二次");

      const dry = await runRecord(
        ["--root", project.root, "write", "--dry-run", "--file", "test_records/absent.md", "不会写"],
      );
      expect(dry.code).toBe(0);
      expect(dry.out).toContain("将写");
      expect(existsSync(join(project.root, "test_records/absent.md"))).toBe(false);
    } finally {
      project.cleanup();
    }
  });

  test("路径、日期、标题行都挡住，而且不占用退出码 3 和 4", async () => {
    const project = tempDir("cairn-record-reject-");
    try {
      const outside = await runRecord(["--root", project.root, "write", "--file", "../out.md", "标题"]);
      expect(outside.code).toBe(1);
      expect(outside.err).toContain("项目里");

      const graph = await runRecord(["--root", project.root, "write", "--file", ".cairn/nodes/x.md", "标题"]);
      expect(graph.code).toBe(1);
      expect(graph.err).toContain(".cairn");

      const date = await runRecord(["--root", project.root, "write", "--date", "2026-02-30", "标题"]);
      expect(date.code).toBe(1);
      expect(date.err).toContain("不存在");

      const time = await runRecord(["--root", project.root, "write", "--time", "205", "标题"]);
      expect(time.code).toBe(1);
      expect(time.err).toContain("4 位或 6 位");

      const heading = await runRecord([
        "--root",
        project.root,
        "write",
        "--file",
        "test_records/bad.md",
        "--log",
        "## 另一套标题",
        "标题",
      ]);
      expect(heading.code).toBe(1);
      expect(heading.code).not.toBe(3);
      expect(heading.code).not.toBe(4);
    } finally {
      project.cleanup();
    }
  });

  test("账本只追加一行，旧行不动；同一行再写不算第二次", async () => {
    const project = tempDir("cairn-record-ledger-");
    try {
      const ledger = "doc/ledger.md";
      const original = [
        "# 设备运行账本",
        "",
        "## 窗口记录",
        "",
        "| 日期 | 时段 | 设备 | runner | PID | 授权来源 | end 状态 | 产物/读数 |",
        "|------|------|------|--------|-----|----------|----------|-----------|",
        "| 2026-12-10 | 12:42–12:44 | 14,7/26.0 | old | 1 | 未记录 | 完成 | 旧行 |",
        "",
        "| 2026-12-11 | 01:00–01:10 | 14,7/26.0 | later | 2 | 未记录 | 完成 | 第二行 |",
        "",
        "说明一句",
        "",
        "## 别的",
        "",
        "不要改这里",
        "",
      ].join("\n");
      mkdirSync(join(project.root, "doc"));
      writeFileSync(join(project.root, ledger), original);
      const result = await runRecord([
        "--root",
        project.root,
        "ledger",
        "--json",
        "--op",
        "end",
        "--file",
        ledger,
        "--date",
        "2026-12-16",
        "--span",
        "20:41–20:55",
        "--device",
        "14,7/26.0",
        "--runner",
        "probe|sh",
        "--pid",
        "3010952",
        "--auth",
        "L2 同机制",
        "--status",
        "完成",
        "--note",
        "test_records/w.md",
      ]);
      expect(result.code).toBe(0);
      const text = readFileSync(join(project.root, ledger), "utf8");
      expect(text).toContain("| 2026-12-10 | 12:42–12:44 | 14,7/26.0 | old | 1 | 未记录 | 完成 | 旧行 |");
      expect(text).toContain("不要改这里");
      expect(text).toContain("probe\\|sh");
      expect(text.indexOf("旧行")).toBeLessThan(text.indexOf("第二行"));
      expect(text.indexOf("第二行")).toBeLessThan(text.indexOf("3010952"));
      expect(text.indexOf("3010952")).toBeLessThan(text.indexOf("说明一句"));
      expect(text.indexOf("说明一句")).toBeLessThan(text.indexOf("## 别的"));

      const again = await runRecord([
        "--root",
        project.root,
        "ledger",
        "--json",
        "--op",
        "end",
        "--file",
        ledger,
        "--date",
        "2026-12-16",
        "--span",
        "20:41–20:55",
        "--device",
        "14,7/26.0",
        "--runner",
        "probe|sh",
        "--pid",
        "3010952",
        "--auth",
        "L2 同机制",
        "--status",
        "完成",
        "--note",
        "test_records/w.md",
      ]);
      expect(again.code).toBe(0);
      expect((JSON.parse(again.out) as { ledger: { appended: boolean } }).ledger.appended).toBe(false);
      expect(readFileSync(join(project.root, ledger), "utf8")).toBe(text);
    } finally {
      project.cleanup();
    }
  });

  test("window 一次写下记录、账本和追加，再跑不重复", async () => {
    const project = tempDir("cairn-record-all-");
    try {
      const body = {
        ...WINDOW,
        file: "test_records/w.md",
        ledger: {
          file: "doc/ledger.md",
          op: "start",
          span: "20:41–",
          device: "14,7/26.0",
          runner: "probe.sh",
          pid: "9",
          auth: "用户令",
        },
        appends: [
          { file: "progress.md", text: "窗108：不得判臂" },
          { file: "progress.md", text: "下一步仍是离线" },
        ],
      };
      const result = await runRecord(["--root", project.root, "window", "--json"], JSON.stringify(body));
      expect(result.code).toBe(0);
      const summary = JSON.parse(result.out) as {
        ledger: { appended: boolean; row: string };
        appends: Array<{ appended: boolean }>;
      };
      expect(summary.ledger.appended).toBe(true);
      expect(summary.ledger.row).toContain("进行中");
      expect(summary.ledger.row).toContain("test_records/w.md");
      expect(summary.appends.map((item) => item.appended)).toEqual([true, true]);
      const progress = readFileSync(join(project.root, "progress.md"), "utf8");
      expect(progress).toContain("窗108：不得判臂");
      expect(progress).toContain("下一步仍是离线");
      const ledger = readFileSync(join(project.root, "doc/ledger.md"), "utf8");
      expect(ledger).toContain("进行中");

      const again = await runRecord(["--root", project.root, "window", "--json"], JSON.stringify(body));
      expect(again.code).toBe(0);
      const second = JSON.parse(again.out) as {
        record: { created: boolean };
        ledger: { appended: boolean };
        appends: Array<{ appended: boolean }>;
      };
      expect(second.record.created).toBe(false);
      expect(second.ledger.appended).toBe(false);
      expect(second.appends.every((item) => item.appended === false)).toBe(true);
      expect(readFileSync(join(project.root, "progress.md"), "utf8")).toBe(progress);
      expect(readFileSync(join(project.root, "doc/ledger.md"), "utf8")).toBe(ledger);
    } finally {
      project.cleanup();
    }
  });

  test("挂到实验走 cairn edit --artifact；没有 cairn 时文件仍在，退出码 1", async () => {
    const project = tempDir("cairn-record-link-");
    const previous = process.env.PATH;
    const previousBin = process.env.CAIRN_BIN;
    try {
      const bin = join(project.root, "bin");
      mkdirSync(bin);
      const fake = join(bin, "cairn");
      writeFileSync(fake, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(CLI)} "$@"\n`);
      chmodSync(fake, 0o755);
      process.env.PATH = `${bin}:${previous ?? ""}`;
      process.env.CAIRN_BIN = fake;
      expect((await runInProcess(["--root", project.root, "init"])).code).toBe(0);
      expect(
        (
          await runInProcess([
            "--root",
            project.root,
            "log",
            "落地门",
            "--id",
            "exp-land",
            "--verdict",
            "inconclusive",
            "--result",
            "成因未分开",
          ])
        ).code,
      ).toBe(0);

      const linked = await runRecord(
        ["--root", project.root, "window", "--json"],
        JSON.stringify({ ...WINDOW, experiment: "exp-land", time: "205540" }),
      );
      expect(linked.code).toBe(0);
      const node = readFileSync(join(project.root, ".cairn/nodes/exp-land.md"), "utf8");
      expect(node).toContain("test_records/20261216_205540_窗108-落地门-lb-单读异常.md");
      expect(node).not.toContain("不得判臂活或死");
      expect(node).toContain("inconclusive");

      const empty = join(project.root, "empty-path");
      mkdirSync(empty);
      process.env.PATH = empty;
      delete process.env.CAIRN_BIN;
      const missing = await runRecord(
        ["--root", project.root, "window", "--json"],
        JSON.stringify({
          ...WINDOW,
          time: "205541",
          experiment: "exp-land",
          sections: { 判决段: "另一句" },
        }),
      );
      expect(missing.code).toBe(1);
      expect(missing.out).toContain("还没写文件");
      expect(existsSync(join(project.root, "test_records/20261216_205541_窗108-落地门-lb-单读异常.md"))).toBe(false);
      const nodeAfter = readFileSync(join(project.root, ".cairn/nodes/exp-land.md"), "utf8");
      expect(nodeAfter).not.toContain("205541");
    } finally {
      process.env.PATH = previous;
      if (previousBin === undefined) delete process.env.CAIRN_BIN;
      else process.env.CAIRN_BIN = previousBin;
      project.cleanup();
    }
  });

  test("edit 失败时记录和账本都改回去", async () => {
    const project = tempDir("cairn-record-rollback-");
    const previous = process.env.PATH;
    const previousBin = process.env.CAIRN_BIN;
    try {
      const bin = join(project.root, "bin");
      mkdirSync(bin);
      const fake = join(bin, "cairn");
      writeFileSync(fake, "#!/bin/sh\nexit 1\n");
      chmodSync(fake, 0o755);
      process.env.PATH = bin;
      process.env.CAIRN_BIN = fake;
      mkdirSync(join(project.root, ".cairn/nodes"), { recursive: true });
      writeFileSync(join(project.root, ".cairn/nodes/exp-land.md"), "---\nid: exp-land\nkind: experiment\ntitle: 落地门\n---\n");
      const result = await runRecord(
        ["--root", project.root, "window", "--json"],
        JSON.stringify({
          ...WINDOW,
          time: "205542",
          experiment: "exp-land",
          file: "test_records/rolled.md",
          ledger: { file: "doc/ledger.md", op: "end", span: "20:41–20:55", status: "完成" },
          appends: [{ file: "progress.md", text: "不该留下" }],
        }),
      );
      expect(result.code).toBe(1);
      const error = JSON.parse(result.out) as { error: { message: string; details: { rolledBack: string[] } } };
      expect(error.error.message).toContain("已改回");
      expect(error.error.details.rolledBack).toEqual(
        expect.arrayContaining(["test_records/rolled.md", "doc/ledger.md", "progress.md"]),
      );
      expect(existsSync(join(project.root, "test_records/rolled.md"))).toBe(false);
      expect(existsSync(join(project.root, "doc/ledger.md"))).toBe(false);
      expect(existsSync(join(project.root, "progress.md"))).toBe(false);
      expect(readFileSync(join(project.root, ".cairn/nodes/exp-land.md"), "utf8")).toContain("kind: experiment");
    } finally {
      process.env.PATH = previous;
      if (previousBin === undefined) delete process.env.CAIRN_BIN;
      else process.env.CAIRN_BIN = previousBin;
      project.cleanup();
    }
  });

  test("各子命令有自己的帮助，window --json - 吃标准输入", async () => {
    const project = tempDir("cairn-record-help-");
    try {
      const windowHelp = await runRecord(["window", "--help"]);
      const ledgerHelp = await runRecord(["ledger", "--help"]);
      const writeHelp = await runRecord(["write", "--help"]);
      expect(windowHelp.code).toBe(0);
      expect(windowHelp.out).toContain("阻塞点 / 未决问题");
      expect(windowHelp.out).toContain('"ledger"');
      expect(ledgerHelp.out).toContain("--op start|end");
      expect(ledgerHelp.out).not.toContain("九个");
      expect(writeHelp.out).toContain("--reading");
      expect(writeHelp.out).not.toContain('"appends"');

      const fromStdin = await runRecord(
        ["--root", project.root, "window", "--json", "-"],
        JSON.stringify({ title: "从标准输入", date: "2026-12-16", time: "101010" }),
      );
      expect(fromStdin.code).toBe(0);
      expect(fromStdin.err).not.toContain("不收标题");
      expect(existsSync(join(project.root, "test_records/20261216_101010_从标准输入.md"))).toBe(true);
    } finally {
      project.cleanup();
    }
  });

  test("同一天同一标题、没给 time 时不另开一份", async () => {
    const project = tempDir("cairn-record-sibling-");
    try {
      const first = await runRecord([
        "--root",
        project.root,
        "write",
        "--date",
        "2026-12-16",
        "--time",
        "120000",
        "同一标题",
      ]);
      expect(first.code).toBe(0);
      const second = await runRecord(["--root", project.root, "write", "--date", "2026-12-16", "同一标题"]);
      const names = readdirSync(join(project.root, "test_records"));
      expect(names).toHaveLength(1);
      if (second.code === 0) {
        expect(names[0]).toBe("20261216_120000_同一标题.md");
      } else {
        expect(second.err).toContain("已有记录");
      }
    } finally {
      project.cleanup();
    }
  });
});
