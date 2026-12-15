import { describe, expect, test } from "bun:test";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Store } from "../src/store.ts";
import { runCli, runInProcess, tempDir } from "./helpers.ts";

function writeJsonl(path: string, rows: unknown[]): void {
  writeFileSync(path, `${rows.map((row) => (typeof row === "string" ? row : JSON.stringify(row))).join("\n")}\n`);
}

describe("import", () => {
  test("creates untriaged experiments with all fields, skips existing ids, bad lines do not stop later lines", async () => {
    const project = tempDir("cairn-import-");
    try {
      const store = Store.init(project.root);
      // 预建一个方向和假设，验证 dir/hyp 落盘为 id 引用。
      const dirPath = join(project.root, "dir.jsonl");
      writeJsonl(dirPath, [{ id: "d1", title: "方向一" }]);

      const file = join(project.root, "old.jsonl");
      writeJsonl(file, [
        "# comment line",
        "",
        { id: "exp-old-1", title: "旧实验", date: "2026-12-01", method: "对照", result: "快了一倍", conditions: ["runner=small"], evidence: ["runs://old/1"], alias: ["旧"], body: "正文说明" },
        "not json",
        { id: "exp-old-1", title: "重复标题不应覆盖" },
        { title: "" },
        { id: "exp-old-2", title: "坏日期", date: "2026-13-01" },
        { id: "exp-old-3", title: "不存在的月份日", date: "2026-02-30" },
        { id: "exp-old-4", title: "坏条件", conditions: ["没有等号"] },
        { id: "exp-old-5", title: "第二条正常", date: "2026-12-02" },
      ]);

      const first = await runInProcess(["--root", project.root, "import", file, "--json"]);
      expect(first.code).toBe(1);
      const summary = JSON.parse(first.out) as {
        ok: boolean;
        command: string;
        created: string[];
        skipped: Array<{ id: string }>;
        errors: Array<{ line: number; file: string; message: string }>;
      };
      expect(summary.ok).toBe(false);
      expect(summary.command).toBe("import");
      expect(summary.created).toEqual(["exp-old-1", "exp-old-5"]);
      expect(summary.skipped.map((item) => item.id)).toEqual(["exp-old-1"]);
      expect(summary.errors).toHaveLength(5);
      for (const error of summary.errors) {
        expect(error.file).toBe(file);
        expect(typeof error.line).toBe("number");
        expect(error.message.length).toBeGreaterThan(0);
      }

      const opened = Store.open(project.root);
      const node = opened.nodes.get("exp-old-1");
      expect(node?.kind).toBe("experiment");
      if (node?.kind === "experiment") {
        expect(node.verdict).toBe("untriaged");
        expect(node.title).toBe("旧实验");
        expect(node.date).toBe("2026-12-01");
        expect(node.method).toBe("对照");
        expect(node.result).toBe("快了一倍");
        expect(node.conditions).toEqual(["runner=small"]);
        expect(node.evidence).toEqual(["runs://old/1"]);
        expect(node.aliases).toEqual(["旧"]);
        expect(node.body).toContain("正文说明");
      }

      // 重跑：显式 id 全部跳过，坏行仍报错所以退出码 1，但已建节点不被覆盖。
      const again = await runInProcess(["--root", project.root, "import", file, "--json"]);
      expect(again.code).toBe(1);
      const second = JSON.parse(again.out) as { created: string[]; skipped: Array<{ id: string }> };
      expect(second.created).toEqual([]);
      expect(second.skipped.map((item) => item.id)).toContain("exp-old-1");
      expect(Store.open(project.root).nodes.size).toBe(2);
      expect(Store.open(project.root).nodes.get("exp-old-1")?.title).toBe("旧实验");
    } finally {
      project.cleanup();
    }
  });

  test("exit 0 when every line is created or skipped", async () => {
    const project = tempDir("cairn-import-ok-");
    try {
      Store.init(project.root);
      const file = join(project.root, "ok.jsonl");
      writeJsonl(file, [{ id: "exp-ok-1", title: "正常" }]);
      const first = await runInProcess(["--root", project.root, "import", file, "--json"]);
      expect(first.code, first.err + first.out).toBe(0);
      expect(JSON.parse(first.out).created).toEqual(["exp-ok-1"]);

      const again = await runInProcess(["--root", project.root, "import", file, "--json"]);
      expect(again.code).toBe(0);
      const summary = JSON.parse(again.out) as { created: string[]; skipped: Array<{ id: string }>; errors: unknown[]; ok: boolean };
      expect(summary.created).toEqual([]);
      expect(summary.skipped.map((item) => item.id)).toEqual(["exp-ok-1"]);
      expect(summary.errors).toEqual([]);
      expect(summary.ok).toBe(true);
    } finally {
      project.cleanup();
    }
  });

  test("dry-run creates nothing and still reports existing ids as skipped", async () => {
    const project = tempDir("cairn-import-dry-");
    try {
      Store.init(project.root);
      const file = join(project.root, "dry.jsonl");
      writeJsonl(file, [
        { id: "exp-dry", title: "只预览" },
        { id: "exp-dry", title: "重复预览" },
        { id: "exp-bad-date", title: "坏日期", date: "2026-13-01" },
      ]);
      const result = await runInProcess(["--root", project.root, "import", file, "--dry-run", "--json"]);
      expect(result.code).toBe(1);
      const summary = JSON.parse(result.out) as { created: string[]; skipped: Array<{ id: string }>; errors: unknown[] };
      expect(summary.created).toEqual(["exp-dry"]);
      expect(summary.skipped.map((item) => item.id)).toEqual(["exp-dry"]);
      expect(summary.errors).toHaveLength(1);
      expect(Store.open(project.root).nodes.size).toBe(0);
    } finally {
      project.cleanup();
    }
  });

  test("missing input file is recorded and does not stop other files", async () => {
    const project = tempDir("cairn-import-missing-");
    try {
      Store.init(project.root);
      const good = join(project.root, "good.jsonl");
      writeJsonl(good, [{ id: "exp-good", title: "好文件" }]);
      const missing = join(project.root, "nope.jsonl");
      const result = await runInProcess(["--root", project.root, "import", missing, good, "--json"]);
      expect(result.code).toBe(1);
      const summary = JSON.parse(result.out) as { created: string[]; errors: Array<{ file: string; line: number; message: string }> };
      expect(summary.created).toEqual(["exp-good"]);
      expect(summary.errors).toEqual([{ file: missing, line: 0, message: expect.stringContaining("读取失败") }]);
      expect(Store.open(project.root).nodes.has("exp-good")).toBe(true);
    } finally {
      project.cleanup();
    }
  });

  test("anonymous id gets an allocated experiment id in created", async () => {
    const project = tempDir("cairn-import-anon-");
    try {
      Store.init(project.root);
      const file = join(project.root, "anon.jsonl");
      writeJsonl(file, [{ title: "匿名实验" }]);
      const result = await runInProcess(["--root", project.root, "import", file, "--json"]);
      expect(result.code, result.err + result.out).toBe(0);
      const summary = JSON.parse(result.out) as { created: string[] };
      expect(summary.created).toHaveLength(1);
      expect(summary.created[0]).toMatch(/^exp-\d{6}-\d+/);
      expect(Store.open(project.root).nodes.has(summary.created[0]!)).toBe(true);
    } finally {
      project.cleanup();
    }
  });

  test("dir and hyp references are stored as-is", async () => {
    const project = tempDir("cairn-import-refs-");
    try {
      Store.init(project.root);
      const file = join(project.root, "refs.jsonl");
      writeJsonl(file, [{ id: "exp-ref", title: "带引用", dir: ["d-main"], hyp: ["h-1"] }]);
      const result = await runInProcess(["--root", project.root, "import", file, "--json"]);
      expect(result.code, result.err + result.out).toBe(0);
      const node = Store.open(project.root).nodes.get("exp-ref");
      expect(node?.kind).toBe("experiment");
      if (node?.kind === "experiment") {
        expect(node.direction).toEqual(["d-main"]);
        expect(node.hypothesis).toEqual(["h-1"]);
      }
    } finally {
      project.cleanup();
    }
  });

  test("text output mentions counts and --help lists --dry-run", async () => {
    const project = tempDir("cairn-import-text-");
    try {
      Store.init(project.root);
      const file = join(project.root, "text.jsonl");
      writeJsonl(file, [{ id: "exp-text", title: "文本模式" }]);
      const result = await runInProcess(["--root", project.root, "import", file]);
      expect(result.code, result.err + result.out).toBe(0);
      expect(result.out).toContain("新建 1");
      expect(result.out).toContain("跳过 0");
      expect(result.out).toContain("错误 0");

      const help = await runInProcess(["import", "--help"]);
      expect(help.code).toBe(0);
      expect(help.out).toContain("--dry-run");

      const spawned = runCli(["import", "--help"]);
      expect(spawned.code).toBe(0);
      expect(spawned.out).toContain("--dry-run");
    } finally {
      project.cleanup();
    }
  });

  test("stdin: two valid lines around a bad date are counted, and a second pass skips both", () => {
    const project = tempDir("cairn-import-stdin-");
    try {
      Store.init(project.root);
      const stdin = [
        JSON.stringify({ id: "exp-stdin-1", title: "标准输入一", date: "2026-12-01" }),
        JSON.stringify({ id: "exp-stdin-bad", title: "坏日期", date: "2026-13-01" }),
        JSON.stringify({ id: "exp-stdin-2", title: "标准输入二", date: "2026-12-02" }),
        "",
      ].join("\n");

      const first = runCli(["--root", project.root, "import", "-", "--json"], { stdin });
      expect(first.code, first.err + first.out).toBe(1);
      const summary = JSON.parse(first.out) as {
        created: string[];
        skipped: Array<{ id: string }>;
        errors: Array<{ line: number; file: string; message: string }>;
      };
      expect(summary.created).toEqual(["exp-stdin-1", "exp-stdin-2"]);
      expect(summary.skipped).toEqual([]);
      expect(summary.errors).toEqual([
        { line: 2, file: "<stdin>", message: expect.stringContaining("2026-13-01") },
      ]);
      expect(Store.open(project.root).nodes.size).toBe(2);

      const again = runCli(["--root", project.root, "import", "-", "--json"], { stdin });
      expect(again.code, again.err + again.out).toBe(1);
      const second = JSON.parse(again.out) as { created: string[]; skipped: Array<{ id: string }> };
      expect(second.created).toEqual([]);
      expect(second.skipped.map((item) => item.id)).toEqual(["exp-stdin-1", "exp-stdin-2"]);
      expect(Store.open(project.root).nodes.size).toBe(2);
    } finally {
      project.cleanup();
    }
  });

  test("stdin of only valid lines exits 0", () => {
    const project = tempDir("cairn-import-stdin-ok-");
    try {
      Store.init(project.root);
      const stdin = `${JSON.stringify({ id: "exp-stdin-ok", title: "干净" })}\n`;
      const result = runCli(["--root", project.root, "import", "-", "--json"], { stdin });
      expect(result.code, result.err + result.out).toBe(0);
      expect(JSON.parse(result.out).created).toEqual(["exp-stdin-ok"]);
    } finally {
      project.cleanup();
    }
  });

  test("stdin dry-run reports the lines and writes no node files", () => {
    const project = tempDir("cairn-import-stdin-dry-");
    try {
      Store.init(project.root);
      const nodesDir = join(project.root, ".cairn", "nodes");
      expect(readdirSync(nodesDir)).toEqual([]);
      const stdin = [
        JSON.stringify({ id: "exp-stdin-dry", title: "只预览" }),
        JSON.stringify({ id: "exp-stdin-dry-bad", title: "坏日期", date: "2026-13-01" }),
        "",
      ].join("\n");
      const result = runCli(["--root", project.root, "import", "-", "--dry-run", "--json"], { stdin });
      expect(result.code, result.err + result.out).toBe(1);
      const summary = JSON.parse(result.out) as { created: string[]; errors: unknown[] };
      expect(summary.created).toEqual(["exp-stdin-dry"]);
      expect(summary.errors).toHaveLength(1);
      expect(readdirSync(nodesDir)).toEqual([]);
      expect(Store.open(project.root).nodes.size).toBe(0);
    } finally {
      project.cleanup();
    }
  });

  test("stdin mixed with a file skips the repeated id and labels each source", () => {
    const project = tempDir("cairn-import-stdin-mix-");
    try {
      Store.init(project.root);
      const extra = join(project.root, "extra.jsonl");
      writeJsonl(extra, [
        { id: "exp-stdin-1", title: "文件里的重复" },
        { id: "exp-file-bad", title: "文件坏日期", date: "2026-13-01" },
      ]);
      const stdin = [
        JSON.stringify({ id: "exp-stdin-1", title: "标准输入一" }),
        JSON.stringify({ id: "exp-stdin-bad", title: "坏日期", date: "2026-13-01" }),
        JSON.stringify({ id: "exp-stdin-2", title: "标准输入二" }),
        "",
      ].join("\n");

      const result = runCli(["--root", project.root, "import", "-", extra, "--json"], { stdin });
      expect(result.code, result.err + result.out).toBe(1);
      const summary = JSON.parse(result.out) as {
        files: number;
        created: string[];
        skipped: Array<{ id: string }>;
        errors: Array<{ line: number; file: string }>;
      };
      expect(summary.files).toBe(2);
      expect(summary.created).toEqual(["exp-stdin-1", "exp-stdin-2"]);
      expect(summary.skipped.map((item) => item.id)).toEqual(["exp-stdin-1"]);
      expect(summary.errors.map(({ line, file }) => ({ line, file }))).toEqual([
        { line: 2, file: "<stdin>" },
        { line: 2, file: extra },
      ]);
      expect(Store.open(project.root).nodes.size).toBe(2);
    } finally {
      project.cleanup();
    }
  });
});
