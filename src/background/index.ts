/** Background event page: wires listeners, menus, commands and messages. */
import type { Request, SnapshotScope } from "../shared/messages";
import { registerGroupingListeners, undoLast } from "./grouping";
import { previewSnapshot, restore, takeSnapshot } from "./snapshot";
import { isPaused, loadConfig, loadConfigText, loadSession, resetConfig, saveConfigText, setPaused } from "./state";
import { NO_GROUP } from "./decide";

registerGroupingListeners();

// ---- Context menus (created on install; Firefox keeps them across event-page restarts) ----

const MENU = {
  snapGroup: "snapshot-group",
  snapWindow: "snapshot-window",
  snapAll: "snapshot-all",
  restore: "restore-folder",
} as const;

browser.runtime.onInstalled.addListener(() => {
  void browser.menus.removeAll().then(() => {
    browser.menus.create({ id: MENU.snapGroup, title: "このタブのグループをスナップショット", contexts: ["tab"] });
    browser.menus.create({ id: MENU.snapWindow, title: "この Window をスナップショット", contexts: ["tab"] });
    browser.menus.create({ id: MENU.snapAll, title: "すべての Window をスナップショット", contexts: ["tab"] });
    browser.menus.create({ id: MENU.restore, title: "Tab Stratum で復元", contexts: ["bookmark"] });
  });
});

async function notify(message: string): Promise<void> {
  console.info("Tab Stratum:", message);
  await browser.action.setBadgeText({ text: "✓" });
  setTimeout(() => void browser.action.setBadgeText({ text: "" }), 2000);
}

async function snapshotAndNotify(scope: SnapshotScope): Promise<void> {
  try {
    const r = await takeSnapshot(scope, false);
    await notify(`${r.saved} 枚を保存（除外 ${r.excluded.length} 枚）`);
  } catch (e) {
    console.error("Tab Stratum: snapshot failed", e);
    await browser.action.setBadgeText({ text: "!" });
  }
}

browser.menus.onClicked.addListener((info, tab) => {
  switch (info.menuItemId) {
    case MENU.snapGroup:
      if (tab && (tab.groupId ?? NO_GROUP) !== NO_GROUP) void snapshotAndNotify({ kind: "group", groupId: tab.groupId! });
      break;
    case MENU.snapWindow:
      if (tab?.windowId !== undefined) void snapshotAndNotify({ kind: "window", windowId: tab.windowId });
      break;
    case MENU.snapAll:
      void snapshotAndNotify({ kind: "session" });
      break;
    case MENU.restore:
      if (info.bookmarkId) void restore(info.bookmarkId).catch((e) => console.error("Tab Stratum: restore failed", e));
      break;
  }
});

browser.menus.onShown.addListener((info, tab) => {
  if (!info.contexts.includes("tab")) return;
  void browser.menus.update(MENU.snapGroup, { enabled: (tab?.groupId ?? NO_GROUP) !== NO_GROUP }).then(() => browser.menus.refresh());
});

// ---- Keyboard shortcuts (no default keys; set them in about:addons) ----

browser.commands.onCommand.addListener((command) => {
  void (async () => {
    const [active] = await browser.tabs.query({ active: true, currentWindow: true });
    if (command === "snapshot-group" && active && (active.groupId ?? NO_GROUP) !== NO_GROUP)
      await snapshotAndNotify({ kind: "group", groupId: active.groupId! });
    else if (command === "snapshot-window" && active?.windowId !== undefined)
      await snapshotAndNotify({ kind: "window", windowId: active.windowId });
    else if (command === "snapshot-all") await snapshotAndNotify({ kind: "session" });
    else if (command === "toggle-pause") await setPaused(!(await isPaused()));
  })();
});

// ---- Messages from popup / options ----

async function handle(req: Request): Promise<unknown> {
  switch (req.type) {
    case "status": {
      const [config, paused, session] = await Promise.all([loadConfig(), isPaused(), loadSession()]);
      return {
        enabled: config.grouping.enabled,
        paused,
        canUndo: session.lastAction !== undefined,
        ...(session.lastAction ? { lastAction: session.lastAction.description } : {}),
      };
    }
    case "setPaused":
      await setPaused(req.paused);
      return { ok: true };
    case "undoLast":
      await undoLast();
      return { ok: true };
    case "previewSnapshot":
      return previewSnapshot(req.scope);
    case "snapshot":
      return takeSnapshot(req.scope, req.close);
    case "restore":
      return restore(req.folderId);
    case "getConfigText":
      return { text: await loadConfigText() };
    case "saveConfigText": {
      const problems = await saveConfigText(req.text);
      return problems.length === 0 ? { ok: true } : { ok: false, problems };
    }
    case "resetConfig":
      await resetConfig();
      return { ok: true };
  }
}

browser.runtime.onMessage.addListener((msg: unknown) => handle(msg as Request));
