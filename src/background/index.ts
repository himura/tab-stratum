/** Background event page: wires listeners, menus, commands and messages. */
import { serve } from "../shared/messages";
import type { TidyScope } from "../shared/types";
import { getFocus, registerFocusListeners, setFocus, toggleFocus } from "./focus";
import { registerGroupingListeners, undoLast } from "./grouping";
import { canUndoTidy, listProjects, previewTidy, restore, tidy, undoTidy } from "./projects";
import { isPaused, loadConfig, loadConfigText, loadSession, resetConfig, saveConfigText, setPaused } from "./state";
import { NO_GROUP } from "./decide";

registerGroupingListeners();
registerFocusListeners();

// ---- Context menus (created on install; Firefox keeps them across event-page restarts) ----

const MENU = {
  tidyGroup: "tidy-group",
  tidyWindow: "tidy-window",
  tidyAll: "tidy-all",
  restore: "restore-folder",
} as const;

browser.runtime.onInstalled.addListener(() => {
  void browser.menus.removeAll().then(() => {
    browser.menus.create({ id: MENU.tidyGroup, title: "このタブのグループを片付ける…", contexts: ["tab"] });
    browser.menus.create({ id: MENU.tidyWindow, title: "この Window を片付ける…", contexts: ["tab"] });
    browser.menus.create({ id: MENU.tidyAll, title: "すべての Window を片付ける…", contexts: ["tab"] });
    browser.menus.create({ id: MENU.restore, title: "Tab Stratum で復元", contexts: ["bookmark"] });
  });
});

/**
 * Menus and shortcuts never tidy on their own: they open the popup on the
 * confirmation screen for the scope, where the user picks what to save and close.
 */
let pendingScope: { scope: TidyScope; at: number } | undefined;
const PENDING_MS = 5000;

function askToTidy(scope: TidyScope): void {
  pendingScope = { scope, at: Date.now() };
  // Must run inside the user gesture, so nothing is awaited before it.
  browser.action.openPopup().catch((e) => {
    pendingScope = undefined;
    console.error("Tab Stratum: cannot open the popup", e);
    void browser.action.setBadgeText({ text: "!" });
  });
}

function takePendingScope(): TidyScope | undefined {
  const p = pendingScope;
  pendingScope = undefined;
  return p && Date.now() - p.at < PENDING_MS ? p.scope : undefined;
}

browser.menus.onClicked.addListener((info, tab) => {
  switch (info.menuItemId) {
    case MENU.tidyGroup:
      if (tab && (tab.groupId ?? NO_GROUP) !== NO_GROUP) askToTidy({ kind: "group", groupId: tab.groupId! });
      break;
    case MENU.tidyWindow:
      if (tab?.windowId !== undefined) askToTidy({ kind: "window", windowId: tab.windowId });
      break;
    case MENU.tidyAll:
      askToTidy({ kind: "all" });
      break;
    case MENU.restore:
      if (info.bookmarkId) void restore(info.bookmarkId).catch((e) => console.error("Tab Stratum: restore failed", e));
      break;
  }
});

browser.menus.onShown.addListener((info, tab) => {
  if (!info.contexts.includes("tab")) return;
  void browser.menus.update(MENU.tidyGroup, { enabled: (tab?.groupId ?? NO_GROUP) !== NO_GROUP }).then(() => browser.menus.refresh());
});

// ---- Keyboard shortcuts (no default keys; set them in about:addons) ----

browser.commands.onCommand.addListener((command, tab) => {
  if (command === "toggle-pause") void isPaused().then((p) => setPaused(!p));
  else if (command === "toggle-focus") {
    if (tab?.windowId !== undefined) void toggleFocus(tab.windowId, tab.groupId ?? NO_GROUP).catch((e) => console.error("Tab Stratum: cannot change the focus", e));
  } else if (command === "tidy-all") askToTidy({ kind: "all" });
  else if (command === "tidy-window" && tab?.windowId !== undefined) askToTidy({ kind: "window", windowId: tab.windowId });
  else if (command === "tidy-group" && tab && (tab.groupId ?? NO_GROUP) !== NO_GROUP) askToTidy({ kind: "group", groupId: tab.groupId! });
});

// ---- Messages from popup / options ----

serve({
  async status() {
    const [config, paused, session, canUndoTidyNow] = await Promise.all([loadConfig(), isPaused(), loadSession(), canUndoTidy()]);
    const pending = takePendingScope();
    return {
      enabled: config.grouping.enabled,
      paused,
      canUndo: session.lastAction !== undefined,
      ...(session.lastAction ? { lastAction: session.lastAction.description } : {}),
      canUndoTidy: canUndoTidyNow,
      ...(pending ? { pendingScope: pending } : {}),
    };
  },
  setPaused: ({ paused }) => setPaused(paused),
  undoLast,
  getFocus: ({ windowId }) => getFocus(windowId),
  setFocus: ({ windowId, groupId }) => setFocus(windowId, groupId),
  previewTidy: ({ scope }) => previewTidy(scope),
  tidy: ({ scope, skipTabIds, close, done }) => tidy(scope, { skipTabIds, close, done }),
  undoTidy,
  listProjects,
  restore: ({ folderId, urls }) => restore(folderId, urls),
  getConfigText: async () => ({ text: await loadConfigText() }),
  async saveConfigText({ text }) {
    const problems = await saveConfigText(text);
    return problems.length === 0 ? { ok: true } : { ok: false, problems };
  },
  resetConfig,
});
