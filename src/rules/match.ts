/** Pattern helpers shared by the grouping rules and the snapshot exclusions. */

import type { StringOrList, TabCondition, TabFacts } from "./types";

export function toList(v: StringOrList | undefined): string[] {
  if (v === undefined) return [];
  return Array.isArray(v) ? v : [v];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
}

const regexCache = new Map<string, RegExp>();

/**
 * Compile a pattern. `/body/flags` is a regular expression; anything else is a
 * glob where `*` matches any run of characters (case-insensitive, whole string).
 */
export function compilePattern(pattern: string): RegExp {
  const cached = regexCache.get(pattern);
  if (cached) return cached;
  let re: RegExp;
  const m = /^\/(.+)\/([a-z]*)$/.exec(pattern);
  if (m) {
    re = new RegExp(m[1]!, m[2]);
  } else {
    re = new RegExp("^" + pattern.split("*").map(escapeRegExp).join(".*") + "$", "i");
  }
  regexCache.set(pattern, re);
  return re;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** `*.example.com` matches `example.com` and every subdomain of it. */
export function hostMatches(host: string, pattern: string): boolean {
  const p = pattern.toLowerCase();
  if (p.startsWith("*.")) {
    const base = p.slice(2);
    if (host === base) return true;
  }
  return compilePattern(p).test(host);
}

export function urlMatches(url: string, pattern: string): boolean {
  return compilePattern(pattern).test(url);
}

/** True when every given field of the condition matches. An empty condition matches. */
export function tabMatches(cond: TabCondition | undefined, tab: TabFacts): boolean {
  if (!cond) return true;
  const hosts = toList(cond.host);
  if (hosts.length > 0) {
    const h = hostOf(tab.url);
    if (!hosts.some((p) => hostMatches(h, p))) return false;
  }
  const urls = toList(cond.url);
  if (urls.length > 0 && !urls.some((p) => urlMatches(tab.url, p))) return false;
  return true;
}

// Second-level labels under which registrations happen (approximation of the
// Public Suffix List, enough for the common cases).
const SECOND_LEVEL = new Set([
  "co", "ne", "or", "ac", "go", "ed", "gr", "lg", "ad",
  "com", "net", "org", "edu", "gov", "mil", "gob",
]);

/** Approximate registrable domain ("eTLD+1"). */
export function siteOf(url: string): string {
  const host = hostOf(url);
  if (!host) return "";
  if (/^[\d.]+$/.test(host) || host.includes(":")) return host;
  const labels = host.split(".");
  if (labels.length <= 2) return host;
  const sld = labels[labels.length - 2]!;
  const tld = labels[labels.length - 1]!;
  const take = tld.length === 2 && SECOND_LEVEL.has(sld) ? 3 : 2;
  return labels.slice(-take).join(".");
}

const QUERY_PARAMS = ["q", "query", "p", "search_query", "k", "wd", "text"];

/** The search terms in a search-results URL, if any. */
export function searchQueryOf(url: string): string {
  try {
    const u = new URL(url);
    for (const k of QUERY_PARAMS) {
      const v = u.searchParams.get(k);
      if (v) return v.trim();
    }
  } catch {
    /* not a URL */
  }
  return "";
}
