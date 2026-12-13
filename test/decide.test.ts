import { describe, expect, it } from "vitest";
import { decide, type DecideInput, type TabInfo } from "../src/background/decide";
import { DEFAULT_CONFIG } from "../src/rules/config";
import type { Config } from "../src/rules/types";

const tab = (over: Partial<TabInfo> = {}): TabInfo => ({
  id: 2, url: "about:blank", windowId: 1, groupId: -1, pinned: false, cookieStoreId: "firefox-default", ...over,
});
const opener = (over: Partial<TabInfo> = {}): TabInfo =>
  tab({ id: 1, url: "https://www.example.com/page", title: "Example", ...over });

const config: Config = { ...DEFAULT_CONFIG, grouping: { ...DEFAULT_CONFIG.grouping, rules: [] } };

const input = (over: Partial<DecideInput> = {}): DecideInput => ({
  config,
  paused: false,
  tab: tab(),
  signal: { sourceTabId: 1, targetUrl: "https://other.org/" },
  opener: opener(),
  optedOut: new Set(),
  ...over,
});

describe("decide", () => {
  it("creates a group with the opener when the opener is not grouped", () => {
    expect(decide(input())).toMatchObject({ kind: "create", openerTabId: 1, title: "example.com" });
  });
  it("joins the opener's group", () => {
    expect(decide(input({ opener: opener({ groupId: 7 }) }))).toMatchObject({ kind: "join", groupId: 7 });
  });
  it("skips tabs with no opener (Ctrl+T, external apps)", () => {
    expect(decide(input({ signal: {} }))).toMatchObject({ kind: "skip", reason: "no-opener", ungroup: false });
  });
  it("skips a new tab page that only has openerTabId", () => {
    const d = decide(input({ signal: { openerTabId: 1 }, tab: tab({ url: "about:newtab" }) }));
    expect(d).toMatchObject({ kind: "skip", reason: "new-tab-page" });
  });
  it("groups an openerTabId-only tab once it has a real URL", () => {
    const d = decide(input({ signal: { openerTabId: 1 }, tab: tab({ url: "https://other.org/" }) }));
    expect(d.kind).toBe("create");
  });
  it("uses the navigation target URL for the rules", () => {
    const cfg: Config = {
      ...config,
      grouping: { ...config.grouping, rules: [{ when: { target: { host: "other.org" } }, action: "skip" }] },
    };
    expect(decide(input({ config: cfg }))).toMatchObject({ kind: "skip", reason: "rule", ungroup: false });
    // A skipped tab that ended up inside a group by position is taken out.
    expect(decide(input({ config: cfg, tab: tab({ groupId: 4 }) }))).toMatchObject({ ungroup: true });
  });
  it("respects pause, disable, opt-out, windows and pinned openers", () => {
    expect(decide(input({ paused: true }))).toMatchObject({ reason: "paused" });
    expect(decide(input({ config: { ...config, grouping: { ...config.grouping, enabled: false } } }))).toMatchObject({ reason: "disabled" });
    expect(decide(input({ optedOut: new Set([1]) }))).toMatchObject({ reason: "opener-opted-out" });
    expect(decide(input({ opener: opener({ windowId: 9 }) }))).toMatchObject({ reason: "different-window" });
    expect(decide(input({ opener: opener({ pinned: true }) }))).toMatchObject({ reason: "pinned-opener" });
    expect(decide(input({ opener: opener({ pinned: true, groupId: 3 }) }))).toMatchObject({ kind: "join" });
    expect(decide(input({ opener: undefined }))).toMatchObject({ reason: "opener-gone" });
  });
  describe("new tab page inside a group (browser.tabs.insertAfterCurrent)", () => {
    const newTab = (over: Partial<TabInfo> = {}) => tab({ url: "about:newtab", groupId: 5, ...over });
    it("takes a Ctrl+T tab out of the group, with or without openerTabId", () => {
      expect(decide(input({ signal: {}, tab: newTab(), opener: undefined }))).toMatchObject({ kind: "skip", reason: "no-opener", ungroup: true });
      expect(decide(input({ signal: { openerTabId: 1 }, tab: newTab() }))).toMatchObject({ kind: "skip", reason: "new-tab-page", ungroup: true });
      expect(decide(input({ signal: { openerTabId: 1 }, tab: newTab({ url: "about:home" }) }))).toMatchObject({ ungroup: true });
    });
    it("leaves it when configured, paused, disabled or not loaded", () => {
      const keep: Config = { ...config, grouping: { ...config.grouping, keepNewTabsInGroup: true } };
      expect(decide(input({ config: keep, signal: {}, tab: newTab() }))).toMatchObject({ ungroup: false });
      expect(decide(input({ paused: true, signal: {}, tab: newTab() }))).toMatchObject({ reason: "paused", ungroup: false });
      expect(decide(input({ signal: {}, tab: newTab({ discarded: true }) }))).toMatchObject({ ungroup: false });
    });
    it("does not touch grouped tabs with a real URL and no opener that were restored (session restore, undo close)", () => {
      expect(decide(input({ signal: {}, tab: newTab({ url: "https://restored.example/" }) }))).toMatchObject({ reason: "no-opener", ungroup: false });
      expect(decide(input({ signal: {}, tab: newTab({ url: "https://restored.example/", fresh: false }) }))).toMatchObject({ ungroup: false });
    });
    it("takes a fresh tab opened from another application out of the group", () => {
      const ext = newTab({ url: "https://from-mail.example/", fresh: true });
      expect(decide(input({ signal: {}, tab: ext, opener: undefined }))).toMatchObject({ reason: "no-opener", ungroup: true });
      const keep: Config = { ...config, grouping: { ...config.grouping, keepNewTabsInGroup: true } };
      expect(decide(input({ config: keep, signal: {}, tab: ext }))).toMatchObject({ ungroup: false });
      expect(decide(input({ paused: true, signal: {}, tab: ext }))).toMatchObject({ ungroup: false });
      expect(decide(input({ signal: {}, tab: { ...ext, groupId: -1 } }))).toMatchObject({ ungroup: false });
    });
    it("still groups a link opened into about:blank by its target URL", () => {
      expect(decide(input({ signal: { sourceTabId: 1, targetUrl: "https://other.org/" }, tab: tab({ url: "about:blank" }) })).kind).toBe("create");
    });
  });
  it("default skip config leaves unmatched tabs alone", () => {
    const cfg: Config = { ...config, grouping: { ...config.grouping, default: "skip" } };
    expect(decide(input({ config: cfg }))).toMatchObject({ kind: "skip", reason: "rule" });
  });
});
