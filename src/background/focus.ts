/**
 * Focus: per window, one tab group that also takes in tabs without an opener
 * (Ctrl+T, other applications, bookmarks). Kept in storage.session, so it ends
 * when Firefox restarts.
 */
import type { FocusInfo } from "../shared/types";
import { NO_GROUP } from "./decide";
import { loadSession, updateSession } from "./state";

/** Show in the toolbar whether the window has a focused group. */
async function showIndicator(windowId: number, title: string | undefined): Promise<void> {
  const on = title !== undefined;
  try {
    // null goes back to the default for all windows.
    await Promise.all([
      browser.action.setBadgeText({ windowId, text: on ? "●" : null }),
      browser.action.setBadgeBackgroundColor({ windowId, color: on ? "#0060df" : null }),
      browser.action.setBadgeTextColor({ windowId, color: on ? "#ffffff" : null }),
      browser.action.setTitle({ windowId, title: on ? `Tab Stratum（フォーカス中: ${title || "無題のグループ"}）` : null }),
    ]);
  } catch {
    /* window closed */
  }
}

/** Remove the focus entries that match, and their indicators. */
async function dropFocus(match: (windowId: number, groupId: number) => boolean): Promise<void> {
  const dropped: number[] = [];
  await updateSession((s) => {
    for (const [key, groupId] of Object.entries(s.focus)) {
      const windowId = Number(key);
      if (!match(windowId, groupId)) continue;
      delete s.focus[windowId];
      dropped.push(windowId);
    }
  });
  await Promise.all(dropped.map((id) => showIndicator(id, undefined)));
}

/** The focused group of a window. A group that is gone, or moved to another window, no longer counts. */
export async function getFocus(windowId: number): Promise<FocusInfo | null> {
  const groupId = (await loadSession()).focus[windowId];
  if (groupId === undefined) return null;
  const group = await browser.tabGroups.get(groupId).catch(() => undefined);
  if (group?.windowId === windowId) return { groupId, title: group.title ?? "" };
  await dropFocus((w, g) => w === windowId && g === groupId);
  return null;
}

export async function setFocus(windowId: number, groupId: number | null): Promise<void> {
  if (groupId === null) return dropFocus((w) => w === windowId);
  const group = await browser.tabGroups.get(groupId);
  if (group.windowId !== windowId) throw new Error("このグループは別の Window にあります");
  await updateSession((s) => {
    s.focus[windowId] = groupId;
  });
  await showIndicator(windowId, group.title ?? "");
}

/** The groups were tidied away: they are not worked on any more. */
export function clearFocusOf(groupIds: readonly number[]): Promise<void> {
  return dropFocus((_, groupId) => groupIds.includes(groupId));
}

/** Shortcut: focus the group of the current tab; on the focused group, or outside any group, end the focus. */
export async function toggleFocus(windowId: number, groupId: number): Promise<void> {
  const current = await getFocus(windowId);
  await setFocus(windowId, groupId === NO_GROUP || groupId === current?.groupId ? null : groupId);
}

export function registerFocusListeners(): void {
  browser.tabGroups.onRemoved.addListener((group) => void clearFocusOf([group.id]));
  // Keep the name in the toolbar tooltip up to date.
  browser.tabGroups.onUpdated.addListener((group) => {
    void loadSession().then((s) => (s.focus[group.windowId] === group.id ? showIndicator(group.windowId, group.title ?? "") : undefined));
  });
}
