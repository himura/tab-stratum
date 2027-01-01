import { beforeEach, describe, expect, it, vi } from "vitest";

type Listener = (...a: any[]) => unknown;
const ev = () => ({ addListener: (_: Listener) => undefined });

/** A small in-memory Firefox: tabs, groups, bookmarks, storage and tab session values. */
function makeBrowser() {
  let nextId = 100;
  const tabs = new Map<number, any>();
  const groups = new Map<number, any>();
  const bm = new Map<string, any>([["unfiled_____", { id: "unfiled_____", title: "Other", children: [] as string[] }]]);
  const tabValues = new Map<string, unknown>();
  const stores = { local: {} as Record<string, unknown>, session: {} as Record<string, unknown> };
  const fail = { createUrl: undefined as string | undefined };

  const node = (id: string): any => {
    const n = bm.get(id);
    if (!n) throw new Error("no bookmark " + id);
    return n;
  };
  const view = (id: string, deep = false): any => {
    const n = node(id);
    const parent = n.parentId ? node(n.parentId) : undefined;
    return {
      id: n.id, title: n.title, parentId: n.parentId, ...(n.url ? { url: n.url, type: "bookmark" } : { type: "folder" }),
      index: parent ? parent.children.indexOf(id) : 0,
      ...(deep && !n.url ? { children: n.children.map((c: string) => view(c, true)) } : {}),
    };
  };
  const detach = (id: string) => {
    const p = node(node(id).parentId);
    p.children.splice(p.children.indexOf(id), 1);
  };
  const storage = (s: Record<string, unknown>) => ({
    get: async (k: string) => ({ [k]: s[k] === undefined ? undefined : structuredClone(s[k]) }),
    set: async (o: any) => void Object.assign(s, structuredClone(o)),
    remove: async (k: string) => void delete s[k],
  });
  const reindex = () => {
    for (const w of new Set([...tabs.values()].map((t) => t.windowId))) {
      [...tabs.values()].filter((t) => t.windowId === w).sort((a, b) => a.index - b.index).forEach((t, i) => (t.index = i));
    }
  };

  const b: any = {
    tabs: {
      onCreated: ev(), onUpdated: ev(), onRemoved: ev(),
      get: async (id: number) => ({ ...tabs.get(id) }),
      query: async () => [...tabs.values()].map((t) => ({ ...t })),
      create: vi.fn(async (p: any) => {
        const id = nextId++;
        const t = { id, windowId: p.windowId, index: 1000 + id, url: p.url ?? "about:newtab", title: p.title ?? "", pinned: false, groupId: -1, discarded: !!p.discarded };
        tabs.set(id, t);
        reindex();
        return { ...t };
      }),
      remove: vi.fn(async (ids: number[]) => {
        for (const id of ids) tabs.delete(id);
        for (const g of [...groups.keys()]) if (![...tabs.values()].some((t) => t.groupId === g)) groups.delete(g);
        reindex();
      }),
      group: vi.fn(async (p: any) => {
        let gid = p.groupId;
        if (gid === undefined) {
          gid = nextId++;
          groups.set(gid, { id: gid, windowId: p.createProperties.windowId, title: "", color: "grey", collapsed: false });
        }
        for (const id of p.tabIds) tabs.get(id).groupId = gid;
        return gid;
      }),
      ungroup: vi.fn(async () => undefined),
      update: vi.fn(async () => ({})),
    },
    tabGroups: {
      query: async () => [...groups.values()].map((g) => ({ ...g })),
      get: async (id: number) => ({ ...groups.get(id) }),
      update: vi.fn(async (id: number, p: any) => Object.assign(groups.get(id), p)),
    },
    windows: {
      getAll: async () => [...new Set([...tabs.values()].map((t) => t.windowId))].map((id) => ({ id, incognito: false, tabs: [...tabs.values()].filter((t) => t.windowId === id).map((t) => ({ ...t })) })),
      getLastFocused: async () => ({ id: 1 }),
      get: async (id: number) => { if (![...tabs.values()].some((t) => t.windowId === id)) throw new Error("no window"); return { id }; },
      update: vi.fn(async () => ({})),
    },
    bookmarks: {
      getChildren: async (id: string) => node(id).children.map((c: string) => view(c)),
      get: async (id: string) => [view(id)],
      getSubTree: async (id: string) => [view(id, true)],
      create: vi.fn(async (p: any) => {
        if (p.url && p.url === fail.createUrl) return view(p.parentId); // silently lost
        const id = "b" + nextId++;
        bm.set(id, { id, title: p.title ?? "", parentId: p.parentId, ...(p.url ? { url: p.url } : { children: [] }) });
        const kids = node(p.parentId).children;
        kids.splice(p.index ?? kids.length, 0, id);
        return view(id);
      }),
      update: vi.fn(async (id: string, p: any) => Object.assign(node(id), p)),
      move: vi.fn(async (id: string, p: any) => {
        detach(id);
        node(id).parentId = p.parentId;
        const kids = node(p.parentId).children;
        kids.splice(p.index ?? kids.length, 0, id);
      }),
      remove: vi.fn(async (id: string) => { detach(id); bm.delete(id); }),
      removeTree: vi.fn(async (id: string) => { detach(id); bm.delete(id); }),
    },
    sessions: {
      setTabValue: async (id: number, k: string, v: unknown) => void tabValues.set(`${id}:${k}`, v),
      getTabValue: async (id: number, k: string) => tabValues.get(`${id}:${k}`),
      removeTabValue: async (id: number, k: string) => void tabValues.delete(`${id}:${k}`),
    },
    webNavigation: { onCreatedNavigationTarget: ev() },
    runtime: { onStartup: ev(), onInstalled: ev() },
    storage: { local: storage(stores.local), session: storage(stores.session) },
  };

  const addTab = (id: number, url: string, groupId = -1, over: any = {}) =>
    tabs.set(id, { id, windowId: 1, index: tabs.size, url, title: `T${id}`, pinned: false, groupId, discarded: false, ...over });
  const addGroup = (id: number, title: string, windowId = 1) => groups.set(id, { id, windowId, title, color: "blue", collapsed: false });
  /** Titles and URLs under a path like "Tab Stratum/Projects/調査". */
  const folder = (path: string): any => {
    let id = "unfiled_____";
    for (const name of path.split("/")) {
      id = node(id).children.find((c: string) => node(c).title === name && !node(c).url);
      if (!id) return undefined;
    }
    return node(id);
  };
  const urls = (path: string) => folder(path)?.children.map((c: string) => node(c).url ?? `[${node(c).title}]`);
  return { b, tabs, groups, bm, stores, fail, addTab, addGroup, folder, urls, tabValues };
}

type Env = ReturnType<typeof makeBrowser>;
let env: Env;
let p: typeof import("../src/background/projects");

async function load(e: Env) {
  (globalThis as any).browser = e.b;
  vi.resetModules();
  return import("../src/background/projects");
}

const opts = (over: Partial<{ skipTabIds: number[]; close: boolean; done: boolean }> = {}) => ({ skipTabIds: [], close: true, done: false, ...over });
const R = "Tab Stratum";

beforeEach(async () => {
  env = makeBrowser();
  env.addTab(1, "https://a/", 10);
  env.addTab(2, "https://b/", 10);
  env.addTab(3, "https://free/");
  env.addTab(4, "about:newtab");
  env.addGroup(10, "調査");
  p = await load(env);
});

describe("tidy", () => {
  it("writes nothing to bookmarks until the user tidies", async () => {
    await p.previewTidy({ kind: "all" });
    await p.listProjects();
    expect(env.bm.size).toBe(1);
  });

  it("saves a group as a project, verifies, then closes its tabs", async () => {
    const r = await p.tidy({ kind: "group", groupId: 10 }, opts());
    expect(r).toMatchObject({ saved: 2, closed: 2, projects: 1, canUndo: true });
    expect(env.urls(`${R}/Projects/調査`)).toEqual(["https://a/", "https://b/"]);
    expect([...env.tabs.keys()]).toEqual([3, 4]);
    const list = await p.listProjects();
    expect(list.projects.map((x) => [x.title, x.open, x.items.length])).toEqual([["調査", false, 2]]);
  });

  it("ends the focus on a group that was tidied away, but not on one that was only saved", async () => {
    const { setFocus, getFocus } = await import("../src/background/focus");
    await setFocus(1, 10);
    await p.tidy({ kind: "group", groupId: 10 }, opts({ close: false }));
    expect(await getFocus(1)).toMatchObject({ groupId: 10 });
    await p.tidy({ kind: "group", groupId: 10 }, opts({ skipTabIds: [2] }));
    expect(env.groups.has(10)).toBe(true);
    expect(await getFocus(1)).toBeNull();
  });

  it("closes nothing when a bookmark did not get written", async () => {
    env.fail.createUrl = "https://b/";
    await expect(p.tidy({ kind: "all" }, opts())).rejects.toThrow(/保存できませんでした/);
    expect(env.tabs.size).toBe(4);
    expect(env.b.tabs.remove).not.toHaveBeenCalled();
    // The folder made for the failed project is not left behind.
    expect(env.folder(`${R}/Projects/調査`)).toBeUndefined();
  });

  it("when a later target fails, keeps what was saved and drops the half-made Unsorted folder", async () => {
    env.fail.createUrl = "https://free/";
    await expect(p.tidy({ kind: "all" }, opts())).rejects.toThrow(/保存できませんでした/);
    expect(env.tabs.size).toBe(4);
    expect(env.urls(`${R}/Projects/調査`)).toEqual(["https://a/", "https://b/"]);
    expect(env.folder(`${R}/Unsorted`).children).toEqual([]);
    // The saved group is bound, so a retry updates the same folder.
    expect((await p.listProjects()).projects.map((x) => [x.title, x.open])).toEqual([["調査", true]]);
  });

  it("keeps the history of a project it updated before a later target failed", async () => {
    await p.tidy({ kind: "group", groupId: 10 }, opts({ close: false }));
    const folderId = env.folder(`${R}/Projects/調査`).id;
    env.tabs.delete(1);
    env.fail.createUrl = "https://free/";
    await expect(p.tidy({ kind: "all" }, opts())).rejects.toThrow(/保存できませんでした/);
    expect(env.urls(`${R}/Projects/調査`)).toEqual(["https://b/"]);
    const history = (env.stores.local.projects as any)[folderId].history;
    expect(history[0].items.map((i: any) => i.url)).toEqual(["https://a/", "https://b/"]);
  });

  it("puts ungrouped tabs into Unsorted, leaves excluded tabs open, and keeps the window alive", async () => {
    env.tabs.delete(4);
    const r = await p.tidy({ kind: "all" }, opts());
    expect(r).toMatchObject({ saved: 3, closed: 3 });
    const unsorted = env.folder(`${R}/Unsorted`).children.map((c: string) => env.bm.get(c));
    expect(unsorted).toHaveLength(1);
    expect(unsorted[0].children.map((c: string) => env.bm.get(c).url)).toEqual(["https://free/"]);
    // A fresh tab was opened so the window did not close.
    expect([...env.tabs.values()].map((t) => t.url)).toEqual(["about:newtab"]);
  });

  it("keeps a tab the exclude rules match", async () => {
    await p.tidy({ kind: "window", windowId: 1 }, opts());
    expect([...env.tabs.keys()]).toEqual([4]);
  });

  it("saving without closing keeps the tabs and marks the group as the project", async () => {
    const r = await p.tidy({ kind: "group", groupId: 10 }, opts({ close: false }));
    expect(r).toMatchObject({ saved: 2, closed: 0, canUndo: false });
    expect(env.tabs.size).toBe(4);
    expect((await p.listProjects()).projects[0]!.open).toBe(true);
  });

  it("updates the same folder by difference on the next tidy", async () => {
    await p.tidy({ kind: "group", groupId: 10 }, opts({ close: false }));
    const folderId = env.folder(`${R}/Projects/調査`).id;
    const keptBookmark = env.folder(`${R}/Projects/調査`).children[1];
    env.tabs.delete(1);
    env.addTab(5, "https://c/", 10);
    env.groups.get(10).title = "調査 2";
    env.b.bookmarks.create.mockClear();
    await p.tidy({ kind: "group", groupId: 10 }, opts());
    const f = env.folder(`${R}/Projects/調査 2`);
    expect(f.id).toBe(folderId);
    expect(env.urls(`${R}/Projects/調査 2`)).toEqual(["https://b/", "https://c/"]);
    expect(f.children[0]).toBe(keptBookmark);
    expect(env.b.bookmarks.create).toHaveBeenCalledTimes(1);
    const history = (env.stores.local.projects as any)[folderId].history;
    expect(history[0].items.map((i: any) => i.url)).toEqual(["https://a/", "https://b/"]);
  });

  it("finds the project again after a restart from the marks on the tabs", async () => {
    await p.tidy({ kind: "group", groupId: 10 }, opts({ close: false }));
    const folderId = env.folder(`${R}/Projects/調査`).id;
    // Restart: session storage is gone and the group has a new id.
    delete env.stores.session.projectGroups;
    env.groups.set(77, { ...env.groups.get(10), id: 77 });
    env.groups.delete(10);
    for (const t of env.tabs.values()) if (t.groupId === 10) t.groupId = 77;
    p = await load(env);
    const preview = await p.previewTidy({ kind: "group", groupId: 77 });
    expect(preview.targets[0]!.projectId).toBe(folderId);
  });

  it("does not match projects by title", async () => {
    await p.tidy({ kind: "group", groupId: 10 }, opts());
    env.addTab(6, "https://other/", 11);
    env.addGroup(11, "調査");
    await p.tidy({ kind: "group", groupId: 11 }, opts());
    const titles = env.folder(`${R}/Projects`).children.map((c: string) => env.bm.get(c).title);
    expect(titles).toEqual(["調査", "調査"]);
  });

  it("skips unticked tabs, and then no longer removes bookmarks that are not open", async () => {
    await p.tidy({ kind: "group", groupId: 10 }, opts({ skipTabIds: [2] }));
    expect(env.urls(`${R}/Projects/調査`)).toEqual(["https://a/"]);
    expect([...env.tabs.keys()]).toEqual([2, 3, 4]);
    // Tab 2 is still in the group; tidying it adds to the folder instead of replacing it.
    await p.tidy({ kind: "group", groupId: 10 }, opts());
    expect(env.urls(`${R}/Projects/調査`)).toEqual(["https://b/", "https://a/"]);
  });

  it("done moves the folder to Done, and undo brings tabs and folder back", async () => {
    await p.tidy({ kind: "group", groupId: 10 }, opts({ done: true }));
    expect(env.urls(`${R}/Done/調査`)).toEqual(["https://a/", "https://b/"]);
    expect(await p.canUndoTidy()).toBe(true);
    const r = await p.undoTidy();
    expect(r.opened).toBe(2);
    expect(env.urls(`${R}/Projects/調査`)).toEqual(["https://a/", "https://b/"]);
    const reopened = [...env.tabs.values()].filter((t) => t.groupId !== -1);
    expect(reopened.map((t) => t.url)).toEqual(["https://a/", "https://b/"]);
    expect([...env.groups.values()].map((g) => [g.title, g.color])).toEqual([["調査", "blue"]]);
    expect(await p.canUndoTidy()).toBe(false);
    expect((await p.listProjects()).projects[0]!.open).toBe(true);
  });

  it("undo of unsorted tabs reopens them and drops the folder it made", async () => {
    env.tabs.delete(1); env.tabs.delete(2); env.groups.delete(10);
    await p.tidy({ kind: "all" }, opts());
    await p.undoTidy();
    expect(env.folder(`${R}/Unsorted`).children).toEqual([]);
    expect([...env.tabs.values()].map((t) => t.url)).toContain("https://free/");
  });
});

describe("restore", () => {
  beforeEach(async () => {
    await p.tidy({ kind: "group", groupId: 10 }, opts());
  });
  const projectId = () => env.folder(`${R}/Projects/調査`).id;

  it("opens the project as a named, coloured group of discarded tabs", async () => {
    const r = await p.restore(projectId());
    expect(r).toEqual({ opened: 2, failed: 0, focused: false });
    const g = [...env.groups.values()][0];
    expect(g).toMatchObject({ title: "調査", color: "blue" });
    expect([...env.tabs.values()].filter((t) => t.groupId === g.id).map((t) => [t.url, t.discarded])).toEqual([["https://a/", true], ["https://b/", true]]);
    expect(env.folder(`${R}/Projects/調査`)).toBeDefined();
  });

  it("brings an open project to the front instead of opening it twice", async () => {
    await p.restore(projectId());
    const count = env.tabs.size;
    const r = await p.restore(projectId());
    expect(r).toEqual({ opened: 0, failed: 0, focused: true });
    expect(env.tabs.size).toBe(count);
    expect(env.b.tabs.update).toHaveBeenCalled();
  });

  it("after a partial restore, tidying adds without removing the rest", async () => {
    await p.restore(projectId(), ["https://b/"]);
    const gid = [...env.groups.keys()][0]!;
    env.addTab(9, "https://new/", gid);
    await p.tidy({ kind: "group", groupId: gid }, opts());
    expect(env.urls(`${R}/Projects/調査`)).toEqual(["https://b/", "https://new/", "https://a/"]);
  });

  it("after a full restore, tidying removes what was closed", async () => {
    await p.restore(projectId());
    const gid = [...env.groups.keys()][0]!;
    const a = [...env.tabs.values()].find((t) => t.url === "https://a/")!;
    env.tabs.delete(a.id);
    await p.tidy({ kind: "group", groupId: gid }, opts());
    expect(env.urls(`${R}/Projects/調査`)).toEqual(["https://b/"]);
  });

  it("never removes bookmarks from a folder outside the root, even after a full restore", async () => {
    const mine = (await env.b.bookmarks.create({ parentId: "unfiled_____", title: "My links" })).id;
    await env.b.bookmarks.create({ parentId: mine, url: "https://x/", title: "X" });
    await env.b.bookmarks.create({ parentId: mine, url: "https://y/", title: "Y" });
    await p.restore(mine);
    const x = [...env.tabs.values()].find((t) => t.url === "https://x/")!;
    env.tabs.delete(x.id);
    env.addTab(50, "https://z/", x.groupId);
    await p.tidy({ kind: "group", groupId: x.groupId }, opts());
    expect(env.urls("My links")).toEqual(["https://y/", "https://z/", "https://x/"]);
  });

  it("restoring a done project moves it back to Projects", async () => {
    await p.restore(projectId());
    await p.tidy({ kind: "group", groupId: [...env.groups.keys()][0]! }, opts({ done: true }));
    await p.restore(env.folder(`${R}/Done/調査`).id);
    expect(env.folder(`${R}/Done`).children).toEqual([]);
    expect(env.folder(`${R}/Projects/調査`)).toBeDefined();
  });
});
