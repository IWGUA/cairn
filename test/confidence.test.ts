import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { parseNode } from "../src/model.ts";
import { Store } from "../src/store.ts";
import { exportTree, loadTreeGraph } from "../src/tree.ts";
import { CLI, runInProcess, tempDir } from "./helpers.ts";

async function init(root: string): Promise<void> {
  const result = await runInProcess(["--root", root, "init"]);
  expect(result.code, result.err).toBe(0);
}

function notesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...notesUnder(path));
    else if (entry.name.endsWith(".md")) out.push(readFileSync(path, "utf8"));
  }
  return out;
}

describe("把握不是判决", () => {
  test("实验写下 low 才入文件；没写不是 medium；不改进行中的退出码", async () => {
    const { root, cleanup } = tempDir("cairn-confidence-");
    try {
      await init(root);
      const hyp = await runInProcess(["--root", root, "hyp", "还没解释", "--id", "hyp-open"]);
      expect(hyp.code, hyp.err).toBe(0);
      const logged = await runInProcess([
        "--root",
        root,
        "log",
        "还在跑",
        "--id",
        "exp-open",
        "--hyp",
        "hyp-open",
        "--confidence",
        "low",
      ]);
      expect(logged.code, logged.err).toBe(0);

      const file = readFileSync(join(root, ".cairn/nodes/exp-open.md"), "utf8");
      expect(file).toContain("confidence: low");
      expect(file).toContain("verdict: open");

      const blank = await runInProcess(["--root", root, "log", "没写把握", "--id", "exp-plain"]);
      expect(blank.code, blank.err).toBe(0);
      expect(readFileSync(join(root, ".cairn/nodes/exp-plain.md"), "utf8")).not.toContain("confidence:");

      const medium = await runInProcess([
        "--root",
        root,
        "log",
        "明确写下 medium",
        "--id",
        "exp-medium",
        "--confidence",
        " medium ",
      ]);
      expect(medium.code, medium.err).toBe(0);
      expect(readFileSync(join(root, ".cairn/nodes/exp-medium.md"), "utf8")).toContain("confidence: medium");

      const spaces = await runInProcess(["--root", root, "log", "空白把握", "--id", "exp-blank", "--confidence", "   "]);
      expect(spaces.code, spaces.err).toBe(0);
      expect(readFileSync(join(root, ".cairn/nodes/exp-blank.md"), "utf8")).not.toContain("confidence:");

      const bogus = await runInProcess(["--root", root, "log", "乱写", "--id", "exp-bogus", "--confidence", "sure"]);
      expect(bogus.code).not.toBe(0);
      expect(bogus.err).toContain("无效的置信度");
      expect(readdirSync(join(root, ".cairn/nodes")).includes("exp-bogus.md")).toBe(false);

      const frontier = await runInProcess(["--root", root, "frontier"]);
      expect(frontier.code).toBe(0);
      expect(frontier.out).toContain("置信度: low");
      const frontierLines = frontier.out.split("\n");
      const plainAt = frontierLines.findIndex((line) => line.includes("exp-plain"));
      expect(plainAt).toBeGreaterThan(-1);
      expect(frontierLines[plainAt + 1] ?? "").not.toContain("置信度:");

      const frontierJson = await runInProcess(["--root", root, "--json", "frontier"]);
      const frontierParsed = JSON.parse(frontierJson.out) as {
        inProgress: { id: string; confidence?: string }[];
      };
      expect(frontierParsed.inProgress.find((item) => item.id === "exp-open")?.confidence).toBe("low");
      expect(frontierParsed.inProgress.find((item) => item.id === "exp-plain")?.confidence).toBeUndefined();

      const brief = await runInProcess(["--root", root, "brief"]);
      expect(brief.out).toContain("置信度: low");
      const why = await runInProcess(["--root", root, "why", "exp-open"]);
      expect(why.out).toContain("置信度: low");
      const whyHyp = await runInProcess(["--root", root, "why", "hyp-open"]);
      expect(whyHyp.out).toContain("未定");
      expect(whyHyp.out).not.toContain("已证伪");

      const check = await runInProcess(["--root", root, "--json", "check", "low"]);
      expect(check.code).toBe(0);
      const checkParsed = JSON.parse(check.out) as {
        exitCode: number;
        hits: { id: string; field: string; deadEnd: boolean; confidence?: string }[];
      };
      expect(checkParsed.exitCode).toBe(0);
      const hit = checkParsed.hits.find((item) => item.id === "exp-open");
      expect(hit?.field).toBe("body");
      expect(hit?.deadEnd).toBe(false);
      expect(hit?.confidence).toBe("low");

      const out = join(root, "tree-out");
      mkdirSync(out);
      exportTree(loadTreeGraph(root), { outDir: out, projectRoot: root, scope: "full", date: "2026-12-16" });
      const notes = notesUnder(out);
      expect(notes.some((note) => note.includes("- 置信度: low"))).toBe(true);
      const plain = notes.find((note) => note.includes("exp-plain"));
      expect(plain).toBeTruthy();
      expect(plain).not.toContain("置信度:");
    } finally {
      cleanup();
    }
  });

  test("定案否定仍是 exit 3；把握不能代替条件；已定案可以改；假设仍按判决派生", async () => {
    const { root, cleanup } = tempDir("cairn-confidence-final-");
    try {
      await init(root);
      const hyp = await runInProcess(["--root", root, "hyp", "覆盖率不够", "--id", "hyp-cov"]);
      expect(hyp.code, hyp.err).toBe(0);

      const missing = await runInProcess([
        "--root",
        root,
        "log",
        "缺条件",
        "--id",
        "exp-bare",
        "--verdict",
        "refute",
        "--final",
        "--evidence",
        "runs://bare",
        "--confidence",
        "low",
      ]);
      expect(missing.code).not.toBe(0);
      expect(missing.err).toContain("conditions");

      const opened = await runInProcess([
        "--root",
        root,
        "log",
        "盐晶路径",
        "--id",
        "exp-dead",
        "--hyp",
        "hyp-cov",
        "--confidence",
        "low",
      ]);
      expect(opened.code, opened.err).toBe(0);

      const viaVerdict = await runInProcess(["--root", root, "verdict", "exp-dead", "refute", "--confidence", "high"]);
      expect(viaVerdict.code).not.toBe(0);
      expect(viaVerdict.err).toContain("未知选项");

      const judged = await runInProcess([
        "--root",
        root,
        "verdict",
        "exp-dead",
        "refute",
        "--final",
        "--conditions",
        "k=64",
        "--evidence",
        "runs://dead",
      ]);
      expect(judged.code, judged.err).toBe(0);
      const judgedFile = readFileSync(join(root, ".cairn/nodes/exp-dead.md"), "utf8");
      expect(judgedFile).toContain("confidence: low");
      expect(judgedFile).toContain("verdict: refute");
      expect(judgedFile).toContain("final: true");

      const check = await runInProcess(["--root", root, "--json", "check", "盐晶"]);
      expect(check.code).toBe(3);
      const parsed = JSON.parse(check.out) as {
        exitCode: number;
        hits: { id: string; role: string; reopenable: boolean; confidence?: string }[];
      };
      expect(parsed.exitCode).toBe(3);
      const hit = parsed.hits.find((item) => item.id === "exp-dead");
      expect(hit?.role).toBe("dead");
      expect(hit?.reopenable).toBe(false);
      expect(hit?.confidence).toBe("low");

      const text = await runInProcess(["--root", root, "check", "low"]);
      expect(text.code).toBe(3);
      expect(text.out).toContain("置信度: low");
      expect(text.out).toContain("field=body");

      const whyHyp = await runInProcess(["--root", root, "why", "hyp-cov"]);
      expect(whyHyp.out).toContain("已证伪");

      const brief = await runInProcess(["--root", root, "--json", "brief"]);
      const briefParsed = JSON.parse(brief.out) as {
        recentDeadEnds: { id: string; confidence?: string }[];
      };
      expect(briefParsed.recentDeadEnds.find((item) => item.id === "exp-dead")?.confidence).toBe("low");

      const edited = await runInProcess(["--root", root, "edit", "exp-dead", "--confidence", "high"]);
      expect(edited.code, edited.err).toBe(0);
      expect(readFileSync(join(root, ".cairn/nodes/exp-dead.md"), "utf8")).toContain("confidence: high");
      const still = await runInProcess(["--root", root, "--json", "check", "盐晶"]);
      expect(still.code).toBe(3);

      const cleared = await runInProcess(["--root", root, "edit", "exp-dead", "--confidence", ""]);
      expect(cleared.code, cleared.err).toBe(0);
      expect(readFileSync(join(root, ".cairn/nodes/exp-dead.md"), "utf8")).not.toContain("confidence:");
      const afterClear = await runInProcess(["--root", root, "--json", "check", "盐晶"]);
      expect(afterClear.code).toBe(3);
      const clearedHit = JSON.parse(afterClear.out) as { hits: { id: string; confidence?: string }[] };
      expect(clearedHit.hits.find((item) => item.id === "exp-dead")?.confidence).toBeUndefined();

      const blocker = await runInProcess(["--root", root, "blk", "一堵墙", "--id", "blk-one"]);
      expect(blocker.code, blocker.err).toBe(0);
      const wrongKind = await runInProcess(["--root", root, "edit", "blk-one", "--confidence", "low"]);
      expect(wrongKind.code).toBe(1);
      expect(wrongKind.err).toContain("只用于实验");
    } finally {
      cleanup();
    }
  });

  test("支持仍然支持：低把握不把假设改成未定，也不是定案否定", async () => {
    const { root, cleanup } = tempDir("cairn-confidence-support-");
    try {
      await init(root);
      const hyp = await runInProcess(["--root", root, "hyp", "k=128 更好", "--id", "hyp-ok"]);
      expect(hyp.code, hyp.err).toBe(0);
      const logged = await runInProcess([
        "--root",
        root,
        "log",
        "k=128 覆盖更好",
        "--id",
        "exp-ok",
        "--hyp",
        "hyp-ok",
        "--verdict",
        "support",
        "--final",
        "--conditions",
        "k=128",
        "--evidence",
        "runs://k128",
        "--confidence",
        "low",
      ]);
      expect(logged.code, logged.err).toBe(0);
      const why = await runInProcess(["--root", root, "why", "hyp-ok"]);
      expect(why.out).toContain("已支持");
      expect(why.out).not.toContain("已证伪");
      const check = await runInProcess(["--root", root, "--json", "check", "k=128"]);
      expect(check.code).toBe(0);
      const parsed = JSON.parse(check.out) as { exitCode: number; hits: { id: string; deadEnd: boolean }[] };
      expect(parsed.exitCode).toBe(0);
      expect(parsed.hits.find((item) => item.id === "exp-ok")?.deadEnd).toBe(false);
    } finally {
      cleanup();
    }
  });

  test("旧文件读成空串；坏值读不进来；结论的缺省仍是 medium；import 只接受三个词", async () => {
    const { root, cleanup } = tempDir("cairn-confidence-parse-");
    try {
      await init(root);
      const old = parseNode("---\nid: exp-old\nkind: experiment\ntitle: 旧文件\nverdict: open\n---\n# 旧文件\n");
      if (old.node?.kind !== "experiment") throw new Error(old.error ?? "parse failed");
      expect(old.node.confidence).toBe("");

      const bad = parseNode("---\nid: exp-bad\nkind: experiment\ntitle: 坏值\nverdict: open\nconfidence: sure\n---\n# 坏值\n");
      expect(bad.node).toBeNull();
      expect(bad.error).toContain("无效的 confidence");

      writeFileSync(
        join(root, ".cairn/nodes/exp-bad.md"),
        "---\nid: exp-bad\nkind: experiment\ntitle: 坏值\nverdict: open\nconfidence: sure\n---\n# 坏值\n",
      );
      const store = Store.open(root);
      expect(store.nodes.has("exp-bad")).toBe(false);
      expect(store.issues.some((issue) => issue.code === "parse-error" && issue.message.includes("confidence"))).toBe(
        true,
      );
      expect(() => loadTreeGraph(root)).toThrow(/confidence/);

      const finding = await runInProcess(["--root", root, "fnd", "一条结论", "--id", "fnd-one"]);
      expect(finding.code, finding.err).toBe(0);
      expect(readFileSync(join(root, ".cairn/nodes/fnd-one.md"), "utf8")).toContain("confidence: medium");
      const findingEdit = await runInProcess(["--root", root, "edit", "fnd-one", "--confidence", "high"]);
      expect(findingEdit.code).toBe(1);
      expect(findingEdit.err).toContain("只用于实验");
      expect(readFileSync(join(root, ".cairn/nodes/fnd-one.md"), "utf8")).toContain("confidence: medium");

      const source = join(root, "in.jsonl");
      writeFileSync(
        source,
        [
          JSON.stringify({ title: "带回把握", id: "exp-import", confidence: "  low  " }),
          JSON.stringify({ title: "乱写把握", id: "exp-import-bad", confidence: "sure" }),
        ].join("\n") +
          "\n",
      );
      const imported = await runInProcess(["--root", root, "import", source]);
      expect(imported.code).toBe(1);
      expect(imported.out).toContain("low / medium / high");
      const importedNode = Store.open(root).nodes.get("exp-import");
      if (importedNode?.kind !== "experiment") throw new Error("exp-import missing");
      expect(importedNode.confidence).toBe("low");
      expect(importedNode.verdict).toBe("untriaged");
      expect(Store.open(root).nodes.has("exp-import-bad")).toBe(false);
    } finally {
      cleanup();
    }
  });

  test("mcp log 接受 confidence", async () => {
    const { root, cleanup } = tempDir("cairn-confidence-mcp-");
    try {
      await init(root);
      const proc = Bun.spawn({
        cmd: [process.execPath, CLI, "--root", root, "mcp"],
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
      const request = {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "log",
          arguments: { title: "MCP 把握", id: "exp-mcp-confidence", confidence: "low" },
        },
      };
      proc.stdin.write(`${JSON.stringify(request)}\n`);
      proc.stdin.end();
      const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      expect(code, stderr).toBe(0);
      const response = JSON.parse(stdout.trim()) as {
        result?: { isError?: boolean; structuredContent?: { node?: { confidence?: string } } };
      };
      expect(response.result?.isError).toBeFalsy();
      expect(response.result?.structuredContent?.node?.confidence).toBe("low");
      expect(readFileSync(join(root, ".cairn/nodes/exp-mcp-confidence.md"), "utf8")).toContain("confidence: low");
    } finally {
      cleanup();
    }
  });
});
