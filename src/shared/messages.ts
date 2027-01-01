/**
 * Typed messages between the pages (popup, options) and the background script.
 *
 * `Api` is the single description of every message: its name, what it takes
 * and what it answers. Both ends are checked against it, so a missing handler,
 * a wrong argument or a wrong answer is a compile error, not a runtime surprise.
 */
import type { FocusInfo, ProjectList, RestoreResult, StatusInfo, TidyOptions, TidyPreview, TidyResult, TidyScope } from "./types";

export interface Api {
  status(): StatusInfo;
  setPaused(req: { paused: boolean }): void;
  undoLast(): void;
  getFocus(req: { windowId: number }): FocusInfo | null;
  /** Focus a group of the window; null ends the focus. */
  setFocus(req: { windowId: number; groupId: number | null }): void;
  previewTidy(req: { scope: TidyScope }): TidyPreview;
  tidy(req: { scope: TidyScope } & TidyOptions): TidyResult;
  undoTidy(): { opened: number };
  listProjects(): ProjectList;
  restore(req: { folderId: string; urls?: string[] }): RestoreResult;
  getConfigText(): { text: string };
  saveConfigText(req: { text: string }): { ok: true } | { ok: false; problems: string[] };
  resetConfig(): void;
}

/** What the background must implement: one function per message, no more, no fewer. */
export type Handlers = { [K in keyof Api]: (...args: Parameters<Api[K]>) => Promise<ReturnType<Api[K]>> };

interface Envelope {
  type: string;
  args: unknown[];
}

/** Call the background from a page. */
export async function send<K extends keyof Api>(type: K, ...args: Parameters<Api[K]>): Promise<ReturnType<Api[K]>> {
  const envelope: Envelope = { type, args };
  return (await browser.runtime.sendMessage(envelope)) as ReturnType<Api[K]>;
}

function isEnvelope(msg: unknown): msg is Envelope {
  return typeof msg === "object" && msg !== null && typeof (msg as Envelope).type === "string" && Array.isArray((msg as Envelope).args);
}

/** Answer messages in the background. Messages this API does not know are left for other listeners. */
export function serve(handlers: Handlers): void {
  browser.runtime.onMessage.addListener((msg: unknown) => {
    if (!isEnvelope(msg) || !Object.hasOwn(handlers, msg.type)) return undefined;
    // The one place where the compiler cannot follow: the message came over the wire.
    const handler = handlers[msg.type as keyof Api] as (...args: unknown[]) => Promise<unknown>;
    return handler(...msg.args);
  });
}
