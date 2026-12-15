import { describe, expect, test } from "bun:test";

import { Graph } from "../src/graph.ts";
import { blankNode, type BlockerNode, type ExperimentNode, type FindingNode } from "../src/model.ts";
import { Session } from "../src/session.ts";
import { copyFixture, fixtureSession } from "./helpers.ts";

describe("graph: fixture 派生状态", () => {
  const session = fixtureSession();
  const graph = session.graph;

  test("49 节点，无引用问题", () => {
    expect(graph.nodes.size).toBe(49);
    expect(graph.issues).toEqual([]);
  });

  test("覆盖率只统计有判决的实验", () => {
    expect(graph.coverage()).toEqual({ total: 24, adjudicated: 21, percent: 87.5 });
  });

  test("假设状态由 final 实验派生", () => {
    expect(graph.hypothesisStatus("hyp-cache-hit")).toBe("supported");
    expect(graph.hypothesisStatus("hyp-cache-prod")).toBe("refuted");
    expect(graph.hypothesisStatus("hyp-parallel-linear")).toBe("mixed");
    expect(graph.hypothesisStatus("hyp-toolchain-fast")).toBe("refuted");
    expect(graph.hypothesisStatus("hyp-incremental")).toBe("refuted");
    expect(graph.hypothesisStatus("hyp-image-slim")).toBe("refuted");
  });

  test("结论作废沿 supersedes 传播", () => {
    expect(graph.isSuperseded("fnd-timeout-8")).toBe(true);
    expect(graph.supersededBy("fnd-timeout-8")).toEqual(["fnd-timeout-15"]);
    expect(graph.isSuperseded("fnd-timeout-15")).toBe(false);
  });

  test("continuedBy 列出 from 指向它的实验", () => {
    expect(graph.continuedBy("exp-261205-04").map((experiment) => experiment.id)).toEqual(["exp-261206-06"]);
    expect(graph.continuedBy("exp-261203-04").map((experiment) => experiment.id)).toEqual(["exp-261206-05"]);
    expect(graph.continuedBy("exp-261206-06")).toEqual([]);
  });

  test("前提被推翻 -> stalePremises", () => {
    const signals = graph.reopenSignals(graph.require("exp-261205-02"));
    expect(signals.stalePremises).toEqual([
      { id: "fnd-timeout-8", title: "构建超时 8 分钟足够", supersededBy: ["fnd-timeout-15"] },
    ]);
    expect(graph.usersOfPremise("fnd-timeout-8").map((node) => node.id)).toContain("exp-261205-02");
  });

  test("卡点状态与挡住数量", () => {
    const shared = graph.blockerState("blk-cache-shared");
    expect(shared.effective).toBe("resolved");
    expect(shared.resolvers.map((node) => node.id)).toEqual(["exp-261202-02"]);

    expect(graph.blockerState("blk-ci-quota").effective).toBe("open");
    expect(graph.blockedCount("blk-no-mac-runner")).toBe(2);
    expect(graph.nodesHittingBlocker("blk-no-mac-runner").directions.map((node) => node.id)).toEqual(["dir-toolchain"]);
  });

  test("可重开信号：blocked 实验撞到已解卡点", () => {
    const signals = graph.reopenSignals(graph.require("exp-261203-01"));
    expect(signals.retryable).toBe(true);
    expect(signals.resolvedBlockers.map((blocker) => blocker.id)).toEqual(["blk-flaky-test"]);
    expect(graph.reopenSignals(graph.require("dir-toolchain")).retryable).toBe(false);
  });

  test("条件差异对当前默认值", () => {
    const experiment = graph.require("exp-261206-04");
    if (experiment.kind !== "experiment") throw new Error("unexpected");
    expect(graph.conditionDiffs(experiment.conditions)).toContainEqual({
      axis: "runner",
      expected: "small",
      actual: "large",
      status: "differs",
    });
    expect(graph.reopenSignals(experiment).conditionDiffs).toContainEqual({
      axis: "runner",
      expected: "small",
      actual: "large",
      status: "differs",
    });
  });

  test("path 沿 from / 假设 / 方向回溯到起点", () => {
    expect(graph.pathTo("exp-261205-02").map((node) => node.id)).toEqual(["dir-cache", "exp-261205-02"]);
    expect(graph.pathTo("fnd-timeout-15").map((node) => node.id)).toEqual([
      "dir-cache",
      "exp-261205-02",
      "fnd-timeout-15",
    ]);
  });

  test("疑似重复：新实验命中已有定案否定的标题", () => {
    const duplicates = graph.duplicateNewExperiments();
    expect(duplicates.map((item) => item.id)).toContain("exp-261206-06");
    expect(duplicates.find((item) => item.id === "exp-261206-06")?.matches).toContain("exp-261205-04");
  });

  test("邻域包含关联节点", () => {
    const direction = graph.neighborhoodForDirection("dir-cache");
    expect(direction.has("exp-261202-01")).toBe(true);
    expect(direction.has("blk-cache-shared")).toBe(true);
    expect(direction.has("fnd-cache-hit-low")).toBe(true);

    const blocker = graph.neighborhoodForBlocker("blk-cache-shared");
    expect(blocker.has("exp-261202-01")).toBe(true);
    expect(blocker.has("exp-261202-02")).toBe(true);
  });

  test("fixture 不变式无问题", () => {
    expect(graph.invariantIssues()).toEqual([]);
  });
});

describe("graph: 可变场景", () => {
  test("解药结论被推翻后，卡点标为 dubious", () => {
    const { root, cleanup } = copyFixture();
    try {
      const session = new Session(root);
      const store = session.store;
      const antidote = blankNode("finding", "解药 A");
      store.create(antidote);

      const blocker = store.nodes.get("blk-ci-quota") as BlockerNode;
      blocker.status = "resolved";
      blocker.resolvedBy = [antidote.id];
      store.save(blocker);

      const better = blankNode("finding", "更强的否定 B") as FindingNode;
      better.supersedes = [antidote.id];
      store.create(better);

      const graph = new Graph(store);
      const state = graph.blockerState("blk-ci-quota");
      expect(state.effective).toBe("dubious");
      expect(state.supersededResolvers).toEqual([antidote.id]);
    } finally {
      cleanup();
    }
  });

  test("解掉卡点后 blocked 实验与 dead 方向都可重开", () => {
    const { root, cleanup } = copyFixture();
    try {
      const session = new Session(root);
      const store = session.store;
      const blocker = store.nodes.get("blk-no-mac-runner") as BlockerNode;
      blocker.status = "resolved";
      blocker.resolvedBy = ["exp-261204-01"];
      store.save(blocker);

      const graph = new Graph(store);
      const experiment = graph.require("exp-261204-04") as ExperimentNode;
      expect(graph.reopenSignals(experiment).retryable).toBe(true);
      expect(graph.reopenSignals(experiment).resolvedBlockers[0]?.id).toBe("blk-no-mac-runner");
      expect(graph.reopenSignals(graph.require("dir-toolchain")).retryable).toBe(true);
    } finally {
      cleanup();
    }
  });
});
