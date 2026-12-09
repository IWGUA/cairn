import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { runInProcess, tempDir } from "./helpers.ts";

describe("cli", () => {
  test("顶层帮助、命令帮助与版本", async () => {
    const top = await runInProcess(["--help"]);
    expect(top.code).toBe(0);
    expect(top.out).toContain("cairn — 探索路线图");
    expect(top.out).toContain("check");

    const command = await runInProcess(["log", "--help"]);
    expect(command.code).toBe(0);
    expect(command.out).toContain("cairn log");
    expect(command.out).toContain("--final");

    const version = await runInProcess(["--version"]);
    expect(version.code).toBe(0);
    expect(version.out).toContain("cairn 0.1.0");
  });

  test("未知命令 / 未知选项 / 缺少选项值都是 exit 1", async () => {
    const unknownCommand = await runInProcess(["nope"]);
    expect(unknownCommand.code).toBe(1);
    expect(unknownCommand.err).toContain("未知命令");

    const unknownFlag = await runInProcess(["stats", "--nope"]);
    expect(unknownFlag.code).toBe(1);
    expect(unknownFlag.err).toContain("未知选项");

    const missingValue = await runInProcess(["log", "标题", "--dir"]);
    expect(missingValue.code).toBe(1);
    expect(missingValue.err).toContain("需要一个值");
  });

  test("全局 --root 可放在命令前或后", async () => {
    const fixture = tempDir();
    try {
      const init = await runInProcess(["--root", fixture.root, "init"]);
      expect(init.code).toBe(0);
      expect(existsSync(join(fixture.root, ".cairn", "config.json"))).toBe(true);

      const after = await runInProcess(["stats", "--root", fixture.root]);
      expect(after.code).toBe(0);
      expect(after.out).toContain("0 节点");
    } finally {
      fixture.cleanup();
    }
  });

  test("JSON 模式下错误也输出可解析的 JSON", async () => {
    const fixture = tempDir();
    try {
      await runInProcess(["--root", fixture.root, "init"]);
      const result = await runInProcess(["--root", fixture.root, "--json", "check"]);
      expect(result.code).toBe(1);
      const data = JSON.parse(result.out) as { ok: boolean; error: { code: string; message: string } };
      expect(data.ok).toBe(false);
      expect(data.error.code).toBe("usage");
      expect(data.error.message).toContain("check");
    } finally {
      fixture.cleanup();
    }
  });

  test("未初始化目录给出明确提示", async () => {
    const fixture = tempDir();
    try {
      const result = await runInProcess(["--root", fixture.root, "stats"]);
      expect(result.code).toBe(1);
      expect(result.err).toContain("cairn init");
    } finally {
      fixture.cleanup();
    }
  });
});
