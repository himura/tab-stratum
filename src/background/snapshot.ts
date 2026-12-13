/** Snapshots to bookmarks, and restoring them, using the plans from snapshot-plan.ts. */
import type { SnapshotPreview, SnapshotResult, SnapshotScope } from "../shared/messages";
import { loadConfig } from "./state";
import { NO_GROUP } from "./decide";
import { whileCreatingTabs } from "./grouping";
import {
  planGroupSnapshot,
  planRestore,
  planSessionSnapshot,
  planWindowSnapshot,
  snapshotName,

  type BmNode,
  type FolderMeta,
  type PlanFolder,
  type SnapGroup,
  type SnapTab,
  type SnapWindow,
  type SnapshotPlan,
} from "./snapshot-plan";

const OTHER_BOOKMARKS = "unfiled_____";
const META_KEY = "folderMeta";

function toSnapTab(t: browser.tabs.Tab): SnapTab {
  return { id: t.id!, index: t.index, url: t.url ?? "", title: t.title ?? "", pinned: t.pinned, groupId: t.groupId ?? NO_GROUP };
}

async function groupsById(): Promise<Map<number, SnapGroup>> {
  const all = await browser.tabGroups.query({});
  return new Map(all.map((g) => [g.id, { id: g.id, title: g.title ?? "", color: g.color, collapsed: g.collapsed }]));
}

async function buildPlan(scope: SnapshotScope, now = new Date()): Promise<SnapshotPlan> {
  const config = await loadConfig();
  const { exclude, deviceName } = config.snapshot;
  if (scope.kind === "group") {
    const g = await browser.tabGroups.get(scope.groupId);
    const tabs = (await browser.tabs.query({ windowId: g.windowId })).map(toSnapTab);
    const group: SnapGroup = { id: g.id, title: g.title ?? "", color: g.color, collapsed: g.collapsed };
    return planGroupSnapshot(group, tabs, exclude, snapshotName(now, deviceName));
  }
  const groups = await groupsById();
  if (scope.kind === "window") {
    const tabs = (await browser.tabs.query({ windowId: scope.windowId })).map(toSnapTab);
    return planWindowSnapshot({ id: scope.windowId, tabs }, groups, exclude, snapshotName(now, deviceName, "Window"));
  }
  const wins = await browser.windows.getAll({ populate: true, windowTypes: ["normal"] });
  const snapWins: SnapWindow[] = wins
    .filter((w) => !w.incognito)
    .map((w) => ({ id: w.id!, tabs: (w.tabs ?? []).map(toSnapTab) }));
  return planSessionSnapshot(snapWins, groups, exclude, snapshotName(now, deviceName, "全Window"));
}

export async function previewSnapshot(scope: SnapshotScope): Promise<SnapshotPreview> {
  const p = await buildPlan(scope);
  return { kind: p.kind, saved: p.saved, excluded: p.excluded };
}

async function childFolder(parentId: string, title: string): Promise<string> {
  const kids = await browser.bookmarks.getChildren(parentId);
  const found = kids.find((k) => k.type === "folder" && k.title === title);
  if (found) return found.id;
  return (await browser.bookmarks.create({ parentId, title })).id;
}

export async function rootFolderId(): Promise<string> {
  const { rootFolder } = (await loadConfig()).snapshot;
  return childFolder(OTHER_BOOKMARKS, rootFolder);
}

async function loadMeta(): Promise<Record<string, FolderMeta>> {
  const got = await browser.storage.local.get(META_KEY);
  return (got[META_KEY] as Record<string, FolderMeta> | undefined) ?? {};
}

async function writeFolder(parentId: string, folder: PlanFolder, meta: Record<string, FolderMeta>, kind?: FolderMeta["kind"]): Promise<string> {
  const id = (await browser.bookmarks.create({ parentId, title: folder.title })).id;
  if (kind || folder.group) {
    meta[id] = {
      ...(kind ? { kind } : { kind: "groupInWindow" }),
      ...(folder.group ? { title: folder.group.title, color: folder.group.color, collapsed: folder.group.collapsed } : {}),
    };
  }
  for (const c of folder.children) {
    if (c.type === "bookmark") await browser.bookmarks.create({ parentId: id, title: c.title, url: c.url });
    else await writeFolder(id, c, meta);
  }
  return id;
}

/** Keep only the newest `keep` snapshots in a folder (0 = keep all). */
async function prune(folderId: string, keep: number, meta: Record<string, FolderMeta>): Promise<void> {
  if (keep <= 0) return;
  const kids = (await browser.bookmarks.getChildren(folderId)).filter((k) => k.type === "folder");
  kids.sort((a, b) => (b.dateAdded ?? 0) - (a.dateAdded ?? 0));
  for (const old of kids.slice(keep)) {
    await browser.bookmarks.removeTree(old.id);
    delete meta[old.id];
  }
}

export async function takeSnapshot(scope: SnapshotScope, close: boolean): Promise<SnapshotResult> {
  const plan = await buildPlan(scope);
  if (plan.saved === 0) throw new Error("保存するタブがありません（すべて除外ルールに該当）");
  const config = await loadConfig();
  let parentId = await rootFolderId();
  for (const name of plan.parentPath) parentId = await childFolder(parentId, name);

  const meta = await loadMeta();
  const folderId = await writeFolder(parentId, plan.folder, meta, plan.kind);
  if (plan.kind === "group") await prune(parentId, config.snapshot.keepPerGroup, meta);
  await browser.storage.local.set({ [META_KEY]: meta });

  let closed = 0;
  if (close) {
    const ids: number[] = [];
    const collect = (f: PlanFolder) => f.children.forEach((c) => (c.type === "bookmark" ? ids.push(c.tabId) : collect(c)));
    collect(plan.folder);
    await browser.tabs.remove(ids);
    closed = ids.length;
  }
  return { kind: plan.kind, saved: plan.saved, excluded: plan.excluded, folderId, closed };
}

// ---- Restore ----

function toBmNode(n: browser.bookmarks.BookmarkTreeNode): BmNode {
  return { id: n.id, title: n.title, url: n.url, type: n.type, children: n.children?.map(toBmNode) };
}

async function openTab(windowId: number, url: string, title: string, active: boolean): Promise<number | undefined> {
  try {
    // Discarded tabs load only when selected, so restoring many tabs stays light.
    const t = await browser.tabs.create(active ? { windowId, url, active } : { windowId, url, active, discarded: true, title });
    return t.id;
  } catch (e) {
    console.warn("Tab Stratum: cannot open", url, e);
    return undefined;
  }
}

export function restore(folderId: string): Promise<{ opened: number; failed: number }> {
  return whileCreatingTabs(() => restoreInner(folderId));
}

async function restoreInner(folderId: string): Promise<{ opened: number; failed: number }> {
  const [node] = await browser.bookmarks.getSubTree(folderId);
  if (!node) throw new Error("フォルダが見つかりません");
  const parent = node.parentId ? (await browser.bookmarks.get(node.parentId))[0] : undefined;
  const grand = parent?.parentId ? (await browser.bookmarks.get(parent.parentId))[0] : undefined;
  const meta = await loadMeta();
  const plan = planRestore(toBmNode(node), (id) => meta[id], parent?.title, grand?.title);

  let opened = 0;
  let failed = 0;
  for (const [wi, w] of plan.windows.entries()) {
    let windowId: number;
    let placeholder: number | undefined;
    if (plan.newWindows || wi > 0) {
      const win = await browser.windows.create({});
      windowId = win.id!;
      placeholder = win.tabs?.[0]?.id;
    } else {
      windowId = (await browser.windows.getCurrent()).id!;
    }
    let first = placeholder !== undefined;
    for (const item of w.items) {
      const entries = "url" in item ? [item] : item.tabs;
      const ids: number[] = [];
      for (const e of entries) {
        const id = await openTab(windowId, e.url, e.title, first);
        first = false;
        if (id === undefined) failed++;
        else {
          ids.push(id);
          opened++;
        }
      }
      if ("group" in item && ids.length > 0) {
        const gid = await browser.tabs.group({ tabIds: ids, createProperties: { windowId } });
        const props: browser.tabGroups._UpdateProperties = { title: item.group.title };
        if (item.group.color) props.color = item.group.color as browser.tabGroups.Color;
        if (item.group.collapsed !== undefined) props.collapsed = item.group.collapsed;
        await browser.tabGroups.update(gid, props);
      }
    }
    if (placeholder !== undefined && !first) await browser.tabs.remove(placeholder).catch(() => undefined);
  }
  return { opened, failed };
}

