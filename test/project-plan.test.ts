import { describe, expect, it } from "vitest";
import {
  applySkips,
  majority,
  missingFromFolder,
  planFolderUpdate,
  planTargets,
  pushHistory,
  unsortedName,
  type FolderChild,
  type FolderStep,
  type Item,
  type OpenGroup,
  type OpenTab,
} from "../src/background/project-plan";

const t = (id: number, index: number, url: string, groupId = -1, over: Partial<OpenTab> = {}): OpenTab => ({
  id, windowId: 1, index, url, title: `T${id}`, pinned: false, groupId, ...over,
});
const groups: OpenGroup[] = [
  { id: 10, windowId: 1, title: "調査", color: "blue", collapsed: false },
  { id: 11, windowId: 2, title: "旅行", color: "red", collapsed: true },
];
const exclude = [{ url: "about:*" }, { pinned: true }];

describe("planTargets", () => {
  const tabs = [
    t(1, 0, "https://pinned", -1, { pinned: true }),
    t(2, 1, "https://a"),
    t(3, 2, "https://b", 10),
    t(4, 3, "about:newtab", 10),
    t(5, 4, "https://c", 10),
    t(6, 0, "https://d", 11, { windowId: 2 }),
    t(7, 1, "https://e", -1, { windowId: 2 }),
  ];

  it("group scope covers only that group", () => {
    const [g, ...rest] = planTargets(tabs, groups, { kind: "group", groupId: 10 }, exclude);
    expect(rest).toEqual([]);
    expect(g).toMatchObject({ key: "g:10", kind: "group", title: "調査", color: "blue" });
    expect(g!.tabs.map((x) => x.id)).toEqual([3, 5]);
    expect(g!.excluded.map((x) => x.url)).toEqual(["about:newtab"]);
    expect(g!.openUrls).toEqual(["https://b", "about:newtab", "https://c"]);
  });

  it("window scope adds that window's ungrouped tabs, groups first", () => {
    const targets = planTargets(tabs, groups, { kind: "window", windowId: 1 }, exclude);
    expect(targets.map((x) => x.key)).toEqual(["g:10", "unsorted"]);
    expect(targets[1]!.tabs.map((x) => x.id)).toEqual([2]);
    expect(targets[1]!.excluded.map((x) => x.url)).toEqual(["https://pinned"]);
  });

  it("all scope covers every window and carries the project of a group", () => {
    const targets = planTargets(tabs, groups, { kind: "all" }, exclude, (id) => (id === 11 ? "folder-x" : undefined));
    expect(targets.map((x) => x.key)).toEqual(["g:10", "g:11", "unsorted"]);
    expect(targets[1]!.projectId).toBe("folder-x");
    expect(targets[0]!.projectId).toBeUndefined();
    expect(targets[2]!.tabs.map((x) => x.id)).toEqual([2, 7]);
  });

  it("applySkips drops unticked tabs and empty targets", () => {
    const targets = planTargets(tabs, groups, { kind: "all" }, exclude);
    const left = applySkips(targets, [6, 3]);
    expect(left.map((x) => x.key)).toEqual(["g:10", "unsorted"]);
    expect(left[0]!.tabs.map((x) => x.id)).toEqual([5]);
  });
});

/** Apply steps the way the bookmarks API would, to check the plan end to end. */
function run(existing: FolderChild[], steps: FolderStep[]): FolderChild[] {
  const list = existing.map((c) => ({ ...c }));
  let n = 0;
  for (const s of steps) {
    if (s.op === "remove") list.splice(list.findIndex((c) => c.id === s.id), 1);
    else if (s.op === "retitle") list.find((c) => c.id === s.id)!.title = s.title;
    else if (s.op === "create") list.splice(s.index, 0, { id: `new${++n}`, url: s.url, title: s.title });
    else {
      const [c] = list.splice(list.findIndex((x) => x.id === s.id), 1);
      list.splice(s.index, 0, c!);
    }
  }
  return list;
}
const bm = (id: string, url: string, title = id): FolderChild => ({ id, url, title });
const it_ = (url: string, title = url): Item => ({ url, title });

describe("planFolderUpdate", () => {
  it("does nothing when the folder already matches", () => {
    const existing = [bm("1", "https://a", "A"), bm("2", "https://b", "B")];
    const u = planFolderUpdate(existing, [it_("https://a", "A"), it_("https://b", "B")], { removeMissing: true });
    expect(u).toEqual({ steps: [], changesContent: false });
  });

  it("adds, removes, reorders and retitles with the fewest steps", () => {
    const existing = [bm("1", "https://a"), bm("2", "https://b"), bm("3", "https://c"), { id: "sub", title: "子" }];
    const desired = [it_("https://c", "3"), it_("https://new"), it_("https://a", "A!")];
    const u = planFolderUpdate(existing, desired, { removeMissing: true });
    expect(u.changesContent).toBe(true);
    expect(u.steps.filter((s) => s.op === "remove")).toEqual([{ op: "remove", id: "2" }]);
    const after = run(existing, u.steps);
    expect(after.map((c) => c.url ?? c.title)).toEqual(["https://c", "https://new", "https://a", "子"]);
    expect(after.find((c) => c.id === "1")!.title).toBe("A!");
    expect(after.map((c) => c.id)).toContain("3");
  });

  it("keeps bookmarks that are not open when the project was only partly open", () => {
    const existing = [bm("1", "https://a"), bm("2", "https://b"), bm("3", "https://c")];
    const u = planFolderUpdate(existing, [it_("https://b", "2"), it_("https://x")], { removeMissing: false });
    expect(u.steps.some((s) => s.op === "remove")).toBe(false);
    expect(run(existing, u.steps).map((c) => c.url)).toEqual(["https://b", "https://x", "https://a", "https://c"]);
  });

  it("does not remove the bookmark of a tab that is open but was not saved", () => {
    const existing = [bm("1", "https://a"), bm("2", "https://kept-open")];
    const u = planFolderUpdate(existing, [it_("https://a", "1")], { removeMissing: true, openUrls: ["https://a", "https://kept-open"] });
    expect(u.steps).toEqual([]);
  });

  it("handles duplicate URLs one bookmark per tab", () => {
    const existing = [bm("1", "https://a")];
    const u = planFolderUpdate(existing, [it_("https://a", "1"), it_("https://a", "again")], { removeMissing: true });
    expect(run(existing, u.steps).map((c) => c.title)).toEqual(["1", "again"]);
  });
});

describe("missingFromFolder", () => {
  it("is empty when every tab is in the folder, counting duplicates", () => {
    const kids = [bm("1", "https://a"), bm("2", "https://a"), bm("3", "https://b"), { id: "f", title: "sub" }];
    expect(missingFromFolder(kids, [it_("https://a"), it_("https://b"), it_("https://a")])).toEqual([]);
    expect(missingFromFolder(kids, [it_("https://a"), it_("https://a"), it_("https://a"), it_("https://z")])).toEqual(["https://a", "https://z"]);
  });
});

describe("helpers", () => {
  it("majority ignores unmarked tabs", () => {
    expect(majority([undefined, "x", "y", "y", undefined])).toBe("y");
    expect(majority([undefined])).toBeUndefined();
    expect(majority(["a", "b"])).toBe("a");
  });
  it("history keeps the newest entries", () => {
    const h = pushHistory([{ at: 1, items: [] }, { at: 0, items: [] }], { at: 2, items: [] }, 2);
    expect(h.map((e) => e.at)).toEqual([2, 1]);
    expect(pushHistory(h, { at: 3, items: [] }, 0)).toEqual([]);
  });
  it("names unsorted folders with time and device", () => {
    const d = new Date(2026, 11, 29, 9, 5);
    expect(unsortedName(d, "laptop")).toBe("2026-12-29 09:05 @laptop");
    expect(unsortedName(d, "")).toBe("2026-12-29 09:05");
  });
});
