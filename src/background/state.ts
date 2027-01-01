/**
 * Persistent state. The background is an event page that Firefox may unload,
 * so anything that must survive between events lives in storage.
 */
import { DEFAULT_CONFIG, parseConfig } from "../rules/config";
import type { Config } from "../rules/types";

export interface LastAction {
  kind: "create" | "join";
  tabIds: number[];
  description: string;
}

interface SessionState {
  /** Tabs Tab Stratum put into a group. */
  autoTabs: number[];
  /** Tabs the user took out of an automatic group (or whose group they dissolved). */
  optedOut: number[];
  lastAction?: LastAction;
  /** Focused group of each window (windowId -> groupId). */
  focus: Record<number, number>;
  /**
   * New tab pages put into the focused group before their URL was known
   * (tabId -> groupId). The rules look at them once, at the first real URL.
   */
  provisional: Record<number, number>;
}

const SESSION_KEY = "state";

export async function loadSession(): Promise<SessionState> {
  const got = await browser.storage.session.get(SESSION_KEY);
  const s = got[SESSION_KEY] as Partial<SessionState> | undefined;
  return {
    autoTabs: s?.autoTabs ?? [],
    optedOut: s?.optedOut ?? [],
    focus: s?.focus ?? {},
    provisional: s?.provisional ?? {},
    ...(s?.lastAction ? { lastAction: s.lastAction } : {}),
  };
}

/** Serialize read-modify-write updates of the session state. */
let chain: Promise<unknown> = Promise.resolve();
export function updateSession(fn: (s: SessionState) => void): Promise<SessionState> {
  const next = chain.then(async () => {
    const s = await loadSession();
    fn(s);
    await browser.storage.session.set({ [SESSION_KEY]: s });
    return s;
  });
  chain = next.catch(() => undefined);
  return next;
}

export async function isPaused(): Promise<boolean> {
  const got = await browser.storage.local.get("paused");
  return got.paused === true;
}

export async function setPaused(paused: boolean): Promise<void> {
  await browser.storage.local.set({ paused });
}

export function defaultConfigText(): string {
  return JSON.stringify(DEFAULT_CONFIG, null, 2);
}

export async function loadConfigText(): Promise<string> {
  const got = await browser.storage.local.get("configText");
  return typeof got.configText === "string" ? got.configText : defaultConfigText();
}

/** The saved config, or the default if none was saved or it no longer parses. */
export async function loadConfig(): Promise<Config> {
  try {
    return parseConfig(JSON.parse(await loadConfigText()));
  } catch (e) {
    console.warn("Tab Stratum: invalid config, using defaults", e);
    return DEFAULT_CONFIG;
  }
}

/** Validate and save; returns the problems when the text is rejected. */
export async function saveConfigText(text: string): Promise<string[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return [`JSON として読めません: ${(e as Error).message}`];
  }
  try {
    parseConfig(parsed);
  } catch (e) {
    return (e as { problems?: string[] }).problems ?? [String(e)];
  }
  await browser.storage.local.set({ configText: text });
  return [];
}

export async function resetConfig(): Promise<void> {
  await browser.storage.local.remove("configText");
}
