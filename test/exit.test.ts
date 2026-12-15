import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { parseNode } from "../src/model.ts";
import { Store } from "../src/store.ts";
import { exportTree, loadTreeGraph } from "../src/tree.ts";
import { CLI, runInProcess, tempDir } from "./helpers.ts";

const BAR = "3 个 seed: 方差稳住";
const TOKEN = "qwerty-exit-bar";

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

describe("收尾标准", () => {
  test("--exit 写进文件，进行中看得见，不改退出码，也不把假设判死", async () => {
    const { root, cleanup } = tempDir("cairn-exit-");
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
        "--exit",
        `${BAR} ${TOKEN}`,
      ]);
      expect(logged.code, logged.err).toBe(0);

      const file = readFileSync(join(root, ".cairn/nodes/exp-open.md"), "utf8");
      expect(file).toContain(`exitCriteria: "${BAR} ${TOKEN}"`);
      expect(file).toContain("verdict: open");

      const blank = await runInProcess(["--root", root, "log", "没写标准", "--id", "exp-plain"]);
      expect(blank.code, blank.err).toBe(0);
      expect(readFileSync(join(root, ".cairn/nodes/exp-plain.md"), "utf8")).not.toContain("exitCriteria:");

      const spaces = await runInProcess(["--root", root, "log", "空白标准", "--id", "exp-blank", "--exit", "   "]);
      expect(spaces.code, spaces.err).toBe(0);
      expect(readFileSync(join(root, ".cairn/nodes/exp-blank.md"), "utf8")).not.toContain("exitCriteria:");

      const frontier = await runInProcess(["--root", root, "frontier"]);
      expect(frontier.code).toBe(0);
      expect(frontier.out).toContain(`收尾: ${BAR} ${TOKEN}`);
      const frontierLines = frontier.out.split("\n");
      const plainAt = frontierLines.findIndex((line) => line.includes("exp-plain"));
      expect(plainAt).toBeGreaterThan(-1);
      expect(frontierLines[plainAt + 1] ?? "").not.toContain("收尾:");

      const frontierJson = await runInProcess(["--root", root, "--json", "frontier"]);
      const frontierParsed = JSON.parse(frontierJson.out) as {
        inProgress: { id: string; exitCriteria?: string }[];
      };
      expect(frontierParsed.inProgress.find((item) => item.id === "exp-open")?.exitCriteria).toBe(`${BAR} ${TOKEN}`);
      expect(frontierParsed.inProgress.find((item) => item.id === "exp-plain")?.exitCriteria).toBeUndefined();

      const brief = await runInProcess(["--root", root, "brief"]);
      expect(brief.out).toContain(`收尾: ${BAR} ${TOKEN}`);
      const why = await runInProcess(["--root", root, "why", "exp-open"]);
      expect(why.out).toContain(`收尾: ${BAR} ${TOKEN}`);
      const whyHyp = await runInProcess(["--root", root, "why", "hyp-open"]);
      expect(whyHyp.out).toContain("未定");
      expect(whyHyp.out).not.toContain("已证伪");

      const check = await runInProcess(["--root", root, "--json", "check", TOKEN]);
      expect(check.code).toBe(0);
      const checkParsed = JSON.parse(check.out) as {
        exitCode: number;
        hits: { id: string; field: string; deadEnd: boolean }[];
      };
      expect(checkParsed.exitCode).toBe(0);
      const hit = checkParsed.hits.find((item) => item.id === "exp-open");
      expect(hit?.field).toBe("body");
      expect(hit?.deadEnd).toBe(false);

      const out = join(root, "tree-out");
      mkdirSync(out);
      exportTree(loadTreeGraph(root), { outDir: out, projectRoot: root, scope: "full", date: "2026-12-16" });
      const notes = notesUnder(out);
      expect(notes.some((note) => note.includes(`- 收尾: ${BAR} ${TOKEN}`))).toBe(true);
      const plain = notes.find((note) => note.includes("cairn_id: exp-plain") || note.includes("exp-plain"));
      expect(plain).toBeTruthy();
      expect(plain).not.toContain("收尾:");
    } finally {
      cleanup();
    }
  });

  test("定案否定仍是 exit 3；已定案可以改收尾标准，不能从 verdict 写，结论上也不能写", async () => {
    const { root, cleanup } = tempDir("cairn-exit-final-");
    try {
      await init(root);
      const logged = await runInProcess([
        "--root",
        root,
        "log",
        "盐路已死",
        "--id",
        "exp-dead",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "runner=small",
        "--evidence",
        "runs://dead",
        "--exit",
        "换大 runner 也不算重开",
      ]);
      expect(logged.code, logged.err).toBe(0);

      const check = await runInProcess(["--root", root, "--json", "check", "换大 runner"]);
      expect(check.code).toBe(3);
      const parsed = JSON.parse(check.out) as {
        exitCode: number;
        hits: { id: string; role: string; reopenable: boolean }[];
      };
      expect(parsed.exitCode).toBe(3);
      const hit = parsed.hits.find((item) => item.id === "exp-dead");
      expect(hit?.role).toBe("dead");
      expect(hit?.reopenable).toBe(false);

      const viaVerdict = await runInProcess([
        "--root",
        root,
        "verdict",
        "exp-dead",
        "refute",
        "--exit",
        "不该走这条",
      ]);
      expect(viaVerdict.code).not.toBe(0);
      expect(viaVerdict.err).toContain("未知选项");

      const edited = await runInProcess(["--root", root, "edit", "exp-dead", "--exit", "三个 seed 都复现才算做完"]);
      expect(edited.code, edited.err).toBe(0);
      const file = readFileSync(join(root, ".cairn/nodes/exp-dead.md"), "utf8");
      expect(file).toContain("exitCriteria: 三个 seed 都复现才算做完");
      expect(file).not.toContain("换大 runner");
      expect(file).toContain("verdict: refute");
      expect(file).toContain("final: true");

      const cleared = await runInProcess(["--root", root, "edit", "exp-dead", "--exit", ""]);
      expect(cleared.code, cleared.err).toBe(0);
      expect(readFileSync(join(root, ".cairn/nodes/exp-dead.md"), "utf8")).not.toContain("exitCriteria:");

      const finding = await runInProcess(["--root", root, "fnd", "一条结论", "--id", "fnd-one"]);
      expect(finding.code, finding.err).toBe(0);
      const wrongKind = await runInProcess(["--root", root, "edit", "fnd-one", "--exit", BAR]);
      expect(wrongKind.code).toBe(1);
      expect(wrongKind.err).toContain("只用于实验");
    } finally {
      cleanup();
    }
  });

  test("import 把收尾标准带回未判读实验；缺字段的旧文件读成空串", async () => {
    const { root, cleanup } = tempDir("cairn-exit-import-");
    try {
      await init(root);
      const source = join(root, "in.jsonl");
      writeFileSync(
        source,
        `${JSON.stringify({ title: "带回标准", id: "exp-import", exitCriteria: `  ${BAR}  ` })}\n`,
      );
      const imported = await runInProcess(["--root", root, "import", source]);
      expect(imported.code, imported.err).toBe(0);
      const node = Store.open(root).nodes.get("exp-import");
      if (node?.kind !== "experiment") throw new Error("exp-import missing");
      expect(node.exitCriteria).toBe(BAR);
      expect(node.verdict).toBe("untriaged");

      const parsed = parseNode("---\nid: exp-old\nkind: experiment\ntitle: 旧文件\nverdict: open\n---\n# 旧文件\n");
      if (parsed.node?.kind !== "experiment") throw new Error(parsed.error ?? "parse failed");
      expect(parsed.node.exitCriteria).toBe("");
    } finally {
      cleanup();
    }
  });

  test("mcp log 接受 exit", async () => {
    const { root, cleanup } = tempDir("cairn-exit-mcp-");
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
          arguments: { title: "MCP 收尾", id: "exp-mcp-exit", exit: BAR },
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
        result?: { isError?: boolean; structuredContent?: { node?: { exitCriteria?: string } } };
      };
      expect(response.result?.isError).toBeFalsy();
      expect(response.result?.structuredContent?.node?.exitCriteria).toBe(BAR);
      expect(readFileSync(join(root, ".cairn/nodes/exp-mcp-exit.md"), "utf8")).toContain("exitCriteria:");
    } finally {
      cleanup();
    }
  });
});
