/**
 * Which project (bookmark folder) an open tab group belongs to.
 *
 * Group ids change across restarts, so every tab of a saved project carries the
 * folder id as a session value (it survives restart and "Reopen Closed Tab").
 * Within one browser session a groupId -> folderId map answers faster and also
 * works when the sessions API is unavailable.
 */
const PROJECT_KEY = "project";
const MAP_KEY = "projectGroups";

function sessionsApi(): typeof browser.sessions | undefined {
  return (browser as { sessions?: typeof browser.sessions }).sessions;
}

export async function getProjectMark(tabId: number): Promise<string | undefined> {
  try {
    const v = await sessionsApi()?.getTabValue(tabId, PROJECT_KEY);
    return typeof v === "string" ? v : undefined;
  } catch {
    return undefined;
  }
}

export async function setProjectMark(tabId: number, folderId: string | undefined): Promise<void> {
  const api = sessionsApi();
  if (!api) return;
  try {
    if (folderId === undefined) await api.removeTabValue(tabId, PROJECT_KEY);
    else await api.setTabValue(tabId, PROJECT_KEY, folderId);
  } catch {
    /* tab gone */
  }
}

export async function loadGroupMap(): Promise<Record<string, string>> {
  const got = await browser.storage.session.get(MAP_KEY);
  return (got[MAP_KEY] as Record<string, string> | undefined) ?? {};
}

let chain: Promise<unknown> = Promise.resolve();
/** Set (or with `undefined`, forget) the project of a group. Updates are serialized. */
export function setGroupProject(groupId: number, folderId: string | undefined): Promise<void> {
  const next = chain.then(async () => {
    const map = await loadGroupMap();
    if (folderId === undefined) delete map[groupId];
    else map[groupId] = folderId;
    await browser.storage.session.set({ [MAP_KEY]: map });
  });
  chain = next.catch(() => undefined);
  return next;
}

/** A tab joined a group: if the group is a saved project, mark the tab as part of it. */
export async function adoptTab(tabId: number, groupId: number): Promise<void> {
  const folderId = (await loadGroupMap())[groupId];
  if (folderId) await setProjectMark(tabId, folderId);
}
