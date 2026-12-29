/**
 * Pure planning for "tidy" (save projects to bookmarks, then close) and for
 * updating a project's bookmark folder. No browser calls here.
 */
import { isExcludedFromTidy } from "../rules/engine";
import type { TidyExcludeRule } from "../rules/types";

export const NO_GROUP = -1;
export const SECTION = { projects: "Projects", unsorted: "Unsorted", done: "Done" } as const;
export const UNSORTED_KEY = "unsorted";

export interface OpenTab {
  id: number;
  windowId: number;
  index: number;
  url: string;
  title: string;
  pinned: boolean;
  groupId: number;
}

export interface OpenGroup {
  id: number;
  windowId: number;
  title: string;
  color: string;
  collapsed: boolean;
}

export type TidyScope = { kind: "group"; groupId: number } | { kind: "window"; windowId: number } | { kind: "all" };

export interface TargetTab {
  id: number;
  windowId: number;
  url: string;
  title: string;
}

/** One thing to save: a tab group (a project) or the ungrouped tabs. */
export interface TidyTarget {
  /** "g:<groupId>" or "unsorted". */
  key: string;
  kind: "group" | "unsorted";
  groupId?: number;
  title: string;
  color?: string;
  collapsed?: boolean;
  /** Bookmark folder of the project, when the group was saved before. */
  projectId?: string;
  /** Tabs to save, in tab order. */
  tabs: TargetTab[];
  /** Tabs left alone by the exclude rules: neither saved nor closed. */
  excluded: { title: string; url: string }[];
  /** URLs of every open tab of the group, saved or not. */
  openUrls: string[];
}

const pad = (n: number) => String(n).padStart(2, "0");

export function formatStamp(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function unsortedName(d: Date, deviceName: string): string {
  return deviceName ? `${formatStamp(d)} @${deviceName}` : formatStamp(d);
}

export function untitledProjectName(d: Date): string {
  return `無題のプロジェクト ${formatStamp(d)}`;
}

const byPosition = (a: OpenTab, b: OpenTab) => a.windowId - b.windowId || a.index - b.index;

/** Which groups and ungrouped tabs a scope covers, with the exclude rules applied. */
export function planTargets(
  tabs: OpenTab[],
  groups: OpenGroup[],
  scope: TidyScope,
  exclude: TidyExcludeRule[],
  projectOf: (groupId: number) => string | undefined = () => undefined,
): TidyTarget[] {
  const inScope = (windowId: number) => scope.kind === "all" || (scope.kind === "window" && scope.windowId === windowId);
  const sorted = [...tabs].sort(byPosition);
  const byGroup = new Map(groups.map((g) => [g.id, g]));
  const targets = new Map<string, TidyTarget>();

  for (const tab of sorted) {
    const group = tab.groupId !== NO_GROUP ? byGroup.get(tab.groupId) : undefined;
    let key: string;
    if (group) {
      if (scope.kind === "group" ? scope.groupId !== group.id : !inScope(tab.windowId)) continue;
      key = `g:${group.id}`;
    } else {
      if (scope.kind === "group" || !inScope(tab.windowId)) continue;
      key = UNSORTED_KEY;
    }
    let target = targets.get(key);
    if (!target) {
      if (group) {
        const projectId = projectOf(group.id);
        target = {
          key,
          kind: "group",
          groupId: group.id,
          title: group.title,
          color: group.color,
          collapsed: group.collapsed,
          ...(projectId ? { projectId } : {}),
          tabs: [],
          excluded: [],
          openUrls: [],
        };
      } else {
        target = { key, kind: "unsorted", title: "", tabs: [], excluded: [], openUrls: [] };
      }
      targets.set(key, target);
    }
    target.openUrls.push(tab.url);
    if (isExcludedFromTidy(exclude, { url: tab.url, title: tab.title, pinned: tab.pinned })) {
      target.excluded.push({ title: tab.title, url: tab.url });
    } else {
      target.tabs.push({ id: tab.id, windowId: tab.windowId, url: tab.url, title: tab.title || tab.url });
    }
  }
  // Groups first (in tab order), ungrouped tabs last.
  const list = [...targets.values()];
  return [...list.filter((t) => t.kind === "group"), ...list.filter((t) => t.kind === "unsorted")];
}

/** Drop the tabs the user unticked; targets left without tabs are dropped too. */
export function applySkips(targets: TidyTarget[], skipTabIds: Iterable<number>): TidyTarget[] {
  const skip = new Set(skipTabIds);
  return targets.map((t) => ({ ...t, tabs: t.tabs.filter((tab) => !skip.has(tab.id)) })).filter((t) => t.tabs.length > 0);
}

// ---- Updating a project's folder ----

export interface FolderChild {
  id: string;
  title: string;
  /** Missing on folders (child projects) and separators. */
  url?: string;
}

export interface Item {
  url: string;
  title: string;
}

export type FolderStep =
  | { op: "remove"; id: string }
  | { op: "create"; index: number; url: string; title: string }
  | { op: "move"; id: string; index: number }
  | { op: "retitle"; id: string; title: string };

export interface FolderUpdate {
  steps: FolderStep[];
  /** True when bookmarks are added or removed (a reason to keep the old state in history). */
  changesContent: boolean;
}

/**
 * Bring a folder in line with `desired` by the smallest set of changes, so
 * Firefox Sync does not see the whole folder replaced.
 *
 * - A bookmark with the same URL is kept (and moved or retitled if needed).
 * - New tabs are added at their place.
 * - With `removeMissing`, bookmarks whose URL is not open any more are removed;
 *   without it (the project was only partly open) they are kept after the saved ones.
 * - Child folders (child projects) are never touched and end up last.
 *
 * Steps are to be applied in order; indexes are positions at the time of the step.
 */
export function planFolderUpdate(
  existing: FolderChild[],
  desired: Item[],
  opts: { removeMissing: boolean; openUrls?: Iterable<string> },
): FolderUpdate {
  const steps: FolderStep[] = [];
  const used = new Set<string>();
  const bookmarks = existing.filter((c) => c.url !== undefined);

  const plan: ({ id: string } | { create: Item })[] = [];
  let changesContent = false;
  for (const item of desired) {
    const match = bookmarks.find((b) => !used.has(b.id) && b.url === item.url);
    if (match) {
      used.add(match.id);
      plan.push({ id: match.id });
      if (match.title !== item.title) steps.push({ op: "retitle", id: match.id, title: item.title });
    } else {
      plan.push({ create: item });
      changesContent = true;
    }
  }

  const stillOpen = new Set(opts.openUrls ?? []);
  const removed = new Set<string>();
  if (opts.removeMissing) {
    for (const b of bookmarks) {
      if (!used.has(b.id) && !stillOpen.has(b.url!)) {
        removed.add(b.id);
        steps.push({ op: "remove", id: b.id });
        changesContent = true;
      }
    }
  }

  // Positions: saved tabs first, in order. Everything else keeps its relative order behind them.
  const current = existing.filter((c) => !removed.has(c.id)).map((c) => c.id);
  plan.forEach((p, index) => {
    if ("create" in p) {
      steps.push({ op: "create", index, url: p.create.url, title: p.create.title });
      current.splice(index, 0, "");
    } else if (current[index] !== p.id) {
      steps.push({ op: "move", id: p.id, index });
      current.splice(current.indexOf(p.id), 1);
      current.splice(index, 0, p.id);
    }
  });
  return { steps, changesContent };
}

/** URLs of `desired` that the folder does not hold (counting duplicates). Empty means the save is complete. */
export function missingFromFolder(children: FolderChild[], desired: Item[]): string[] {
  const have = new Map<string, number>();
  for (const c of children) if (c.url !== undefined) have.set(c.url, (have.get(c.url) ?? 0) + 1);
  const missing: string[] = [];
  for (const d of desired) {
    const n = have.get(d.url) ?? 0;
    if (n > 0) have.set(d.url, n - 1);
    else missing.push(d.url);
  }
  return missing;
}

/** The value most tabs agree on (ties: the first seen). Unmarked tabs do not vote. */
export function majority(values: (string | undefined)[]): string | undefined {
  const counts = new Map<string, number>();
  let best: string | undefined;
  for (const v of values) {
    if (!v) continue;
    const n = (counts.get(v) ?? 0) + 1;
    counts.set(v, n);
    if (best === undefined || n > counts.get(best)!) best = v;
  }
  return best;
}

export interface HistoryEntry {
  at: number;
  items: Item[];
}

/** Add an earlier state to a project's history, newest first, keeping `keep` entries. */
export function pushHistory(history: HistoryEntry[], entry: HistoryEntry, keep: number): HistoryEntry[] {
  return keep <= 0 ? [] : [entry, ...history].slice(0, keep);
}
