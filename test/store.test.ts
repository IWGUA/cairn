import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { CairnError } from "../src/errors.ts";
import { newExperiment } from "../src/model.ts";
import { Store } from "../src/store.ts";
import { copyFixture, tempDir } from "./helpers.ts";

describe("store", () => {
  test("init 建出 config.json、nodes/ 与 .gitignore", () => {
    const { root, cleanup } = tempDir();
    try {
      const store = Store.init(root, { name: "demo" });
      expect(existsSync(join(root, ".cairn", "config.json"))).toBe(true);
      expect(existsSync(join(root, ".cairn", "nodes"))).toBe(true);
      expect(existsSync(join(root, ".cairn", ".gitignore"))).toBe(true);
      expect(store.config.name).toBe("demo");
      expect(store.nodes.size).toBe(0);
    } finally {
      cleanup();
    }
  });

  test("findRoot 从子目录向上找到项目根", () => {
    const { root, cleanup } = tempDir();
    try {
      Store.init(root);
      expect(Store.findRoot(join(root, ".cairn", "nodes"))).toBe(root);
      expect(Store.resolveProjectRoot(join(root, ".cairn"))).toBe(root);
    } finally {
      cleanup();
    }
  });

  test("自动 id 按 前缀-YYMMDD-序号-随机后缀 递增（后缀保证跨分支不撞）", () => {
    const { root, cleanup } = tempDir();
    try {
      const store = Store.init(root);
      const make = (title: string, date: string) => {
        const node = newExperiment("", title);
        node.date = date;
        return store.create(node);
      };
      expect(make("A", "2026-12-09").id).toMatch(/^exp-261209-01-[0-9a-z]{4}$/);
      expect(make("B", "2026-12-09").id).toMatch(/^exp-261209-02-[0-9a-z]{4}$/);
      expect(make("C", "2026-12-10").id).toMatch(/^exp-261210-01-[0-9a-z]{4}$/);
    } finally {
      cleanup();
    }
  });

  test("显式 id 冲突报错；写入后没有临时文件残留", () => {
    const { root, cleanup } = tempDir();
    try {
      const store = Store.init(root);
      const first = newExperiment("readable-id", "标题");
      first.date = "2026-12-09";
      store.create(first);
      expect(() => {
        const second = newExperiment("readable-id", "标题 2");
        second.date = "2026-12-09";
        store.create(second);
      }).toThrow(CairnError);

      const files = readdirSync(join(root, ".cairn", "nodes"));
      expect(files).toContain("readable-id.md");
      expect(files.filter((name) => name.startsWith(".tmp-"))).toEqual([]);
    } finally {
      cleanup();
    }
  });

  test("save 原子更新并重新载入", () => {
    const { root, cleanup } = tempDir();
    try {
      const store = Store.init(root);
      const node = newExperiment("", "标题");
      node.date = "2026-12-09";
      node.direction = ["dir-a"];
      store.create(node);
      if (node.kind !== "experiment") throw new Error("unexpected");
      node.result = "更新后的结果";
      node.verdict = "support";
      node.final = true;
      store.save(node);

      const reloaded = Store.open(root);
      const out = reloaded.nodes.get(node.id);
      expect(out?.kind).toBe("experiment");
      if (out?.kind === "experiment") {
        expect(out.result).toBe("更新后的结果");
        expect(out.verdict).toBe("support");
        expect(out.final).toBe(true);
      }
      const content = readFileSync(join(root, ".cairn", "nodes", `${node.id}.md`), "utf8");
      expect(content).toContain("更新后的结果");
      expect(content).toContain("<!-- cairn:relations -->");
      expect(content).toContain("[dir-a](dir-a.md)");
    } finally {
      cleanup();
    }
  });

  test("加载中性 fixture：49 个节点且无 issue", () => {
    const { root, cleanup } = copyFixture();
    try {
      const store = Store.open(root);
      expect(store.nodes.size).toBe(49);
      expect(store.issues).toEqual([]);
    } finally {
      cleanup();
    }
  });

  test("多根只读并集；重复 id 报错", () => {
    const primary = tempDir();
    const extra = tempDir();
    try {
      Store.init(primary.root);
      mkdirSync(join(extra.root, "nodes"), { recursive: true });
      writeFileSync(
        join(extra.root, "nodes", "fnd-extra.md"),
        "---\nid: fnd-extra\nkind: finding\ntitle: 外部结论\n---\n# 外部结论\n",
      );
      const configPath = join(primary.root, ".cairn", "config.json");
      const config = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
      config.roots = [extra.root];
      writeFileSync(configPath, JSON.stringify(config, null, 2));

      let store = Store.open(primary.root);
      expect(store.nodes.has("fnd-extra")).toBe(true);
      expect(store.issues).toEqual([]);

      writeFileSync(
        join(primary.root, ".cairn", "nodes", "fnd-extra.md"),
        "---\nid: fnd-extra\nkind: finding\ntitle: 主根同名\n---\n",
      );
      store = Store.open(primary.root);
      expect(store.issues.some((issue) => issue.code === "duplicate-id")).toBe(true);
    } finally {
      primary.cleanup();
      extra.cleanup();
    }
  });

  test("解析错误与文件名不一致分别报 error / warning", () => {
    const { root, cleanup } = tempDir();
    try {
      Store.init(root);
      writeFileSync(join(root, ".cairn", "nodes", "bad.md"), "不是 frontmatter");
      writeFileSync(
        join(root, ".cairn", "nodes", "weird-name.md"),
        "---\nid: fnd-weird\nkind: finding\ntitle: 标题\n---\n",
      );
      const store = Store.open(root);
      expect(store.issues.some((issue) => issue.code === "parse-error" && issue.severity === "error")).toBe(true);
      expect(store.issues.some((issue) => issue.code === "file-name-mismatch" && issue.severity === "warning")).toBe(true);
    } finally {
      cleanup();
    }
  });
});
