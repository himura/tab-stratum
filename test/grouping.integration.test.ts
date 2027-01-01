import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Listener = (...a: any[]) => unknown;
const ev = () => {
  const ls: Listener[] = [];
  return { addListener: (l: Listener) => ls.push(l), fire: (...a: any[]) => ls.forEach((l) => l(...a)), ls };
};

function makeBrowser(opts: { sessions?: boolean } = {}) {
  const tabs = new Map<number, any>();
  const tabValues = new Map<string, unknown>();
  const gone = new Set<number>();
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
      group: vi.fn(async (p: any) => {
        for (const id of [p.tabIds].flat()) tabs.get(id).groupId = p.groupId ?? 99;
        return p.groupId ?? 99;
      }),
    },
    action: { setBadgeText: vi.fn(async () => undefined), setBadgeBackgroundColor: async () => undefined, setBadgeTextColor: async () => undefined, setTitle: vi.fn(async () => undefined) },
    tabGroups: {
      onRemoved: ev(), onUpdated: ev(),
      get: async (id: number) => { if (gone.has(id)) throw new Error("no group"); return { id, windowId: 1, title: "g", color: "blue" }; },
      update: vi.fn(async () => ({})),
    },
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
  return { b, tabs, ungroup, tabValues, gone, session };
}

async function load(env: ReturnType<typeof makeBrowser>) {
  (globalThis as any).browser = env.b;
  vi.resetModules();
  const m = await import("../src/background/grouping");
  m.registerGroupingListeners();
  const focus = await import("../src/background/focus");
  focus.registerFocusListeners();
  return { ...m, focus, openers: await import("../src/background/openers") };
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

  const open = (env: ReturnType<typeof makeBrowser>, t: any) => {
    env.tabs.set(t.id, tab(t));
    env.b.tabs.onCreated.fire({ ...env.tabs.get(t.id) });
  };
  const navigate = (env: ReturnType<typeof makeBrowser>, id: number, url: string) => {
    env.tabs.get(id).url = url;
    env.b.tabs.onUpdated.fire(id, { url }, env.tabs.get(id));
  };

  describe("focus", () => {
    const rules = [{ when: { focused: true, target: { host: "login.example" } }, action: "skip" }];
    const focused = async () => {
      const env = makeBrowser();
      const m = await load(env);
      await env.b.storage.local.set({ configText: JSON.stringify({ grouping: { rules } }) });
      env.tabs.set(1, tab({ id: 1, groupId: 5 }));
      await m.focus.setFocus(1, 5);
      return { env, m };
    };

    it("takes in a Ctrl+T tab and keeps it after an ordinary page loads", async () => {
      const { env } = await focused();
      open(env, { id: 2, url: "about:newtab" });
      await vi.advanceTimersByTimeAsync(3000);
      expect(env.tabs.get(2).groupId).toBe(5);
      navigate(env, 2, "https://docs.example/");
      await vi.advanceTimersByTimeAsync(1000);
      // The rules are applied once: a later page does not take the tab out.
      navigate(env, 2, "https://login.example/");
      await vi.advanceTimersByTimeAsync(1000);
      expect(env.ungroup).not.toHaveBeenCalled();
    });

    it("takes the tab out when its first URL matches a skip rule, without treating it as a user action", async () => {
      const { env } = await focused();
      open(env, { id: 2, url: "about:newtab" });
      await vi.advanceTimersByTimeAsync(3000);
      navigate(env, 2, "https://login.example/");
      await vi.advanceTimersByTimeAsync(100);
      env.b.tabs.onUpdated.fire(2, { groupId: -1 }, {});
      await vi.advanceTimersByTimeAsync(1000);
      expect(env.tabs.get(2).groupId).toBe(-1);
      expect(env.session.state).toMatchObject({ optedOut: [], autoTabs: [], provisional: {} });
    });

    it("leaves a tab the user moved to another group before it loaded", async () => {
      const { env } = await focused();
      open(env, { id: 2, url: "about:newtab" });
      await vi.advanceTimersByTimeAsync(3000);
      env.tabs.get(2).groupId = 6;
      navigate(env, 2, "https://login.example/");
      await vi.advanceTimersByTimeAsync(1000);
      expect(env.tabs.get(2).groupId).toBe(6);
    });

    it("takes in external tabs, but not in another window or for reopened tabs", async () => {
      const { env } = await focused();
      env.tabValues.set("4:seen", true);
      open(env, { id: 2, url: "https://mail.example/" });
      open(env, { id: 3, url: "https://mail.example/", windowId: 2 });
      open(env, { id: 4, url: "https://reopened.example/" });
      await vi.advanceTimersByTimeAsync(5000);
      expect([2, 3, 4].map((id) => env.tabs.get(id).groupId)).toEqual([5, -1, -1]);
    });

    it("ends with its group and shows in the toolbar", async () => {
      const { env, m } = await focused();
      expect(env.b.action.setBadgeText).toHaveBeenLastCalledWith({ windowId: 1, text: "●" });
      env.b.tabGroups.onRemoved.fire({ id: 5, windowId: 1 });
      await vi.advanceTimersByTimeAsync(10);
      expect(await m.focus.getFocus(1)).toBeNull();
      expect(env.b.action.setBadgeText).toHaveBeenLastCalledWith({ windowId: 1, text: null });
    });

    it("the shortcut switches, and turns off on the focused group or outside any group", async () => {
      const { env, m } = await focused();
      await m.focus.toggleFocus(1, 6);
      expect(await m.focus.getFocus(1)).toMatchObject({ groupId: 6 });
      await m.focus.toggleFocus(1, 6);
      expect(await m.focus.getFocus(1)).toBeNull();
      await m.focus.setFocus(1, 6);
      await m.focus.toggleFocus(1, -1);
      expect(await m.focus.getFocus(1)).toBeNull();
      await m.focus.setFocus(1, 6);
      env.gone.add(6);
      expect(await m.focus.getFocus(1)).toBeNull();
    });
  });

  it("records the opener and the time, and keeps a branch in one piece when a tab closes", async () => {
    const env = makeBrowser();
    const m = await load(env);
    env.tabValues.set("5:seen", true);
    env.tabs.set(1, tab({ id: 1 }));
    const at = Date.now();
    const link = (id: number, sourceTabId: number) => {
      env.b.webNavigation.onCreatedNavigationTarget.fire({ tabId: id, sourceTabId, url: "https://b.example/" });
      open(env, { id, url: "https://b.example/" });
    };
    link(2, 1);
    link(3, 2);
    open(env, { id: 4, url: "about:newtab", openerTabId: 1 });
    open(env, { id: 5, url: "https://reopened.example/" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(await m.openers.loadOpeners()).toEqual({
      2: { openerId: 1, openedAt: at },
      3: { openerId: 2, openedAt: at },
      4: { openedAt: at },
    });
    env.tabs.delete(2);
    env.b.tabs.onRemoved.fire(2);
    await vi.advanceTimersByTimeAsync(10);
    expect(await m.openers.loadOpeners()).toEqual({ 3: { openerId: 1, openedAt: at }, 4: { openedAt: at } });
  });
});
