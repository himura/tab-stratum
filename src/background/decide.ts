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
  /** Not loaded yet (e.g. restored by session restore). */
  discarded?: boolean;
  /**
   * The tab is newly opened, not brought back by session restore or
   * "Reopen Closed Tab" (those keep their group on purpose).
   */
  fresh?: boolean;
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

  const viaLink = signal.sourceTabId !== undefined;
  const url = signal.targetUrl && !isNewTabPage(signal.targetUrl) ? signal.targetUrl : tab.url;
  // A new tab page not opened from a link (Ctrl+T, the + button). With
  // browser.tabs.insertAfterCurrent = true Firefox puts it next to the current
  // tab, and inside the current tab's group; take it out unless configured to keep it.
  if (!viaLink && isNewTabPage(url)) {
    const ungroup = tab.groupId !== NO_GROUP && !tab.discarded && !config.grouping.keepNewTabsInGroup;
    return skip(openerIdOf(signal) === undefined ? "no-opener" : "new-tab-page", ungroup);
  }

  const openerId = openerIdOf(signal);
  // Bookmarks and tabs opened from other applications have no source tab. With
  // browser.tabs.insertAfterCurrent = true Firefox also puts those inside the
  // current tab's group; take a fresh one out (restored tabs keep their group).
  if (openerId === undefined || openerId === tab.id) {
    const ungroup = tab.groupId !== NO_GROUP && tab.fresh === true && !tab.discarded && !config.grouping.keepNewTabsInGroup;
    return skip("no-opener", ungroup);
  }
  if (!opener) return skip("opener-gone");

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
