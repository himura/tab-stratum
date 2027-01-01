/** Automatic grouping: listens to tab events and applies `decide()`. */
import { decide, isNewTabPage, NO_GROUP, openerIdOf, recheckFocused, type Decision, type OpenerSignal, type TabInfo } from "./decide";
import { isPaused, loadConfig, loadSession, updateSession } from "./state";
import { adoptTab, setProjectMark } from "./project-marks";
import { getFocus } from "./focus";
import { forgetOpener, recordOpener } from "./openers";

/** How long to wait after tabs.onCreated for the navigation-target event (their order is not guaranteed). */
const SETTLE_MS = 150;
/** How long to wait for a blank tab to get its real URL when only openerTabId is known. */
const URL_WAIT_MS = 1500;

/** Signals from webNavigation.onCreatedNavigationTarget, by new tab id. */
const signals = new Map<number, OpenerSignal>();
/** Tab ids whose group membership we are changing ourselves (not user actions). */
const selfChanging = new Set<number>();

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

function toInfo(t: browser.tabs.Tab): TabInfo {
  return {
    id: t.id!,
    url: t.url ?? "",
    title: t.title,
    windowId: t.windowId!,
    groupId: t.groupId ?? NO_GROUP,
    pinned: t.pinned,
    cookieStoreId: t.cookieStoreId,
    discarded: t.discarded,
  };
}

async function getTab(id: number): Promise<TabInfo | undefined> {
  try {
    return toInfo(await browser.tabs.get(id));
  } catch {
    return undefined;
  }
}

/** Wait until the tab leaves about:blank, or give up after `ms`. */
async function waitForUrl(tabId: number, ms: number): Promise<TabInfo | undefined> {
  const deadline = Date.now() + ms;
  for (;;) {
    const t = await getTab(tabId);
    if (!t || t.url !== "about:blank" || Date.now() >= deadline) return t;
    await delay(100);
  }
}

async function withSelfChange<T>(tabIds: number[], fn: () => Promise<T>): Promise<T> {
  tabIds.forEach((id) => selfChanging.add(id));
  try {
    return await fn();
  } finally {
    // groupId change events arrive after the call resolves; release a little later.
    setTimeout(() => tabIds.forEach((id) => selfChanging.delete(id)), 500);
  }
}

async function apply(d: Decision, tab: TabInfo): Promise<void> {
  if (d.kind === "skip") {
    // Re-check: the user may have moved the tab meanwhile.
    if (d.ungroup && (await getTab(tab.id))?.groupId !== NO_GROUP) await withSelfChange([tab.id], () => browser.tabs.ungroup(tab.id));
    return;
  }
  if (d.kind === "join") {
    if (tab.groupId !== d.groupId) {
      await withSelfChange([tab.id], () => browser.tabs.group({ groupId: d.groupId, tabIds: [tab.id] }));
    }
    await adoptTab(tab.id, d.groupId).catch(() => undefined);
    await updateSession((s) => {
      s.autoTabs.push(tab.id);
      if (d.provisional) s.provisional[tab.id] = d.groupId;
      s.lastAction = { kind: "join", tabIds: [tab.id], description: d.verdict.decidedBy === "focus" ? "フォーカス中のグループに追加" : `既存グループに追加 (${d.verdict.decidedBy})` };
    });
    return;
  }
  const ids = [d.openerTabId, tab.id];
  await withSelfChange(ids, async () => {
    const groupId = await browser.tabs.group({ tabIds: ids, createProperties: { windowId: tab.windowId } });
    if (d.title) await browser.tabGroups.update(groupId, { title: d.title });
  });
  await updateSession((s) => {
    s.autoTabs.push(...ids);
    s.lastAction = { kind: "create", tabIds: ids, description: `グループ「${d.title}」を作成 (${d.verdict.decidedBy})` };
  });
}

async function process(tabId: number, openedAt: number): Promise<void> {
  await delay(SETTLE_MS);
  const raw = await browser.tabs.get(tabId).catch(() => undefined);
  const nav = signals.get(tabId);
  signals.delete(tabId);
  if (!raw) return;
  let tab: TabInfo | undefined = toInfo(raw);
  const signal: OpenerSignal = { ...nav, openerTabId: raw.openerTabId };

  const openerId = openerIdOf(signal);
  const focusGroupId = (await getFocus(tab.windowId))?.groupId;
  const viaLink = signal.sourceTabId !== undefined;
  const fresh = viaLink || (await isFresh(tabId));
  const record = (id?: number) =>
    recordOpener(tabId, { openedAt, ...(id !== undefined && id !== tabId ? { openerId: id } : {}) }).catch((e) =>
      console.warn("Tab Stratum: cannot record the opener", e),
    );
  if (!viaLink) {
    // Without an opener there is only work if Firefox put the tab into a group, or a group is focused.
    if (openerId === undefined && tab.groupId === NO_GROUP && focusGroupId === undefined) {
      if (fresh) await record();
      return markSeen(tabId);
    }
    if (tab.url === "about:blank") {
      // Wait for a blank tab to show what it really is (new tab page or a loading URL).
      tab = await waitForUrl(tabId, URL_WAIT_MS);
      if (!tab) return;
    }
  }
  tab.fresh = fresh;
  // Restored tabs are not recorded. A new tab page may name the current tab as its opener; it was not opened from it.
  if (fresh) await record(!viaLink && isNewTabPage(tab.url) ? undefined : openerId);

  const opener = openerId === undefined ? undefined : await getTab(openerId);
  let openerGroup: { title: string; color: string } | undefined;
  if (opener && opener.groupId !== NO_GROUP) {
    const g = await browser.tabGroups.get(opener.groupId).catch(() => undefined);
    if (g) openerGroup = { title: g.title ?? "", color: g.color };
  }
  const [config, paused, session] = await Promise.all([loadConfig(), isPaused(), loadSession()]);
  const d = decide({ config, paused, tab, signal, opener, openerGroup, focusGroupId, optedOut: new Set(session.optedOut) });
  console.debug("Tab Stratum: decision", tabId, d);
  await apply(d, tab);
  await markSeen(tabId);
}

/** A new tab page in the focused group left for its first real URL: apply the rules, once. */
async function recheck(tabId: number): Promise<void> {
  const groupId = (await loadSession()).provisional[tabId];
  if (groupId === undefined) return;
  const tab = await getTab(tabId);
  if (tab && isNewTabPage(tab.url)) return;
  await updateSession((s) => {
    delete s.provisional[tabId];
  });
  // Moved by the user meanwhile: leave it where it is.
  if (!tab || tab.groupId !== groupId) return;
  const [config, paused] = await Promise.all([loadConfig(), isPaused()]);
  if (paused || !config.grouping.enabled) return;
  const verdict = recheckFocused(config, tab);
  console.debug("Tab Stratum: recheck", tabId, verdict);
  if (verdict.action !== "skip") return;
  await withSelfChange([tabId], () => browser.tabs.ungroup(tabId));
  await setProjectMark(tabId, undefined);
  await updateSession((s) => {
    s.autoTabs = s.autoTabs.filter((id) => id !== tabId);
    if (s.lastAction?.tabIds.every((id) => id === tabId)) delete s.lastAction;
  });
}

// ---- Telling new tabs from restored ones ----
//
// sessions.setTabValue survives session restore and "Reopen Closed Tab", so a
// tab that carries our mark was seen before and is being brought back.

const SEEN_KEY = "seen";
/** Right after browser start, session restore creates tabs; leave them alone. */
const STARTUP_GRACE_MS = 10_000;
let startupUntil = 0;
const SESSIONS_TIMEOUT_MS = 1000;

/**
 * browser.sessions is missing when the "sessions" permission was not granted
 * (for example an update that added it and was not accepted yet). Never let
 * that break grouping: the marks are an extra, not a requirement.
 */
function sessionsApi(): typeof browser.sessions | undefined {
  return (browser as { sessions?: typeof browser.sessions }).sessions;
}

let warnedNoSessions = false;
function warnNoSessions(): void {
  if (warnedNoSessions) return;
  warnedNoSessions = true;
  console.warn("Tab Stratum: sessions API unavailable; restored tabs cannot be told from new ones");
}

async function markSeen(tabId: number): Promise<void> {
  const api = sessionsApi();
  if (!api) return warnNoSessions();
  try {
    await api.setTabValue(tabId, SEEN_KEY, true);
  } catch {
    /* tab gone */
  }
}

async function isFresh(tabId: number): Promise<boolean> {
  if (Date.now() < startupUntil) return false;
  const api = sessionsApi();
  if (!api) {
    warnNoSessions();
    // Without marks, treat the tab as new outside the startup window.
    return true;
  }
  try {
    // An API that never answers must not stop the decision.
    return (await Promise.race([api.getTabValue(tabId, SEEN_KEY), delay(SESSIONS_TIMEOUT_MS)])) === undefined;
  } catch {
    return true;
  }
}

async function markAllSeen(): Promise<void> {
  const tabs = await browser.tabs.query({});
  await Promise.all(tabs.map((t) => (t.id !== undefined ? markSeen(t.id) : undefined)));
}

/** While > 0, tabs being created belong to our own restore and are not processed. */
let selfCreating = 0;
export async function whileCreatingTabs<T>(fn: () => Promise<T>): Promise<T> {
  selfCreating++;
  try {
    return await fn();
  } finally {
    // tabs.onCreated for the last tab can arrive just after tabs.create resolves.
    setTimeout(() => selfCreating--, 300);
  }
}

/** Work runs one at a time, so two links opened quickly from one tab share one new group. */
let queue: Promise<void> = Promise.resolve();
const PROCESS_TIMEOUT_MS = 5000;
function enqueue(tabId: number, work: () => Promise<void>): void {
  queue = queue
    .then(() =>
      Promise.race([
        work(),
        delay(PROCESS_TIMEOUT_MS).then(() => console.warn("Tab Stratum: decision timed out for tab", tabId)),
      ]),
    )
    .catch((e) => console.error("Tab Stratum: grouping failed", e));
}

export function registerGroupingListeners(): void {
  browser.runtime.onStartup.addListener(() => {
    startupUntil = Date.now() + STARTUP_GRACE_MS;
    setTimeout(() => void markAllSeen(), STARTUP_GRACE_MS);
  });
  browser.runtime.onInstalled.addListener(() => void markAllSeen());

  browser.webNavigation.onCreatedNavigationTarget.addListener((details) => {
    signals.set(details.tabId, { sourceTabId: details.sourceTabId, targetUrl: details.url });
  });

  browser.tabs.onCreated.addListener((tab) => {
    if (tab.id === undefined) return;
    if (selfCreating === 0) {
      const id = tab.id;
      const openedAt = Date.now();
      enqueue(id, () => process(id, openedAt));
    }
    else void markSeen(tab.id);
  });

  // Queued behind the decision for the tab, which may still be running.
  browser.tabs.onUpdated.addListener(
    (tabId, change) => {
      if (change.url !== undefined && !isNewTabPage(change.url)) enqueue(tabId, () => recheck(tabId));
    },
    { properties: ["url"] },
  );

  const onGroupChange = (tabId: number, change: browser.tabs._OnUpdatedChangeInfo) => {
    // groupId is missing from @types/firefox-webext-browser's changeInfo.
    const groupId = (change as { groupId?: number }).groupId;
    if (groupId !== NO_GROUP || selfChanging.has(tabId)) return;
    void updateSession((s) => {
      if (s.autoTabs.includes(tabId) && !s.optedOut.includes(tabId)) s.optedOut.push(tabId);
      s.autoTabs = s.autoTabs.filter((id) => id !== tabId);
    });
  };
  try {
    browser.tabs.onUpdated.addListener(onGroupChange, { properties: ["groupId"] as browser.tabs.UpdatePropertyName[] });
  } catch {
    // Older builds may reject the "groupId" filter; the handler ignores other changes anyway.
    browser.tabs.onUpdated.addListener(onGroupChange);
  }

  browser.tabs.onRemoved.addListener((tabId) => {
    signals.delete(tabId);
    void forgetOpener(tabId);
    void updateSession((s) => {
      delete s.provisional[tabId];
      s.autoTabs = s.autoTabs.filter((id) => id !== tabId);
      s.optedOut = s.optedOut.filter((id) => id !== tabId);
    });
  });
}

/** Undo the most recent automatic grouping. */
export async function undoLast(): Promise<void> {
  const { lastAction } = await loadSession();
  if (!lastAction) return;
  const alive: number[] = [];
  for (const id of lastAction.tabIds) if (await getTab(id)) alive.push(id);
  if (alive.length > 0) await withSelfChange(alive, () => browser.tabs.ungroup(alive));
  await updateSession((s) => {
    s.autoTabs = s.autoTabs.filter((id) => !alive.includes(id));
    delete s.lastAction;
  });
}
