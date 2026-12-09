/** 列表字段：追加 / 替换（缩短需 --force）。 */

import { CairnError } from "./errors.ts";

export interface ListFieldMerge {
  next: string[];
  warning?: string;
}

export function mergeStringList(
  current: readonly string[],
  input: {
    replace?: readonly string[];
    append?: readonly string[];
    force?: boolean;
    field: string;
  },
): ListFieldMerge {
  if (input.append && input.append.length > 0) {
    const next = [...new Set([...current, ...input.append.map((item) => item.trim()).filter(Boolean)])];
    return { next };
  }
  if (input.replace === undefined) return { next: [...current] };

  const next = input.replace.map((item) => item.trim()).filter(Boolean);
  if (!input.force && next.length < current.length) {
    throw new CairnError(
      "list-shrink",
      `${input.field} 变短会丢掉旧条目（${current.length} → ${next.length}）。请加 --force 或改用 --${input.field}-append`,
    );
  }
  let warning: string | undefined;
  if (input.force && next.length < current.length) {
    warning = `⚠ ${input.field} 已从 ${current.length} 条替换为 ${next.length} 条`;
  }
  return { next, warning };
}

