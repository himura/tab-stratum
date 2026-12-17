import { describe, expect, it } from "vitest";
import {
  groupFolderTitle,
  parseGroupFolderTitle,
  planGroupSnapshot,
  planRestore,
  planSessionSnapshot,
  planWindowSnapshot,
  snapshotName,
  type BmNode,
  type SnapGroup,
  type SnapTab,
} from "../src/background/snapshot-plan";

const t = (id: number, index: number, url: string, groupId = -1, pinned = false): SnapTab => ({
  id, index, url, title: `T${id}`, pinned, groupId,
});
const groups = new Map<number, SnapGroup>([
  [10, { id: 10, title: "調査", color: "blue", collapsed: false }],
  [11, { id: 11, title: "", color: "red", collapsed: true }],
]);
const exclude = [{ url: "about:*" }, { pinned: true }];

describe("snapshot plans", () => {
  it("names snapshots with time, label and device", () => {
    const d = new Date(2026, 10, 26, 9, 5);
    expect(snapshotName(d, "laptop", "Window")).toBe("2026-11-26 09:05 Window @laptop");
    expect(snapshotName(d, "")).toBe("2026-11-26 09:05");
  });

  it("window snapshot keeps tab order and nests groups", () => {
    const tabs = [t(1, 0, "https://pinned", -1, true), t(2, 1, "https://a"), t(3, 2, "https://b", 10), t(4, 3, "about:newtab", 10), t(5, 4, "https://c", 10), t(6, 5, "https://d", 11), t(7, 6, "https://e")];
    const p = planWindowSnapshot({ id: 1, tabs }, groups, exclude, "snap");
    expect(p.saved).toBe(5);
    expect(p.excluded.map((e) => e.url)).toEqual(["https://pinned", "about:newtab"]);
    expect(p.parentPath).toEqual(["Windows"]);
    const shape = p.folder.children.map((c) => (c.type === "bookmark" ? c.url : `${c.title}:${c.children.length}`));
    expect(shape).toEqual(["https://a", "[調査]:2", "[(無題)]:1", "https://e"]);
  });

  it("drops a group whose tabs are all excluded", () => {
    const p = planWindowSnapshot({ id: 1, tabs: [t(1, 0, "about:config", 10), t(2, 1, "https://a")] }, groups, exclude, "s");
    expect(p.folder.children).toHaveLength(1);
  });

  it("group snapshot goes under Groups/<title>", () => {
    const tabs = [t(1, 0, "https://a", 10), t(2, 1, "https://b"), t(3, 2, "https://c", 10)];
    const p = planGroupSnapshot(groups.get(10)!, tabs, exclude, "s");
    expect(p.parentPath).toEqual(["Groups", "調査"]);
    expect(p.folder.children.map((c) => (c.type === "bookmark" ? c.tabId : 0))).toEqual([1, 3]);
    expect(p.folder.group).toMatchObject({ color: "blue" });
  });

  it("session snapshot numbers non-empty windows", () => {
    const p = planSessionSnapshot([{ id: 1, tabs: [t(1, 0, "about:home")] }, { id: 2, tabs: [t(2, 0, "https://a")] }], groups, exclude, "s");
    expect(p.folder.children.map((c) => c.title)).toEqual(["Window 1"]);
  });

  it("group folder titles round-trip", () => {
    expect(parseGroupFolderTitle(groupFolderTitle("x"))).toBe("x");
    expect(parseGroupFolderTitle(groupFolderTitle(""))).toBe("");
    expect(parseGroupFolderTitle("plain")).toBeUndefined();
  });
});

describe("planRestore", () => {
  const bm = (id: string, url: string): BmNode => ({ id, title: id, url, type: "bookmark" });
  const folder = (id: string, title: string, children: BmNode[]): BmNode => ({ id, title, type: "folder", children });
  const noMeta = () => undefined;

  it("restores a window snapshot into the current window with groups", () => {
    const node = folder("w", "2026-11-26 Window", [bm("a", "https://a"), folder("g", "[調査]", [bm("b", "https://b")])]);
    const plan = planRestore(node, (id) => (id === "g" ? { kind: "groupInWindow", title: "調査", color: "blue" } : undefined));
    expect(plan.newWindows).toBe(false);
    expect(plan.windows[0]!.items).toEqual([
      { url: "https://a", title: "a" },
      { group: { title: "調査", color: "blue", collapsed: undefined }, tabs: [{ url: "https://b", title: "b" }] },
    ]);
  });

  it("restores a session snapshot into new windows, even without metadata", () => {
    const node = folder("s", "x", [folder("w1", "Window 1", [bm("a", "https://a")]), folder("w2", "Window 2", [bm("b", "https://b")])]);
    const plan = planRestore(node, noMeta);
    expect(plan.newWindows).toBe(true);
    expect(plan.windows).toHaveLength(2);
  });

  it("restores a synced group snapshot using its parent folder as the title", () => {
    const node = folder("g", "2026-11-26 10:00 @phone", [bm("a", "https://a"), bm("b", "https://b")]);
    const plan = planRestore(node, noMeta, "調査", "Groups");
    expect(plan.windows[0]!.items).toEqual([{ group: { title: "調査", color: undefined, collapsed: undefined }, tabs: expect.any(Array) }]);
  });

  it("treats any plain bookmark folder as tabs in the current window", () => {
    const plan = planRestore(folder("f", "Reading", [bm("a", "https://a")]), noMeta, "Other", "Root");
    expect(plan).toEqual({ windows: [{ items: [{ url: "https://a", title: "a" }] }], newWindows: false });
  });
});
