import { describe, expect, test } from "bun:test";

import { FIXTURE, runInProcess } from "./helpers.ts";

const DEAD_END_QUERIES: Array<{ query: string; id: string }> = [
  { query: "默认缓存配置", id: "exp-261202-01" },
  { query: "esbuild 整链", id: "exp-261204-01" },
  { query: "增量编译接入", id: "exp-261204-02" },
  { query: "增量编译二次复核", id: "exp-261204-03" },
  { query: "镜像瘦身", id: "exp-261205-03" },
  { query: "pnpm 安装提速", id: "exp-261205-04" },
  { query: "shard 拆分", id: "exp-261206-01" },
  { query: "关闭 sourcemap", id: "exp-261206-02" },
  { query: "tar 归档缓存", id: "exp-261206-03" },
  { query: "工具链", id: "dir-toolchain" },
];

const ALIAS_QUERIES: Array<{ query: string; id: string }> = [
  { query: "cache hit rate", id: "exp-261202-01" },
  { query: "共享缓存", id: "blk-cache-shared" },
  { query: "base image slim", id: "exp-261205-03" },
  { query: "换编译器", id: "exp-261204-01" },
  { query: "增量构建", id: "exp-261204-02" },
  { query: "incremental build", id: "exp-261204-02" },
  { query: "镜像裁剪", id: "exp-261205-03" },
  { query: "缓存不共享", id: "blk-cache-shared" },
  { query: "flaky 隔离", id: "exp-261203-02" },
  { query: "打包器替换", id: "exp-261204-01" },
];

describe("check: 验收场景", () => {
  test("A1 十条已知死路全部 exit 3，并给对节点", async () => {
    for (const { query, id } of DEAD_END_QUERIES) {
      const result = await runInProcess(["--root", FIXTURE, "check", query]);
      expect(result.code, `query=${query}\n${result.out}\n${result.err}`).toBe(3);
      expect(result.out, `query=${query}`).toContain(id);
    }
  });

  test("A2 同义说法 10/10 命中别名", async () => {
    let hits = 0;
    for (const { query, id } of ALIAS_QUERIES) {
      const result = await runInProcess(["--root", FIXTURE, "check", query]);
      if (result.code !== 1 && result.out.includes(id)) hits++;
    }
    expect(hits).toBeGreaterThanOrEqual(8);
    expect(hits).toBe(10);
  });

  test("A4 前提被推翻时标出并 exit 4", async () => {
    const result = await runInProcess(["--root", FIXTURE, "check", "超时 15 分钟"]);
    expect(result.code).toBe(4);
    expect(result.out).toContain("exp-261205-02");
    expect(result.out).toContain("fnd-timeout-8");
    expect(result.out).toContain("推翻");
  });

  test("A5 条件变化时并排显示新旧值并 exit 4", async () => {
    const result = await runInProcess(["--root", FIXTURE, "check", "大 runner"]);
    expect(result.code).toBe(4);
    expect(result.out).toContain("runner=large");
    expect(result.out).toContain("runner=small");
  });

  test("A7 查无记录时带覆盖率提示，且不表述为“新路”", async () => {
    const result = await runInProcess(["--root", FIXTURE, "check", "kubernetes 调度"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("没有命中记录");
    expect(result.out).toContain("已判读");
    expect(result.out).toContain("87.5%");
    expect(result.out).not.toContain("新路");
    expect(result.out).toContain("不等于没走过");
  });

  test("JSON 输出包含命中、信号、汇总与退出码", async () => {
    const result = await runInProcess(["--root", FIXTURE, "--json", "check", "超时 15 分钟"]);
    expect(result.code).toBe(4);
    const data = JSON.parse(result.out) as {
      ok: boolean;
      hits: Array<{ id: string; role: string; signals: { stalePremises: unknown[] } }>;
      summary: { deadEnds: number; reopenable: number };
      exitCode: number;
    };
    expect(data.ok).toBe(true);
    const hit = data.hits.find((item) => item.id === "exp-261205-02");
    expect(hit).toBeDefined();
    expect(hit?.role).toBe("retryable");
    expect(hit?.signals.stalePremises.length).toBe(1);
    expect(data.summary.deadEnds).toBe(1);
    expect(data.summary.reopenable).toBe(1);
    expect(data.exitCode).toBe(4);
  });
});
