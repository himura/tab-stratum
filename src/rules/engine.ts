import { hostOf, searchQueryOf, siteOf, tabMatches, toList, compilePattern } from "./match";
import type {
  Config,
  GroupingCondition,
  GroupingContext,
  GroupingVerdict,
  TidyExcludeRule,
  TabFacts,
} from "./types";

function listMatches(value: string, patterns: string[]): boolean {
  return patterns.some((p) => compilePattern(p).test(value));
}

export function conditionMatches(when: GroupingCondition, ctx: GroupingContext): boolean {
  if (!tabMatches(when.target, ctx.target)) return false;
  if (when.opened !== undefined && !toList(when.opened).includes(ctx.opened)) return false;
  if (when.focused !== undefined && when.focused !== ctx.focused) return false;
  // Conditions about the opener never match a tab that has none.
  const opener = ctx.opener;
  if (!opener) return when.opener === undefined && when.sameSite === undefined && when.sameContainer === undefined && when.openerGroup === undefined;
  if (!tabMatches(when.opener, opener)) return false;
  if (when.sameSite !== undefined) {
    const same = siteOf(ctx.target.url) !== "" && siteOf(ctx.target.url) === siteOf(opener.url);
    if (same !== when.sameSite) return false;
  }
  if (when.sameContainer !== undefined) {
    const same = (ctx.target.cookieStoreId ?? "") === (opener.cookieStoreId ?? "");
    if (same !== when.sameContainer) return false;
  }
  const og = when.openerGroup;
  if (og) {
    if (og.grouped !== undefined && og.grouped !== (ctx.openerGroup !== undefined)) return false;
    const titles = toList(og.title);
    if (titles.length > 0 && !(ctx.openerGroup && listMatches(ctx.openerGroup.title, titles))) return false;
    const colors = toList(og.color);
    if (colors.length > 0 && !(ctx.openerGroup && listMatches(ctx.openerGroup.color, colors))) return false;
  }
  return true;
}

/** Expand `{opener.title}`, `{opener.host}`, `{opener.query}`, `{target.host}`, `{target.title}`. */
export function expandTitle(template: string, ctx: GroupingContext): string {
  const host = (url: string) => hostOf(url).replace(/^www\./, "");
  const vars: Record<string, string> = {
    "opener.title": ctx.opener?.title ?? "",
    "opener.host": host(ctx.opener?.url ?? ""),
    "opener.query": searchQueryOf(ctx.opener?.url ?? ""),
    "target.title": ctx.target.title ?? "",
    "target.host": host(ctx.target.url),
  };
  const out = template.replace(/\{([a-z.]+)\}/g, (whole, key: string) => vars[key] ?? whole).trim();
  // Fall back to the opener host when the template expanded to nothing (e.g. no search query).
  return out || vars["opener.host"] || "";
}

/** Evaluate the grouping rules top to bottom; the first match decides. */
export function evaluateGrouping(config: Config, ctx: GroupingContext): GroupingVerdict {
  const g = config.grouping;
  for (const [i, rule] of g.rules.entries()) {
    if (conditionMatches(rule.when, ctx)) {
      return {
        action: rule.action,
        title: expandTitle(rule.title ?? g.title, ctx),
        decidedBy: rule.name ?? `rule #${i + 1}`,
      };
    }
  }
  // grouping.default is about links. Without an opener the tab is here because the
  // user focused a group, and only an explicit rule keeps it out.
  if (!ctx.opener) return { action: "group", title: "", decidedBy: "focus" };
  return { action: g.default, title: expandTitle(g.title, ctx), decidedBy: "default" };
}

export function isExcludedFromTidy(rules: TidyExcludeRule[], tab: TabFacts): boolean {
  return rules.some((r) => {
    if (r.host === undefined && r.url === undefined && r.pinned === undefined) return false;
    if (r.pinned !== undefined && (tab.pinned ?? false) !== r.pinned) return false;
    return tabMatches(r, tab);
  });
}
