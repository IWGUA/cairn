import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { parseNode } from "../src/model.ts";
import { Store } from "../src/store.ts";
import { exportTree, loadTreeGraph } from "../src/tree.ts";
import { CLI, runInProcess, tempDir } from "./helpers.ts";

const BOUND = "只在 chunked reader: 文件大于 2GB";
const TOKEN = "SCOPE9k2";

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

describe("适用范围", () => {
  test("--scope 写进文件，进行中看得见，不改退出码，也不把假设判死", async () => {
    const { root, cleanup } = tempDir("cairn-scope-");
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
        "--scope",
        `${BOUND} ${TOKEN}`,
      ]);
      expect(logged.code, logged.err).toBe(0);

      const file = readFileSync(join(root, ".cairn/nodes/exp-open.md"), "utf8");
      expect(file).toContain(`scope: "${BOUND} ${TOKEN}"`);
      expect(file).toContain("verdict: open");
      expect(file).not.toContain("conditions:");

      const blank = await runInProcess(["--root", root, "log", "没写范围", "--id", "exp-plain"]);
      expect(blank.code, blank.err).toBe(0);
      expect(readFileSync(join(root, ".cairn/nodes/exp-plain.md"), "utf8")).not.toContain("scope:");

      const spaces = await runInProcess(["--root", root, "log", "空白范围", "--id", "exp-blank", "--scope", "   "]);
      expect(spaces.code, spaces.err).toBe(0);
      expect(readFileSync(join(root, ".cairn/nodes/exp-blank.md"), "utf8")).not.toContain("scope:");

      const frontier = await runInProcess(["--root", root, "frontier"]);
      expect(frontier.code).toBe(0);
      expect(frontier.out).toContain(`范围: ${BOUND} ${TOKEN}`);
      const frontierLines = frontier.out.split("\n");
      const plainAt = frontierLines.findIndex((line) => line.includes("exp-plain"));
      expect(plainAt).toBeGreaterThan(-1);
      expect(frontierLines[plainAt + 1] ?? "").not.toContain("范围:");

      const frontierJson = await runInProcess(["--root", root, "--json", "frontier"]);
      const frontierParsed = JSON.parse(frontierJson.out) as {
        inProgress: { id: string; scope?: string }[];
      };
      expect(frontierParsed.inProgress.find((item) => item.id === "exp-open")?.scope).toBe(`${BOUND} ${TOKEN}`);
      expect(frontierParsed.inProgress.find((item) => item.id === "exp-plain")?.scope).toBeUndefined();

      const brief = await runInProcess(["--root", root, "brief"]);
      expect(brief.out).toContain(`范围: ${BOUND} ${TOKEN}`);
      const why = await runInProcess(["--root", root, "why", "exp-open"]);
      expect(why.out).toContain(`范围: ${BOUND} ${TOKEN}`);
      const whyHyp = await runInProcess(["--root", root, "why", "hyp-open"]);
      expect(whyHyp.out).toContain("未定");
      expect(whyHyp.out).not.toContain("已证伪");

      const check = await runInProcess(["--root", root, "--json", "check", TOKEN]);
      expect(check.code).toBe(0);
      const checkParsed = JSON.parse(check.out) as {
        exitCode: number;
        hits: { id: string; field: string; deadEnd: boolean; scope?: string }[];
      };
      expect(checkParsed.exitCode).toBe(0);
      const hit = checkParsed.hits.find((item) => item.id === "exp-open");
      expect(hit?.field).toBe("body");
      expect(hit?.deadEnd).toBe(false);
      expect(hit?.scope).toBe(`${BOUND} ${TOKEN}`);

      const out = join(root, "tree-out");
      mkdirSync(out);
      exportTree(loadTreeGraph(root), { outDir: out, projectRoot: root, scope: "full", date: "2026-12-16" });
      const notes = notesUnder(out);
      expect(notes.some((note) => note.includes(`- 范围: ${BOUND} ${TOKEN}`))).toBe(true);
      const plain = notes.find((note) => note.includes("cairn_id: exp-plain") || note.includes("exp-plain"));
      expect(plain).toBeTruthy();
      expect(plain).not.toContain("范围:");
    } finally {
      cleanup();
    }
  });

  test("定案否定仍是 exit 3；范围不能代替条件；已定案可以改范围", async () => {
    const { root, cleanup } = tempDir("cairn-scope-final-");
    try {
      await init(root);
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
        "--scope",
        "只在小 runner",
      ]);
      expect(missing.code).not.toBe(0);
      expect(missing.err).toContain("conditions");

      const logged = await runInProcess([
        "--root",
        root,
        "log",
        "盐晶路径已死",
        "--id",
        "exp-dead",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "runner=small",
        "--evidence",
        "runs://dead",
        "--scope",
        "只在 chunked reader",
      ]);
      expect(logged.code, logged.err).toBe(0);

      const byTitle = await runInProcess(["--root", root, "--json", "check", "盐晶"]);
      expect(byTitle.code).toBe(3);
      const titleParsed = JSON.parse(byTitle.out) as {
        exitCode: number;
        hits: { id: string; role: string; reopenable: boolean; scope?: string }[];
      };
      expect(titleParsed.exitCode).toBe(3);
      const titleHit = titleParsed.hits.find((item) => item.id === "exp-dead");
      expect(titleHit?.role).toBe("dead");
      expect(titleHit?.reopenable).toBe(false);
      expect(titleHit?.scope).toBe("只在 chunked reader");

      const byScope = await runInProcess(["--root", root, "check", "chunked"]);
      expect(byScope.code).toBe(3);
      expect(byScope.out).toContain("范围: 只在 chunked reader");
      expect(byScope.out).toContain("field=body");

      const brief = await runInProcess(["--root", root, "--json", "brief"]);
      const briefParsed = JSON.parse(brief.out) as {
        recentDeadEnds: { id: string; scope?: string }[];
      };
      expect(briefParsed.recentDeadEnds.find((item) => item.id === "exp-dead")?.scope).toBe("只在 chunked reader");
      const briefText = await runInProcess(["--root", root, "brief"]);
      expect(briefText.out).toContain("范围: 只在 chunked reader");

      const viaVerdict = await runInProcess([
        "--root",
        root,
        "verdict",
        "exp-dead",
        "refute",
        "--scope",
        "不该走这条",
      ]);
      expect(viaVerdict.code).not.toBe(0);
      expect(viaVerdict.err).toContain("未知选项");

      const edited = await runInProcess(["--root", root, "edit", "exp-dead", "--scope", "三个 seed 都复现才算这一段"]);
      expect(edited.code, edited.err).toBe(0);
      const file = readFileSync(join(root, ".cairn/nodes/exp-dead.md"), "utf8");
      expect(file).toContain("scope: 三个 seed 都复现才算这一段");
      expect(file).not.toContain("chunked reader");
      expect(file).toContain("verdict: refute");
      expect(file).toContain("final: true");

      const cleared = await runInProcess(["--root", root, "edit", "exp-dead", "--scope", ""]);
      expect(cleared.code, cleared.err).toBe(0);
      expect(readFileSync(join(root, ".cairn/nodes/exp-dead.md"), "utf8")).not.toContain("scope:");

      const blocker = await runInProcess(["--root", root, "blk", "一堵墙", "--id", "blk-one"]);
      expect(blocker.code, blocker.err).toBe(0);
      const wrongKind = await runInProcess(["--root", root, "edit", "blk-one", "--scope", BOUND]);
      expect(wrongKind.code).toBe(1);
      expect(wrongKind.err).toContain("只用于实验或结论");
    } finally {
      cleanup();
    }
  });

  test("结论可以写范围，命中它不是定案否定", async () => {
    const { root, cleanup } = tempDir("cairn-scope-finding-");
    try {
      await init(root);
      const experiment = await runInProcess(["--root", root, "log", "占位实验", "--id", "exp-hold"]);
      expect(experiment.code, experiment.err).toBe(0);
      const finding = await runInProcess([
        "--root",
        root,
        "fnd",
        "chunked 不适合大文件",
        "--id",
        "fnd-bound",
        "--scope",
        `不含 streaming ${TOKEN}`,
      ]);
      expect(finding.code, finding.err).toBe(0);
      const file = readFileSync(join(root, ".cairn/nodes/fnd-bound.md"), "utf8");
      expect(file).toContain(`scope: 不含 streaming ${TOKEN}`);

      const why = await runInProcess(["--root", root, "why", "fnd-bound"]);
      expect(why.out).toContain(`范围: 不含 streaming ${TOKEN}`);

      const check = await runInProcess(["--root", root, "--json", "check", TOKEN]);
      expect(check.code).toBe(0);
      const parsed = JSON.parse(check.out) as {
        exitCode: number;
        hits: { id: string; field: string; deadEnd: boolean; scope?: string }[];
      };
      expect(parsed.exitCode).toBe(0);
      const hit = parsed.hits.find((item) => item.id === "fnd-bound");
      expect(hit?.field).toBe("body");
      expect(hit?.deadEnd).toBe(false);
      expect(hit?.scope).toBe(`不含 streaming ${TOKEN}`);

      const cleared = await runInProcess(["--root", root, "edit", "fnd-bound", "--scope", ""]);
      expect(cleared.code, cleared.err).toBe(0);
      expect(readFileSync(join(root, ".cairn/nodes/fnd-bound.md"), "utf8")).not.toContain("scope:");

      const direction = await runInProcess(["--root", root, "dir", "一条方向", "--id", "dir-one", "--scope", BOUND]);
      expect(direction.code).not.toBe(0);
      expect(direction.err).toContain("未知选项");
    } finally {
      cleanup();
    }
  });

  test("import 把范围带回未判读实验；缺字段的旧文件读成空串", async () => {
    const { root, cleanup } = tempDir("cairn-scope-import-");
    try {
      await init(root);
      const source = join(root, "in.jsonl");
      writeFileSync(source, `${JSON.stringify({ title: "带回范围", id: "exp-import", scope: `  ${BOUND}  ` })}\n`);
      const imported = await runInProcess(["--root", root, "import", source]);
      expect(imported.code, imported.err).toBe(0);
      const node = Store.open(root).nodes.get("exp-import");
      if (node?.kind !== "experiment") throw new Error("exp-import missing");
      expect(node.scope).toBe(BOUND);
      expect(node.verdict).toBe("untriaged");

      const parsed = parseNode("---\nid: exp-old\nkind: experiment\ntitle: 旧文件\nverdict: open\n---\n# 旧文件\n");
      if (parsed.node?.kind !== "experiment") throw new Error(parsed.error ?? "parse failed");
      expect(parsed.node.scope).toBe("");

      const finding = parseNode("---\nid: fnd-old\nkind: finding\ntitle: 旧结论\n---\n# 旧结论\n");
      if (finding.node?.kind !== "finding") throw new Error(finding.error ?? "parse failed");
      expect(finding.node.scope).toBe("");
    } finally {
      cleanup();
    }
  });

  test("mcp log 接受 scope", async () => {
    const { root, cleanup } = tempDir("cairn-scope-mcp-");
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
          arguments: { title: "MCP 范围", id: "exp-mcp-scope", scope: BOUND },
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
        result?: { isError?: boolean; structuredContent?: { node?: { scope?: string } } };
      };
      expect(response.result?.isError).toBeFalsy();
      expect(response.result?.structuredContent?.node?.scope).toBe(BOUND);
      expect(readFileSync(join(root, ".cairn/nodes/exp-mcp-scope.md"), "utf8")).toContain("scope:");
    } finally {
      cleanup();
    }
  });
});
