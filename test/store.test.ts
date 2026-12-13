import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { CairnError } from "../src/errors.ts";
import { newExperiment } from "../src/model.ts";
import { Store } from "../src/store.ts";
import { copyFixture, runCli, tempDir } from "./helpers.ts";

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

  test("findRoot 只在 Git 仓库内从子目录向上找，不跨项目", () => {
    const { root, cleanup } = tempDir();
    try {
      Store.init(root);
      const nested = join(root, ".cairn", "nodes");
      expect(Store.findRoot(nested)).toBeNull();
      mkdirSync(join(root, ".git"));
      expect(Store.findRoot(nested)).toBe(root);
      expect(Store.resolveProjectRoot(join(root, ".cairn"))).toBe(root);
    } finally {
      cleanup();
    }
  });

  test("祖先目录的 .cairn 不会被读进当前目录", () => {
    const parent = tempDir("cairn-ancestor-");
    try {
      Store.init(parent.root);
      writeFileSync(
        join(parent.root, ".cairn", "nodes", "fnd-ancestor.md"),
        "---\nid: fnd-ancestor\nkind: finding\ntitle: 祖先结论\n---\n# 祖先结论\n",
      );
      const child = join(parent.root, "child");
      mkdirSync(child);
      expect(Store.findRoot(child)).toBeNull();
      const result = runCli(["ls", "--json"], { cwd: child });
      expect(result.code).toBe(1);
      expect(result.err + result.out).toContain("不跨项目向上查找");
      expect(result.out).not.toContain("fnd-ancestor");

      const allowed = runCli(["init"], { cwd: child });
      expect(allowed.code).toBe(0);
      expect(existsSync(join(child, ".cairn", "config.json"))).toBe(true);

      const nested = join(parent.root, "nested");
      mkdirSync(nested);
      mkdirSync(join(parent.root, ".git"));
      const blocked = runCli(["init"], { cwd: nested });
      expect(blocked.code).toBe(1);
      expect(blocked.err + blocked.out).toContain(parent.root);
      expect(existsSync(join(nested, ".cairn"))).toBe(false);

      const forced = runCli(["init", "--force"], { cwd: nested });
      expect(forced.code).toBe(0);
      expect(existsSync(join(nested, ".cairn", "config.json"))).toBe(true);
    } finally {
      parent.cleanup();
    }
  });

  test("非 Git 项目在子目录里必须 --root；符号链接项目根仍可读", () => {
    const project = tempDir("cairn-real-");
    const holder = tempDir("cairn-link-");
    try {
      Store.init(project.root);
      const nested = join(project.root, "src");
      mkdirSync(nested);
      expect(Store.findRoot(nested)).toBeNull();
      const missed = runCli(["ls", "--json"], { cwd: nested });
      expect(missed.code).toBe(1);
      const found = runCli(["--root", project.root, "ls", "--json"], { cwd: nested });
      expect(found.code).toBe(0);

      const mirror = join(holder.root, "mirror");
      symlinkSync(project.root, mirror);
      const viaLink = runCli(["--root", mirror, "ls", "--json"]);
      expect(viaLink.code).toBe(0);
    } finally {
      project.cleanup();
      holder.cleanup();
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

  test("config.roots 不再并入外部节点，并报 error", () => {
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

      const store = Store.open(primary.root);
      expect(store.nodes.has("fnd-extra")).toBe(false);
      expect(store.issues.some((issue) => issue.code === "roots-disabled" && issue.severity === "error")).toBe(true);
    } finally {
      primary.cleanup();
      extra.cleanup();
    }
  });

  test("指向 .cairn 之外的节点符号链接不读入图", () => {
    const primary = tempDir();
    const extra = tempDir();
    try {
      Store.init(primary.root);
      const outside = join(extra.root, "fnd-outside.md");
      writeFileSync(outside, "---\nid: fnd-outside\nkind: finding\ntitle: 外部结论\n---\n# 外部结论\n");
      symlinkSync(outside, join(primary.root, ".cairn", "nodes", "fnd-outside.md"));
      const store = Store.open(primary.root);
      expect(store.nodes.has("fnd-outside")).toBe(false);
      expect(store.issues.some((issue) => issue.code === "outside-data-dir" && issue.severity === "error")).toBe(true);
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
