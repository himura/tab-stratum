import { OPENED, type Config, type GroupingRule, type TidyExcludeRule } from "./types";
import { compilePattern } from "./match";

export const DEFAULT_CONFIG: Config = {
  version: 2,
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
  },
  tidy: {
    rootFolder: "Tab Stratum",
    deviceName: "",
    keepHistory: 10,
    exclude: [{ url: "about:*" }, { url: "moz-extension:*" }, { pinned: true }],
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

const KNOWN_WHEN = new Set(["target", "opener", "sameSite", "sameContainer", "openerGroup", "opened", "focused"]);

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
  for (const k of ["sameSite", "sameContainer", "focused"] as const) {
    if (r.when[k] !== undefined && typeof r.when[k] !== "boolean") out.push(`${path}.when.${k} は true/false です`);
  }
  const opened = r.when.opened;
  if (opened !== undefined) {
    const list: Json[] = Array.isArray(opened) ? opened : [opened];
    if (!list.every((v) => OPENED.some((o) => o === v))) out.push(`${path}.when.opened は ${OPENED.map((o) => `"${o}"`).join("、")} のどれか（または配列）です`);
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
  if (input.version !== undefined && input.version !== 2) out.push("version は 2 です");

  const g = input.grouping === undefined ? {} : input.grouping;
  const s = input.tidy === undefined ? {} : input.tidy;
  if (input.snapshot !== undefined) out.push("snapshot は tidy に変わりました");
  if (!isObj(g)) out.push("grouping はオブジェクトです");
  if (!isObj(s)) out.push("tidy はオブジェクトです");
  if (!isObj(g) || !isObj(s)) throw new ConfigError(out);

  const d = DEFAULT_CONFIG;
  if (g.enabled !== undefined && typeof g.enabled !== "boolean") out.push("grouping.enabled は true/false です");
  if (g.default !== undefined && g.default !== "group" && g.default !== "skip") out.push('grouping.default は "group" か "skip" です');
  if (g.title !== undefined && typeof g.title !== "string") out.push("grouping.title は文字列です");
  if (g.rules !== undefined && !Array.isArray(g.rules)) out.push("grouping.rules は配列です");
  if (Array.isArray(g.rules)) g.rules.forEach((r, i) => checkRule(r, `grouping.rules[${i}]`, out));

  if (s.rootFolder !== undefined && (typeof s.rootFolder !== "string" || s.rootFolder.trim() === "")) out.push("tidy.rootFolder は空でない文字列です");
  if (s.deviceName !== undefined && typeof s.deviceName !== "string") out.push("tidy.deviceName は文字列です");
  if (s.keepHistory !== undefined && !(Number.isInteger(s.keepHistory) && (s.keepHistory as number) >= 0)) out.push("tidy.keepHistory は 0 以上の整数です");
  if (s.exclude !== undefined && !Array.isArray(s.exclude)) out.push("tidy.exclude は配列です");
  if (Array.isArray(s.exclude)) {
    s.exclude.forEach((r, i) => {
      checkTabCondition(r, `tidy.exclude[${i}]`, out);
      if (isObj(r) && r.pinned !== undefined && typeof r.pinned !== "boolean") out.push(`tidy.exclude[${i}].pinned は true/false です`);
    });
  }
  if (out.length > 0) throw new ConfigError(out);

  return {
    version: 2,
    grouping: {
      enabled: (g.enabled as boolean | undefined) ?? d.grouping.enabled,
      default: (g.default as "group" | "skip" | undefined) ?? d.grouping.default,
      title: (g.title as string | undefined) ?? d.grouping.title,
      rules: (g.rules as GroupingRule[] | undefined) ?? d.grouping.rules,
    },
    tidy: {
      rootFolder: ((s.rootFolder as string | undefined) ?? d.tidy.rootFolder).trim(),
      deviceName: (s.deviceName as string | undefined) ?? d.tidy.deviceName,
      keepHistory: (s.keepHistory as number | undefined) ?? d.tidy.keepHistory,
      exclude: (s.exclude as TidyExcludeRule[] | undefined) ?? d.tidy.exclude,
    },
  };
}
