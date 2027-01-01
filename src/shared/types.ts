/**
 * Data shapes that cross between the background script and the pages.
 * This folder depends on nothing outside itself.
 */

export type TidyScope = { kind: "group"; groupId: number } | { kind: "window"; windowId: number } | { kind: "all" };

export interface TargetTab {
  id: number;
  windowId: number;
  url: string;
  title: string;
}

export interface Item {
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

export interface TidyPreview {
  scope: TidyScope;
  targets: TidyTarget[];
}

export interface TidyOptions {
  /** Tabs the user unticked: neither saved nor closed. */
  skipTabIds: number[];
  /** Close the saved tabs after the save was verified. */
  close: boolean;
  /** Move the saved projects to Done/. */
  done: boolean;
}

export interface TidyResult {
  saved: number;
  closed: number;
  excluded: number;
  projects: number;
  canUndo: boolean;
}

export interface ProjectNode {
  id: string;
  title: string;
  items: Item[];
  /** A tab group of this project is open now. */
  open: boolean;
  children: ProjectNode[];
}

export interface ProjectList {
  projects: ProjectNode[];
  unsorted: ProjectNode[];
  done: ProjectNode[];
}

export interface RestoreResult {
  opened: number;
  failed: number;
  /** The project was already open; its group was brought to the front. */
  focused: boolean;
}

/** The focused group of a window. */
export interface FocusInfo {
  groupId: number;
  title: string;
}

export interface StatusInfo {
  enabled: boolean;
  paused: boolean;
  canUndo: boolean;
  lastAction?: string;
  canUndoTidy: boolean;
  /** A scope asked for from a menu or shortcut, to show in the popup right away. */
  pendingScope?: TidyScope;
}
