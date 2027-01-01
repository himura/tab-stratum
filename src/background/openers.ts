/**
 * Which tab each open tab was opened from, and when. Used to move a whole
 * branch when tabs ended up in the wrong project. Kept in storage.session:
 * a record goes away with its tab, and all of them when Firefox restarts.
 */
export interface OpenerRecord {
  /** Missing for tabs without an opener (Ctrl+T, other applications). */
  openerId?: number;
  /** Milliseconds since the epoch. */
  openedAt: number;
}

export type OpenerRecords = Record<number, OpenerRecord>;

const KEY = "openers";

export async function loadOpeners(): Promise<OpenerRecords> {
  return ((await browser.storage.session.get(KEY))[KEY] as OpenerRecords | undefined) ?? {};
}

/** Serialize read-modify-write updates. */
let chain: Promise<unknown> = Promise.resolve();
function update(fn: (records: OpenerRecords) => void): Promise<void> {
  const next = chain.then(async () => {
    const records = await loadOpeners();
    fn(records);
    await browser.storage.session.set({ [KEY]: records });
  });
  chain = next.catch(() => undefined);
  return next;
}

export function recordOpener(tabId: number, record: OpenerRecord): Promise<void> {
  return update((records) => {
    records[tabId] = record;
  });
}

/** A tab was closed: its children move up to its own opener, so the branch stays in one piece. */
export function forgetOpener(tabId: number): Promise<void> {
  return update((records) => {
    const parent = records[tabId]?.openerId;
    delete records[tabId];
    for (const r of Object.values(records)) {
      if (r.openerId !== tabId) continue;
      if (parent === undefined) delete r.openerId;
      else r.openerId = parent;
    }
  });
}
