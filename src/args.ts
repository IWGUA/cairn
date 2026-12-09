/** 手写参数解析：只支持 --flag value / --flag=value / --bool，零依赖。 */

import { CairnError } from "./errors.ts";

export type FlagKind = "bool" | "value";
export type FlagSpec = Record<string, FlagKind>;

export interface ParsedArgs {
  positionals: string[];
  values: Map<string, string[]>;
  bools: Set<string>;
}

export function parseArgs(argv: readonly string[], spec: FlagSpec): ParsedArgs {
  const positionals: string[] = [];
  const values = new Map<string, string[]>();
  const bools = new Set<string>();
  let stopped = false;

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (stopped) {
      positionals.push(arg);
      continue;
    }
    if (arg === "--") {
      stopped = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const equals = arg.indexOf("=");
      const name = equals >= 0 ? arg.slice(2, equals) : arg.slice(2);
      const inline = equals >= 0 ? arg.slice(equals + 1) : undefined;
      const kind = spec[name];
      if (!kind) throw new CairnError("unknown-flag", `未知选项: --${name}`);
      if (kind === "bool") {
        if (inline !== undefined) throw new CairnError("bad-flag", `--${name} 不接受值`);
        bools.add(name);
        continue;
      }
      let value = inline;
      if (value === undefined) {
        const next = argv[index + 1];
        if (next === undefined || (next.startsWith("--") && next !== "--")) {
          throw new CairnError("missing-value", `--${name} 需要一个值`);
        }
        value = next;
        index++;
      }
      const list = values.get(name);
      if (list) list.push(value);
      else values.set(name, [value]);
      continue;
    }
    if (arg.startsWith("-") && arg !== "-" && arg.length > 1) {
      throw new CairnError("unknown-flag", `未知选项: ${arg}（只支持 --flag 形式）`);
    }
    positionals.push(arg);
  }

  return { positionals, values, bools };
}

export function getValues(args: ParsedArgs, name: string): string[] {
  return args.values.get(name) ?? [];
}

export function getValue(args: ParsedArgs, name: string): string | undefined {
  return args.values.get(name)?.at(-1);
}

export function hasFlag(args: ParsedArgs, name: string): boolean {
  return args.bools.has(name);
}

export function hasValue(args: ParsedArgs, name: string): boolean {
  return args.values.has(name);
}
