import { send, type SnapshotScope } from "../shared/messages";

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const NO_GROUP = -1;

async function refreshStatus(): Promise<void> {
  const s = await send({ type: "status" });
  $<HTMLInputElement>("#paused").checked = s.paused;
  $("#disabled-note").hidden = s.enabled;
  $("#last-action").textContent = s.lastAction ?? "直前の自動グループ化はありません";
  $<HTMLButtonElement>("#undo").disabled = !s.canUndo;
}

async function scopes(): Promise<Record<string, SnapshotScope | undefined>> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  const gid = tab?.groupId ?? NO_GROUP;
  return {
    group: gid !== NO_GROUP ? { kind: "group", groupId: gid } : undefined,
    window: tab?.windowId !== undefined ? { kind: "window", windowId: tab.windowId } : undefined,
    session: { kind: "session" },
  };
}

async function refreshPreviews(): Promise<void> {
  const sc = await scopes();
  for (const btn of document.querySelectorAll<HTMLButtonElement>("button.snap")) {
    const scope = sc[btn.dataset.kind!];
    const count = btn.querySelector(".count")!;
    btn.disabled = !scope;
    if (!scope) {
      count.textContent = "（グループ外）";
      continue;
    }
    const p = await send({ type: "previewSnapshot", scope });
    count.textContent = p.excluded.length > 0 ? `: ${p.saved} 枚（除外 ${p.excluded.length}）` : `: ${p.saved} 枚`;
    btn.title = p.excluded.length > 0 ? "除外:\n" + p.excluded.map((e) => e.title || e.url).join("\n") : "";
    if (p.saved === 0) btn.disabled = true;
  }
}

$<HTMLInputElement>("#paused").addEventListener("change", async (e) => {
  await send({ type: "setPaused", paused: (e.target as HTMLInputElement).checked });
});

$("#undo").addEventListener("click", async () => {
  await send({ type: "undoLast" });
  await refreshStatus();
});

for (const btn of document.querySelectorAll<HTMLButtonElement>("button.snap")) {
  btn.addEventListener("click", async () => {
    const scope = (await scopes())[btn.dataset.kind!];
    if (!scope) return;
    const out = $("#result");
    try {
      const r = await send({ type: "snapshot", scope, close: $<HTMLInputElement>("#close").checked });
      out.textContent = `${r.saved} 枚をブックマークに保存しました` + (r.closed > 0 ? `（${r.closed} 枚を閉じました）` : "");
      await refreshPreviews();
    } catch (e) {
      out.textContent = `保存できませんでした: ${(e as Error).message}`;
    }
  });
}

$("#open-options").addEventListener("click", (e) => {
  e.preventDefault();
  void browser.runtime.openOptionsPage();
  window.close();
});

void refreshStatus();
void refreshPreviews();
