import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { calendarDateError, newExperiment, validateNode } from "../src/model.ts";
import { Store } from "../src/store.ts";
import { runInProcess, tempDir } from "./helpers.ts";

describe("calendarDateError", () => {
  test("accepts real days, including leap day, and rejects dates that do not exist", () => {
    expect(calendarDateError("")).toBeNull();
    expect(calendarDateError("2024-02-29")).toBeNull();
    expect(calendarDateError("2000-02-29")).toBeNull();
    expect(calendarDateError("2026-12-15")).toBeNull();
    expect(calendarDateError("2026-01-31")).toBeNull();
    expect(calendarDateError("2026-04-30")).toBeNull();

    expect(calendarDateError("2026-13-01")).toContain("01–12");
    expect(calendarDateError("2026-00-01")).toContain("01–12");
    expect(calendarDateError("2026-02-29")).toContain("日须落在该月");
    expect(calendarDateError("2026-02-29")).toContain("28");
    expect(calendarDateError("2026-02-30")).toContain("日须落在该月");
    expect(calendarDateError("2024-04-31")).toContain("日须落在该月");
    expect(calendarDateError("2100-02-29")).toContain("日须落在该月");
    expect(calendarDateError("2026-02-00")).toContain("日须落在该月");

    for (const value of ["2026/12/15", "26-12-15", "2026-12", "2026-2-03", "2026-02-3"]) {
      const error = calendarDateError(value);
      expect(error, value).toContain("YYYY-MM-DD");
      expect(error, value).toContain(value);
      expect(error, value).not.toContain("01–12");
    }
  });

  test("validateNode reports the same reason, and an empty date stays valid", () => {
    const bad = newExperiment("exp-bad", "坏日期");
    bad.date = "2026-02-30";
    expect(validateNode(bad).some((error) => error.includes("日须落在该月"))).toBe(true);

    const empty = newExperiment("exp-empty", "未填日期");
    expect(validateNode(empty)).toEqual([]);
  });
});

describe("log --date", () => {
  test("2026-13-01 is rejected and creates no node", async () => {
    const project = tempDir("cairn-date-month-");
    try {
      Store.init(project.root);
      const result = await runInProcess(["--root", project.root, "log", "不存在的月", "--date", "2026-13-01"]);
      expect(result.code).toBe(1);
      expect(result.err).toContain("01–12");
      expect(result.err).toContain("2026-13-01");
      expect(Store.open(project.root).nodes.size).toBe(0);
      expect(readdirSync(join(project.root, ".cairn", "nodes"))).toEqual([]);
    } finally {
      project.cleanup();
    }
  });

  test("2024-02-29 is accepted and ids use that day", async () => {
    const project = tempDir("cairn-date-leap-");
    try {
      Store.init(project.root);
      const result = await runInProcess(["--root", project.root, "log", "闰日", "--date", "2024-02-29", "--json"]);
      expect(result.code, result.err + result.out).toBe(0);
      const summary = JSON.parse(result.out) as { node: { id: string; date: string } };
      expect(summary.node.date).toBe("2024-02-29");
      expect(summary.node.id).toMatch(/^exp-240229-/);
      expect(Store.open(project.root).nodes.size).toBe(1);
    } finally {
      project.cleanup();
    }
  });

  test("2100-02-29 is rejected and creates no node", async () => {
    const project = tempDir("cairn-date-century-");
    try {
      Store.init(project.root);
      const result = await runInProcess([
        "--root",
        project.root,
        "log",
        "整百年非闰日",
        "--date",
        "2100-02-29",
      ]);
      expect(result.code).toBe(1);
      expect(result.err).toContain("日须落在该月");
      expect(result.err).toContain("2100-02-29");
      expect(Store.open(project.root).nodes.size).toBe(0);
      expect(readdirSync(join(project.root, ".cairn", "nodes"))).toEqual([]);
    } finally {
      project.cleanup();
    }
  });

  test("2000-02-29 is accepted", async () => {
    const project = tempDir("cairn-date-400-");
    try {
      Store.init(project.root);
      const result = await runInProcess(["--root", project.root, "log", "四百年闰日", "--date", "2000-02-29", "--json"]);
      expect(result.code, result.err + result.out).toBe(0);
      const summary = JSON.parse(result.out) as { node: { id: string; date: string } };
      expect(summary.node.date).toBe("2000-02-29");
      expect(summary.node.id).toMatch(/^exp-000229-/);
      expect(Store.open(project.root).nodes.size).toBe(1);
    } finally {
      project.cleanup();
    }
  });

  test("2026-02-29 with a new blocker creates neither node", async () => {
    const project = tempDir("cairn-date-day-");
    try {
      Store.init(project.root);
      const result = await runInProcess([
        "--root",
        project.root,
        "log",
        "非闰年二月",
        "--date",
        "2026-02-29",
        "--hits",
        "new:不该出现的卡点",
      ]);
      expect(result.code).toBe(1);
      expect(result.err).toContain("日须落在该月");
      expect(result.err).toContain("2026-02-29");
      const store = Store.open(project.root);
      expect(store.nodes.size).toBe(0);
      expect([...store.nodes.values()].some((node) => node.title === "不该出现的卡点")).toBe(false);
      expect(readdirSync(join(project.root, ".cairn", "nodes"))).toEqual([]);
    } finally {
      project.cleanup();
    }
  });

  test("slashes, a two-digit year, and year-month are rejected without creating a node", async () => {
    const project = tempDir("cairn-date-shape-");
    try {
      Store.init(project.root);
      for (const value of ["2026/12/15", "26-12-15", "2026-12"]) {
        const result = await runInProcess(["--root", project.root, "log", "形状不对", "--date", value]);
        expect(result.code, value).toBe(1);
        expect(result.err, value).toContain("YYYY-MM-DD");
        expect(result.err, value).toContain(value);
      }
      expect(Store.open(project.root).nodes.size).toBe(0);
    } finally {
      project.cleanup();
    }
  });
});

describe("doctor bad-date", () => {
  test("warns on a hand-edited impossible date and not on a leap day", async () => {
    const project = tempDir("cairn-doctor-date-");
    try {
      const init = await runInProcess(["--root", project.root, "init", "--name", "doctor-date"]);
      expect(init.code, init.err).toBe(0);

      const badDay = await runInProcess(["--root", project.root, "log", "二月三十", "--id", "exp-bad-day"]);
      expect(badDay.code, badDay.err).toBe(0);
      const badMonth = await runInProcess(["--root", project.root, "log", "十三月", "--id", "exp-bad-month"]);
      expect(badMonth.code, badMonth.err).toBe(0);
      const leap = await runInProcess([
        "--root",
        project.root,
        "log",
        "闰日",
        "--id",
        "exp-leap",
        "--date",
        "2024-02-29",
      ]);
      expect(leap.code, leap.err).toBe(0);

      const dayPath = rewriteDate(project.root, "exp-bad-day", "2026-02-30");
      rewriteDate(project.root, "exp-bad-month", "2026-13-01");

      const doctor = await runInProcess(["--root", project.root, "doctor", "--json"]);
      expect(doctor.code, doctor.err).toBe(0);
      const parsed = JSON.parse(doctor.out) as {
        warnings: Array<{ code: string; id?: string; message?: string; details?: { id?: string } }>;
      };
      const dateWarnings = parsed.warnings.filter((item) => item.code === "bad-date");
      const ids = dateWarnings.map((item) => item.id ?? item.details?.id);
      expect(new Set(ids)).toEqual(new Set(["exp-bad-day", "exp-bad-month"]));
      expect(dateWarnings.find((item) => item.id === "exp-bad-day")?.message).toContain("2026-02-30");
      expect(dateWarnings.find((item) => item.id === "exp-bad-month")?.message).toContain("2026-13-01");
      expect(readFileSync(dayPath, "utf8")).toContain("date: 2026-02-30");
    } finally {
      project.cleanup();
    }
  });
});

function rewriteDate(root: string, id: string, date: string): string {
  const path = join(root, ".cairn", "nodes", `${id}.md`);
  const before = readFileSync(path, "utf8");
  const after = before.replace(/^date: .*$/m, `date: ${date}`);
  if (after === before) throw new Error(`没有替换 ${id} 的 date 行`);
  writeFileSync(path, after);
  return path;
}
