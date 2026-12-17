import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Listener = (...a: any[]) => unknown;
const ev = () => {
  const ls: Listener[] = [];
  return { addListener: (l: Listener) => ls.push(l), fire: (...a: any[]) => ls.forEach((l) => l(...a)), ls };
};

function makeBrowser(opts: { sessions?: boolean } = {}) {
  const tabs = new Map<number, any>();
  const tabValues = new Map<string, unknown>();
  const local: Record<string, unknown> = {};
  const session: Record<string, unknown> = {};
  const ungroup = vi.fn(async (ids: number | number[]) => {
    for (const id of [ids].flat()) tabs.get(id).groupId = -1;
  });
  const b: any = {
    tabs: {
      onCreated: ev(), onUpdated: ev(), onRemoved: ev(),
      get: async (id: number) => { const t = tabs.get(id); if (!t) throw new Error("no tab"); return { ...t }; },
      query: async () => [...tabs.values()],
      ungroup,
      group: vi.fn(async () => 99),
    },
    tabGroups: { get: async () => ({ title: "g", color: "blue" }), update: vi.fn(async () => ({})) },
    webNavigation: { onCreatedNavigationTarget: ev() },
    runtime: { onStartup: ev(), onInstalled: ev() },
    storage: {
      local: { get: async (k: string) => ({ [k]: local[k] }), set: async (o: any) => Object.assign(local, o) },
      session: { get: async (k: string) => ({ [k]: session[k] }), set: async (o: any) => Object.assign(session, o) },
    },
  };
  if (opts.sessions !== false) {
    b.sessions = {
      setTabValue: async (id: number, k: string, v: unknown) => void tabValues.set(`${id}:${k}`, v),
      getTabValue: async (id: number, k: string) => tabValues.get(`${id}:${k}`),
    };
  }
  return { b, tabs, ungroup, tabValues };
}

async function load(env: ReturnType<typeof makeBrowser>) {
  (globalThis as any).browser = env.b;
  vi.resetModules();
  const m = await import("../src/background/grouping");
  m.registerGroupingListeners();
  return m;
}

const tab = (over: any) => ({ id: 1, windowId: 1, index: 0, url: "https://a.example/", groupId: -1, pinned: false, discarded: false, cookieStoreId: "firefox-default", ...over });

describe("grouping listeners (mocked browser)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  for (const sessions of [true, false]) {
    describe(sessions ? "with sessions API" : "without sessions API", () => {
      it("ungroups a Ctrl+T tab put inside a group", async () => {
        const env = makeBrowser({ sessions });
        await load(env);
        env.tabs.set(1, tab({ id: 1, groupId: 5 }));
        env.tabs.set(2, tab({ id: 2, url: "about:newtab", groupId: 5 }));
        env.b.tabs.onCreated.fire({ ...env.tabs.get(2) });
        await vi.advanceTimersByTimeAsync(3000);
        expect(env.ungroup).toHaveBeenCalledWith(2);
      });

      it("ungroups an external tab that starts as about:blank", async () => {
        const env = makeBrowser({ sessions });
        await load(env);
        env.tabs.set(1, tab({ id: 1, groupId: 5 }));
        env.tabs.set(3, tab({ id: 3, url: "about:blank", groupId: 5 }));
        env.b.tabs.onCreated.fire({ ...env.tabs.get(3) });
        setTimeout(() => (env.tabs.get(3).url = "https://from-mail.example/"), 400);
        await vi.advanceTimersByTimeAsync(3000);
        expect(env.ungroup).toHaveBeenCalledWith(3);
      });
    });
  }

  it("keeps a reopened closed tab that carries the mark", async () => {
    const env = makeBrowser();
    await load(env);
    env.tabs.set(4, tab({ id: 4, url: "https://restored.example/", groupId: 5 }));
    env.tabValues.set("4:seen", true);
    env.b.tabs.onCreated.fire({ ...env.tabs.get(4) });
    await vi.advanceTimersByTimeAsync(3000);
    expect(env.ungroup).not.toHaveBeenCalled();
  });

  it("a tab that is neither processed nor grouped does not block later tabs", async () => {
    const env = makeBrowser();
    await load(env);
    env.tabs.set(6, tab({ id: 6, url: "about:newtab", groupId: -1 }));
    env.b.tabs.onCreated.fire({ ...env.tabs.get(6) });
    env.tabs.set(7, tab({ id: 7, url: "about:newtab", groupId: 5 }));
    env.b.tabs.onCreated.fire({ ...env.tabs.get(7) });
    await vi.advanceTimersByTimeAsync(5000);
    expect(env.ungroup).toHaveBeenCalledWith(7);
  });

  it("a hanging sessions call does not block the next tab", async () => {
    const env = makeBrowser();
    env.b.sessions.getTabValue = () => new Promise(() => {});
    await load(env);
    env.tabs.set(8, tab({ id: 8, url: "https://ext.example/", groupId: 5 }));
    env.b.tabs.onCreated.fire({ ...env.tabs.get(8) });
    env.tabs.set(9, tab({ id: 9, url: "about:newtab", groupId: 5 }));
    env.b.tabs.onCreated.fire({ ...env.tabs.get(9) });
    await vi.advanceTimersByTimeAsync(8000);
    expect(env.ungroup).toHaveBeenCalledWith(9);
  });
});
