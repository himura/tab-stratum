/**
 * Pure decision logic for automatic grouping (no browser calls), so it can be
 * unit-tested. See the design doc's flow: opener known? -> new tab page? ->
 * rules -> join the opener's group or create one.
 */
import { evaluateGrouping } from "../rules/engine";
import type { Config, GroupFacts, GroupingVerdict } from "../rules/types";

export const NO_GROUP = -1;

export interface TabInfo {
  id: number;
  url: string;
  title?: string;
  windowId: number;
  groupId: number;
  pinned: boolean;
  cookieStoreId?: string;
}

/** How we learned which tab opened the new one. */
export interface OpenerSignal {
  /** From webNavigation.onCreatedNavigationTarget (a link or window.open). */
  sourceTabId?: number;
  /** URL the navigation target will load, when known. */
  targetUrl?: string;
  /** From tabs.Tab.openerTabId. */
  openerTabId?: number;
}

export interface DecideInput {
  config: Config;
  paused: boolean;
  tab: TabInfo;
  signal: OpenerSignal;
  /** The opener tab, if it still exists. */
  opener?: TabInfo;
  openerGroup?: GroupFacts;
  /** Tabs the user removed from an automatic group; they never seed a new one. */
  optedOut: ReadonlySet<number>;
}

export type SkipReason =
  | "disabled"
  | "paused"
  | "no-opener"
  | "opener-gone"
  | "new-tab-page"
  | "different-window"
  | "pinned-opener"
  | "opener-opted-out"
  | "rule";

export type Decision =
  | { kind: "skip"; reason: SkipReason; ungroup: boolean; verdict?: GroupingVerdict }
  | { kind: "join"; groupId: number; verdict: GroupingVerdict }
  | { kind: "create"; openerTabId: number; title: string; verdict: GroupingVerdict };

const NEW_TAB_PAGES = new Set(["about:newtab", "about:home", "about:blank", "about:privatebrowsing"]);

export function isNewTabPage(url: string): boolean {
  return NEW_TAB_PAGES.has(url.split("#")[0]!.split("?")[0]!);
}

export function openerIdOf(signal: OpenerSignal): number | undefined {
  return signal.sourceTabId ?? signal.openerTabId;
}

export function decide(input: DecideInput): Decision {
  const { config, tab, signal, opener } = input;
  const skip = (reason: SkipReason, ungroup = false, verdict?: GroupingVerdict): Decision => ({
    kind: "skip",
    reason,
    ungroup,
    ...(verdict ? { verdict } : {}),
  });

  if (!config.grouping.enabled) return skip("disabled");
  if (input.paused) return skip("paused");

  const openerId = openerIdOf(signal);
  // Ctrl+T, bookmarks, and tabs opened from other applications have no source tab.
  if (openerId === undefined || openerId === tab.id) return skip("no-opener");
  if (!opener) return skip("opener-gone");

  const viaLink = signal.sourceTabId !== undefined;
  const url = signal.targetUrl && !isNewTabPage(signal.targetUrl) ? signal.targetUrl : tab.url;
  // With only openerTabId to go on, a blank/new tab page means "not opened from a link".
  if (!viaLink && isNewTabPage(url)) return skip("new-tab-page");

  if (opener.windowId !== tab.windowId) return skip("different-window");
  if (input.optedOut.has(opener.id)) return skip("opener-opted-out", viaLink && tab.groupId !== NO_GROUP);

  const verdict = evaluateGrouping(config, {
    target: { url, title: tab.title, cookieStoreId: tab.cookieStoreId, pinned: tab.pinned },
    opener: { url: opener.url, title: opener.title, cookieStoreId: opener.cookieStoreId, pinned: opener.pinned },
    ...(input.openerGroup ? { openerGroup: input.openerGroup } : {}),
  });
  // A skipped link tab may have been dropped into a group by its position; take it out.
  if (verdict.action === "skip") return skip("rule", tab.groupId !== NO_GROUP, verdict);

  if (opener.groupId !== NO_GROUP) return { kind: "join", groupId: opener.groupId, verdict };
  // tabs.group() unpins tabs, so a pinned opener never seeds a group.
  if (opener.pinned) return skip("pinned-opener");
  return { kind: "create", openerTabId: opener.id, title: verdict.title, verdict };
}
