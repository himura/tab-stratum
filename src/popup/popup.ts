import { send } from "../shared/messages";
import type { Item, ProjectNode, TidyPreview, TidyScope } from "../shared/types";

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const NO_GROUP = -1;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
}

// ---- Main screen ----

async function refreshStatus(): Promise<TidyScope | undefined> {
  const s = await send("status");
  $<HTMLInputElement>("#paused").checked = s.paused;
  $("#disabled-note").hidden = s.enabled;
  $("#last-action").textContent = s.lastAction ?? "直前の自動グループ化はありません";
  $<HTMLButtonElement>("#undo").disabled = !s.canUndo;
  $("#undo-tidy").hidden = !s.canUndoTidy;
  return s.pendingScope;
}

/** Focus of this window: Ctrl+T and tabs from other applications go into that group. */
async function refreshFocus(): Promise<void> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (tab?.windowId === undefined) return;
  const windowId = tab.windowId;
  const groupId = tab.groupId ?? NO_GROUP;
  const focus = await send("getFocus", { windowId });
  $("#focus-state").textContent = focus
    ? `「${focus.title || "無題のグループ"}」にフォーカス中。新しいタブや外部から開いたタブもこのグループに入ります。`
    : "フォーカスすると、新しいタブや外部から開いたタブもそのグループに入ります。";
  const set = $<HTMLButtonElement>("#focus-set");
  set.hidden = focus?.groupId === groupId;
  set.disabled = groupId === NO_GROUP;
  const clear = $<HTMLButtonElement>("#focus-clear");
  clear.hidden = !focus;
  const change = async (next: number | null) => {
    try {
      await send("setFocus", { windowId, groupId: next });
      await refreshFocus();
    } catch (e) {
      $("#focus-state").textContent = `フォーカスを変えられませんでした: ${(e as Error).message}`;
    }
  };
  set.onclick = () => void change(groupId);
  clear.onclick = () => void change(null);
}

async function scopes(): Promise<Record<string, TidyScope | undefined>> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  const gid = tab?.groupId ?? NO_GROUP;
  return {
    group: gid !== NO_GROUP ? { kind: "group", groupId: gid } : undefined,
    window: tab?.windowId !== undefined ? { kind: "window", windowId: tab.windowId } : undefined,
    all: { kind: "all" },
  };
}

async function refreshScopeButtons(): Promise<void> {
  const sc = await scopes();
  for (const btn of document.querySelectorAll<HTMLButtonElement>("button.scope")) btn.disabled = !sc[btn.dataset.kind!];
}

/** A list of tabs with a checkbox each; returns the boxes so callers can read them. */
function itemList(items: { title: string; url: string }[], values: string[]): { list: HTMLUListElement; boxes: HTMLInputElement[] } {
  const boxes: HTMLInputElement[] = [];
  const list = el("ul", { className: "tabs" });
  items.forEach((item, i) => {
    const box = el("input", { type: "checkbox", checked: true, value: values[i]! });
    boxes.push(box);
    list.append(el("li", {}, el("label", { title: item.url }, box, " ", item.title || item.url)));
  });
  return { list, boxes };
}

function projectRow(p: ProjectNode, depth: number, restorable = true): HTMLElement {
  const { list, boxes } = itemList(p.items, p.items.map((i: Item) => i.url));
  const button = el("button", { textContent: p.open ? "表示" : "復元", disabled: p.items.length === 0 });
  button.addEventListener("click", async (e) => {
    e.preventDefault();
    const urls = boxes.filter((b) => b.checked).map((b) => b.value);
    const out = $("#result");
    try {
      const r = await send("restore", { folderId: p.id, ...(urls.length < boxes.length ? { urls } : {}) });
      out.textContent = r.opened > 0 ? `${r.opened} 枚を開きました` + (r.failed > 0 ? `（${r.failed} 枚は開けませんでした）` : "") : r.focused ? "開いているグループを表示しました" : "開けませんでした";
      await refreshProjects();
    } catch (err) {
      out.textContent = `復元できませんでした: ${(err as Error).message}`;
    }
  });
  const summary = el("summary", {}, el("span", { className: "name", textContent: p.title || "(無題)" }), el("span", { className: "note", textContent: ` ${p.items.length} 枚${p.open ? "・開いています" : ""}` }), restorable ? button : "");
  const details = el("details", { className: "project" }, summary, list);
  details.style.marginLeft = `${depth * 12}px`;
  const wrap = el("div", {}, details);
  for (const c of p.children) wrap.append(projectRow(c, depth + 1));
  return wrap;
}

async function refreshProjects(): Promise<void> {
  const { projects, unsorted, done } = await send("listProjects");
  const box = $("#projects");
  if (projects.length + unsorted.length + done.length === 0) {
    box.replaceChildren(el("p", { className: "note", textContent: "保存したプロジェクトはまだありません" }));
    return;
  }
  const group = (label: string, nodes: ProjectNode[]) =>
    nodes.length === 0 ? "" : el("details", { className: "section" }, el("summary", { textContent: `${label}（${nodes.length}）` }), ...nodes.map((n) => projectRow(n, 0)));
  box.replaceChildren(...projects.map((p) => projectRow(p, 0)), group("グループなしのタブ", unsorted), group("完了", done));
}

// ---- Confirmation screen ----

let current: { preview: TidyPreview; boxes: HTMLInputElement[] } | undefined;

function updateSummary(): void {
  if (!current) return;
  const saved = current.boxes.filter((b) => b.checked).length;
  const excluded = current.preview.targets.reduce((n, t) => n + t.excluded.length, 0);
  const total = current.boxes.length + excluded;
  $("#summary").textContent = `${total} 枚中 ${saved} 枚を保存` + (excluded > 0 ? `、除外ルールで ${excluded} 枚を対象外` : "");
  $<HTMLButtonElement>("#go").disabled = saved === 0;
  $("#go").textContent = $<HTMLInputElement>("#close").checked ? "片付ける" : "保存する";
}

const SCOPE_LABEL = { group: "このグループを片付ける", window: "この Window を片付ける", all: "すべての Window を片付ける" } as const;

async function showConfirm(scope: TidyScope): Promise<void> {
  const preview = await send("previewTidy", { scope });
  const boxes: HTMLInputElement[] = [];
  const blocks = preview.targets.map((t) => {
    const { list, boxes: own } = itemList(t.tabs, t.tabs.map((tab) => String(tab.id)));
    boxes.push(...own);
    const all = el("input", { type: "checkbox", checked: own.length > 0, disabled: own.length === 0 });
    all.addEventListener("change", () => {
      own.forEach((b) => (b.checked = all.checked));
      updateSummary();
    });
    own.forEach((b) => b.addEventListener("change", () => ((all.checked = own.some((x) => x.checked)), updateSummary())));
    const name = t.kind === "unsorted" ? "グループなしのタブ" : t.title || "(無題のグループ)";
    const state = t.kind === "unsorted" ? "" : t.projectId ? "・保存済みを更新" : "・新しいプロジェクト";
    const note = ` ${t.tabs.length} 枚${state}` + (t.excluded.length > 0 ? `・除外 ${t.excluded.length}` : "");
    const summary = el("summary", {}, all, " ", el("span", { className: "name", textContent: name }), el("span", { className: "note", textContent: note }));
    for (const x of t.excluded) list.append(el("li", { className: "note", title: x.url, textContent: `除外: ${x.title || x.url}` }));
    return el("details", { className: "project", open: preview.targets.length === 1 }, summary, list);
  });
  current = { preview, boxes };
  $("#confirm-title").textContent = SCOPE_LABEL[scope.kind];
  $("#targets").replaceChildren(...(blocks.length > 0 ? blocks : [el("p", { className: "note", textContent: "対象のタブがありません" })]));
  $("#confirm-error").textContent = "";
  $<HTMLInputElement>("#done").checked = false;
  $("#main").hidden = true;
  $("#confirm").hidden = false;
  updateSummary();
}

function showMain(): void {
  current = undefined;
  $("#confirm").hidden = true;
  $("#main").hidden = false;
}

$("#close").addEventListener("change", updateSummary);
$("#cancel").addEventListener("click", showMain);

$("#go").addEventListener("click", async () => {
  if (!current) return;
  const go = $<HTMLButtonElement>("#go");
  go.disabled = true;
  try {
    const r = await send("tidy", {
      scope: current.preview.scope,
      skipTabIds: current.boxes.filter((b) => !b.checked).map((b) => Number(b.value)),
      close: $<HTMLInputElement>("#close").checked,
      done: $<HTMLInputElement>("#done").checked,
    });
    showMain();
    $("#result").textContent = `${r.saved} 枚をブックマークに保存しました` + (r.closed > 0 ? `（${r.closed} 枚を閉じました）` : "");
    await Promise.all([refreshStatus(), refreshProjects(), refreshScopeButtons(), refreshFocus()]);
  } catch (e) {
    $("#confirm-error").textContent = (e as Error).message;
    go.disabled = false;
  }
});

// ---- Wiring ----

$<HTMLInputElement>("#paused").addEventListener("change", async (e) => {
  await send("setPaused", { paused: (e.target as HTMLInputElement).checked });
});

$("#undo").addEventListener("click", async () => {
  await send("undoLast");
  await refreshStatus();
});

$("#undo-tidy").addEventListener("click", async () => {
  const r = await send("undoTidy");
  $("#result").textContent = `${r.opened} 枚を開き直しました`;
  await Promise.all([refreshStatus(), refreshProjects(), refreshScopeButtons()]);
});

for (const btn of document.querySelectorAll<HTMLButtonElement>("button.scope")) {
  btn.addEventListener("click", async () => {
    const scope = (await scopes())[btn.dataset.kind!];
    if (scope) await showConfirm(scope);
  });
}

$("#open-options").addEventListener("click", (e) => {
  e.preventDefault();
  void browser.runtime.openOptionsPage();
  window.close();
});

void refreshScopeButtons();
void refreshFocus();
void refreshProjects();
void refreshStatus().then((pending) => (pending ? showConfirm(pending) : undefined));
