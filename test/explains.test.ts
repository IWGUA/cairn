import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Store } from "../src/store.ts";
import { exportTree, loadTreeGraph } from "../src/tree.ts";
import { runInProcess, tempDir } from "./helpers.ts";

function readMarkdown(dir: string): string {
  let text = "";
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) text += readMarkdown(path);
    else if (entry.name.endsWith(".md")) text += readFileSync(path, "utf8");
  }
  return text;
}

describe("竞争解释", () => {
  test("一条 log 把新解释挂到观察上；否定一支不把整件事判死", async () => {
    const { root, cleanup } = tempDir("cairn-explains-");
    try {
      expect((await runInProcess(["--root", root, "init", "--name", "drop"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "dir", "掉点", "--id", "dir-drop"])).code).toBe(0);
      const observation = await runInProcess([
        "--root",
        root,
        "log",
        "准确率从 91.2 掉到 84.7",
        "--id",
        "exp-drop",
        "--dir",
        "dir-drop",
      ]);
      expect(observation.code, observation.err).toBe(0);

      const dead = await runInProcess([
        "--root",
        root,
        "log",
        "把 shuffle seed 加回去",
        "--of",
        "exp-drop",
        "--hyp",
        "new:dataloader 改了顺序",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "runner=small",
        "--evidence",
        "runs://seed",
      ]);
      expect(dead.code, dead.err).toBe(0);

      const live = await runInProcess([
        "--root",
        root,
        "log",
        "只在合法样本上算准确率",
        "--of",
        "exp-drop",
        "--hyp",
        "new:新 prompt 非法输出变多",
        "--verdict",
        "support",
        "--final",
        "--conditions",
        "runner=small",
        "--evidence",
        "runs://legal",
      ]);
      expect(live.code, live.err).toBe(0);
      expect(live.out).toContain("当前读法");

      const store = Store.open(root);
      const hypotheses = [...store.nodes.values()].filter((node) => node.kind === "hypothesis");
      expect(hypotheses).toHaveLength(2);
      for (const hypothesis of hypotheses) {
        if (hypothesis.kind !== "hypothesis") continue;
        expect(hypothesis.of).toEqual(["exp-drop"]);
        expect(hypothesis.direction).toEqual(["dir-drop"]);
      }
      const deadHyp = hypotheses.find((node) => node.title === "dataloader 改了顺序");
      const winner = hypotheses.find((node) => node.title === "新 prompt 非法输出变多");
      expect(deadHyp?.kind).toBe("hypothesis");
      if (deadHyp?.file) expect(readFileSync(deadHyp.file, "utf8")).toContain("解释观察");

      const checkBranch = await runInProcess(["--root", root, "check", "dataloader 改了顺序"]);
      expect(checkBranch.code, checkBranch.out).toBe(3);
      expect(checkBranch.out).toContain("新 prompt 非法输出变多");
      expect(checkBranch.out).toContain("当前读法");
      expect(checkBranch.out).toContain("整件事没有被判死");

      const checkObservation = await runInProcess(["--root", root, "check", "91.2"]);
      expect(checkObservation.code, checkObservation.out).toBe(0);
      expect(checkObservation.out).toContain("dataloader 改了顺序");
      expect(checkObservation.out).toContain("当前读法");

      const json = JSON.parse(
        (await runInProcess(["--root", root, "--json", "check", "dataloader 改了顺序"])).out,
      ) as {
        hits: Array<{ title: string; alternatives?: Array<{ winnerId: string | null }> }>;
      };
      const hit = json.hits.find((item) => item.title === "dataloader 改了顺序");
      expect(hit?.alternatives?.[0]?.winnerId).toBe(winner?.id);

      const why = await runInProcess(["--root", root, "why", "dataloader 改了顺序"]);
      expect(why.code, why.err).toBe(0);
      expect(why.out).toContain("解释观察");
      expect(why.out).toContain("exp-drop");

      const out = mkdtempSync(join(tmpdir(), "cairn-explains-tree-"));
      exportTree(loadTreeGraph(root), {
        outDir: out,
        projectRoot: root,
        directionId: null,
        scope: "full",
      });
      const treeText = readMarkdown(out);
      expect(treeText).toContain("解释");
      expect(treeText).toContain("exp-drop");
    } finally {
      cleanup();
    }
  });

  test("已有假设没挂到观察上时拒绝，观察不能又是检验", async () => {
    const { root, cleanup } = tempDir("cairn-explains-reject-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "准确率掉了", "--id", "exp-drop"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "hyp", "别的解释", "--id", "hyp-other"])).code).toBe(0);

      const missingOf = await runInProcess([
        "--root",
        root,
        "log",
        "再试一次",
        "--of",
        "exp-drop",
        "--hyp",
        "hyp-other",
      ]);
      expect(missingOf.code).toBe(1);
      expect(missingOf.err).toContain("没有解释");
      expect(Store.open(root).nodes.has("hyp-other")).toBe(true);
      expect([...Store.open(root).nodes.values()].some((node) => node.title === "再试一次")).toBe(false);

      const noHyp = await runInProcess(["--root", root, "log", "没有解释", "--of", "exp-drop"]);
      expect(noHyp.code).toBe(1);
      expect(noHyp.err).toContain("--hyp");

      expect((await runInProcess(["--root", root, "hyp", "循环", "--id", "hyp-cycle"])).code).toBe(0);
      const tested = await runInProcess([
        "--root",
        root,
        "log",
        "检验循环",
        "--id",
        "exp-cycle",
        "--hyp",
        "hyp-cycle",
      ]);
      expect(tested.code, tested.err).toBe(0);
      const cycle = await runInProcess(["--root", root, "edit", "hyp-cycle", "--of", "exp-cycle"]);
      expect(cycle.code).toBe(1);
      expect(cycle.err).toContain("正在检验");

      const store = Store.open(root);
      const hypothesis = store.nodes.get("hyp-cycle");
      if (hypothesis?.kind !== "hypothesis") throw new Error("hyp-cycle missing");
      hypothesis.of = ["exp-cycle"];
      store.save(hypothesis);
      const doctor = await runInProcess(["--root", root, "doctor"]);
      expect(doctor.code).toBe(1);
      expect(doctor.out).toContain("explains-cycle");
    } finally {
      cleanup();
    }
  });
});
