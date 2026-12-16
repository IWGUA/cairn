/** config get/set：只改 .cairn/config.json，保留未知字段与 version 1 兼容。 */

import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

import { CairnError } from "../errors.ts";
import { readConfigObject, writeConfigObject } from "../store.ts";
import { printJson, type Ctx } from "./context.ts";

const NAMESPACE_PATTERN = /^[A-Za-z][A-Za-z0-9+._-]*$/;

function expandHome(value: string): string {
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return resolve(homedir(), value.slice(2));
  return value;
}

function splitKey(key: string): string[] {
  const parts = key.split(".");
  if (parts.length === 0 || parts.length > 2 || parts.some((part) => !part.trim())) {
    throw new CairnError("bad-config-key", `配置键必须是 name / requireHypothesis / treeAutoRefresh / treeRefreshCommand / conditions.<轴> / evidenceRoots.<namespace>: ${key}`);
  }
  return parts;
}

function getAt(object: Record<string, unknown>, parts: string[]): unknown {
  let current: unknown = object;
  for (const part of parts) {
    if (!current || typeof current !== "object" || Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function setAt(object: Record<string, unknown>, parts: string[], value: string): void {
  if (parts.length === 1) {
    if (parts[0] === "name") {
      object.name = value;
      return;
    }
    if (parts[0] === "treeAutoRefresh") {
      const normalized = value.trim().toLowerCase();
      if (!["true", "false", "1", "0"].includes(normalized)) {
        throw new CairnError("bad-config-value", `treeAutoRefresh 只接受 true/false: ${value}`);
      }
      object.treeAutoRefresh = normalized === "true" || normalized === "1";
      return;
    }
    if (parts[0] === "requireHypothesis") {
      const normalized = value.trim().toLowerCase();
      if (!["true", "false", "1", "0"].includes(normalized)) {
        throw new CairnError("bad-config-value", `requireHypothesis 只接受 true/false 或 1/0: ${value}`);
      }
      object.requireHypothesis = normalized === "true" || normalized === "1";
      return;
    }
    if (parts[0] === "treeRefreshCommand") {
      object.treeRefreshCommand = value;
      return;
    }
    throw new CairnError("bad-config-key", `只支持 set name / requireHypothesis / treeAutoRefresh / treeRefreshCommand / conditions.<轴> / evidenceRoots.<namespace>: ${parts[0]}`);
  }

  const [group, key] = parts as [string, string];
  if (group === "conditions") {
    const conditions =
      object.conditions && typeof object.conditions === "object" && !Array.isArray(object.conditions)
        ? (object.conditions as Record<string, unknown>)
        : {};
    conditions[key] = value;
    object.conditions = conditions;
    return;
  }

  if (group === "evidenceRoots") {
    if (!NAMESPACE_PATTERN.test(key)) {
      throw new CairnError("bad-config-key", `evidenceRoots 的 namespace 不合法: ${key}`);
    }
    const roots =
      object.evidenceRoots && typeof object.evidenceRoots === "object" && !Array.isArray(object.evidenceRoots)
        ? (object.evidenceRoots as Record<string, unknown>)
        : {};
    roots[key] = value;
    object.evidenceRoots = roots;
    return;
  }

  throw new CairnError("bad-config-key", `未知配置组: ${group}`);
}

export function cmdConfig(ctx: Ctx): number {
  const [action, key, value, ...extra] = ctx.args.positionals;
  if (action !== "get" && action !== "set") {
    throw new CairnError("bad-config-action", "用法: cairn config get [键] | cairn config set <键> <值>");
  }
  if (extra.length > 0) {
    throw new CairnError("bad-config-action", `多余的参数: ${extra.join(" ")}`);
  }

  const dataDir = ctx.session.store.dataDir;
  const object = readConfigObject(dataDir);

  if (action === "get") {
    if (value !== undefined) {
      throw new CairnError("bad-config-action", "config get 只接受一个可选键");
    }
    let result = key === undefined ? object : getAt(object, splitKey(key));
    if (result === undefined && key === "requireHypothesis") {
      result = false;
    }
    if (result === undefined) {
      throw new CairnError("config-key-not-found", `配置键不存在: ${key}`);
    }
    if (ctx.json) {
      printJson(ctx, { ok: true, command: "config", action: "get", key: key ?? null, value: result });
    } else if (typeof result === "object" && result !== null) {
      ctx.out(JSON.stringify(result, null, 2));
    } else {
      ctx.out(String(result));
    }
    return 0;
  }

  if (key === undefined || value === undefined) {
    throw new CairnError("bad-config-action", "用法: cairn config set <键> <值>");
  }
  const parts = splitKey(key);
  let stored = value;
  if (parts[0] === "evidenceRoots") {
    const expanded = expandHome(value);
    stored = isAbsolute(expanded) ? resolve(expanded) : resolve(ctx.session.store.root, expanded);
  }
  setAt(object, parts, stored);
  if (typeof object.version !== "number") object.version = 1;
  writeConfigObject(dataDir, object);

  if (ctx.json) {
    printJson(ctx, { ok: true, command: "config", action: "set", key, value: stored });
  } else {
    ctx.out(`✓ ${key} = ${stored}`);
  }
  return 0;
}
