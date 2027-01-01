/**
 * Pure decision logic for automatic grouping (no browser calls), so it can be
 * unit-tested. A tab with an opener follows the rules into the opener's group
 * (or a new one); a tab without one goes into the focused group or none.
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
  /** The focused group of the tab's window. */
  focusGroupId?: number;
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
  /** `provisional`: the URL was not known yet; the rules are checked when it is. */
  | { kind: "join"; groupId: number; verdict: GroupingVerdict; provisional: boolean }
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
  const target = { url, title: tab.title, cookieStoreId: tab.cookieStoreId, pinned: tab.pinned };
  const openerId = openerIdOf(signal);
  const isNewTab = !viaLink && isNewTabPage(url);

  // No opener: a new tab page (Ctrl+T, the + button), or a page opened from a
  // bookmark or another application. These go into the focused group, if any.
  if (isNewTab || openerId === undefined || openerId === tab.id) {
    const grouped = tab.groupId !== NO_GROUP && !tab.discarded;
    if (input.focusGroupId !== undefined && tab.fresh && !tab.discarded && !tab.pinned) {
      const groupId = input.focusGroupId;
      // The URL is not known yet: join now, and let recheckFocused() look at the rules later.
      if (isNewTab) return { kind: "join", groupId, verdict: { action: "group", title: "", decidedBy: "focus" }, provisional: true };
      const verdict = evaluateGrouping(config, { target, opened: "external", focused: true });
      return verdict.action === "skip" ? skip("rule", grouped, verdict) : { kind: "join", groupId, verdict, provisional: false };
    }
    // With browser.tabs.insertAfterCurrent = true Firefox puts the tab next to the
    // current one, and inside its group; take it out. Restored tabs keep their group.
    if (isNewTab) return skip(openerId === undefined ? "no-opener" : "new-tab-page", grouped);
    return skip("no-opener", grouped && tab.fresh === true);
  }
  if (!opener) return skip("opener-gone");

  if (opener.windowId !== tab.windowId) return skip("different-window");
  if (input.optedOut.has(opener.id)) return skip("opener-opted-out", viaLink && tab.groupId !== NO_GROUP);

  const verdict = evaluateGrouping(config, {
    target,
    opener: { url: opener.url, title: opener.title, cookieStoreId: opener.cookieStoreId, pinned: opener.pinned },
    ...(input.openerGroup ? { openerGroup: input.openerGroup } : {}),
    opened: "link",
    focused: opener.groupId !== NO_GROUP && opener.groupId === input.focusGroupId,
  });
  // A skipped link tab may have been dropped into a group by its position; take it out.
  if (verdict.action === "skip") return skip("rule", tab.groupId !== NO_GROUP, verdict);

  if (opener.groupId !== NO_GROUP) return { kind: "join", groupId: opener.groupId, verdict, provisional: false };
  // tabs.group() unpins tabs, so a pinned opener never seeds a group.
  if (opener.pinned) return skip("pinned-opener");
  return { kind: "create", openerTabId: opener.id, title: verdict.title, verdict };
}

/** A new tab page that joined the focused group got its first real URL: may it stay? */
export function recheckFocused(config: Config, tab: TabInfo): GroupingVerdict {
  const target = { url: tab.url, title: tab.title, cookieStoreId: tab.cookieStoreId, pinned: tab.pinned };
  return evaluateGrouping(config, { target, opened: "newtab", focused: true });
}
