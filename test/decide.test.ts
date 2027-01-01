import { describe, expect, it } from "vitest";
import { decide, recheckFocused, type DecideInput, type TabInfo } from "../src/background/decide";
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
    it("leaves it when paused or not loaded", () => {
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
      expect(decide(input({ paused: true, signal: {}, tab: ext }))).toMatchObject({ ungroup: false });
      expect(decide(input({ signal: {}, tab: { ...ext, groupId: -1 } }))).toMatchObject({ ungroup: false });
    });
    it("still groups a link opened into about:blank by its target URL", () => {
      expect(decide(input({ signal: { sourceTabId: 1, targetUrl: "https://other.org/" }, tab: tab({ url: "about:blank" }) })).kind).toBe("create");
    });
  });
  describe("focused group", () => {
    const focus = (over: Partial<DecideInput>) => decide(input({ signal: {}, opener: undefined, focusGroupId: 8, ...over }));
    const skipAuth: Config = { ...config, grouping: { ...config.grouping, rules: [{ when: { focused: true, target: { host: "login.example" } }, action: "skip" }] } };
    it("takes in new tabs, until their URL is known", () => {
      const t = tab({ url: "about:newtab", fresh: true });
      expect(focus({ tab: t })).toMatchObject({ kind: "join", groupId: 8, provisional: true });
      expect(focus({ tab: t, signal: { openerTabId: 1 }, opener: opener() })).toMatchObject({ kind: "join", groupId: 8 });
      // Put into another group by its position: the focused group wins.
      expect(focus({ tab: { ...t, groupId: 5 } })).toMatchObject({ kind: "join", groupId: 8 });
      expect(recheckFocused(skipAuth, tab({ url: "https://login.example/" })).action).toBe("skip");
      expect(recheckFocused(skipAuth, tab({ url: "https://docs.example/" })).action).toBe("group");
    });
    it("takes in tabs from other applications unless a rule skips them", () => {
      const ext = tab({ url: "https://mail.example/", fresh: true });
      expect(focus({ tab: ext })).toMatchObject({ kind: "join", groupId: 8, provisional: false });
      const auth = { ...ext, url: "https://login.example/" };
      expect(focus({ tab: auth, config: skipAuth })).toMatchObject({ reason: "rule", ungroup: false });
      expect(focus({ tab: { ...auth, groupId: 8 }, config: skipAuth })).toMatchObject({ reason: "rule", ungroup: true });
    });
    it("leaves restored and pinned tabs, and everything while paused", () => {
      expect(focus({ tab: tab({ url: "https://restored.example/", groupId: 5 }) })).toMatchObject({ kind: "skip", ungroup: false });
      expect(focus({ tab: tab({ url: "https://a.example/", fresh: true, pinned: true }) }).kind).toBe("skip");
      expect(focus({ tab: tab({ url: "about:newtab", fresh: true }), paused: true })).toMatchObject({ reason: "paused" });
    });
    it("does not change where links go", () => {
      expect(decide(input({ focusGroupId: 8, opener: opener({ groupId: 7 }) }))).toMatchObject({ kind: "join", groupId: 7 });
      expect(decide(input({ focusGroupId: 8 })).kind).toBe("create");
      expect(decide(input({ focusGroupId: 8, opener: opener({ pinned: true }) }))).toMatchObject({ reason: "pinned-opener" });
      const signal = { sourceTabId: 1, targetUrl: "https://login.example/" };
      expect(decide(input({ config: skipAuth, signal, focusGroupId: 8, opener: opener({ groupId: 8 }) }))).toMatchObject({ reason: "rule" });
      expect(decide(input({ config: skipAuth, signal, focusGroupId: 8, opener: opener({ groupId: 7 }) }))).toMatchObject({ kind: "join" });
    });
  });
  it("default skip config leaves unmatched tabs alone", () => {
    const cfg: Config = { ...config, grouping: { ...config.grouping, default: "skip" } };
    expect(decide(input({ config: cfg }))).toMatchObject({ kind: "skip", reason: "rule" });
  });
});
