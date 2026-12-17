import { send } from "../shared/messages";

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const area = $<HTMLTextAreaElement>("#config");
const status = $("#status");
const problems = $("#problems");

function showProblems(list: string[]): void {
  problems.replaceChildren(
    ...list.map((p) => {
      const li = document.createElement("li");
      li.textContent = p;
      return li;
    }),
  );
}

async function load(): Promise<void> {
  area.value = (await send({ type: "getConfigText" })).text;
}

$("#save").addEventListener("click", async () => {
  const r = await send({ type: "saveConfigText", text: area.value });
  if (r.ok) {
    status.textContent = "保存しました";
    showProblems([]);
  } else {
    status.textContent = "保存できませんでした";
    showProblems(r.problems);
  }
});

$("#reset").addEventListener("click", async () => {
  await send({ type: "resetConfig" });
  await load();
  showProblems([]);
  status.textContent = "既定の設定に戻しました";
});

area.addEventListener("keydown", (e) => {
  if (e.key === "Tab") {
    e.preventDefault();
    area.setRangeText("  ", area.selectionStart, area.selectionEnd, "end");
  }
});

void load();
