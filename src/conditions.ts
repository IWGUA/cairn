/** 条件轴解析与过滤（轴=值）。 */

export function conditionsMap(conditions: readonly string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const item of conditions) {
    const trimmed = item.trim();
    const index = trimmed.indexOf("=");
    if (index <= 0) continue;
    map.set(trimmed.slice(0, index).trim(), trimmed.slice(index + 1).trim());
  }
  return map;
}

export function filterConditionsFromArgs(values: readonly string[]): Map<string, string> {
  const filter = new Map<string, string>();
  for (const value of values) {
    const trimmed = value.trim();
    const index = trimmed.indexOf("=");
    if (index <= 0) continue;
    filter.set(trimmed.slice(0, index).trim(), trimmed.slice(index + 1).trim());
  }
  return filter;
}

/** 节点带条件轴时，filter 中每个轴都必须一致；节点无条件轴则不过滤掉。 */
export function nodeMatchesConditionFilter(nodeConditions: readonly string[], filter: Map<string, string>): boolean {
  if (filter.size === 0) return true;
  const map = conditionsMap(nodeConditions);
  for (const [axis, expected] of filter) {
    const actual = map.get(axis);
    if (actual === undefined) continue;
    if (actual !== expected) return false;
  }
  return true;
}

