/** Messages between the popup/options pages and the background script. */
import type { Item, TidyScope, TidyTarget } from "../background/project-plan";

export type { Item, TidyScope, TidyTarget };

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

export interface StatusInfo {
  enabled: boolean;
  paused: boolean;
  canUndo: boolean;
  lastAction?: string;
  canUndoTidy: boolean;
  /** A scope asked for from a menu or shortcut, to show in the popup right away. */
  pendingScope?: TidyScope;
}

export type Request =
  | { type: "status" }
  | { type: "setPaused"; paused: boolean }
  | { type: "undoLast" }
  | { type: "previewTidy"; scope: TidyScope }
  | ({ type: "tidy"; scope: TidyScope } & TidyOptions)
  | { type: "undoTidy" }
  | { type: "listProjects" }
  | { type: "restore"; folderId: string; urls?: string[] }
  | { type: "getConfigText" }
  | { type: "saveConfigText"; text: string }
  | { type: "resetConfig" };

export type Response<R extends Request> = R extends { type: "status" }
  ? StatusInfo
  : R extends { type: "previewTidy" }
    ? TidyPreview
    : R extends { type: "tidy" }
      ? TidyResult
      : R extends { type: "undoTidy" }
        ? { opened: number }
        : R extends { type: "listProjects" }
          ? ProjectList
          : R extends { type: "restore" }
            ? RestoreResult
            : R extends { type: "getConfigText" }
              ? { text: string }
              : R extends { type: "saveConfigText" }
                ? { ok: true } | { ok: false; problems: string[] }
                : { ok: true };

export async function send<R extends Request>(req: R): Promise<Response<R>> {
  return (await browser.runtime.sendMessage(req)) as Response<R>;
}
