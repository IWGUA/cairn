import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Store } from "../src/store.ts";
import { runInProcess, tempDir } from "./helpers.ts";

async function initProject(prefix: string) {
  const project = tempDir(prefix);
  const init = await runInProcess(["--root", project.root, "init", "--name", prefix]);
  expect(init.code, init.err).toBe(0);
  return project;
}

describe("requireHypothesis opt-in", () => {
  test("默认关闭：config get 读 false，log 不挂假设照常成功", async () => {
    const project = await initProject("cairn-reqhyp-off-");
    try {
      const got = await runInProcess(["--root", project.root, "--json", "config", "get", "requireHypothesis"]);
      expect(got.code, got.err).toBe(0);
      expect((JSON.parse(got.out) as { value: unknown }).value).toBe(false);

      const logged = await runInProcess(["--root", project.root, "log", "不挂假设也行", "--id", "exp-off"]);
      expect(logged.code, logged.err).toBe(0);
      const node = Store.open(project.root).nodes.get("exp-off");
      if (node?.kind !== "experiment") throw new Error("unexpected");
      expect(node.hypothesis).toEqual([]);
    } finally {
      project.cleanup();
    }
  });

  test("config set requireHypothesis 收 true/false/1/0，其他值拒绝", async () => {
    const project = await initProject("cairn-reqhyp-cfg-");
    try {
      const bad = await runInProcess(["--root", project.root, "config", "set", "requireHypothesis", "yes"]);
      expect(bad.code).toBe(1);
      expect(bad.err).toContain("requireHypothesis");

      const on = await runInProcess(["--root", project.root, "config", "set", "requireHypothesis", "1"]);
      expect(on.code, on.err).toBe(0);
      const gotOn = await runInProcess(["--root", project.root, "--json", "config", "get", "requireHypothesis"]);
      expect((JSON.parse(gotOn.out) as { value: unknown }).value).toBe(true);

      const off = await runInProcess(["--root", project.root, "config", "set", "requireHypothesis", "false"]);
      expect(off.code, off.err).toBe(0);
      const gotOff = await runInProcess(["--root", project.root, "--json", "config", "get", "requireHypothesis"]);
      expect((JSON.parse(gotOff.out) as { value: unknown }).value).toBe(false);
    } finally {
      project.cleanup();
    }
  });

  test("开启后 log 缺 --hyp 非零退出并给下一步；--hyp new: 和已有 id 都放行", async () => {
    const project = await initProject("cairn-reqhyp-log-");
    try {
      expect(
        (await runInProcess(["--root", project.root, "config", "set", "requireHypothesis", "true"])).code,
      ).toBe(0);

      const missing = await runInProcess(["--root", project.root, "log", "缺假设"]);
      expect(missing.code).toBe(1);
      expect(missing.err).toContain("requireHypothesis");
      expect(missing.err).toContain("cairn hyp");
      expect(missing.err).toContain("--hyp new:<标题>");
      expect(Store.open(project.root).nodes.size).toBe(0);

      const empty = await runInProcess(["--root", project.root, "log", "空假设", "--hyp", ""]);
      expect(empty.code).toBe(1);
      expect(empty.err).toContain("requireHypothesis");

      const created = await runInProcess([
        "--root",
        project.root,
        "log",
        "同命令建假设",
        "--id",
        "exp-new",
        "--hyp",
        "new:新解释",
        "--verdict",
        "open",
      ]);
      expect(created.code, created.err).toBe(0);

      await runInProcess(["--root", project.root, "dir", "方向一", "--id", "dir-one"]);
      await runInProcess(["--root", project.root, "hyp", "既有假设", "--id", "hyp-one", "--dir", "dir-one"]);
      const withExisting = await runInProcess([
        "--root",
        project.root,
        "log",
        "挂既有假设",
        "--id",
        "exp-existing",
        "--hyp",
        "hyp-one",
        "--verdict",
        "open",
      ]);
      expect(withExisting.code, withExisting.err).toBe(0);

      const store = Store.open(project.root);
      const createdNode = store.nodes.get("exp-new");
      if (createdNode?.kind !== "experiment") throw new Error("unexpected");
      expect(createdNode.hypothesis).toHaveLength(1);
      const createdHyp = store.nodes.get(createdNode.hypothesis[0]!);
      expect(createdHyp?.kind).toBe("hypothesis");
      expect(createdHyp?.title).toBe("新解释");
      const existingNode = store.nodes.get("exp-existing");
      if (existingNode?.kind !== "experiment") throw new Error("unexpected");
      expect(existingNode.hypothesis).toEqual(["hyp-one"]);
    } finally {
      project.cleanup();
    }
  });

  test("开启后 edit 不能摘掉最后一个假设；还有别的假设时可以摘", async () => {
    const project = await initProject("cairn-reqhyp-edit-");
    try {
      await runInProcess(["--root", project.root, "dir", "方向一", "--id", "dir-one"]);
      await runInProcess(["--root", project.root, "hyp", "假设甲", "--id", "hyp-a", "--dir", "dir-one"]);
      await runInProcess(["--root", project.root, "hyp", "假设乙", "--id", "hyp-b", "--dir", "dir-one"]);
      const logged = await runInProcess([
        "--root",
        project.root,
        "log",
        "双假设实验",
        "--id",
        "exp-dual",
        "--hyp",
        "hyp-a",
        "--hyp",
        "hyp-b",
        "--verdict",
        "open",
      ]);
      expect(logged.code, logged.err).toBe(0);
      expect(
        (await runInProcess(["--root", project.root, "config", "set", "requireHypothesis", "true"])).code,
      ).toBe(0);

      const removeOne = await runInProcess(["--root", project.root, "edit", "exp-dual", "--hyp-remove", "hyp-b"]);
      expect(removeOne.code, removeOne.err).toBe(0);
      let node = Store.open(project.root).nodes.get("exp-dual");
      if (node?.kind !== "experiment") throw new Error("unexpected");
      expect(node.hypothesis).toEqual(["hyp-a"]);

      const removeLast = await runInProcess(["--root", project.root, "edit", "exp-dual", "--hyp-remove", "hyp-a"]);
      expect(removeLast.code).toBe(1);
      expect(removeLast.err).toContain("requireHypothesis");
      expect(removeLast.err).toContain("保留一条假设");
      const after = readFileSync(join(project.root, ".cairn/nodes/exp-dual.md"), "utf8");
      node = Store.open(project.root).nodes.get("exp-dual");
      if (node?.kind !== "experiment") throw new Error("unexpected");
      expect(node.hypothesis).toEqual(["hyp-a"]);
      expect(after).toContain("hyp-a");

      // 关闭后可以摘掉最后一个
      await runInProcess(["--root", project.root, "config", "set", "requireHypothesis", "false"]);
      const offRemove = await runInProcess(["--root", project.root, "edit", "exp-dual", "--hyp-remove", "hyp-a"]);
      expect(offRemove.code, offRemove.err).toBe(0);
      node = Store.open(project.root).nodes.get("exp-dual");
      if (node?.kind !== "experiment") throw new Error("unexpected");
      expect(node.hypothesis).toEqual([]);
    } finally {
      project.cleanup();
    }
  });

  test("doctor 只在开关开启时报 experiment-no-hypothesis warning，不自动回填；import 不受影响", async () => {
    const project = await initProject("cairn-reqhyp-doctor-");
    try {
      const logged = await runInProcess(["--root", project.root, "log", "旧实验", "--id", "exp-old", "--verdict", "open"]);
      expect(logged.code, logged.err).toBe(0);
      const before = readFileSync(join(project.root, ".cairn/nodes/exp-old.md"), "utf8");

      const offDoctor = await runInProcess(["--root", project.root, "doctor", "--json"]);
      expect(offDoctor.code, offDoctor.err).toBe(0);
      expect(offDoctor.out).not.toContain("experiment-no-hypothesis");

      await runInProcess(["--root", project.root, "config", "set", "requireHypothesis", "true"]);
      const onDoctor = await runInProcess(["--root", project.root, "doctor", "--json"]);
      expect(onDoctor.code, onDoctor.err).toBe(0);
      const parsed = JSON.parse(onDoctor.out) as {
        ok: boolean;
        warnings: Array<{ code: string; message: string; details?: { id?: string } }>;
      };
      expect(parsed.ok).toBe(true);
      const warning = parsed.warnings.find((item) => item.code === "experiment-no-hypothesis");
      expect(warning).toBeDefined();
      expect(warning?.message).toContain("exp-old");
      expect(warning?.details?.id).toBe("exp-old");

      const human = await runInProcess(["--root", project.root, "doctor"]);
      expect(human.code, human.err).toBe(0);
      expect(human.out).toContain("experiment-no-hypothesis");

      const after = readFileSync(join(project.root, ".cairn/nodes/exp-old.md"), "utf8");
      expect(after).toBe(before);

      const jsonl = join(project.root, "old.jsonl");
      writeFileSync(jsonl, `${JSON.stringify({ id: "exp-imported", title: "导入旧实验", date: "2026-12-01" })}\n`);
      const imported = await runInProcess(["--root", project.root, "import", jsonl]);
      expect(imported.code, imported.err).toBe(0);
      expect(Store.open(project.root).nodes.has("exp-imported")).toBe(true);
    } finally {
      project.cleanup();
    }
  });
});
