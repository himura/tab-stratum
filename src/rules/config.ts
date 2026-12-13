import type { Config, GroupingRule, SnapshotExcludeRule } from "./types";
import { compilePattern } from "./match";

export const DEFAULT_CONFIG: Config = {
  version: 1,
  grouping: {
    enabled: true,
    default: "group",
    title: "{opener.host}",
    rules: [
      {
        name: "検索結果から開いたタブは検索語をグループ名に",
        when: { opener: { host: ["www.google.*", "duckduckgo.com", "www.bing.com", "search.yahoo.co.jp"] } },
        action: "group",
        title: "{opener.query}",
      },
      {
        name: "別コンテナなら入れない",
        when: { sameContainer: false },
        action: "skip",
      },
    ],
    keepNewTabsInGroup: false,
  },
  snapshot: {
    rootFolder: "Tab Stratum",
    deviceName: "",
    keepPerGroup: 10,
    exclude: [{ url: "about:*" }, { url: "moz-extension:*" }],
  },
};

export class ConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(problems.join("\n"));
  }
}

type Json = unknown;

function isObj(v: Json): v is Record<string, Json> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function checkStringList(v: Json, path: string, out: string[], patterns = false): void {
  if (v === undefined) return;
  const list = Array.isArray(v) ? v : [v];
  for (const [i, s] of list.entries()) {
    if (typeof s !== "string") {
      out.push(`${path}[${i}] は文字列にしてください`);
      continue;
    }
    if (patterns) {
      try {
        compilePattern(s);
      } catch (e) {
        out.push(`${path}: 正規表現 ${s} が不正です (${(e as Error).message})`);
      }
    }
  }
}

function checkTabCondition(v: Json, path: string, out: string[]): void {
  if (v === undefined) return;
  if (!isObj(v)) {
    out.push(`${path} はオブジェクトにしてください`);
    return;
  }
  checkStringList(v.host, `${path}.host`, out, true);
  checkStringList(v.url, `${path}.url`, out, true);
}

const KNOWN_WHEN = new Set(["target", "opener", "sameSite", "sameContainer", "openerGroup"]);

function checkRule(r: Json, path: string, out: string[]): void {
  if (!isObj(r)) {
    out.push(`${path} はオブジェクトにしてください`);
    return;
  }
  if (r.action !== "group" && r.action !== "skip") out.push(`${path}.action は "group" か "skip" です`);
  if (r.name !== undefined && typeof r.name !== "string") out.push(`${path}.name は文字列です`);
  if (r.title !== undefined && typeof r.title !== "string") out.push(`${path}.title は文字列です`);
  if (!isObj(r.when)) {
    out.push(`${path}.when がありません`);
    return;
  }
  for (const k of Object.keys(r.when)) if (!KNOWN_WHEN.has(k)) out.push(`${path}.when.${k} は未知の条件です`);
  checkTabCondition(r.when.target, `${path}.when.target`, out);
  checkTabCondition(r.when.opener, `${path}.when.opener`, out);
  for (const k of ["sameSite", "sameContainer"] as const) {
    if (r.when[k] !== undefined && typeof r.when[k] !== "boolean") out.push(`${path}.when.${k} は true/false です`);
  }
  const og = r.when.openerGroup;
  if (og !== undefined) {
    if (!isObj(og)) out.push(`${path}.when.openerGroup はオブジェクトです`);
    else {
      checkStringList(og.title, `${path}.when.openerGroup.title`, out, true);
      checkStringList(og.color, `${path}.when.openerGroup.color`, out, true);
      if (og.grouped !== undefined && typeof og.grouped !== "boolean") out.push(`${path}.when.openerGroup.grouped は true/false です`);
    }
  }
}

/**
 * Validate user JSON and fill in defaults for missing fields.
 * Throws ConfigError listing every problem found.
 */
export function parseConfig(input: Json): Config {
  const out: string[] = [];
  if (!isObj(input)) throw new ConfigError(["設定は JSON オブジェクトにしてください"]);
  if (input.version !== undefined && input.version !== 1) out.push("version は 1 です");

  const g = input.grouping === undefined ? {} : input.grouping;
  const s = input.snapshot === undefined ? {} : input.snapshot;
  if (!isObj(g)) out.push("grouping はオブジェクトです");
  if (!isObj(s)) out.push("snapshot はオブジェクトです");
  if (!isObj(g) || !isObj(s)) throw new ConfigError(out);

  const d = DEFAULT_CONFIG;
  if (g.enabled !== undefined && typeof g.enabled !== "boolean") out.push("grouping.enabled は true/false です");
  if (g.default !== undefined && g.default !== "group" && g.default !== "skip") out.push('grouping.default は "group" か "skip" です');
  if (g.title !== undefined && typeof g.title !== "string") out.push("grouping.title は文字列です");
  if (g.keepNewTabsInGroup !== undefined && typeof g.keepNewTabsInGroup !== "boolean") out.push("grouping.keepNewTabsInGroup は true/false です");
  if (g.rules !== undefined && !Array.isArray(g.rules)) out.push("grouping.rules は配列です");
  if (Array.isArray(g.rules)) g.rules.forEach((r, i) => checkRule(r, `grouping.rules[${i}]`, out));

  if (s.rootFolder !== undefined && (typeof s.rootFolder !== "string" || s.rootFolder.trim() === "")) out.push("snapshot.rootFolder は空でない文字列です");
  if (s.deviceName !== undefined && typeof s.deviceName !== "string") out.push("snapshot.deviceName は文字列です");
  if (s.keepPerGroup !== undefined && !(Number.isInteger(s.keepPerGroup) && (s.keepPerGroup as number) >= 0)) out.push("snapshot.keepPerGroup は 0 以上の整数です");
  if (s.exclude !== undefined && !Array.isArray(s.exclude)) out.push("snapshot.exclude は配列です");
  if (Array.isArray(s.exclude)) {
    s.exclude.forEach((r, i) => {
      checkTabCondition(r, `snapshot.exclude[${i}]`, out);
      if (isObj(r) && r.pinned !== undefined && typeof r.pinned !== "boolean") out.push(`snapshot.exclude[${i}].pinned は true/false です`);
    });
  }
  if (out.length > 0) throw new ConfigError(out);

  return {
    version: 1,
    grouping: {
      enabled: (g.enabled as boolean | undefined) ?? d.grouping.enabled,
      default: (g.default as "group" | "skip" | undefined) ?? d.grouping.default,
      title: (g.title as string | undefined) ?? d.grouping.title,
      rules: (g.rules as GroupingRule[] | undefined) ?? d.grouping.rules,
      keepNewTabsInGroup: (g.keepNewTabsInGroup as boolean | undefined) ?? d.grouping.keepNewTabsInGroup,
    },
    snapshot: {
      rootFolder: ((s.rootFolder as string | undefined) ?? d.snapshot.rootFolder).trim(),
      deviceName: (s.deviceName as string | undefined) ?? d.snapshot.deviceName,
      keepPerGroup: (s.keepPerGroup as number | undefined) ?? d.snapshot.keepPerGroup,
      exclude: (s.exclude as SnapshotExcludeRule[] | undefined) ?? d.snapshot.exclude,
    },
  };
}
