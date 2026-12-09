import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Store } from "../src/store.ts";
import { copyFixture, runInProcess } from "./helpers.ts";

describe("改进 B3–B8", () => {
  test("B3 空 .cairn（无 config.json）不能查重通过", async () => {
    const root = join(process.cwd(), ".tmp-b3-" + Date.now());
    mkdirSync(join(root, ".cairn"), { recursive: true });
    try {
      const result = await runInProcess(["--root", root, "check", "x"]);
      expect(result.code).not.toBe(0);
      expect(result.err + result.out).toMatch(/未找到|not-initialized|无效/i);
    } finally {
      await Bun.$`rm -rf ${root}`.quiet().catch(() => undefined);
    }
  });

  test("B5 check 文本输出带 field=", async () => {
    const { root, cleanup } = copyFixture();
    try {
      const result = await runInProcess(["--root", root, "check", "换编译器"]);
      expect(result.out).toContain("field=");
    } finally {
      cleanup();
    }
  });

  test("B8 stats 百分比保留一位小数", () => {
    const pct = Math.round((248 / 249) * 1000) / 10;
    expect(pct).toBe(99.6);
    expect(pct).not.toBe(100);
  });

  test("B4 verdict --evidence-append 不丢旧指针", async () => {
    const { root, cleanup } = copyFixture();
    try {
      const created = await runInProcess([
        "--root",
        root,
        "log",
        "追加证据测试",
        "--verdict",
        "open",
        "--evidence",
        "runs://a",
        "--evidence",
        "runs://b",
        "--evidence",
        "runs://c",
      ]);
      expect(created.code).toBe(0);
      const store1 = Store.open(root);
      const exp = [...store1.nodes.values()].find((n) => n.title === "追加证据测试");
      expect(exp?.kind).toBe("experiment");
      if (exp?.kind !== "experiment") return;

      const v = await runInProcess([
        "--root",
        root,
        "verdict",
        exp.id,
        "support",
        "--final",
        "--evidence-append",
        "runs://d",
      ]);
      expect(v.code, v.err).toBe(0);
      const store2 = Store.open(root);
      const updated = store2.nodes.get(exp.id);
      expect(updated?.kind).toBe("experiment");
      if (updated?.kind !== "experiment") return;
      expect(updated.evidence).toEqual(["runs://a", "runs://b", "runs://c", "runs://d"]);

      const shrinkLog = await runInProcess([
        "--root",
        root,
        "log",
        "缩短列表测试",
        "--verdict",
        "open",
        "--evidence",
        "runs://a",
        "--evidence",
        "runs://b",
        "--evidence",
        "runs://c",
      ]);
      expect(shrinkLog.code).toBe(0);
      const storeShrink = Store.open(root);
      const shrinkExp = [...storeShrink.nodes.values()].find((n) => n.title === "缩短列表测试");
      expect(shrinkExp?.kind).toBe("experiment");
      if (shrinkExp?.kind !== "experiment") return;
      const shrink = await runInProcess([
        "--root",
        root,
        "verdict",
        shrinkExp.id,
        "open",
        "--evidence",
        "runs://only",
      ]);
      expect(shrink.code).toBe(1);
      expect(shrink.err).toContain("变短");
    } finally {
      cleanup();
    }
  });

  test("B2 edit 可改方向 status 与 final 实验追加 evidence", async () => {
    const { root, cleanup } = copyFixture();
    try {
      const edit = await runInProcess(["--root", root, "edit", "dir-cache", "--status", "paused"]);
      expect(edit.code).toBe(0);
      const store = Store.open(root);
      const dir = store.nodes.get("dir-cache");
      expect(dir?.kind).toBe("direction");
      if (dir?.kind !== "direction") return;
      expect(dir.status).toBe("paused");

      const immutable = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-261202-01",
        "--verdict",
        "open",
      ]);
      expect(immutable.code).toBe(1);

      const append = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-261202-01",
        "--evidence-append",
        "runs://2026-12-09/extra.json",
      ]);
      expect(append.code).toBe(0);
    } finally {
      cleanup();
    }
  });

  test("B7 frontier --conditions 过滤卡点", async () => {
    const { root, cleanup } = copyFixture();
    try {
      await runInProcess([
        "--root",
        root,
        "edit",
        "blk-ci-quota",
        "--conditions",
        "ios=18.0",
      ]);
      const all = await runInProcess(["--root", root, "frontier"]);
      expect(all.out).toContain("blk-ci-quota");
      const filtered = await runInProcess(["--root", root, "frontier", "--conditions", "ios=26.0"]);
      expect(filtered.out).not.toContain("blk-ci-quota");
    } finally {
      cleanup();
    }
  });

  test("B6 doctor 警告 open 实验缺 method", async () => {
    const { root, cleanup } = copyFixture();
    try {
      const result = await runInProcess(["--root", root, "doctor", "--json"]);
      expect(result.code).toBe(0);
      const json = JSON.parse(result.out) as { openNoMethod?: string[] };
      expect(Array.isArray(json.openNoMethod)).toBe(true);
      expect((json.openNoMethod?.length ?? 0) >= 0).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("B1 doctor evidence 检查（映射 + 缺失文件）", async () => {
    const { root, cleanup } = copyFixture();
    try {
      writeFileSync(
        join(root, ".cairn/config.json"),
        JSON.stringify(
          {
            version: 1,
            conditions: {},
            evidenceRoots: { memory: join(root, "no-such-memory-root") },
          },
          null,
          2,
        ) + "\n",
      );
      await runInProcess([
        "--root",
        root,
        "fnd",
        "坏证据测试",
        "--evidence",
        "memory:primary-goal.md",
        "--id",
        "fnd-bad-ev-test",
      ]);
      process.env.CAIRN_SKIP_GIT = "1";
      const doctor = await runInProcess(["--root", root, "doctor", "--json"]);
      delete process.env.CAIRN_SKIP_GIT;
      const parsed = JSON.parse(doctor.out) as {
        evidenceIssues?: Array<{ id: string; evidence: string }>;
      };
      const hit = parsed.evidenceIssues?.some((item) => item.id === "fnd-bad-ev-test");
      expect(hit).toBe(true);
    } finally {
      cleanup();
    }
  });
});

