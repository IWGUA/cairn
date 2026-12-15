import { describe, expect, test } from "bun:test";

import {
  beadIdError,
  bodyWithHeading,
  newExperiment,
  newFinding,
  parseNode,
  serializeNode,
  validateExperiment,
  validateNode,
} from "../src/model.ts";

describe("model: frontmatter", () => {
  test("serialize -> parse 往返保留全部字段与未知字段", () => {
    const node = newExperiment("exp-1", "标题: 带冒号 #tag");
    node.date = "2026-12-09";
    node.title = "标题: 带冒号 #tag";
    node.direction = ["dir-a"];
    node.hypothesis = ["hyp-b"];
    node.from = ["exp-1"];
    node.method = "method";
    node.conditions = ["runner=small", "jobs=2"];
    node.result = "result";
    node.verdict = "refute";
    node.final = true;
    node.hits = ["blk-c"];
    node.yields = ["fnd-d"];
    node.assumes = ["fnd-e"];
    node.evidence = ["runs://x", "路径:行 12"];
    node.commit = "abc";
    node.reopen = "当 ios: 26 时可重开";
    node.bead = "bd-a3f8.1";
    node.aliases = ["别名 1", "it's"];
    node.body = "# 标题\n\n正文";
    node.extra["custom"] = "值";
    node.extra["count"] = 3;

    const text = serializeNode(node);
    const parsed = parseNode(text);
    expect(parsed.error).toBeNull();
    const out = parsed.node!;
    expect(out.kind).toBe("experiment");
    if (out.kind !== "experiment") throw new Error("unexpected");
    expect(out.id).toBe(node.id);
    expect(out.title).toBe(node.title);
    expect(out.direction).toEqual(["dir-a"]);
    expect(out.conditions).toEqual(["runner=small", "jobs=2"]);
    expect(out.evidence).toEqual(["runs://x", "路径:行 12"]);
    expect(out.reopen).toBe("当 ios: 26 时可重开");
    expect(text).toContain('reopen: "当 ios: 26 时可重开"');
    expect(out.bead).toBe("bd-a3f8.1");
    expect(text).toContain("\nbead: bd-a3f8.1\n");
    expect(text.split("\nbead:")[0]).not.toContain("bd-a3f8");
    expect(out.aliases).toEqual(["别名 1", "it's"]);
    expect(out.body).toBe("# 标题\n\n正文");
    expect((out.extra as Record<string, unknown>).custom).toBe("值");
    expect((out.extra as Record<string, unknown>).count).toBe(3);
  });

  test("支持内联列表、单引号、标量转列表与 BOM/CRLF", () => {
    const text =
      "﻿---\r\n" +
      "id: exp-1\r\n" +
      "kind: experiment\r\n" +
      'title: "标题: 带冒号"\r\n' +
      "direction: [dir-a, dir-b]\r\n" +
      "hypothesis: hyp-a\r\n" +
      "conditions:\r\n" +
      "  - runner=small\r\n" +
      "verdict: open\r\n" +
      "x-custom: 42\r\n" +
      "---\r\n" +
      "# 正文\r\n";
    const parsed = parseNode(text);
    expect(parsed.error).toBeNull();
    const node = parsed.node!;
    expect(node.title).toBe("标题: 带冒号");
    expect(node.kind).toBe("experiment");
    if (node.kind === "experiment") {
      expect(node.direction).toEqual(["dir-a", "dir-b"]);
      expect(node.hypothesis).toEqual(["hyp-a"]);
      expect(node.conditions).toEqual(["runner=small"]);
      expect(node.verdict).toBe("open");
    }
    expect((node.extra as Record<string, unknown>)["x-custom"]).toBe(42);
  });

  test("缺少 frontmatter / 无效 kind / 无效 verdict 都明确报错", () => {
    expect(parseNode("# plain markdown").error).toContain("frontmatter");
    expect(parseNode("---\nid: x\nkind: nope\ntitle: t\n---\n").error).toContain("kind");
    expect(parseNode("---\nid: x\nkind: experiment\ntitle: t\nverdict: maybe\n---\n").error).toContain("verdict");
  });

  test("嵌套 YAML 不支持但会报错，不静默丢字段", () => {
    const parsed = parseNode("---\nid: x\nkind: blocker\ntitle: t\nmeta:\n  nested: 1\n---\n");
    expect(parsed.node).toBeNull();
    expect(parsed.error).toContain("嵌套");
  });

  test("关系块写入正文、解析时剥离，链接可用自定义 href", () => {
    const node = newExperiment("exp-1", "t");
    node.date = "2026-12-09";
    node.direction = ["dir-a"];
    node.hits = ["blk-b"];
    node.yields = ["fnd-c"];
    node.body = "# t\n\n正文";

    const text = serializeNode(node);
    expect(text).toContain("<!-- cairn:relations -->");
    expect(text).toContain("[dir-a](dir-a.md)");
    expect(text).toContain("[blk-b](blk-b.md)");
    expect(text).toContain("[fnd-c](fnd-c.md)");

    const parsed = parseNode(text);
    expect(parsed.node?.body).toBe("# t\n\n正文");
    expect(parsed.node?.body).not.toContain("cairn:relations");

    const nested = serializeNode(node, { href: (id) => `../nodes/${id}.md` });
    expect(nested).toContain("[dir-a](../nodes/dir-a.md)");
    // 解析后再序列化不会叠加关系块
    const reparsed = parseNode(text).node!;
    const again = serializeNode(reparsed);
    expect(again.match(/cairn:relations/g)?.length).toBe(2); // 开始 + 结束各一次
  });

  test("空正文与标题行", () => {
    expect(bodyWithHeading("T", "")).toBe("# T\n");
    expect(bodyWithHeading("T", "# 已有\n\n内容")).toBe("# 已有\n\n内容\n");
    expect(bodyWithHeading("T", "内容")).toBe("# T\n\n内容\n");
  });
});

describe("model: bead id", () => {
  test("接受 bd- 式与仓库前缀式，只拒绝空串与非法字符", () => {
    expect(beadIdError("bd-a1b2")).toBeNull();
    expect(beadIdError("  bd-a3f8.1  ")).toBeNull();
    expect(beadIdError("new_muse_1_3-bmk")).toBeNull();
    expect(beadIdError("bd-")).toBeNull();
    expect(beadIdError("BD-a1b2")).toBeNull();
    expect(beadIdError("")).toContain("空");
    expect(beadIdError("   ")).toContain("空");
    expect(beadIdError("bad bead!")).toContain("不合法");
    expect(beadIdError("-leading-dash")).not.toBeNull();
    expect(beadIdError("slash/id")).not.toBeNull();
    expect(beadIdError("a b")).not.toBeNull();
  });

  test("未填写的 bead 不写入 frontmatter", () => {
    const text = serializeNode(newExperiment("exp-1", "t"));
    expect(text).not.toMatch(/^bead:/m);
  });
});

describe("model: validation", () => {
  test("定案否定必须有 conditions 和 evidence（commit 也算证据）", () => {
    const node = newExperiment("exp-1", "t");
    node.verdict = "refute";
    node.final = true;
    let errors = validateExperiment(node);
    expect(errors.some((error) => error.includes("conditions"))).toBe(true);
    expect(errors.some((error) => error.includes("evidence"))).toBe(true);

    node.conditions = ["runner=small"];
    node.commit = "abc123";
    errors = validateExperiment(node);
    expect(errors).toEqual([]);
  });

  test("blocked 必须有 hits；inconclusive 必须写原因；final 不能配 open", () => {
    const blocked = newExperiment("exp-1", "t");
    blocked.verdict = "blocked";
    expect(validateExperiment(blocked).some((error) => error.includes("卡点"))).toBe(true);
    blocked.hits = ["blk-1"];
    expect(validateExperiment(blocked)).toEqual([]);

    const inconclusive = newExperiment("exp-2", "t");
    inconclusive.verdict = "inconclusive";
    expect(validateExperiment(inconclusive).some((error) => error.includes("原因"))).toBe(true);
    inconclusive.result = "样本不足";
    expect(validateExperiment(inconclusive)).toEqual([]);

    const openFinal = newExperiment("exp-3", "t");
    openFinal.verdict = "open";
    openFinal.final = true;
    expect(validateExperiment(openFinal).some((error) => error.includes("final"))).toBe(true);
  });

  test("空 reopen 不写入 frontmatter", () => {
    const node = newExperiment("exp-1", "t");
    node.reopen = "   ";
    const text = serializeNode(node);
    expect(text).not.toContain("reopen:");
    const parsed = parseNode(text);
    expect(parsed.error).toBeNull();
    if (parsed.node?.kind !== "experiment") throw new Error("unexpected");
    expect(parsed.node.reopen).toBe("");
  });

  test("条件必须是 轴=值；节点不能引用自己", () => {
    const node = newFinding("fnd-1", "t");
    node.conditions = ["没有等号"];
    expect(validateNode(node).some((error) => error.includes("轴=值"))).toBe(true);

    node.conditions = [];
    node.supersedes = ["fnd-1"];
    expect(validateNode(node).some((error) => error.includes("自己"))).toBe(true);
  });
});
