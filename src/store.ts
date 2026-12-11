/**
 * 文件存储：一节点一 Markdown，随项目进 Git。
 *
 * - 原子写：先写隐藏临时文件并 fsync，再用硬链接落成目标名（独占创建），
 *   并发创建时由文件系统保证 id 不撞车。
 * - id 方案：`类型前缀-YYMMDD-序号`；也接受用户指定的可读 id。
 * - 多根只读并集：config.roots 里的数据目录只读并入索引，写入永远落到主根。
 */

import { randomBytes, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { CairnError } from "./errors.ts";
import {
  bodyWithHeading,
  kindLabel,
  KIND_PREFIX,
  parseNode,
  serializeNode,
  validateNode,
  type AnyNode,
  type Kind,
} from "./model.ts";

export const DATA_DIR = ".cairn";

export interface TrailConfig {
  version: number;
  name?: string;
  /** 当前环境默认值：轴 -> 值。用于“条件变了”的重开信号。 */
  conditions: Record<string, string>;
  /** 显示用词覆盖，例如 { "experiment": "试验" }。 */
  vocabulary?: Record<string, string>;
  /** 额外只读数据目录（相对项目根或绝对路径）。 */
  roots?: string[];
  /** evidence 前缀 → 绝对根目录，如 memory、ds_rescue。 */
  evidenceRoots?: Record<string, string>;
}

export interface LoadIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
  file?: string;
  details?: {
    id?: string;
    evidence?: string;
    reason?: string;
    field?: string;
    namespace?: string;
    resolvedPath?: string;
    repo?: string;
    suggestedCommand?: string;
    suggestedCommands?: string[];
  };
}

export function todayIso(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function isDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

function randomSuffix(length = 4): string {
  const bytes = randomBytes(length);
  let out = "";
  for (const byte of bytes) out += ID_ALPHABET[byte % ID_ALPHABET.length];
  return out;
}

function walkMarkdown(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string) => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".md")) out.push(full);
    }
  };
  walk(dir);
  return out;
}

/** 读取原始 config 对象，保留未知字段供 config set 回写。 */
export function readConfigObject(dataDir: string): Record<string, unknown> {
  const file = join(dataDir, "config.json");
  if (!existsSync(file)) return { version: 1, conditions: {} };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new CairnError("bad-config", `config.json 解析失败: ${(error as Error).message}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new CairnError("bad-config", "config.json 必须是 JSON 对象");
  }
  return raw as Record<string, unknown>;
}

/** 原子写回 config；调用方负责保留未知字段。 */
export function writeConfigObject(dataDir: string, object: Record<string, unknown>): void {
  writeFileAtomic(join(dataDir, "config.json"), `${JSON.stringify(object, null, 2)}\n`);
}

function loadConfig(dataDir: string): TrailConfig {
  const object = readConfigObject(dataDir);
  const conditions: Record<string, string> = {};
  if (object.conditions && typeof object.conditions === "object" && !Array.isArray(object.conditions)) {
    for (const [axis, value] of Object.entries(object.conditions as Record<string, unknown>)) {
      if (value !== null && value !== undefined) conditions[axis] = String(value);
    }
  }
  const roots = Array.isArray(object.roots)
    ? object.roots.filter((item): item is string => typeof item === "string")
    : undefined;
  const vocabulary =
    object.vocabulary && typeof object.vocabulary === "object" && !Array.isArray(object.vocabulary)
      ? (object.vocabulary as Record<string, string>)
      : undefined;
  let evidenceRoots: Record<string, string> | undefined;
  if (object.evidenceRoots && typeof object.evidenceRoots === "object" && !Array.isArray(object.evidenceRoots)) {
    evidenceRoots = {};
    for (const [key, value] of Object.entries(object.evidenceRoots as Record<string, unknown>)) {
      if (typeof value === "string" && value.trim()) evidenceRoots[key] = value;
    }
    if (Object.keys(evidenceRoots).length === 0) evidenceRoots = undefined;
  }

  return {
    version: typeof object.version === "number" ? object.version : 1,
    ...(typeof object.name === "string" ? { name: object.name } : {}),
    conditions,
    ...(vocabulary ? { vocabulary } : {}),
    ...(roots ? { roots } : {}),
    ...(evidenceRoots ? { evidenceRoots } : {}),
  };
}

function writeDurable(path: string, content: string): void {
  const fd = openSync(path, "wx", 0o644);
  try {
    writeSync(fd, content);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function writeFileAtomic(path: string, content: string): void {
  const temp = join(dirname(path), `.tmp-${process.pid}-${randomUUID()}`);
  writeDurable(temp, content);
  try {
    renameSync(temp, path);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // ignore
    }
    throw error;
  }
}

export class Store {
  readonly nodes = new Map<string, AnyNode>();
  readonly issues: LoadIssue[] = [];
  readonly config: TrailConfig;
  private nodeDirs: string[] = [];

  constructor(
    readonly root: string,
    readonly dataDir: string,
    config: TrailConfig,
  ) {
    this.config = config;
  }

  static get nodesSubdir(): string {
    return "nodes";
  }

  get primaryNodesDir(): string {
    return join(this.dataDir, Store.nodesSubdir);
  }

  static findRoot(start = process.cwd()): string | null {
    let current = resolve(start);
    for (;;) {
      const dataDir = join(current, DATA_DIR);
      if (existsSync(dataDir) && existsSync(join(dataDir, "config.json"))) return current;
      const parent = dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }

  /** --root 既可以指项目根，也可以直接指 .cairn 目录。 */
  static resolveProjectRoot(input?: string): string | null {
    if (!input) return Store.findRoot();
    const absolute = resolve(input);
    if (basename(absolute) === DATA_DIR && existsSync(join(absolute, "config.json"))) return dirname(absolute);
    return absolute;
  }

  static open(root: string): Store {
    const absolute = resolve(root);
    const dataDir = join(absolute, DATA_DIR);
    if (!existsSync(join(dataDir, "config.json"))) {
      throw new CairnError(
        "not-initialized",
        `未找到有效的 ${DATA_DIR}/（需要 config.json，在 ${absolute}）。先运行: cairn init`,
      );
    }
    const store = new Store(absolute, dataDir, loadConfig(dataDir));
    return store.load();
  }

  static init(
    inputRoot: string,
    options: { name?: string; force?: boolean } = {},
  ): Store {
    const absolute = resolve(inputRoot);
    const root = basename(absolute) === DATA_DIR ? dirname(absolute) : absolute;
    const dataDir = join(root, DATA_DIR);
    mkdirSync(join(dataDir, Store.nodesSubdir), { recursive: true });

    const configPath = join(dataDir, "config.json");
    if (!existsSync(configPath) || options.force) {
      const name = options.name ?? basename(root);
      const config: TrailConfig = { version: 1, name, conditions: {} };
      writeFileAtomic(configPath, `${JSON.stringify(config, null, 2)}\n`);
    }

    const gitignore = join(dataDir, ".gitignore");
    if (!existsSync(gitignore)) writeFileAtomic(gitignore, ".tmp-*\n");

    return Store.open(root);
  }

  load(): this {
    this.nodes.clear();
    this.issues.length = 0;
    this.nodeDirs = [];

    const dirs = [
      this.dataDir,
      ...(this.config.roots ?? []).map((root) => (isAbsolute(root) ? root : resolve(this.root, root))),
    ];

    for (let index = 0; index < dirs.length; index++) {
      const dir = dirs[index]!;
      const nodesDir = join(dir, Store.nodesSubdir);
      if (!existsSync(nodesDir)) {
        if (index > 0) {
          this.issues.push({
            severity: "warning",
            code: "missing-root",
            message: `配置的只读根不存在: ${dir}`,
          });
        }
        continue;
      }
      this.nodeDirs.push(nodesDir);
      for (const file of walkMarkdown(nodesDir)) this.loadFile(file);
    }

    return this;
  }

  private loadFile(file: string): void {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      this.issues.push({
        severity: "error",
        code: "read-error",
        message: `读取失败: ${(error as Error).message}`,
        file,
      });
      return;
    }

    const outcome = parseNode(text, file);
    if (!outcome.node) {
      this.issues.push({
        severity: "error",
        code: "parse-error",
        message: `${relative(this.root, file)}: ${outcome.error ?? "解析失败"}`,
        file,
      });
      return;
    }

    const node = outcome.node;
    const existing = this.nodes.get(node.id);
    if (existing) {
      this.issues.push({
        severity: "error",
        code: "duplicate-id",
        message: `id 重复: ${node.id}（${relative(this.root, existing.file ?? "?")} 与 ${relative(this.root, file)}）`,
        file,
      });
      return;
    }

    const fileName = basename(file, ".md");
    if (fileName !== node.id) {
      this.issues.push({
        severity: "warning",
        code: "file-name-mismatch",
        message: `${relative(this.root, file)}: 文件名与 id "${node.id}" 不一致（建议用 <id>.md）`,
        file,
      });
    }

    this.nodes.set(node.id, node);
  }

  private allNodeDirs(): string[] {
    return this.nodeDirs.length > 0 ? this.nodeDirs : [this.primaryNodesDir];
  }

  allocateId(kind: Kind, date: string): string {
    const prefix = KIND_PREFIX[kind];
    const yymmdd = date.replaceAll("-", "").slice(2);
    // 自动 id 带 4 位随机后缀：两个分支从同一基线各自新建时，
    // 序号会相同，但文件名与 id 不会撞车，Git 合并不会产生同名冲突。
    const pattern = new RegExp(`^${escapeRegExp(prefix)}-${yymmdd}-(\\d+)(?:-[0-9a-z]{4})?$`);
    let max = 0;
    const consider = (name: string) => {
      const match = pattern.exec(name);
      if (match) max = Math.max(max, Number(match[1]));
    };

    for (const node of this.nodes.values()) consider(node.id);
    for (const dir of this.allNodeDirs()) {
      let entries: string[];
      try {
        entries = readdirSync(dir);
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.startsWith(".")) continue;
        consider(entry.endsWith(".md") ? entry.slice(0, -3) : entry);
      }
    }

    return `${prefix}-${yymmdd}-${String(max + 1).padStart(2, "0")}-${randomSuffix()}`;
  }

  create(node: AnyNode): AnyNode {
    if (!node.date) node.date = todayIso();
    if (!isDate(node.date)) throw new CairnError("bad-date", `日期格式应为 YYYY-MM-DD: ${node.date}`);

    const explicit = node.id.trim() !== "";
    node.title = node.title.trim();
    node.body = bodyWithHeading(node.title, node.body);
    node.aliases = [...new Set(node.aliases.map((alias) => alias.trim()).filter(Boolean))];

    const errors = validateNode(node);
    if (errors.length > 0) throw new CairnError("validation", errors.join("；"));

    // .cairn/nodes 是空目录时不会被 Git 跟踪；checkout 后可能不存在。
    mkdirSync(this.primaryNodesDir, { recursive: true });

    const date = node.date;
    for (let attempt = 0; attempt < 100; attempt++) {
      if (!node.id) node.id = this.allocateId(node.kind, date);
      if (this.nodes.has(node.id)) {
        if (explicit) throw new CairnError("id-exists", `id 已存在: ${node.id}`);
        node.id = "";
        continue;
      }

      const afterId = validateNode(node);
      if (afterId.length > 0) throw new CairnError("validation", afterId.join("；"));

      const target = join(this.primaryNodesDir, `${node.id}.md`);
      const result = this.writeExclusive(
        target,
        serializeNode(node, { href: (id) => this.hrefFor(node, id) }),
      );
      if (result.ok) {
        node.file = target;
        this.nodes.set(node.id, node);
        return node;
      }
      if (!result.exists) throw new CairnError("write-failed", `写入失败: ${target}`);
      if (explicit) throw new CairnError("id-exists", `id 已存在: ${node.id}`);
      node.id = "";
    }

    throw new CairnError("id-exhausted", "无法分配 id（并发冲突过多），请稍后重试或用 --id 指定");
  }

  save(node: AnyNode): AnyNode {
    const errors = validateNode(node);
    if (errors.length > 0) throw new CairnError("validation", errors.join("；"));

    node.aliases = [...new Set(node.aliases.map((alias) => alias.trim()).filter(Boolean))];
    node.title = node.title.trim();
    const target = this.writePath(node);
    writeFileAtomic(target, serializeNode(node, { href: (id) => this.hrefFor(node, id) }));
    node.file = target;
    this.nodes.set(node.id, node);
    return node;
  }

  /** 源节点到目标节点的相对链接（统一用 /，便于 Markdown / Obsidian）。 */
  private hrefFor(source: AnyNode, targetId: string): string {
    const sourceFile = source.file ?? join(this.primaryNodesDir, `${source.id}.md`);
    const target = this.nodes.get(targetId);
    const targetFile = target?.file ?? join(this.primaryNodesDir, `${targetId}.md`);
    const rel = relative(dirname(sourceFile), targetFile).split(sep).join("/");
    return rel || `${targetId}.md`;
  }

  private writePath(node: AnyNode): string {
    if (!node.file) return join(this.primaryNodesDir, `${node.id}.md`);
    const rel = relative(this.dataDir, node.file);
    if (rel.startsWith("..") || isAbsolute(rel)) {
      throw new CairnError("readonly-root", `${node.id} 来自只读根，不能修改`);
    }
    return node.file;
  }

  private writeExclusive(target: string, content: string): { ok: boolean; exists: boolean } {
    const temp = join(dirname(target), `.tmp-${process.pid}-${randomUUID()}`);
    writeDurable(temp, content);
    try {
      linkSync(temp, target);
      return { ok: true, exists: false };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST") return { ok: false, exists: true };
      if (code === "EPERM" || code === "EXDEV" || code === "ENOTSUP" || code === "EOPNOTSUPP") {
        if (existsSync(target)) return { ok: false, exists: true };
        renameSync(temp, target);
        return { ok: true, exists: false };
      }
      throw error;
    } finally {
      try {
        unlinkSync(temp);
      } catch {
        // temp 可能已被 rename 走
      }
    }
  }

  /** 显示用词：config.vocabulary 可覆盖默认中文标签。 */
  label(kind: Kind): string {
    return this.config.vocabulary?.[kind] ?? kindLabel(kind);
  }
}
