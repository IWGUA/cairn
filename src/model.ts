/**
 * 数据模型与 Markdown 编解码。
 *
 * 存储格式：一节点一 Markdown 文件，YAML frontmatter（受控子集）+ 正文。
 * 解析器只支持本项目需要的 YAML 子集：标量、字符串列表、内联列表、一层映射；
 * 不支持多行标量与深层嵌套（遇到会明确报错，而不是静默丢字段）。
 */

export const KINDS = ["direction", "hypothesis", "experiment", "blocker", "finding"] as const;
export type Kind = (typeof KINDS)[number];

export const VERDICTS = ["support", "refute", "inconclusive", "blocked", "open", "untriaged"] as const;
export type Verdict = (typeof VERDICTS)[number];

export const DIRECTION_STATUSES = ["active", "paused", "dead", "done"] as const;
export type DirectionStatus = (typeof DIRECTION_STATUSES)[number];

export const BLOCKER_TYPES = ["mechanism", "environment", "resource", "tooling", "knowledge", "unknown"] as const;
export type BlockerType = (typeof BLOCKER_TYPES)[number];

export const BLOCKER_STATUSES = ["open", "resolved"] as const;
export type BlockerStatus = (typeof BLOCKER_STATUSES)[number];

export const CONFIDENCES = ["low", "medium", "high"] as const;
export type Confidence = (typeof CONFIDENCES)[number];

export const KIND_PREFIX: Record<Kind, string> = {
  direction: "dir",
  hypothesis: "hyp",
  experiment: "exp",
  blocker: "blk",
  finding: "fnd",
};

export const KIND_LABEL: Record<Kind, string> = {
  direction: "方向",
  hypothesis: "假设",
  experiment: "实验",
  blocker: "卡点",
  finding: "结论",
};

export function kindLabel(kind: Kind): string {
  return KIND_LABEL[kind];
}

export const KIND_ICON: Record<Kind, string> = {
  direction: "🎯",
  hypothesis: "💭",
  experiment: "🧪",
  blocker: "🧱",
  finding: "📌",
};

export const VERDICT_LABEL: Record<Verdict, string> = {
  support: "支持",
  refute: "否定",
  inconclusive: "不确定",
  blocked: "被卡住",
  open: "进行中",
  untriaged: "未判读",
};

export const DIRECTION_STATUS_LABEL: Record<DirectionStatus, string> = {
  active: "进行中",
  paused: "暂停",
  dead: "已判死",
  done: "完成",
};

export const BLOCKER_TYPE_LABEL: Record<BlockerType, string> = {
  mechanism: "机制性",
  environment: "环境",
  resource: "资源",
  tooling: "工具",
  knowledge: "知识缺口",
  unknown: "未知",
};

export const BLOCKER_STATUS_LABEL: Record<BlockerStatus, string> = {
  open: "未解",
  resolved: "已解",
};

export interface NodeBase {
  id: string;
  kind: Kind;
  title: string;
  aliases: string[];
  /** YYYY-MM-DD；空串表示未填。 */
  date: string;
  /** Markdown 正文（不含 frontmatter）。 */
  body: string;
  /** 源文件绝对路径；仅内存中有效，不写回。 */
  file?: string;
  /** 未识别的 frontmatter 字段，原样保留。 */
  extra: Record<string, unknown>;
}

export interface DirectionNode extends NodeBase {
  kind: "direction";
  goal: string;
  status: DirectionStatus;
  needs: string[];
  hits: string[];
  assumes: string[];
  conditions: string[];
}

export interface HypothesisNode extends NodeBase {
  kind: "hypothesis";
  direction: string[];
  /**
   * 这条假设要解释的观察（实验或方向）。
   * 同一个观察下的多条假设是同级竞争解释，不是 `--from` 的时间接续。
   */
  of: string[];
  conditions: string[];
}

export interface ExperimentNode extends NodeBase {
  kind: "experiment";
  direction: string[];
  hypothesis: string[];
  from: string[];
  /** 这次比的是哪次实验。不是 --from：对照不是父节点。 */
  against: string[];
  /** 看见谁才做的这次。不是 --from：来源没有产出这次。 */
  inspiredBy: string[];
  /**
   * 这次接着做哪次（实验或结论）。
   * 不是 --from：接续是下次从上次长出来，接着做是上次还没做完、这次把同一条线拿起来。
   * 空数组不写入文件，也不参与判决。
   */
  continues: string[];
  /**
   * 这次在复现谁（实验或结论）。
   * 不是 --from，也不是对照或来源：复现是把那次主张再做一遍。
   * 空数组不写入文件，也不参与判决。
   */
  replicates: string[];
  /**
   * 这次用了谁的结果（实验或结论）。
   * 不是 assumes：用过不是前提，对方作废也不会让这次重开。
   * 空数组不写入文件，也不参与判决。
   */
  uses: string[];
  /**
   * 这次做工依靠谁的结果还成立（实验或结论）。
   * 不是 assumes：依靠不是前提，对方作废也不会让这次重开。
   * 也不是 uses：用过只说数字进了这次，依靠说对方不再成立时这次要重看。
   * 空数组不写入文件，也不参与判决。
   */
  reliesOn: string[];
  /**
   * 这次实验实际跑过的记录。不是证据，也不是判决：
   * 产物仍在 evidence，跑没跑完记在这里。
   * 某一条可以另写「数字不算」的原因，那也不是测量不可信。
   * 空数组不写入文件。
   */
  runs: RunRecord[];
  /**
   * 这次实验产出的文件。不是证据，也不是跑的记录：
   * 一行是「产物|指针」，空数组不写入文件，也不参与判决。
   */
  artifacts: ArtifactRecord[];
  method: string;
  /**
   * 什么情况算这次做完。不是判决，也不是状态：
   * 空串表示没写，不写入文件，也不参与 check 退出码。
   */
  exitCriteria: string;
  /**
   * 这次结果在哪一段成立。不是 conditions（轴=值），也不是判决：
   * 空串表示没写，不写入文件，也不表示到处成立。
   */
  scope: string;
  /**
   * 这次结果的把握：low / medium / high。
   * 不是判决，也不是结论的缺省 medium。空串表示没写，不写入文件。
   */
  confidence: string;
  conditions: string[];
  result: string;
  verdict: Verdict;
  final: boolean;
  hits: string[];
  yields: string[];
  assumes: string[];
  evidence: string[];
  commit: string;
  /** 人写的重开条件；空串表示没有。不参与 check 退出码。 */
  reopen: string;
  /** beads issue id（`bd-…` 或仓库前缀式）。空串表示未记。不调用 bd，也不算 evidence。 */
  bead: string;
  /** 测量底子。与 verdict 分开：poisoned 不改写判决。 */
  evidenceStatus: EvidenceStatus;
  /** 说明测量为什么不可信的结论。只在 poisoned 时非空。 */
  poisonedBy: string[];
  poisonReason: string;
  /**
   * 坏测量落在哪一段。不是 scope（结果在哪一段成立），也不缩小「测量不可信」。
   * 空串表示没写，不写入文件，也不表示坏测量到处都算数。只在 poisoned 时可以非空。
   */
  poisonScope: string;
}

export interface BlockerNode extends NodeBase {
  kind: "blocker";
  type: BlockerType;
  status: BlockerStatus;
  resolvedBy: string[];
  conditions: string[];
}

export interface FindingNode extends NodeBase {
  kind: "finding";
  confidence: string;
  /**
   * 这条结论在哪一段成立。不是 conditions，也不是判决。
   * 空串表示没写，不写入文件，也不表示到处成立。
   */
  scope: string;
  conditions: string[];
  supersedes: string[];
  assumes: string[];
  evidence: string[];
  /**
   * 这条结论收进来的实验。
   * 不是产出：实验的 yields 说「这次产出了它」，gathers 说「它把这几次收成一条」。
   */
  gathers: string[];
  /**
   * 这条结论还没回答的反对意见，指向提出它的实验。
   * 不是推翻：supersedes 说「新结论把旧结论作废」，objects 说「这次实验提出了还没解决的异议」。
   * 空数组不写入文件，也不参与判决、假设状态和重开。
   */
  objects: string[];
  /**
   * 这条结论决定把哪些已经写了范围的局部结果收得更宽。
   * 不是推翻，也不是汇总：对象仍按自己的范围和判决算。
   * 空数组不写入文件，也不参与判决、假设状态和重开。
   */
  generalizes: string[];
  /**
   * 这条结论决定把哪条更宽的主张收得更窄。
   * 不是推翻，也不是收宽：对象不作废，没写范围也不是到处成立。
   * 空数组不写入文件，也不参与判决、假设状态和重开。
   */
  narrows: string[];
  /**
   * 这条结论已经顶住的反证，指向那次实验。
   * 不是异议：异议还没回答；顶住是反证还在，结论仍然成立。
   * 不是推翻。空数组不写入文件，也不参与判决、假设状态和重开。
   */
  withstands: string[];
  /**
   * 这条结论推翻旧结论时，打破旧结论的是哪次实验。
   * 不是推翻本身：推翻仍由 supersedes 记。也不是异议或顶住。
   * 空数组不写入文件，也不参与判决、假设状态和重开。
   */
  brokenBy: string[];
  /**
   * 这条还成立的结论旁边，哪次已经定案否定的实验是别再走的死路。
   * 不是顶住：顶住是这次反证在质疑这条结论。也不是异议或打破。
   * 对象自己的范围仍是那次实验的范围，不会被这条结论收成「到处都不行」。
   * 空数组不写入文件，也不参与判决、假设状态和重开。
   */
  rulesOut: string[];
}

export type AnyNode = DirectionNode | HypothesisNode | ExperimentNode | BlockerNode | FindingNode;

/** 假设状态是派生量，不写进文件。 */
export type HypothesisStatus = "open" | "supported" | "refuted" | "mixed";

/** 测量底子。clean 不写进文件。poisoned 是这次测量不可信，判决仍留着。 */
export const EVIDENCE_STATUSES = ["clean", "poisoned"] as const;
export type EvidenceStatus = (typeof EVIDENCE_STATUSES)[number];

/** 一次跑的存档状态。不是活进程：cairn 不启动、也不停任何东西。 */
export const RUN_STATUSES = ["running", "completed", "failed", "canceled"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

/**
 * 挂在实验上的一次跑。一行一条，日志只留指针。
 * where 是在哪跑的标签（runner、机器名）；空串表示没写。
 * seed 是这一次的种子。空串表示没写。不是方法，也不是判决。
 * command 是这一次实际跑的命令。空串表示没写。不是方法，也不是判决。没写也不是空命令。
 * outdir 是这一次的产物目录。空串表示没写。不是产物，也不是判决。没写也不是空目录。
 * invalidReason 是「这一次的数字不算」。空串表示没这么说。不是判决，也不是测量不可信。
 */
export interface RunRecord {
  status: RunStatus;
  where: string;
  pointer: string;
  seed: string;
  command: string;
  outdir: string;
  invalidReason: string;
}

/**
 * 挂在实验上的一份产物。一行一条，文件只留指针。
 * label 是人读的名字；pointer 是指向文件的指针，图不读它的内容。
 */
export interface ArtifactRecord {
  label: string;
  pointer: string;
}

const RUN_STATUSES_TEXT = RUN_STATUSES.join(" / ");

export function isRunStatusValue(value: string): value is RunStatus {
  return (RUN_STATUSES as readonly string[]).includes(value);
}

/**
 * 把一行跑的记录拆开。格式 `状态@在哪|指针`：
 * 在哪可省（`状态|指针`），指针可省（`状态@在哪`）。
 * 这一次的种子紧挨在指针后面：`状态@在哪|指针~seed`。没有指针也可以：`状态@在哪~seed`。
 * 种子在第一个 `~` 处开始，所以在哪、指针和种子里面都不能再写这个符号。没写种子不是 seed 0。
 * 这一次实际跑的命令紧挨在种子后面：`状态@在哪|指针~seed~~命令`。没有种子也可以：`状态@在哪|指针~~命令`。
 * 命令在第一个 `~~` 处开始，所以在哪、指针和种子里面都不能再写这两个连着的符号。命令自己可以写 `~`。没写命令不是空命令。
 * 这一次的产物目录紧挨在命令后面：`状态@在哪|指针~seed~~命令~~~outdir`。没有命令也可以：`状态@在哪|指针~~~outdir`。
 * 目录在第一个 `~~~` 处开始，所以在哪、指针、种子和命令里面都不能再写这三个连着的符号。命令仍可以写一个或两个 `~`。目录自己可以写 `~`。没写目录不是空目录。
 * 这一次的数字不算时，原因紧挨在状态后面：`状态#原因@在哪|指针~seed~~命令~~~outdir`。
 * 原因在第一个 `@` 或 `|` 之前结束，所以原因里面不能写这两个符号。
 * 状态必填。合法返回记录，否则返回给用户看的原因。
 *
 * 树的解析在 src/tree.ts，不 import 这里。改格式时两处一起改。
 */
export function runRecordError(value: string): string | null {
  return parseRunRecord(value).error;
}

export function parseRunRecord(value: string): { record: RunRecord | null; error: string | null } {
  const text = value.trim();
  if (!text) return { record: null, error: "跑的记录不能为空" };
  if (/[\n\r]/.test(text)) return { record: null, error: `跑的记录 "${text}" 不能跨行` };
  // 目录先切。`~~~` 也以 `~~` 开头，后切会把目录吞进命令。
  const outdirAt = text.indexOf("~~~");
  let outdir = "";
  let beforeOutdir = text;
  if (outdirAt >= 0) {
    outdir = text.slice(outdirAt + 3).trim();
    beforeOutdir = text.slice(0, outdirAt).trim();
    if (!outdir) {
      return {
        record: null,
        error: `跑的记录 "${text}" 写了产物目录，但没写是哪一个。格式是 状态@在哪|指针~~~目录，例如 completed@runner|runs://id~~~/tmp/run_7`,
      };
    }
    if (/[\n\r]/.test(outdir)) {
      return { record: null, error: `跑的记录 "${text}" 的产物目录不能跨行` };
    }
  }
  const commandAt = beforeOutdir.indexOf("~~");
  let command = "";
  let head = beforeOutdir;
  if (commandAt >= 0) {
    command = beforeOutdir.slice(commandAt + 2).trim();
    head = beforeOutdir.slice(0, commandAt).trim();
    if (!command) {
      return {
        record: null,
        error: `跑的记录 "${text}" 写了命令，但没写是哪一条。格式是 状态@在哪|指针~~命令，例如 completed@runner|runs://id~~python eval.py`,
      };
    }
    if (/[\n\r]/.test(command)) {
      return { record: null, error: `跑的记录 "${text}" 的命令不能跨行` };
    }
  }
  const tilde = head.indexOf("~");
  let seed = "";
  let rest = head;
  if (tilde >= 0) {
    seed = head.slice(tilde + 1).trim();
    rest = head.slice(0, tilde).trim();
    if (!seed) {
      return {
        record: null,
        error: `跑的记录 "${text}" 写了种子，但没写是哪一个。格式是 状态@在哪|指针~seed，例如 completed@runner|runs://id~42`,
      };
    }
    if (seed.includes("~")) {
      return {
        record: null,
        error: `跑的记录 "${text}" 的种子里不能再写 ~，因为这个符号用来切开种子`,
      };
    }
  }
  const at = rest.indexOf("@");
  const bar = rest.indexOf("|");
  const hash = rest.indexOf("#");
  const cut = at < 0 ? bar : bar < 0 ? at : Math.min(at, bar);
  const hashIsReason = hash >= 0 && (cut < 0 || hash < cut);
  let statusText: string;
  let invalidReason = "";
  if (hashIsReason) {
    statusText = rest.slice(0, hash).trim();
    invalidReason = rest.slice(hash + 1, cut < 0 ? rest.length : cut).trim();
  } else {
    statusText = (cut < 0 ? rest : rest.slice(0, cut)).trim();
  }
  if (!isRunStatusValue(statusText)) {
    return {
      record: null,
      error: `跑的记录 "${text}" 状态不对：须以 ${RUN_STATUSES_TEXT} 开头，例如 completed@runner|runs://id`,
    };
  }
  if (hashIsReason && !invalidReason) {
    return {
      record: null,
      error: `跑的记录 "${text}" 写了不算，但没写原因。格式是 状态#原因@在哪|指针，例如 completed#分母用错了@runner|runs://id`,
    };
  }
  let where = "";
  let pointer = "";
  if (at >= 0 && (bar < 0 || at < bar)) {
    where = rest.slice(at + 1, bar >= 0 ? bar : undefined).trim();
    if (bar >= 0) pointer = rest.slice(bar + 1).trim();
  } else if (bar >= 0) {
    pointer = rest.slice(bar + 1).trim();
  }
  return { record: { status: statusText, where, pointer, seed, command, outdir, invalidReason }, error: null };
}

/** 写回一行。空的「在哪」、空指针、空种子、空命令、空目录、空原因都省掉，读回来仍是同一条。 */
export function formatRunRecord(record: RunRecord): string {
  const where = record.where.trim();
  const pointer = record.pointer.trim();
  const seed = (record.seed ?? "").trim();
  const command = (record.command ?? "").trim();
  const outdir = (record.outdir ?? "").trim();
  const reason = (record.invalidReason ?? "").trim();
  const head = reason ? `${record.status}#${reason}` : record.status;
  let line: string;
  if (where && pointer) line = `${head}@${where}|${pointer}`;
  else if (where) line = `${head}@${where}`;
  else if (pointer) line = `${head}|${pointer}`;
  else line = head;
  if (seed) line = `${line}~${seed}`;
  if (command) line = `${line}~~${command}`;
  return outdir ? `${line}~~~${outdir}` : line;
}

/**
 * 把一行产物拆开。格式 `产物|指针`，竖线只切第一处。
 * 产物和指针都必填。合法返回记录，否则返回给用户看的原因。
 */
export function parseArtifactRecord(value: string): { record: ArtifactRecord | null; error: string | null } {
  const text = value.trim();
  if (!text) return { record: null, error: "产物记录不能为空" };
  const bar = text.indexOf("|");
  if (bar < 0) return { record: null, error: `产物记录 "${text}" 缺少指针：格式是 产物|指针，例如 指标|runs://id` };
  const label = text.slice(0, bar).trim();
  const pointer = text.slice(bar + 1).trim();
  if (!label) return { record: null, error: `产物记录 "${text}" 缺少产物名` };
  if (!pointer) return { record: null, error: `产物记录 "${text}" 缺少指针` };
  if (/[\n\r]/.test(label) || /[\n\r]/.test(pointer)) {
    return { record: null, error: `产物记录 "${text}" 不能跨行` };
  }
  return { record: { label, pointer }, error: null };
}

/** 写回一行。产物名和指针都去掉首尾空白，读回来仍是同一条。 */
export function formatArtifactRecord(record: ArtifactRecord): string {
  return `${record.label.trim()}|${record.pointer.trim()}`;
}

export function sameArtifactRecord(left: ArtifactRecord, right: ArtifactRecord): boolean {
  return left.label.trim() === right.label.trim() && left.pointer.trim() === right.pointer.trim();
}

export function sameRunRecord(left: RunRecord, right: RunRecord): boolean {
  return (
    left.status === right.status &&
    left.where.trim() === right.where.trim() &&
    left.pointer.trim() === right.pointer.trim() &&
    (left.seed ?? "").trim() === (right.seed ?? "").trim() &&
    (left.command ?? "").trim() === (right.command ?? "").trim() &&
    (left.outdir ?? "").trim() === (right.outdir ?? "").trim() &&
    (left.invalidReason ?? "").trim() === (right.invalidReason ?? "").trim()
  );
}

export function isEvidenceStatusValue(value: unknown): value is EvidenceStatus {
  return typeof value === "string" && (EVIDENCE_STATUSES as readonly string[]).includes(value);
}

export const HYPOTHESIS_STATUS_LABEL: Record<HypothesisStatus, string> = {
  open: "未定",
  supported: "已支持",
  refuted: "已证伪",
  mixed: "结果混合",
};

/**
 * 正文末尾自动生成的关系块。使用相对 Markdown 链接（而不是 [[wikilink]]），
 * Obsidian / Gitea / GitHub / VS Code 都能识别；解析时从 body 中剥离，
 * 保证搜索、校验和派生状态只看到用户正文。
 */
export const RELATIONS_START = "<!-- cairn:relations -->";
export const RELATIONS_END = "<!-- /cairn:relations -->";

export const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * beads issue id：通用 id 字符集（字母/数字开头，其后可含字母、数字、点、下划线、连字符）。
 * 兼容 `bd-` 式（bd-a1b2、bd-a3f8.1）与仓库前缀式（如 new_muse_1_3-bmk）；
 * beads 以仓名为 id 前缀的仓同样可记，不再被拒收。
 */
export const BEAD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** 合法返回 null。空串与含空白/斜杠等非法字符的形式拒绝。不访问 bd。 */
export function beadIdError(value: string): string | null {
  const id = value.trim();
  if (!id) return "bead id 不能为空";
  if (!BEAD_ID_RE.test(id)) {
    return `bead id "${id}" 不合法：须以字母或数字开头，只含字母、数字、点、下划线、连字符，例如 bd-a1b2、bd-a3f8.1、new_muse_1_3-bmk`;
  }
  return null;
}

export function isValidId(id: string): boolean {
  return ID_RE.test(id);
}

const MONTH_LENGTHS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isLeapYear(year: number): boolean {
  if (year % 400 === 0) return true;
  if (year % 100 === 0) return false;
  return year % 4 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2 && isLeapYear(year)) return 29;
  return MONTH_LENGTHS[month] ?? 0;
}

/**
 * 节点日期必须是存在的公历日，形如 YYYY-MM-DD。
 * 空串表示未填（写入时补今天），合法。否则返回给用户看的原因。
 */
export function calendarDateError(value: string): string | null {
  if (value === "") return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return `日期须为 YYYY-MM-DD: ${value}`;

  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (month < 1 || month > 12) return `日期 ${value} 不存在：月须为 01–12`;

  const length = daysInMonth(year, month);
  if (day < 1 || day > length) {
    return `日期 ${value} 不存在：日须落在该月（${month} 月只有 ${length} 天）`;
  }
  return null;
}

export function isKindValue(value: unknown): value is Kind {
  return typeof value === "string" && (KINDS as readonly string[]).includes(value);
}

export function isVerdictValue(value: unknown): value is Verdict {
  return typeof value === "string" && (VERDICTS as readonly string[]).includes(value);
}

export function isDirectionStatusValue(value: unknown): value is DirectionStatus {
  return typeof value === "string" && (DIRECTION_STATUSES as readonly string[]).includes(value);
}

export function isBlockerTypeValue(value: unknown): value is BlockerType {
  return typeof value === "string" && (BLOCKER_TYPES as readonly string[]).includes(value);
}

export function isBlockerStatusValue(value: unknown): value is BlockerStatus {
  return typeof value === "string" && (BLOCKER_STATUSES as readonly string[]).includes(value);
}

export function isConfidenceValue(value: unknown): value is Confidence {
  return typeof value === "string" && (CONFIDENCES as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------
// 空节点构造器
// ---------------------------------------------------------------------------

function base(kind: Kind, id: string, title: string): NodeBase {
  return { id, kind, title, aliases: [], date: "", body: "", extra: {} };
}

export function newDirection(id = "", title = ""): DirectionNode {
  return {
    ...base("direction", id, title),
    kind: "direction",
    goal: "",
    status: "active",
    needs: [],
    hits: [],
    assumes: [],
    conditions: [],
  };
}

export function newHypothesis(id = "", title = ""): HypothesisNode {
  return { ...base("hypothesis", id, title), kind: "hypothesis", direction: [], of: [], conditions: [] };
}

export function newExperiment(id = "", title = ""): ExperimentNode {
  return {
    ...base("experiment", id, title),
    kind: "experiment",
    direction: [],
    hypothesis: [],
    from: [],
    against: [],
    inspiredBy: [],
    continues: [],
    replicates: [],
    uses: [],
    reliesOn: [],
    runs: [],
    artifacts: [],
    method: "",
    exitCriteria: "",
    scope: "",
    confidence: "",
    conditions: [],
    result: "",
    verdict: "open",
    final: false,
    hits: [],
    yields: [],
    assumes: [],
    evidence: [],
    commit: "",
    reopen: "",
    bead: "",
    evidenceStatus: "clean",
    poisonedBy: [],
    poisonReason: "",
    poisonScope: "",
  };
}

export function newBlocker(id = "", title = ""): BlockerNode {
  return {
    ...base("blocker", id, title),
    kind: "blocker",
    type: "unknown",
    status: "open",
    resolvedBy: [],
    conditions: [],
  };
}

export function newFinding(id = "", title = ""): FindingNode {
  return {
    ...base("finding", id, title),
    kind: "finding",
    confidence: "medium",
    scope: "",
    conditions: [],
    supersedes: [],
    assumes: [],
    evidence: [],
    gathers: [],
    objects: [],
    generalizes: [],
    narrows: [],
    withstands: [],
    brokenBy: [],
    rulesOut: [],
  };
}

export function blankNode(kind: Kind, title = ""): AnyNode {
  switch (kind) {
    case "direction":
      return newDirection("", title);
    case "hypothesis":
      return newHypothesis("", title);
    case "experiment":
      return newExperiment("", title);
    case "blocker":
      return newBlocker("", title);
    case "finding":
      return newFinding("", title);
  }
}

// ---------------------------------------------------------------------------
// 校验
// ---------------------------------------------------------------------------

export function stripHeading(body: string): string {
  return body.replace(/^\s*#\s+.*(?:\n|$)/, "").trim();
}

/** 证据指针：evidence 列表 + commit 字段（若未重复）。 */
export function evidencePointers(node: ExperimentNode | FindingNode): string[] {
  const pointers = [...node.evidence];
  if (node.kind === "experiment" && node.commit.trim()) {
    const ref = `commit:${node.commit.trim()}`;
    if (!pointers.includes(ref)) pointers.push(ref);
  }
  return pointers;
}

export function conditionListErrors(conditions: string[]): string[] {
  const errors: string[] = [];
  for (const condition of conditions) {
    if (!/^[^=\s]+=.+$/.test(condition.trim())) {
      errors.push(`条件 "${condition}" 不是 轴=值 形式（例: runner=small）`);
    }
  }
  return errors;
}

export function validateExperiment(node: ExperimentNode): string[] {
  const errors: string[] = [];
  if (node.final && !["support", "refute", "inconclusive"].includes(node.verdict)) {
    errors.push(`final 只能用于 support / refute / inconclusive，当前是 ${node.verdict}`);
  }
  if (node.verdict === "refute" && node.final) {
    if (node.conditions.length === 0) errors.push("定案否定必须记录 conditions（轴=值，至少 1 条）");
    if (evidencePointers(node).length === 0) errors.push("定案否定必须至少 1 条 evidence（或 --commit）");
  }
  if (node.verdict === "blocked" && node.hits.length === 0) {
    errors.push("blocked 必须用 --hits 指向至少 1 个卡点（新建用 --hits \"new:<标题>\"）");
  }
  if (node.verdict === "inconclusive" && !node.result.trim() && !stripHeading(node.body)) {
    errors.push("inconclusive 必须写明原因（--result，例：样本不足 / 噪声 / 实现 bug / 环境）");
  }
  if (node.confidence && !isConfidenceValue(node.confidence)) {
    errors.push(`置信度 "${node.confidence}" 不是 low / medium / high`);
  }
  errors.push(...conditionListErrors(node.conditions));
  if (node.bead) {
    const beadError = beadIdError(node.bead);
    if (beadError) errors.push(beadError);
  }
  if (node.evidenceStatus === "poisoned") {
    if (!node.poisonReason.trim()) errors.push("测量不可信必须写 poisonReason（为什么这次测量不算数）");
    if (node.poisonedBy.length === 0) errors.push("测量不可信必须用 poisonedBy 指向至少 1 条结论");
  } else if (node.poisonedBy.length > 0 || node.poisonReason.trim() || node.poisonScope.trim()) {
    errors.push("只有测量不可信的实验才记录 poisonedBy / poisonReason / poisonScope");
  }
  for (const run of node.runs) {
    if (!isRunStatusValue(run.status)) errors.push(`跑的记录状态不对: ${run.status}`);
  }
  for (const artifact of node.artifacts) {
    if (!artifact.label.trim() || !artifact.pointer.trim()) errors.push("产物记录要有产物名和指针");
  }
  return errors;
}

export function validateFinding(node: FindingNode): string[] {
  const errors = conditionListErrors(node.conditions);
  if (node.id && node.supersedes.includes(node.id)) errors.push("结论不能推翻自己");
  if (node.id && node.assumes.includes(node.id)) errors.push("结论不能依赖自己");
  if (node.id && node.gathers.includes(node.id)) errors.push("结论不能汇总自己");
  if (node.id && node.objects.includes(node.id)) errors.push("结论不能反对自己");
  if (node.id && node.generalizes.includes(node.id)) errors.push("结论不能收宽自己");
  if (node.generalizes.length > 0 && !node.scope.trim()) {
    errors.push("收宽要先写这条结论自己的范围。没写范围不是到处成立，收宽也不是判决");
  }
  if (node.id && node.narrows.includes(node.id)) errors.push("结论不能收窄自己");
  if (node.narrows.length > 0 && !node.scope.trim()) {
    errors.push("收窄要先写这条结论自己的范围。没写范围不是到处成立，收窄也不是判决");
  }
  const narrowed = new Set(node.narrows);
  const bothWays = node.generalizes.filter((id) => narrowed.has(id));
  if (bothWays.length > 0) {
    errors.push(`同一条不能既收宽又收窄 ${bothWays.join("、")}`);
  }
  const voided = node.supersedes.filter((id) => narrowed.has(id));
  if (voided.length > 0) {
    errors.push(`收窄不是推翻，不能同时推翻 ${voided.join("、")}`);
  }
  if (node.id && node.withstands.includes(node.id)) errors.push("结论不能顶住自己");
  const stood = new Set(node.withstands);
  const open = node.objects.filter((id) => stood.has(id));
  if (open.length > 0) {
    errors.push(`同一条不能既记异议又顶住 ${open.join("、")}。顶住不是还没回答的反对`);
  }
  if (node.id && node.brokenBy.includes(node.id)) errors.push("结论不能打破自己");
  if (node.brokenBy.length > 0 && node.supersedes.length === 0) {
    errors.push("打破要先推翻一条旧结论。没推翻就不是打破，只是还没回答的异议，或已经顶住的反证");
  }
  const broke = new Set(node.brokenBy);
  const brokeStood = node.withstands.filter((id) => broke.has(id));
  if (brokeStood.length > 0) {
    errors.push(`同一条不能既顶住又打破 ${brokeStood.join("、")}。打破不是已经顶住的反证`);
  }
  const brokeOpen = node.objects.filter((id) => broke.has(id));
  if (brokeOpen.length > 0) {
    errors.push(`同一条不能既记异议又打破 ${brokeOpen.join("、")}。打破不是还没回答的反对`);
  }
  if (node.id && node.rulesOut.includes(node.id)) errors.push("结论不能排除自己");
  const ruled = new Set(node.rulesOut);
  const ruledOpen = node.objects.filter((id) => ruled.has(id));
  if (ruledOpen.length > 0) {
    errors.push(`同一条不能既记异议又排除 ${ruledOpen.join("、")}。排除不是还没回答的反对`);
  }
  const ruledStood = node.withstands.filter((id) => ruled.has(id));
  if (ruledStood.length > 0) {
    errors.push(`同一条不能既顶住又排除 ${ruledStood.join("、")}。排除不是已经顶住的反证`);
  }
  return errors;
}

export function validateNode(node: AnyNode): string[] {
  const errors: string[] = [];
  if (!node.title.trim()) errors.push("title 不能为空");
  if (node.id && !isValidId(node.id)) errors.push(`id "${node.id}" 只能包含字母、数字、点、下划线、连字符`);
  const dateError = calendarDateError(node.date);
  if (dateError) errors.push(dateError);
  if (node.kind === "experiment") {
    errors.push(...validateExperiment(node));
    if (
      node.id &&
      (node.from.includes(node.id) ||
        node.against.includes(node.id) ||
        node.inspiredBy.includes(node.id) ||
        node.continues.includes(node.id) ||
        node.replicates.includes(node.id) ||
        node.uses.includes(node.id) ||
        node.reliesOn.includes(node.id) ||
        node.hypothesis.includes(node.id) ||
        node.direction.includes(node.id))
    ) {
      errors.push("实验不能引用自己");
    }
  } else if (node.kind === "finding") {
    errors.push(...validateFinding(node));
  } else if (node.kind === "direction") {
    errors.push(...conditionListErrors(node.conditions));
    if (node.id && [...node.needs, ...node.hits, ...node.assumes].includes(node.id)) {
      errors.push("方向不能引用自己");
    }
  } else if (node.kind === "hypothesis") {
    errors.push(...conditionListErrors(node.conditions));
    if (node.id && (node.direction.includes(node.id) || node.of.includes(node.id))) {
      errors.push("假设不能引用自己");
    }
  } else if (node.kind === "blocker") {
    errors.push(...conditionListErrors(node.conditions));
    if (node.id && node.resolvedBy.includes(node.id)) errors.push("卡点不能由自己解掉");
  }
  return errors;
}

// ---------------------------------------------------------------------------
// YAML 子集解析
// ---------------------------------------------------------------------------

type YamlValue = string | number | boolean | null | YamlValue[];

interface SplitFrontmatter {
  yaml: string;
  body: string;
}

interface SplitDocument {
  lines: string[];
  end: number;
  body: string;
}

function splitDocument(text: string): SplitDocument | null {
  let normalized = text;
  if (normalized.charCodeAt(0) === 0xfeff) normalized = normalized.slice(1);
  if (normalized.includes("\r")) normalized = normalized.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  if (lines[0]?.trim() !== "---") return null;
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line === "---" || line === "...") {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const body = lines.slice(end + 1).join("\n").replace(/^\n+/, "").trimEnd();
  return { lines, end, body };
}

export function splitFrontmatter(text: string): SplitFrontmatter | null {
  const document = splitDocument(text);
  if (!document) return null;
  return {
    yaml: document.lines.slice(1, document.end).join("\n"),
    body: document.body,
  };
}

function splitFlowList(text: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quote) {
      current += char;
      if (char === "\\" && quote === '"' && i + 1 < text.length) {
        current += text[++i]!;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
    } else if (char === ",") {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  if (current.trim() !== "" || parts.length > 0) parts.push(current);
  return parts.map((part) => part.trim()).filter((part) => part !== "");
}

function parseScalar(raw: string): YamlValue {
  const value = raw.trim();
  if (value === "") return "";
  if (value.startsWith('"')) {
    try {
      return JSON.parse(value);
    } catch {
      return value.endsWith('"') ? value.slice(1, -1) : value.slice(1);
    }
  }
  if (value.startsWith("'")) {
    const inner = value.endsWith("'") && value.length >= 2 ? value.slice(1, -1) : value.slice(1);
    return inner.replace(/''/g, "'");
  }
  if (value === "[]") return [];
  if (value.startsWith("[") && value.endsWith("]")) {
    return splitFlowList(value.slice(1, -1)).map(parseScalar);
  }
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null" || value === "~") return null;
  if (/^-?\d+$/.test(value)) return Number(value);
  return value;
}

export function parseYamlSubset(text: string): Record<string, YamlValue> {
  const lines = text.split("\n");
  return parseYamlLines(lines, 0, lines.length);
}

function parseYamlLines(lines: readonly string[], start: number, end: number): Record<string, YamlValue> {
  const data: Record<string, YamlValue> = {};
  let pendingKey: string | null = null;
  for (let lineNumber = start; lineNumber < end; lineNumber++) {
    const line = lines[lineNumber] ?? "";
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;

    if (trimmed.startsWith("- ") || trimmed === "-") {
      if (!pendingKey) throw new Error(`第 ${lineNumber + 1} 行: 列表项没有对应的键`);
      const item = parseScalar(trimmed === "-" ? "" : trimmed.slice(2));
      const current = data[pendingKey];
      if (current === null || current === undefined) {
        data[pendingKey] = [item];
      } else if (Array.isArray(current)) {
        current.push(item);
      } else {
        throw new Error(`第 ${lineNumber + 1} 行: 键 "${pendingKey}" 已有标量值，不能再接列表`);
      }
      continue;
    }

    if (line.startsWith(" ") || line.startsWith("\t")) {
      throw new Error(`第 ${lineNumber + 1} 行: 不支持嵌套或多行 YAML（只支持 key: value 与列表）`);
    }

    const colon = line.indexOf(":");
    if (colon <= 0) throw new Error(`第 ${lineNumber + 1} 行: 无法解析 "${line}"`);
    const key = line.slice(0, colon);
    if (!/^[A-Za-z0-9_.-]+$/.test(key)) throw new Error(`第 ${lineNumber + 1} 行: 无法解析键 "${key}"`);
    const rest = line.slice(colon + 1).trim();
    if (rest === "") {
      pendingKey = key;
      data[key] = null;
    } else {
      data[key] = parseScalar(rest);
      pendingKey = null;
    }
  }
  return data;
}

// ---------------------------------------------------------------------------
// 字段映射
// ---------------------------------------------------------------------------

function asString(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(asString).filter(Boolean).join(", ");
  return "";
}

function asArray(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value.map(asString).map((item) => item.trim()).filter(Boolean);
  const scalar = asString(value).trim();
  return scalar ? [scalar] : [];
}

/**
 * 每一行都要读得回来。有一行坏，整份节点解析失败，
 * 不把坏记录悄悄丢掉（doctor 看不到被丢掉的东西）。
 */
function asRunRecords(value: unknown, id: string): RunRecord[] {
  const records: RunRecord[] = [];
  for (const item of asArray(value)) {
    const parsed = parseRunRecord(item);
    if (!parsed.record) throw new Error(`${id}: ${parsed.error ?? "跑的记录不合法"}`);
    records.push(parsed.record);
  }
  return records;
}

/** 与跑的记录同样：一行读不回来，整份节点解析失败，不把坏行悄悄丢掉。 */
function asArtifactRecords(value: unknown, id: string): ArtifactRecord[] {
  const records: ArtifactRecord[] = [];
  for (const item of asArray(value)) {
    const parsed = parseArtifactRecord(item);
    if (!parsed.record) throw new Error(`${id}: ${parsed.error ?? "产物记录不合法"}`);
    records.push(parsed.record);
  }
  return records;
}

function asBoolean(value: unknown): boolean {
  return value === true || value === "true" || value === 1 || value === "1";
}

function pick(data: Record<string, YamlValue>, ...keys: string[]): YamlValue | undefined {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(data, key)) return data[key];
  }
  return undefined;
}

const COMMON_KEYS = ["id", "kind", "title", "aliases", "alias", "date"];
const KIND_KEYS: Record<Kind, string[]> = {
  direction: ["goal", "status", "needs", "hits", "assumes", "conditions"],
  hypothesis: ["direction", "of", "conditions"],
  experiment: [
    "direction",
    "hypothesis",
    "from",
    "against",
    "inspiredBy",
    "continues",
    "replicates",
    "uses",
    "reliesOn",
    "runs",
    "artifacts",
    "method",
    "exitCriteria",
    "scope",
    "confidence",
    "conditions",
    "result",
    "verdict",
    "final",
    "hits",
    "yields",
    "assumes",
    "evidence",
    "commit",
    "reopen",
    "bead",
    "evidenceStatus",
    "poisonedBy",
    "poisonReason",
    "poisonScope",
  ],
  blocker: ["type", "status", "resolvedBy", "resolved_by", "resolved-by", "conditions"],
  finding: ["confidence", "scope", "conditions", "supersedes", "assumes", "evidence", "gathers", "objects", "generalizes", "narrows", "withstands", "brokenBy", "rulesOut"],
};

const KNOWN_KEYS = Object.fromEntries(
  KINDS.map((kind) => [kind, new Set([...COMMON_KEYS, ...KIND_KEYS[kind]])]),
) as Record<Kind, Set<string>>;

export interface ParseOutcome {
  node: AnyNode | null;
  error: string | null;
}

export function parseNode(text: string, file?: string): ParseOutcome {
  const document = splitDocument(text);
  if (!document) return { node: null, error: "缺少 YAML frontmatter（文件需以 --- 开头，并在正文前以 --- 结束）" };

  let data: Record<string, YamlValue>;
  try {
    data = parseYamlLines(document.lines, 1, document.end);
  } catch (error) {
    return { node: null, error: `frontmatter 解析失败: ${(error as Error).message}` };
  }

  const id = asString(data.id).trim();
  if (!id) return { node: null, error: "缺少 id" };
  if (!isValidId(id)) return { node: null, error: `id "${id}" 格式非法` };

  const kindRaw = asString(data.kind).trim();
  if (!isKindValue(kindRaw)) return { node: null, error: `无效的 kind: ${kindRaw || "(空)"}` };

  const title = asString(data.title).trim();
  if (!title) return { node: null, error: `${id}: 缺少 title` };

  const aliases = asArray(pick(data, "aliases", "alias"));
  const date = asString(data.date).trim();
  const common: NodeBase = {
    id,
    kind: kindRaw,
    title,
    aliases,
    date,
    body: stripRelations(document.body),
    extra: {},
    ...(file ? { file } : {}),
  };

  const known = KNOWN_KEYS[kindRaw];
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (!known.has(key)) extra[key] = value;
  }

  let node: AnyNode;

  switch (kindRaw) {
    case "direction": {
      const statusRaw = asString(data.status).trim() || "active";
      if (!isDirectionStatusValue(statusRaw)) return { node: null, error: `${id}: 无效的 status "${statusRaw}"` };
      node = {
        ...common,
        kind: "direction",
        goal: asString(data.goal),
        status: statusRaw,
        needs: asArray(data.needs),
        hits: asArray(data.hits),
        assumes: asArray(data.assumes),
        conditions: asArray(data.conditions),
        extra,
      };
      break;
    }
    case "hypothesis": {
      node = {
        ...common,
        kind: "hypothesis",
        direction: asArray(data.direction),
        of: asArray(data.of),
        conditions: asArray(data.conditions),
        extra,
      };
      break;
    }
    case "experiment": {
      const verdictRaw = asString(data.verdict).trim() || "open";
      if (!isVerdictValue(verdictRaw)) return { node: null, error: `${id}: 无效的 verdict "${verdictRaw}"` };
      const evidenceStatusRaw = asString(data.evidenceStatus).trim() || "clean";
      if (!isEvidenceStatusValue(evidenceStatusRaw)) {
        return { node: null, error: `${id}: 无效的 evidenceStatus "${evidenceStatusRaw}"` };
      }
      const confidenceRaw = asString(data.confidence).trim();
      if (confidenceRaw && !isConfidenceValue(confidenceRaw)) {
        return { node: null, error: `${id}: 无效的 confidence "${confidenceRaw}"` };
      }
      let runs: RunRecord[];
      let artifacts: ArtifactRecord[];
      try {
        runs = asRunRecords(data.runs, id);
        artifacts = asArtifactRecords(data.artifacts, id);
      } catch (error) {
        return { node: null, error: (error as Error).message };
      }
      node = {
        ...common,
        kind: "experiment",
        direction: asArray(data.direction),
        hypothesis: asArray(data.hypothesis),
        from: asArray(data.from),
        against: asArray(data.against),
        inspiredBy: asArray(data.inspiredBy),
        continues: asArray(data.continues),
        replicates: asArray(data.replicates),
        uses: asArray(data.uses),
        reliesOn: asArray(data.reliesOn),
        runs,
        artifacts,
        method: asString(data.method),
        exitCriteria: asString(data.exitCriteria).trim(),
        scope: asString(data.scope).trim(),
        confidence: confidenceRaw,
        conditions: asArray(data.conditions),
        result: asString(data.result),
        verdict: verdictRaw,
        final: asBoolean(data.final),
        hits: asArray(data.hits),
        yields: asArray(data.yields),
        assumes: asArray(data.assumes),
        evidence: asArray(data.evidence),
        commit: asString(data.commit),
        reopen: asString(data.reopen).trim(),
        bead: asString(data.bead).trim(),
        evidenceStatus: evidenceStatusRaw,
        poisonedBy: asArray(data.poisonedBy),
        poisonReason: asString(data.poisonReason).trim(),
        poisonScope: asString(data.poisonScope).trim(),
        extra,
      };
      break;
    }
    case "blocker": {
      const typeRaw = asString(data.type).trim() || "unknown";
      if (!isBlockerTypeValue(typeRaw)) return { node: null, error: `${id}: 无效的 type "${typeRaw}"` };
      const statusRaw = asString(data.status).trim() || "open";
      if (!isBlockerStatusValue(statusRaw)) return { node: null, error: `${id}: 无效的 status "${statusRaw}"` };
      node = {
        ...common,
        kind: "blocker",
        type: typeRaw,
        status: statusRaw,
        resolvedBy: asArray(pick(data, "resolvedBy", "resolved_by", "resolved-by")),
        conditions: asArray(data.conditions),
        extra,
      };
      break;
    }
    case "finding": {
      node = {
        ...common,
        kind: "finding",
        confidence: asString(data.confidence).trim() || "medium",
        scope: asString(data.scope).trim(),
        conditions: asArray(data.conditions),
        supersedes: asArray(data.supersedes),
        assumes: asArray(data.assumes),
        evidence: asArray(data.evidence),
        gathers: asArray(data.gathers),
        objects: asArray(data.objects),
        generalizes: asArray(data.generalizes),
        narrows: asArray(data.narrows),
        withstands: asArray(data.withstands),
        brokenBy: asArray(data.brokenBy),
        rulesOut: asArray(data.rulesOut),
        extra,
      };
      break;
    }
  }

  return { node, error: null };
}

// ---------------------------------------------------------------------------
// 关系块（正文中的相对 Markdown 链接）
// ---------------------------------------------------------------------------

interface RelationGroup {
  label: string;
  ids: readonly string[];
}

function relationGroups(node: AnyNode): RelationGroup[] {
  switch (node.kind) {
    case "direction":
      return [
        { label: "需要", ids: node.needs },
        { label: "撞到卡点", ids: node.hits },
        { label: "依赖前提", ids: node.assumes },
      ];
    case "hypothesis":
      return [
        { label: "属于方向", ids: node.direction },
        { label: "解释观察", ids: node.of },
      ];
    case "experiment":
      return [
        { label: "属于方向", ids: node.direction },
        { label: "检验假设", ids: node.hypothesis },
        { label: "接续", ids: node.from },
        { label: "对照", ids: node.against },
        { label: "来源", ids: node.inspiredBy },
        { label: "接着做", ids: node.continues },
        { label: "复现", ids: node.replicates },
        { label: "用过", ids: node.uses },
        { label: "依靠", ids: node.reliesOn },
        { label: "撞到卡点", ids: node.hits },
        { label: "产出结论", ids: node.yields },
        { label: "依赖前提", ids: node.assumes },
        { label: "测量问题", ids: node.poisonedBy },
      ];
    case "blocker":
      return [{ label: "解药", ids: node.resolvedBy }];
    case "finding":
      return [
        { label: "推翻", ids: node.supersedes },
        { label: "依赖前提", ids: node.assumes },
        { label: "汇总", ids: node.gathers },
        { label: "异议", ids: node.objects },
        { label: "收宽", ids: node.generalizes },
        { label: "收窄", ids: node.narrows },
        { label: "顶住", ids: node.withstands },
        { label: "打破", ids: node.brokenBy },
        { label: "排除", ids: node.rulesOut },
      ];
  }
}

/** 生成关系块正文（不含定界符）；href 默认同目录 <id>.md。 */
export function relationsMarkdown(
  node: AnyNode,
  href: (id: string) => string = (id) => `${id}.md`,
): string {
  const lines: string[] = [];
  for (const group of relationGroups(node)) {
    const ids = [...new Set(group.ids.map((id) => id.trim()).filter(Boolean))];
    if (ids.length === 0) continue;
    const links = ids
      .map((id) => {
        const hrefValue = href(id).split("/").map(encodeURIComponent).join("/");
        return `[${id}](${hrefValue})`;
      })
      .join(" · ");
    lines.push(`- ${group.label}: ${links}`);
  }
  return lines.join("\n");
}

/** 从正文剥离关系块；保留块后可能的用户内容。 */
export function stripRelations(body: string): string {
  const start = body.indexOf(RELATIONS_START);
  if (start < 0) return body;
  const end = body.indexOf(RELATIONS_END, start + RELATIONS_START.length);
  const cut = end >= 0 ? end + RELATIONS_END.length : body.length;
  return `${body.slice(0, start)}${body.slice(cut)}`.replace(/\n{3,}/g, "\n\n").trimEnd();
}

// ---------------------------------------------------------------------------
// 序列化
// ---------------------------------------------------------------------------

function yamlScalar(value: string): string {
  if (value === "") return '""';
  if (/^\s|\s$/.test(value)) return JSON.stringify(value);
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(value)) return JSON.stringify(value);
  if (/:\s|#\s|:$|[\n\r\t]/.test(value)) return JSON.stringify(value);
  if (/^(true|false|null|~|yes|no|on|off)$/i.test(value)) return JSON.stringify(value);
  if (/^[-+]?\d+(?:\.\d+)?$/.test(value)) return JSON.stringify(value);
  return value;
}

function emitString(lines: string[], key: string, value: string): void {
  if (value === "") return;
  lines.push(`${key}: ${yamlScalar(value)}`);
}

function emitList(lines: string[], key: string, values: readonly string[]): void {
  const cleaned = values.map((value) => value.trim()).filter(Boolean);
  if (cleaned.length === 0) return;
  lines.push(`${key}:`);
  for (const value of cleaned) lines.push(`  - ${yamlScalar(value)}`);
}

function emitUnknown(lines: string[], key: string, value: unknown): void {
  if (value === undefined || value === null) return;
  if (Array.isArray(value)) {
    if (value.length === 0) return;
    lines.push(`${key}:`);
    for (const item of value) lines.push(`  - ${yamlScalar(String(item))}`);
    return;
  }
  if (typeof value === "boolean" || typeof value === "number") {
    lines.push(`${key}: ${value}`);
    return;
  }
  if (typeof value === "string") {
    if (value !== "") lines.push(`${key}: ${yamlScalar(value)}`);
    return;
  }
  lines.push(`${key}: ${JSON.stringify(value)}`);
}

export interface SerializeOptions {
  /** 把引用 id 映射成相对链接目标；默认 <id>.md。 */
  href?: (id: string) => string;
}

export function serializeNode(node: AnyNode, options: SerializeOptions = {}): string {
  const lines: string[] = ["---"];
  lines.push(`id: ${yamlScalar(node.id)}`);
  lines.push(`kind: ${node.kind}`);
  lines.push(`title: ${yamlScalar(node.title)}`);
  emitList(lines, "aliases", node.aliases);
  if (node.date) lines.push(`date: ${node.date}`);

  switch (node.kind) {
    case "direction":
      emitString(lines, "goal", node.goal);
      lines.push(`status: ${node.status}`);
      emitList(lines, "needs", node.needs);
      emitList(lines, "hits", node.hits);
      emitList(lines, "assumes", node.assumes);
      emitList(lines, "conditions", node.conditions);
      break;
    case "hypothesis":
      emitList(lines, "direction", node.direction);
      emitList(lines, "of", node.of);
      emitList(lines, "conditions", node.conditions);
      break;
    case "experiment":
      emitList(lines, "direction", node.direction);
      emitList(lines, "hypothesis", node.hypothesis);
      emitList(lines, "from", node.from);
      emitList(lines, "against", node.against);
      emitList(lines, "inspiredBy", node.inspiredBy);
      emitList(lines, "continues", node.continues);
      emitList(lines, "replicates", node.replicates);
      emitList(lines, "uses", node.uses);
      emitList(lines, "reliesOn", node.reliesOn);
      emitList(lines, "runs", node.runs.map(formatRunRecord));
      emitList(lines, "artifacts", node.artifacts.map(formatArtifactRecord));
      emitString(lines, "method", node.method);
      emitString(lines, "exitCriteria", node.exitCriteria.trim());
      emitString(lines, "scope", node.scope.trim());
      emitString(lines, "confidence", node.confidence.trim());
      emitList(lines, "conditions", node.conditions);
      emitString(lines, "result", node.result);
      lines.push(`verdict: ${node.verdict}`);
      if (node.final) lines.push("final: true");
      emitList(lines, "hits", node.hits);
      emitList(lines, "yields", node.yields);
      emitList(lines, "assumes", node.assumes);
      emitList(lines, "evidence", node.evidence);
      emitString(lines, "commit", node.commit);
      emitString(lines, "reopen", node.reopen.trim());
      emitString(lines, "bead", node.bead);
      if (node.evidenceStatus === "poisoned") {
        lines.push("evidenceStatus: poisoned");
        emitString(lines, "poisonReason", node.poisonReason);
        emitString(lines, "poisonScope", node.poisonScope.trim());
        emitList(lines, "poisonedBy", node.poisonedBy);
      }
      break;
    case "blocker":
      lines.push(`type: ${node.type}`);
      lines.push(`status: ${node.status}`);
      emitList(lines, "resolvedBy", node.resolvedBy);
      emitList(lines, "conditions", node.conditions);
      break;
    case "finding":
      emitString(lines, "confidence", node.confidence);
      emitString(lines, "scope", node.scope.trim());
      emitList(lines, "conditions", node.conditions);
      emitList(lines, "supersedes", node.supersedes);
      emitList(lines, "assumes", node.assumes);
      emitList(lines, "evidence", node.evidence);
      emitList(lines, "gathers", node.gathers);
      emitList(lines, "objects", node.objects);
      emitList(lines, "generalizes", node.generalizes);
      emitList(lines, "narrows", node.narrows);
      emitList(lines, "withstands", node.withstands);
      emitList(lines, "brokenBy", node.brokenBy);
      emitList(lines, "rulesOut", node.rulesOut);
      break;
  }

  for (const [key, value] of Object.entries(node.extra)) {
    if (knownOutputKeys(node).has(key)) continue;
    emitUnknown(lines, key, value);
  }

  lines.push("---", "");
  const body = stripRelations(node.body).replace(/^\n+/, "").replace(/\s+$/, "");
  if (body) lines.push(body);
  const relations = relationsMarkdown(node, options.href);
  if (relations) {
    if (body) lines.push("");
    lines.push(RELATIONS_START, relations, RELATIONS_END);
  }
  return `${lines.join("\n")}\n`;
}

function knownOutputKeys(node: AnyNode): Set<string> {
  return KNOWN_KEYS[node.kind];
}

/** 保证正文有标题行；返回用于写入的节点副本的 body。 */
export function bodyWithHeading(title: string, body: string): string {
  const trimmed = stripRelations(body).replace(/\r\n/g, "\n").trim();
  if (!trimmed) return `# ${title}\n`;
  if (/^#\s+/.test(trimmed)) return `${trimmed}\n`;
  return `# ${title}\n\n${trimmed}\n`;
}
