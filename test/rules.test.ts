import { describe, expect, it } from "vitest";
import { compilePattern, hostMatches, searchQueryOf, siteOf } from "../src/rules/match";
import { evaluateGrouping, expandTitle, isExcludedFromTidy } from "../src/rules/engine";
import { ConfigError, DEFAULT_CONFIG, parseConfig } from "../src/rules/config";
import type { Config, GroupingContext } from "../src/rules/types";

const ctx = (target: string, opener: string, extra: Partial<GroupingContext> = {}): GroupingContext => ({
  target: { url: target },
  opener: { url: opener, title: "Opener title" },
  opened: "link",
  focused: false,
  ...extra,
});

const withRules = (rules: Config["grouping"]["rules"], def: "group" | "skip" = "group"): Config => ({
  ...DEFAULT_CONFIG,
  grouping: { ...DEFAULT_CONFIG.grouping, default: def, rules },
});

describe("patterns", () => {
  it("globs match the whole string, case-insensitively", () => {
    expect(compilePattern("about:*").test("about:newtab")).toBe(true);
    expect(compilePattern("about:*").test("https://x/about:")).toBe(false);
    expect(compilePattern("https://EXAMPLE.com/*").test("https://example.com/a")).toBe(true);
  });
  it("/.../ is a regular expression", () => {
    expect(compilePattern("/^https:\\/\\/a\\.b\\//").test("https://a.b/x")).toBe(true);
  });
  it("*.host also matches the bare host", () => {
    expect(hostMatches("youtube.com", "*.youtube.com")).toBe(true);
    expect(hostMatches("m.youtube.com", "*.youtube.com")).toBe(true);
    expect(hostMatches("notyoutube.com", "*.youtube.com")).toBe(false);
  });
  it("approximates the registrable domain", () => {
    expect(siteOf("https://a.b.example.com/")).toBe("example.com");
    expect(siteOf("https://www.example.co.jp/")).toBe("example.co.jp");
    expect(siteOf("https://foo.github.io/")).toBe("github.io");
    expect(siteOf("http://127.0.0.1:8080/")).toBe("127.0.0.1");
  });
  it("reads search terms", () => {
    expect(searchQueryOf("https://www.google.com/search?q=firefox+tab+groups")).toBe("firefox tab groups");
    expect(searchQueryOf("https://example.com/")).toBe("");
  });
});

describe("evaluateGrouping", () => {
  it("falls back to the default action (group) with the opener host as title", () => {
    const v = evaluateGrouping(withRules([]), ctx("https://b.com/", "https://www.a.com/x"));
    expect(v).toEqual({ action: "group", title: "a.com", decidedBy: "default" });
  });
  it("first matching rule wins", () => {
    const cfg = withRules([
      { name: "yt", when: { target: { host: "*.youtube.com" } }, action: "skip" },
      { name: "all", when: {}, action: "group" },
    ]);
    expect(evaluateGrouping(cfg, ctx("https://www.youtube.com/watch", "https://a.com")).decidedBy).toBe("yt");
    expect(evaluateGrouping(cfg, ctx("https://b.com", "https://a.com")).decidedBy).toBe("all");
  });
  it("sameSite and sameContainer", () => {
    const cfg = withRules([{ when: { sameSite: false }, action: "skip" }]);
    expect(evaluateGrouping(cfg, ctx("https://docs.a.com/", "https://www.a.com/")).action).toBe("group");
    expect(evaluateGrouping(cfg, ctx("https://b.com/", "https://www.a.com/")).action).toBe("skip");
    const c2 = withRules([{ when: { sameContainer: false }, action: "skip" }]);
    const v = evaluateGrouping(c2, {
      target: { url: "https://b.com", cookieStoreId: "firefox-container-1" },
      opener: { url: "https://a.com", cookieStoreId: "firefox-default" },
      opened: "link",
      focused: false,
    });
    expect(v.action).toBe("skip");
  });
  it("openerGroup conditions", () => {
    const cfg = withRules([{ when: { openerGroup: { title: "Work*" } }, action: "skip" }]);
    expect(evaluateGrouping(cfg, ctx("https://b", "https://a", { openerGroup: { title: "Work stuff", color: "blue" } })).action).toBe("skip");
    expect(evaluateGrouping(cfg, ctx("https://b", "https://a")).action).toBe("group");
  });
  it("opened and focused conditions", () => {
    const auth = withRules([{ name: "auth", when: { focused: true, target: { host: "login.example" } }, action: "skip" }]);
    expect(evaluateGrouping(auth, ctx("https://login.example/", "https://a", { focused: true })).action).toBe("skip");
    expect(evaluateGrouping(auth, ctx("https://login.example/", "https://a")).action).toBe("group");
    const byOpened = withRules([{ when: { opened: ["newtab", "external"] }, action: "skip" }]);
    expect(evaluateGrouping(byOpened, ctx("https://b", "https://a")).action).toBe("group");
    expect(evaluateGrouping(byOpened, { target: { url: "https://b" }, opened: "external", focused: true }).action).toBe("skip");
  });
  it("without an opener, conditions about the opener never match and default: skip does not apply", () => {
    const c: GroupingContext = { target: { url: "https://b" }, opened: "external", focused: true };
    for (const when of [{ sameSite: false }, { sameContainer: false }, { openerGroup: { grouped: false } }, { opener: { host: "*" } }]) {
      expect(evaluateGrouping(withRules([{ when, action: "skip" }], "skip"), c)).toMatchObject({ action: "group", decidedBy: "focus" });
    }
    expect(evaluateGrouping(withRules([{ when: {}, action: "skip" }]), c).action).toBe("skip");
  });
  it("expands title templates and falls back to the host", () => {
    const c = ctx("https://b.com", "https://www.google.com/search?q=tab%20groups");
    expect(expandTitle("{opener.query}", c)).toBe("tab groups");
    expect(expandTitle("{opener.query}", ctx("https://b", "https://www.google.com/"))).toBe("google.com");
    expect(expandTitle("{unknown}", c)).toBe("{unknown}");
  });
  it("default config names groups from search terms", () => {
    const v = evaluateGrouping(DEFAULT_CONFIG, ctx("https://mdn.dev/", "https://duckduckgo.com/?q=tabGroups+api"));
    expect(v.title).toBe("tabGroups api");
  });
});

describe("tidy exclusion", () => {
  const rules = [{ url: "about:*" }, { pinned: true }, { host: ["mail.example.com"] }, {}];
  it("matches url, pinned and host rules, ignores empty rules", () => {
    expect(isExcludedFromTidy(rules, { url: "about:config" })).toBe(true);
    expect(isExcludedFromTidy(rules, { url: "https://x.com", pinned: true })).toBe(true);
    expect(isExcludedFromTidy(rules, { url: "https://mail.example.com/inbox" })).toBe(true);
    expect(isExcludedFromTidy(rules, { url: "https://x.com" })).toBe(false);
  });
  it("combines fields with AND", () => {
    const r = [{ pinned: true, host: "a.com" }];
    expect(isExcludedFromTidy(r, { url: "https://a.com", pinned: false })).toBe(false);
    expect(isExcludedFromTidy(r, { url: "https://a.com", pinned: true })).toBe(true);
  });
});

describe("parseConfig", () => {
  it("fills defaults", () => {
    expect(parseConfig({})).toEqual(DEFAULT_CONFIG);
    expect(parseConfig({ grouping: { default: "skip" } }).grouping.default).toBe("skip");
  });
  it("round-trips the default config", () => {
    expect(parseConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)))).toEqual(DEFAULT_CONFIG);
  });
  it("lists every problem", () => {
    try {
      parseConfig({
        grouping: { default: "maybe", rules: [{ when: { colour: 1, opened: "popup", focused: "yes", target: { host: 3 } }, action: "nope" }] },
        tidy: { keepHistory: -1, exclude: [{ url: "/(/" }] },
      });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      const p = (e as ConfigError).problems;
      expect(p.length).toBe(8);
      expect(p.join("\n")).toContain("grouping.rules[0].when.colour");
    }
  });
});
