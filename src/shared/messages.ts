/** Messages between the popup/options pages and the background script. */
import type { FolderKind } from "../background/snapshot-plan";

export type SnapshotScope = { kind: "group"; groupId: number } | { kind: "window"; windowId: number } | { kind: "session" };

export interface SnapshotPreview {
  kind: FolderKind;
  saved: number;
  excluded: { title: string; url: string }[];
}

export interface SnapshotResult extends SnapshotPreview {
  folderId: string;
  closed: number;
}

export interface StatusInfo {
  enabled: boolean;
  paused: boolean;
  canUndo: boolean;
  lastAction?: string;
}

export type Request =
  | { type: "status" }
  | { type: "setPaused"; paused: boolean }
  | { type: "undoLast" }
  | { type: "previewSnapshot"; scope: SnapshotScope }
  | { type: "snapshot"; scope: SnapshotScope; close: boolean }
  | { type: "restore"; folderId: string }
  | { type: "getConfigText" }
  | { type: "saveConfigText"; text: string }
  | { type: "resetConfig" };

export type Response<R extends Request> = R extends { type: "status" }
  ? StatusInfo
  : R extends { type: "previewSnapshot" }
    ? SnapshotPreview
    : R extends { type: "snapshot" }
      ? SnapshotResult
      : R extends { type: "restore" }
        ? { opened: number; failed: number }
        : R extends { type: "getConfigText" }
          ? { text: string }
          : R extends { type: "saveConfigText" }
            ? { ok: true } | { ok: false; problems: string[] }
            : { ok: true };

export async function send<R extends Request>(req: R): Promise<Response<R>> {
  return (await browser.runtime.sendMessage(req)) as Response<R>;
}
