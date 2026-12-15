import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { runInProcess, tempDir } from "./helpers.ts";

async function init(root: string): Promise<void> {
  const result = await runInProcess(["--root", root, "init"]);
  expect(result.code, result.err).toBe(0);
}

const SENTENCE = "换成大 runner 之后可以再试";

describe("自述可重开", () => {
  test("定案否定带 --reopen 后 frontier 含这句，check 仍是 exit 3，why 也带这句", async () => {
    const { root, cleanup } = tempDir("cairn-reopen-");
    try {
      await init(root);
      const logged = await runInProcess([
        "--root",
        root,
        "log",
        "盐实验失败",
        "--id",
        "exp-salt",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "runner=small",
        "--evidence",
        "runs://salt",
        "--reopen",
        SENTENCE,
      ]);
      expect(logged.code, logged.err).toBe(0);

      const file = readFileSync(join(root, ".cairn/nodes/exp-salt.md"), "utf8");
      expect(file).toContain(`reopen: ${SENTENCE}`);

      const frontier = await runInProcess(["--root", root, "frontier"]);
      expect(frontier.code).toBe(0);
      expect(frontier.out).toContain(SENTENCE);
      expect(frontier.out).toContain("自述可重开");

      const check = await runInProcess(["--root", root, "--json", "check", "盐实验"]);
      expect(check.code).toBe(3);
      const parsed = JSON.parse(check.out) as {
        exitCode: number;
        hits: Array<{ id: string; role: string; reopenable: boolean }>;
      };
      expect(parsed.exitCode).toBe(3);
      const hit = parsed.hits.find((item) => item.id === "exp-salt");
      expect(hit?.role).toBe("dead");
      expect(hit?.reopenable).toBe(false);

      const why = await runInProcess(["--root", root, "why", "exp-salt"]);
      expect(why.code).toBe(0);
      expect(why.out).toContain(SENTENCE);
      expect(why.out).toContain("自述可重开");
    } finally {
      cleanup();
    }
  });

  test("不带 --reopen 的定案否定，frontier 不出现「自述可重开」", async () => {
    const { root, cleanup } = tempDir("cairn-reopen-plain-");
    try {
      await init(root);
      const logged = await runInProcess([
        "--root",
        root,
        "log",
        "普通定案否定",
        "--id",
        "exp-plain",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "runner=small",
        "--evidence",
        "runs://plain",
      ]);
      expect(logged.code, logged.err).toBe(0);

      const frontier = await runInProcess(["--root", root, "frontier"]);
      expect(frontier.code).toBe(0);
      expect(frontier.out).not.toContain("自述可重开");

      const check = await runInProcess(["--root", root, "check", "普通定案"]);
      expect(check.code).toBe(3);
    } finally {
      cleanup();
    }
  });

  test("open 实验带 --reopen 被拒绝", async () => {
    const { root, cleanup } = tempDir("cairn-reopen-open-");
    try {
      await init(root);
      const logged = await runInProcess(["--root", root, "log", "还在做", "--reopen", "以后再说"]);
      expect(logged.code).toBe(1);
      expect(logged.err).toContain("定案否定");

      const notFinal = await runInProcess([
        "--root",
        root,
        "log",
        "未定案否定",
        "--verdict",
        "refute",
        "--conditions",
        "runner=small",
        "--evidence",
        "runs://x",
        "--reopen",
        "以后再说",
      ]);
      expect(notFinal.code).toBe(1);
      expect(notFinal.err).toContain("定案否定");

      const check = await runInProcess(["--root", root, "check", "还在做"]);
      expect(check.code).toBe(1);
    } finally {
      cleanup();
    }
  });

  test("verdict 只在定案否定时接受 --reopen；空字符串不写字段", async () => {
    const { root, cleanup } = tempDir("cairn-reopen-verdict-");
    try {
      await init(root);
      const opened = await runInProcess([
        "--root",
        root,
        "log",
        "待判实验",
        "--id",
        "exp-open",
      ]);
      expect(opened.code, opened.err).toBe(0);

      const support = await runInProcess([
        "--root",
        root,
        "verdict",
        "exp-open",
        "support",
        "--final",
        "--reopen",
        "不该写在这",
      ]);
      expect(support.code).toBe(1);
      expect(support.err).toContain("定案否定");

      const stillOpen = await runInProcess(["--root", root, "verdict", "exp-open", "open", "--reopen", "也不行"]);
      expect(stillOpen.code).toBe(1);
      expect(stillOpen.err).toContain("定案否定");

      const accepted = await runInProcess([
        "--root",
        root,
        "verdict",
        "exp-open",
        "refute",
        "--final",
        "--conditions",
        "runner=small",
        "--evidence",
        "runs://verdict",
        "--reopen",
        SENTENCE,
      ]);
      expect(accepted.code, accepted.err).toBe(0);
      const file = readFileSync(join(root, ".cairn/nodes/exp-open.md"), "utf8");
      expect(file).toContain(`reopen: ${SENTENCE}`);

      const emptied = await runInProcess([
        "--root",
        root,
        "log",
        "空句子",
        "--id",
        "exp-empty",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "runner=small",
        "--evidence",
        "runs://empty",
        "--reopen",
        "   ",
      ]);
      expect(emptied.code, emptied.err).toBe(0);
      const emptyFile = readFileSync(join(root, ".cairn/nodes/exp-empty.md"), "utf8");
      expect(emptyFile).not.toContain("reopen:");
    } finally {
      cleanup();
    }
  });

  test("有三路信号时不重复自述，check 仍是 exit 4", async () => {
    const { root, cleanup } = tempDir("cairn-reopen-signal-");
    try {
      await init(root);
      const configured = await runInProcess(["--root", root, "config", "set", "conditions.runner", "large"]);
      expect(configured.code, configured.err).toBe(0);

      const logged = await runInProcess([
        "--root",
        root,
        "log",
        "条件已经变了",
        "--id",
        "exp-drift",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "runner=small",
        "--evidence",
        "runs://drift",
        "--reopen",
        SENTENCE,
      ]);
      expect(logged.code, logged.err).toBe(0);

      const check = await runInProcess(["--root", root, "--json", "check", "条件已经"]);
      expect(check.code).toBe(4);
      const parsed = JSON.parse(check.out) as { exitCode: number; hits: Array<{ reopenable: boolean }> };
      expect(parsed.exitCode).toBe(4);
      expect(parsed.hits[0]?.reopenable).toBe(true);

      const frontier = await runInProcess(["--root", root, "frontier"]);
      expect(frontier.out).not.toContain("自述可重开");
      expect(frontier.out).not.toContain(SENTENCE);

      const why = await runInProcess(["--root", root, "why", "exp-drift"]);
      expect(why.out).toContain(SENTENCE);
      expect(why.out).toContain("条件差异");
    } finally {
      cleanup();
    }
  });
});
