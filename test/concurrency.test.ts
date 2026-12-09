import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";

import { Store } from "../src/store.ts";
import { copyFixture, runCliAsync, runInProcess, tempDir } from "./helpers.ts";

describe("并发与合并", () => {
  test("A8 多进程并发新建不丢文件、id 不撞", async () => {
    const fixture = copyFixture();
    try {
      const count = 6;
      const results = await Promise.all(
        Array.from({ length: count }, (_, index) =>
          runCliAsync([
            "--root",
            fixture.root,
            "log",
            `并发实验 ${index}`,
            "--date",
            "2026-12-09",
            "--dir",
            "dir-cache",
          ]),
        ),
      );
      expect(results.every((result) => result.code === 0)).toBe(true);

      const store = Store.open(fixture.root);
      expect(store.nodes.size).toBe(49 + count);
      const created = [...store.nodes.values()].filter((node) => node.title.startsWith("并发实验"));
      expect(created.length).toBe(count);
      expect(new Set(created.map((node) => node.id)).size).toBe(count);
      expect(created.every((node) => /^exp-261209-\d{2}-[0-9a-z]{4}$/.test(node.id))).toBe(true);

      const files = readdirSync(join(fixture.root, ".cairn", "nodes"));
      expect(files.filter((name) => name.startsWith(".tmp-"))).toEqual([]);
    } finally {
      fixture.cleanup();
    }
  });

  test.skipIf(!Bun.which("git"))("A9 两个分支各自新增节点，Git 合并无冲突", async () => {
    const { root, cleanup } = tempDir("cairn-git-");
    try {
      const git = (args: string[]) =>
        Bun.spawnSync({
          cmd: ["git", "-c", "user.email=test@example.com", "-c", "user.name=Cairn Test", ...args],
          cwd: root,
          env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
          stdout: "pipe",
          stderr: "pipe",
        });

      const init = git(["init", "-b", "main"]);
      expect(init.exitCode, init.stderr.toString()).toBe(0);
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect(git(["add", "-A"]).exitCode).toBe(0);
      expect(git(["commit", "-m", "init"]).exitCode).toBe(0);

      expect(git(["checkout", "-b", "a"]).exitCode).toBe(0);
      const a = await runInProcess(["--root", root, "log", "分支 A 实验", "--date", "2026-12-09"]);
      expect(a.code, a.err).toBe(0);
      expect(git(["add", "-A"]).exitCode).toBe(0);
      expect(git(["commit", "-m", "a"]).exitCode).toBe(0);

      expect(git(["checkout", "main"]).exitCode).toBe(0);
      expect(git(["checkout", "-b", "b"]).exitCode).toBe(0);
      const b = await runInProcess(["--root", root, "log", "分支 B 实验", "--date", "2026-12-09"]);
      expect(b.code, b.err).toBe(0);
      expect(git(["add", "-A"]).exitCode).toBe(0);
      expect(git(["commit", "-m", "b"]).exitCode).toBe(0);

      expect(git(["checkout", "main"]).exitCode).toBe(0);
      const mergeA = git(["merge", "a", "-m", "merge a"]);
      expect(mergeA.exitCode, mergeA.stderr.toString()).toBe(0);
      const mergeB = git(["merge", "b", "-m", "merge b"]);
      expect(mergeB.exitCode, mergeB.stderr.toString()).toBe(0);

      const store = Store.open(root);
      const created = [...store.nodes.values()].filter((node) => node.title.startsWith("分支 "));
      expect(created.map((node) => node.title).sort()).toEqual(["分支 A 实验", "分支 B 实验"]);
      expect(new Set(created.map((node) => node.id)).size).toBe(2);
      expect(readdirSync(join(root, ".cairn", "nodes")).length).toBe(2);
    } finally {
      cleanup();
    }
  });
});
