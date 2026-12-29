/** Configuration format (see README "ルールの書き方"). */

export type StringOrList = string | string[];

/** Conditions on one tab (the new tab = `target`, or the tab it was opened from = `opener`). */
export interface TabCondition {
  /** Host glob(s). `*.example.com` also matches `example.com`. */
  host?: StringOrList;
  /** URL glob(s). A value written as `/.../flags` is a regular expression. */
  url?: StringOrList;
}

export interface GroupingCondition {
  target?: TabCondition;
  opener?: TabCondition;
  /** Whether opener and target share a site (registrable domain). */
  sameSite?: boolean;
  /** Whether opener and target are in the same container (cookieStoreId). */
  sameContainer?: boolean;
  /** Conditions on the opener's current group, if any. */
  openerGroup?: { title?: StringOrList; color?: StringOrList; grouped?: boolean };
}

export type GroupingAction = "group" | "skip";

export interface GroupingRule {
  name?: string;
  when: GroupingCondition;
  action: GroupingAction;
  /** Title template for a newly created group. */
  title?: string;
}

export interface TidyExcludeRule extends TabCondition {
  pinned?: boolean;
}

export interface Config {
  version: 2;
  grouping: {
    enabled: boolean;
    /** Action when no rule matches. */
    default: GroupingAction;
    /** Title template used when the matching rule has none. */
    title: string;
    rules: GroupingRule[];
    /**
     * Leave a tab not opened from a link (Ctrl+T, or from another application)
     * in the group Firefox put it in (happens with browser.tabs.insertAfterCurrent = true).
     * Default false: take it out.
     */
    keepNewTabsInGroup: boolean;
  };
  tidy: {
    /** Folder name of the root under "Other Bookmarks". */
    rootFolder: string;
    /** Name of this device, written into Unsorted folder names. */
    deviceName: string;
    /** How many earlier states of a project to keep in local history (0 = none). */
    keepHistory: number;
    /** Tabs that are neither saved nor closed. */
    exclude: TidyExcludeRule[];
  };
}

/** What the rule engine knows about a tab. */
export interface TabFacts {
  url: string;
  title?: string;
  cookieStoreId?: string;
  pinned?: boolean;
}

export interface GroupFacts {
  title: string;
  color: string;
}

export interface GroupingContext {
  target: TabFacts;
  opener: TabFacts;
  openerGroup?: GroupFacts;
}

export interface GroupingVerdict {
  action: GroupingAction;
  /** Group title for a new group (template already expanded). */
  title: string;
  /** Name (or index) of the rule that decided, or "default". */
  decidedBy: string;
}
