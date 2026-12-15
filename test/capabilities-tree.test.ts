import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const html = readFileSync(join(import.meta.dir, "../docs/capabilities.html"), "utf8");

test("capabilities 页写出 cairn-tree 命令，并把 import 标成已可用", () => {
  expect(html).toContain("cairn-tree init");
  expect(html).toContain("cairn-tree add");
  expect(html).toContain("cairn-tree plan");
  expect(html).toContain("cairn-tree unplan");
  expect(html).toContain("--out");
  expect(html).toContain("--direction");
  expect(html).toContain("JSONL");
  expect(html).toContain("<code>import</code>");
});
