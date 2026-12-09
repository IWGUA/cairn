import { describe, expect, test } from "bun:test";

import { searchNodes, splitQueryArgs } from "../src/search.ts";
import { fixtureSession } from "./helpers.ts";

describe("search", () => {
  const graph = fixtureSession().graph;
  const nodes = [...graph.nodes.values()];

  test("精确 id 优先级最高", () => {
    const top = searchNodes(nodes, ["exp-261204-01"])[0];
    expect(top?.node.id).toBe("exp-261204-01");
    expect(top?.score).toBe(1000);
    expect(top?.field).toBe("id");
  });

  test("标题精确匹配", () => {
    const top = searchNodes(nodes, ["esbuild 整链替换 POC"])[0];
    expect(top?.node.id).toBe("exp-261204-01");
    expect(top?.score).toBe(950);
    expect(top?.field).toBe("title");
  });

  test("别名精确匹配（中英混排）", () => {
    const top = searchNodes(nodes, ["cache hit rate"])[0];
    expect(top?.node.id).toBe("exp-261202-01");
    expect(top?.score).toBe(900);
    expect(top?.field).toBe("alias");
  });

  test("正文命中也算，但分数最低", () => {
    const matches = searchNodes(nodes, ["workspace 链接"]);
    expect(matches.length).toBeGreaterThan(0);
    expect(matches[0]?.field).toBe("body");
    expect(matches[0]?.score).toBeLessThan(500);
  });

  test("多词是 AND 语义", () => {
    const matches = searchNodes(nodes, ["增量", "monorepo"]);
    expect(matches.some((match) => match.node.id === "exp-261204-02")).toBe(true);
    expect(searchNodes(nodes, ["增量", "不存在的词"]).length).toBe(0);
  });

  test("中文子串与大小写 / 全半角归一", () => {
    expect(searchNodes(nodes, ["缓存卷"]).some((match) => match.node.id === "exp-261202-02")).toBe(true);
    expect(searchNodes(nodes, ["FLAKY 隔离"]).some((match) => match.node.id === "exp-261203-02")).toBe(true);
  });

  test("查询拆词与无结果", () => {
    expect(splitQueryArgs(["增量 编译,monorepo"])).toEqual(["增量", "编译", "monorepo"]);
    expect(searchNodes(nodes, [])).toEqual([]);
    expect(searchNodes(nodes, ["kubernetes", "调度"])).toEqual([]);
  });
});
