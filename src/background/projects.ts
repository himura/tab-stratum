/**
 * Projects: a tab group while open, a bookmark folder once saved.
 * Bookmarks are written only here, and only when the user tidies or saves.
 */
import type { ProjectList, ProjectNode, RestoreResult, TidyOptions, TidyPreview, TidyResult } from "../shared/types";
import type { Config } from "../rules/types";
import { clearFocusOf } from "./focus";
import { whileCreatingTabs } from "./grouping";
import { getProjectMark, loadGroupMap, setGroupProject, setProjectMark } from "./project-marks";
import {
  applySkips,
  majority,
  missingFromFolder,
  NO_GROUP,
  planFolderUpdate,
  planTargets,
  pushHistory,
  SECTION,
  unsortedName,
  untitledProjectName,
  type FolderChild,
  type HistoryEntry,
  type Item,
  type OpenGroup,
  type OpenTab,
  type TidyScope,
  type TidyTarget,
} from "./project-plan";
import { loadConfig } from "./state";

const OTHER_BOOKMARKS = "unfiled_____";
const LOCAL_KEY = "projects";
const UNDO_KEY = "lastTidy";

/** Per-project state that stays on this device. */
interface ProjectLocal {
  color?: string;
  collapsed?: boolean;
  /** Every bookmark of the folder was open when the project was last saved or restored. */
  full?: boolean;
  history?: HistoryEntry[];
}

type BmNode = browser.bookmarks.BookmarkTreeNode;
const isFolder = (n: BmNode) => n.url === undefined && n.type !== "separator";

// ---- Bookmark folders ----

async function findChildFolder(parentId: string, title: string): Promise<string | undefined> {
  const kids = await browser.bookmarks.getChildren(parentId);
  return kids.find((k) => isFolder(k) && k.title === title)?.id;
}

async function ensureChildFolder(parentId: string, title: string): Promise<string> {
  return (await findChildFolder(parentId, title)) ?? (await browser.bookmarks.create({ parentId, title })).id;
}

/** Folder of a section (Projects, Unsorted, Done). Reading never creates folders. */
async function sectionId(config: Config, name: string, create: true): Promise<string>;
async function sectionId(config: Config, name: string, create: false): Promise<string | undefined>;
async function sectionId(config: Config, name: string, create: boolean): Promise<string | undefined> {
  if (create) return ensureChildFolder(await ensureChildFolder(OTHER_BOOKMARKS, config.tidy.rootFolder), name);
  const root = await findChildFolder(OTHER_BOOKMARKS, config.tidy.rootFolder);
  return root ? findChildFolder(root, name) : undefined;
}

/**
 * Whether a folder lies under the root folder. Folders outside it are the
 * user's own (restored from the bookmark menu): tidy adds to them but never removes.
 */
async function isUnderRoot(config: Config, id: string): Promise<boolean> {
  const root = await findChildFolder(OTHER_BOOKMARKS, config.tidy.rootFolder);
  if (!root) return false;
  let cur: string | undefined = id;
  try {
    while (cur !== undefined) {
      if (cur === root) return true;
      cur = (await browser.bookmarks.get(cur))[0]?.parentId;
    }
  } catch {
    /* folder gone */
  }
  return false;
}

async function folderExists(id: string): Promise<boolean> {
  try {
    const [n] = await browser.bookmarks.get(id);
    return n !== undefined && isFolder(n);
  } catch {
    return false;
  }
}

const toChild = (n: BmNode): FolderChild => ({ id: n.id, title: n.title, ...(n.url !== undefined ? { url: n.url } : {}) });
const itemsOf = (kids: BmNode[]): Item[] => kids.filter((k) => k.url !== undefined).map((k) => ({ url: k.url!, title: k.title }));

// ---- Local state ----

async function loadLocal(): Promise<Record<string, ProjectLocal>> {
  const got = await browser.storage.local.get(LOCAL_KEY);
  return (got[LOCAL_KEY] as Record<string, ProjectLocal> | undefined) ?? {};
}

async function saveLocal(local: Record<string, ProjectLocal>): Promise<void> {
  await browser.storage.local.set({ [LOCAL_KEY]: local });
}

// ---- Open tabs and their projects ----

function toOpenTab(t: browser.tabs.Tab): OpenTab {
  return {
    id: t.id!,
    windowId: t.windowId!,
    index: t.index,
    url: t.url ?? "",
    title: t.title ?? "",
    pinned: t.pinned,
    groupId: t.groupId ?? NO_GROUP,
  };
}

async function openState(): Promise<{ tabs: OpenTab[]; groups: OpenGroup[] }> {
  const wins = await browser.windows.getAll({ populate: true, windowTypes: ["normal"] });
  const tabs = wins.filter((w) => !w.incognito).flatMap((w) => (w.tabs ?? []).map(toOpenTab));
  const windowIds = new Set(tabs.map((t) => t.windowId));
  const groups = (await browser.tabGroups.query({}))
    .filter((g) => windowIds.has(g.windowId))
    .map((g) => ({ id: g.id, windowId: g.windowId, title: g.title ?? "", color: g.color, collapsed: g.collapsed }));
  return { tabs, groups };
}

/** groupId -> folder id, for the groups that are saved projects. */
async function resolveProjects(tabs: OpenTab[], groups: OpenGroup[]): Promise<Map<number, string>> {
  const map = await loadGroupMap();
  const out = new Map<number, string>();
  for (const g of groups) {
    let folderId = map[g.id];
    if (!folderId) {
      // After a restart the map is empty; the marks on the tabs tell.
      const members = tabs.filter((t) => t.groupId === g.id);
      folderId = majority(await Promise.all(members.map((t) => getProjectMark(t.id))));
    }
    if (!folderId || !(await folderExists(folderId))) {
      if (map[g.id]) await setGroupProject(g.id, undefined);
      continue;
    }
    if (!map[g.id]) await setGroupProject(g.id, folderId);
    out.set(g.id, folderId);
  }
  return out;
}

async function bindGroup(groupId: number, tabIds: number[], folderId: string): Promise<void> {
  await setGroupProject(groupId, folderId);
  await Promise.all(tabIds.map((id) => setProjectMark(id, folderId)));
}

// ---- Tidy ----

async function planFor(scope: TidyScope, config: Config): Promise<{ targets: TidyTarget[]; tabs: OpenTab[] }> {
  const { tabs, groups } = await openState();
  const projects = await resolveProjects(tabs, groups);
  return { targets: planTargets(tabs, groups, scope, config.tidy.exclude, (id) => projects.get(id)), tabs };
}

export async function previewTidy(scope: TidyScope): Promise<TidyPreview> {
  return { scope, targets: (await planFor(scope, await loadConfig())).targets };
}

interface UndoEntry {
  kind: "group" | "unsorted";
  folderId: string;
  title: string;
  color?: string;
  collapsed?: boolean;
  tabs: { url: string; title: string; windowId: number }[];
  /** Where the folder was before it went to Done/. */
  movedFrom?: string;
  wasFull?: boolean;
}

async function applyUpdate(folderId: string, steps: ReturnType<typeof planFolderUpdate>["steps"]): Promise<void> {
  for (const s of steps) {
    if (s.op === "remove") await browser.bookmarks.remove(s.id);
    else if (s.op === "retitle") await browser.bookmarks.update(s.id, { title: s.title });
    else if (s.op === "create") await browser.bookmarks.create({ parentId: folderId, index: s.index, url: s.url, title: s.title });
    else await browser.bookmarks.move(s.id, { parentId: folderId, index: s.index });
  }
}

/** Read the folder back: closing tabs is only allowed when every one of them is in it. */
async function verify(folderId: string, desired: Item[], label: string): Promise<void> {
  const missing = missingFromFolder((await browser.bookmarks.getChildren(folderId)).map(toChild), desired);
  if (missing.length > 0) {
    throw new Error(`「${label}」の ${missing.length} 枚をブックマークに保存できませんでした。タブは閉じていません。`);
  }
}

export async function tidy(scope: TidyScope, opts: TidyOptions): Promise<TidyResult> {
  const config = await loadConfig();
  const { targets: all, tabs: openTabs } = await planFor(scope, config);
  const targets = applySkips(all, opts.skipTabIds);
  if (targets.length === 0) throw new Error("保存するタブがありません");

  const now = new Date();
  const local = await loadLocal();
  const undo: UndoEntry[] = [];
  const written: { target: TidyTarget; folderId: string }[] = [];

  // 1. Write, 2. verify. Nothing is closed until every target passed.
  // When a target fails, those already written stay saved and bound, the folder
  // made for the failing one is dropped, and the local state (history) is kept.
  let fresh: string | undefined;
  try {
    for (const target of targets) {
      fresh = undefined;
      const desired: Item[] = target.tabs.map((t) => ({ url: t.url, title: t.title }));
      const entry = { tabs: target.tabs.map((t) => ({ url: t.url, title: t.title, windowId: t.windowId })) };
      if (target.kind === "unsorted") {
        const parent = await sectionId(config, SECTION.unsorted, true);
        const name = unsortedName(now, config.tidy.deviceName);
        const folderId = (fresh = (await browser.bookmarks.create({ parentId: parent, title: name })).id);
        for (const d of desired) await browser.bookmarks.create({ parentId: folderId, url: d.url, title: d.title });
        await verify(folderId, desired, name);
        fresh = undefined;
        written.push({ target, folderId });
        undo.push({ kind: "unsorted", folderId, title: name, ...entry });
        continue;
      }

      let folderId = target.projectId;
      const created = folderId === undefined;
      const title = target.title || untitledProjectName(now);
      if (folderId === undefined) {
        folderId = fresh = (await browser.bookmarks.create({ parentId: await sectionId(config, SECTION.projects, true), title })).id;
      } else if (target.title) {
        const [node] = await browser.bookmarks.get(folderId);
        if (node && node.title !== target.title) await browser.bookmarks.update(folderId, { title: target.title });
      }
      const state = (local[folderId] ??= {});
      const wasFull = created || state.full === true;
      const existing = await browser.bookmarks.getChildren(folderId);
      const update = planFolderUpdate(existing.map(toChild), desired, { removeMissing: wasFull && (created || (await isUnderRoot(config, folderId))), openUrls: target.openUrls });
      if (update.changesContent && !created) {
        state.history = pushHistory(state.history ?? [], { at: now.getTime(), items: itemsOf(existing) }, config.tidy.keepHistory);
      }
      await applyUpdate(folderId, update.steps);
      await verify(folderId, desired, title);
      fresh = undefined;

      if (target.color !== undefined) state.color = target.color;
      if (target.collapsed !== undefined) state.collapsed = target.collapsed;
      state.full = wasFull;
      written.push({ target, folderId });
      undo.push({ kind: "group", folderId, title, ...entry, wasFull, ...(target.color ? { color: target.color } : {}), ...(target.collapsed !== undefined ? { collapsed: target.collapsed } : {}) });
      // The group is a project from now on, whether or not its tabs get closed.
      const members = openTabs.filter((t) => t.groupId === target.groupId).map((t) => t.id);
      await bindGroup(target.groupId!, members, folderId);
    }
  } catch (e) {
    if (fresh !== undefined) {
      await browser.bookmarks.removeTree(fresh).catch(() => undefined);
      delete local[fresh];
    }
    await saveLocal(local);
    throw e;
  }

  if (opts.done) {
    const doneId = await sectionId(config, SECTION.done, true);
    for (const [i, { target, folderId }] of written.entries()) {
      if (target.kind !== "group") continue;
      const [node] = await browser.bookmarks.get(folderId);
      if (node && node.parentId !== doneId) {
        if (node.parentId) undo[i]!.movedFrom = node.parentId;
        await browser.bookmarks.move(folderId, { parentId: doneId });
      }
    }
  }

  // 3. Close.
  let closed = 0;
  if (opts.close) {
    const closing = new Set(targets.flatMap((t) => t.tabs.map((tab) => tab.id)));
    for (const { target, folderId } of written) {
      if (target.kind !== "group") continue;
      const stays = openTabs.some((t) => t.groupId === target.groupId && !closing.has(t.id));
      // With some tabs left open, the folder holds more than what is open.
      if (stays) local[folderId]!.full = false;
      else await setGroupProject(target.groupId!, undefined);
    }
    await whileCreatingTabs(async () => {
      // Closing the last tab would close the window: leave a new tab behind.
      for (const windowId of new Set(openTabs.map((t) => t.windowId))) {
        const inWindow = openTabs.filter((t) => t.windowId === windowId);
        if (inWindow.length > 0 && inWindow.every((t) => closing.has(t.id))) await browser.tabs.create({ windowId });
      }
    });
    await clearFocusOf(written.flatMap(({ target }) => target.groupId ?? []));
    await browser.tabs.remove([...closing]);
    closed = closing.size;
    await browser.storage.session.set({ [UNDO_KEY]: undo });
  } else {
    await browser.storage.session.remove(UNDO_KEY);
  }
  await saveLocal(local);

  return {
    saved: targets.reduce((n, t) => n + t.tabs.length, 0),
    closed,
    excluded: targets.reduce((n, t) => n + t.excluded.length, 0),
    projects: written.filter((w) => w.target.kind === "group").length,
    canUndo: opts.close,
  };
}

export async function canUndoTidy(): Promise<boolean> {
  return Array.isArray((await browser.storage.session.get(UNDO_KEY))[UNDO_KEY]);
}

// ---- Opening tabs ----

async function openTab(windowId: number, item: Item): Promise<number | undefined> {
  try {
    // Discarded tabs load only when selected, so opening many stays light.
    return (await browser.tabs.create({ windowId, url: item.url, active: false, discarded: true, title: item.title })).id;
  } catch (e) {
    console.warn("Tab Stratum: cannot open", item.url, e);
    return undefined;
  }
}

async function currentWindowId(): Promise<number> {
  return (await browser.windows.getLastFocused({ windowTypes: ["normal"] })).id!;
}

async function windowOr(windowId: number, fallback: number): Promise<number> {
  try {
    await browser.windows.get(windowId);
    return windowId;
  } catch {
    return fallback;
  }
}

/** The open group of a project, if any. */
async function openGroupOf(folderId: string): Promise<{ groupId: number; tabs: OpenTab[] } | undefined> {
  const { tabs, groups } = await openState();
  for (const [groupId, id] of await resolveProjects(tabs, groups)) {
    if (id === folderId) return { groupId, tabs: tabs.filter((t) => t.groupId === groupId) };
  }
  return undefined;
}

/** Open items as tabs of the project's group, creating the group when it is not open. */
async function openIntoProject(
  folderId: string,
  items: Item[],
  windowId: number,
  look: { title: string; color?: string; collapsed?: boolean },
): Promise<{ opened: number; failed: number; groupId?: number }> {
  const open = await openGroupOf(folderId);
  const targetWindow = open?.tabs[0]?.windowId ?? windowId;
  const ids: number[] = [];
  let failed = 0;
  for (const item of items) {
    const id = await openTab(targetWindow, item);
    if (id === undefined) failed++;
    else ids.push(id);
  }
  if (ids.length === 0) return { opened: 0, failed, ...(open ? { groupId: open.groupId } : {}) };
  let groupId: number;
  if (open) {
    groupId = open.groupId;
    await browser.tabs.group({ groupId, tabIds: ids });
  } else {
    groupId = await browser.tabs.group({ tabIds: ids, createProperties: { windowId: targetWindow } });
    const props: browser.tabGroups._UpdateProperties = { title: look.title };
    if (look.color) props.color = look.color as browser.tabGroups.Color;
    if (look.collapsed !== undefined) props.collapsed = look.collapsed;
    await browser.tabGroups.update(groupId, props);
  }
  await bindGroup(groupId, ids, folderId);
  return { opened: ids.length, failed, groupId };
}

/** Reopen what the last tidy closed. */
export function undoTidy(): Promise<{ opened: number }> {
  return whileCreatingTabs(async () => {
    const undo = (await browser.storage.session.get(UNDO_KEY))[UNDO_KEY] as UndoEntry[] | undefined;
    if (!undo) return { opened: 0 };
    const local = await loadLocal();
    const fallback = await currentWindowId();
    let opened = 0;
    for (const e of undo) {
      if (e.kind === "unsorted") {
        for (const t of e.tabs) if ((await openTab(await windowOr(t.windowId, fallback), t)) !== undefined) opened++;
        // The folder was made by the tidy being undone.
        await browser.bookmarks.removeTree(e.folderId).catch(() => undefined);
        continue;
      }
      if (!(await folderExists(e.folderId))) continue;
      if (e.movedFrom) await browser.bookmarks.move(e.folderId, { parentId: e.movedFrom }).catch(() => undefined);
      const windowId = await windowOr(e.tabs[0]?.windowId ?? fallback, fallback);
      const r = await openIntoProject(e.folderId, e.tabs, windowId, e);
      opened += r.opened;
      if (r.failed === 0) (local[e.folderId] ??= {}).full = e.wasFull ?? false;
    }
    await saveLocal(local);
    await browser.storage.session.remove(UNDO_KEY);
    return { opened };
  });
}

// ---- Restore ----

export function restore(folderId: string, urls?: string[]): Promise<RestoreResult> {
  return whileCreatingTabs(() => restoreInner(folderId, urls));
}

async function restoreInner(folderId: string, urls?: string[]): Promise<RestoreResult> {
  const [node] = await browser.bookmarks.get(folderId).catch(() => []);
  if (!node || !isFolder(node)) throw new Error("フォルダが見つかりません");
  const config = await loadConfig();
  const all = itemsOf(await browser.bookmarks.getChildren(folderId));
  const wanted = urls ? new Set(urls) : undefined;
  let items = wanted ? all.filter((i) => wanted.has(i.url)) : all;
  if (items.length === 0) throw new Error("開くタブがありません");
  const windowId = await currentWindowId();

  if (node.parentId !== undefined && node.parentId === (await sectionId(config, SECTION.unsorted, false))) {
    // Tabs that had no group come back without one.
    let opened = 0;
    for (const item of items) if ((await openTab(windowId, item)) !== undefined) opened++;
    return { opened, failed: items.length - opened, focused: false };
  }

  const open = await openGroupOf(folderId);
  if (open) {
    // Already open: add only what is missing, and bring the group to the front.
    const have = new Set(open.tabs.map((t) => t.url));
    items = items.filter((i) => !have.has(i.url));
  }
  // A project that is opened again is in progress, not done.
  const doneId = await sectionId(config, SECTION.done, false);
  if (doneId !== undefined && node.parentId === doneId) {
    await browser.bookmarks.move(folderId, { parentId: await sectionId(config, SECTION.projects, true) });
  }

  const local = await loadLocal();
  const state = (local[folderId] ??= {});
  const r = await openIntoProject(folderId, items, windowId, { title: node.title, ...state });
  const openUrls = new Set([...(open?.tabs.map((t) => t.url) ?? []), ...(r.failed === 0 ? items.map((i) => i.url) : [])]);
  state.full = all.every((i) => openUrls.has(i.url));
  await saveLocal(local);

  const first = open?.tabs[0];
  if (first && r.opened === 0) {
    await browser.tabs.update(first.id, { active: true });
    await browser.windows.update(first.windowId, { focused: true });
  }
  return { opened: r.opened, failed: r.failed, focused: open !== undefined };
}

// ---- Listing ----

export async function listProjects(): Promise<ProjectList> {
  const config = await loadConfig();
  const { tabs, groups } = await openState();
  const openIds = new Set((await resolveProjects(tabs, groups)).values());

  const toNode = (n: BmNode): ProjectNode => ({
    id: n.id,
    title: n.title,
    items: itemsOf(n.children ?? []),
    open: openIds.has(n.id),
    children: (n.children ?? []).filter(isFolder).map(toNode),
  });
  const section = async (name: string): Promise<ProjectNode[]> => {
    const id = await sectionId(config, name, false);
    if (!id) return [];
    const [tree] = await browser.bookmarks.getSubTree(id);
    return (tree?.children ?? []).filter(isFolder).map(toNode);
  };
  const [projects, unsorted, done] = await Promise.all([section(SECTION.projects), section(SECTION.unsorted), section(SECTION.done)]);
  return { projects, unsorted: unsorted.reverse(), done };
}
