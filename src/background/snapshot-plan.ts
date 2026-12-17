/**
 * Pure snapshot planning: which tabs go where in the bookmark tree, and how a
 * saved folder maps back to windows and groups. No browser calls here.
 */
import { isExcludedFromSnapshot } from "../rules/engine";
import type { SnapshotExcludeRule } from "../rules/types";

export interface SnapTab {
  id: number;
  index: number;
  url: string;
  title: string;
  pinned: boolean;
  groupId: number;
}

export interface SnapGroup {
  id: number;
  title: string;
  color: string;
  collapsed: boolean;
}

export interface SnapWindow {
  id: number;
  tabs: SnapTab[];
}

export type FolderKind = "group" | "window" | "session";

export interface PlanBookmark {
  type: "bookmark";
  title: string;
  url: string;
  tabId: number;
}

export interface PlanFolder {
  type: "folder";
  title: string;
  /** Set on folders that stand for a tab group, so the color can be restored. */
  group?: { title: string; color: string; collapsed: boolean };
  children: (PlanFolder | PlanBookmark)[];
}

export interface SnapshotPlan {
  kind: FolderKind;
  /** Path under the root folder, e.g. ["Groups", "調査"]. */
  parentPath: string[];
  folder: PlanFolder;
  saved: number;
  excluded: { title: string; url: string }[];
}

export const GROUP_FOLDER_PREFIX = "[";
export const GROUP_FOLDER_SUFFIX = "]";
export const UNTITLED_GROUP = "(無題)";
export const SECTION = { group: "Groups", window: "Windows", session: "Sessions" } as const;

const pad = (n: number) => String(n).padStart(2, "0");

export function formatStamp(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function snapshotName(d: Date, deviceName: string, label?: string): string {
  return [formatStamp(d), label, deviceName ? `@${deviceName}` : ""].filter(Boolean).join(" ");
}

export function groupFolderTitle(title: string): string {
  return `${GROUP_FOLDER_PREFIX}${title || UNTITLED_GROUP}${GROUP_FOLDER_SUFFIX}`;
}

/** "[title]" -> "title"; anything else -> undefined. */
export function parseGroupFolderTitle(folderTitle: string): string | undefined {
  if (folderTitle.startsWith(GROUP_FOLDER_PREFIX) && folderTitle.endsWith(GROUP_FOLDER_SUFFIX) && folderTitle.length >= 2) {
    const t = folderTitle.slice(1, -1);
    return t === UNTITLED_GROUP ? "" : t;
  }
  return undefined;
}

interface Acc {
  saved: number;
  excluded: { title: string; url: string }[];
}

function bookmarkOrSkip(tab: SnapTab, exclude: SnapshotExcludeRule[], acc: Acc): PlanBookmark | undefined {
  if (isExcludedFromSnapshot(exclude, { url: tab.url, title: tab.title, pinned: tab.pinned })) {
    acc.excluded.push({ title: tab.title, url: tab.url });
    return undefined;
  }
  acc.saved++;
  return { type: "bookmark", title: tab.title || tab.url, url: tab.url, tabId: tab.id };
}

/** Window contents in tab order; each group becomes a "[title]" subfolder at its first tab's place. */
function windowChildren(
  win: SnapWindow,
  groups: ReadonlyMap<number, SnapGroup>,
  exclude: SnapshotExcludeRule[],
  acc: Acc,
): PlanFolder["children"] {
  const out: PlanFolder["children"] = [];
  const groupFolders = new Map<number, PlanFolder>();
  for (const tab of [...win.tabs].sort((a, b) => a.index - b.index)) {
    const bm = bookmarkOrSkip(tab, exclude, acc);
    const g = tab.groupId >= 0 ? groups.get(tab.groupId) : undefined;
    if (!g) {
      if (bm) out.push(bm);
      continue;
    }
    let folder = groupFolders.get(g.id);
    if (!folder) {
      folder = {
        type: "folder",
        title: groupFolderTitle(g.title),
        group: { title: g.title, color: g.color, collapsed: g.collapsed },
        children: [],
      };
      groupFolders.set(g.id, folder);
      out.push(folder);
    }
    if (bm) folder.children.push(bm);
  }
  // Drop groups whose tabs were all excluded.
  return out.filter((c) => c.type === "bookmark" || c.children.length > 0);
}

export function planGroupSnapshot(
  group: SnapGroup,
  tabs: SnapTab[],
  exclude: SnapshotExcludeRule[],
  name: string,
): SnapshotPlan {
  const acc: Acc = { saved: 0, excluded: [] };
  const children = tabs
    .filter((t) => t.groupId === group.id)
    .sort((a, b) => a.index - b.index)
    .map((t) => bookmarkOrSkip(t, exclude, acc))
    .filter((b): b is PlanBookmark => b !== undefined);
  return {
    kind: "group",
    parentPath: [SECTION.group, group.title || UNTITLED_GROUP],
    folder: { type: "folder", title: name, group: { title: group.title, color: group.color, collapsed: group.collapsed }, children },
    ...acc,
  };
}

export function planWindowSnapshot(
  win: SnapWindow,
  groups: ReadonlyMap<number, SnapGroup>,
  exclude: SnapshotExcludeRule[],
  name: string,
): SnapshotPlan {
  const acc: Acc = { saved: 0, excluded: [] };
  const children = windowChildren(win, groups, exclude, acc);
  return { kind: "window", parentPath: [SECTION.window], folder: { type: "folder", title: name, children }, ...acc };
}

export function planSessionSnapshot(
  wins: SnapWindow[],
  groups: ReadonlyMap<number, SnapGroup>,
  exclude: SnapshotExcludeRule[],
  name: string,
): SnapshotPlan {
  const acc: Acc = { saved: 0, excluded: [] };
  const children: PlanFolder[] = [];
  wins.forEach((w) => {
    const c = windowChildren(w, groups, exclude, acc);
    if (c.length > 0) children.push({ type: "folder", title: `Window ${children.length + 1}`, children: c });
  });
  return { kind: "session", parentPath: [SECTION.session], folder: { type: "folder", title: name, children }, ...acc };
}

// ---- Restore ----

export interface BmNode {
  id: string;
  title: string;
  url?: string;
  type?: string;
  children?: BmNode[];
}

export interface FolderMeta {
  kind?: FolderKind | "groupInWindow";
  color?: string;
  collapsed?: boolean;
  title?: string;
}

export interface RestoreGroup {
  title: string;
  color?: string;
  collapsed?: boolean;
}

export type RestoreItem = { url: string; title: string } | { group: RestoreGroup; tabs: { url: string; title: string }[] };

export interface RestoreWindow {
  items: RestoreItem[];
}

export interface RestorePlan {
  /** First window goes into the current window when `newWindows` is false. */
  windows: RestoreWindow[];
  newWindows: boolean;
}

const isFolder = (n: BmNode) => !n.url && (n.type === undefined || n.type === "folder");
const isBookmark = (n: BmNode) => !!n.url;

function flatBookmarks(n: BmNode): { url: string; title: string }[] {
  const out: { url: string; title: string }[] = [];
  for (const c of n.children ?? []) {
    if (isBookmark(c)) out.push({ url: c.url!, title: c.title });
    else if (isFolder(c)) out.push(...flatBookmarks(c));
  }
  return out;
}

function windowItems(n: BmNode, meta: (id: string) => FolderMeta | undefined): RestoreItem[] {
  const items: RestoreItem[] = [];
  for (const c of n.children ?? []) {
    if (isBookmark(c)) {
      items.push({ url: c.url!, title: c.title });
    } else if (isFolder(c)) {
      const m = meta(c.id);
      const title = m?.title ?? parseGroupFolderTitle(c.title) ?? c.title;
      const tabs = flatBookmarks(c);
      if (tabs.length > 0) items.push({ group: { title, color: m?.color, collapsed: m?.collapsed }, tabs });
    }
  }
  return items;
}

/**
 * Turn a snapshot folder into windows and groups.
 * `parentTitle` and `sectionTitle` are the titles of the folder's parent and
 * grandparent, used when metadata is missing (e.g. a folder synced from another device).
 */
export function planRestore(
  node: BmNode,
  meta: (id: string) => FolderMeta | undefined,
  parentTitle?: string,
  sectionTitle?: string,
): RestorePlan {
  const m = meta(node.id);
  const kind =
    m?.kind ??
    (sectionTitle === SECTION.group ? "group" : parentTitle === SECTION.session ? "session" : undefined);

  if (kind === "group" || (kind === undefined && parseGroupFolderTitle(node.title) !== undefined)) {
    const title = m?.title ?? parseGroupFolderTitle(node.title) ?? parentTitle ?? node.title;
    return {
      windows: [{ items: [{ group: { title, color: m?.color, collapsed: m?.collapsed }, tabs: flatBookmarks(node) }] }],
      newWindows: false,
    };
  }
  const children = node.children ?? [];
  const looksLikeSession =
    kind === "session" || (children.length > 0 && children.every((c) => isFolder(c) && /^Window \d+$/.test(c.title)));
  if (looksLikeSession) {
    return { windows: children.filter(isFolder).map((w) => ({ items: windowItems(w, meta) })), newWindows: true };
  }
  return { windows: [{ items: windowItems(node, meta) }], newWindows: false };
}
