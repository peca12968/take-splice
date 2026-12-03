import { exportHtml, findText } from "./conversion.mjs";
import { convertPdf } from "./pdf.mjs";
import css from "./native-style.mjs";

const el = id => document.getElementById(id);
const source = el("source");
const status = el("status");
const preview = el("preview");
const view = el("view");
const download = el("download");
const sampleName = "四頁範例.pdf";
let chosen;
let result;
let selectedMatch;
let matchedPages = [];
const excerptPages = new Set();

function message(text, error = false) {
  status.textContent = text;
  status.dataset.error = String(error);
}

function busy(value) {
  el("fields").disabled = value;
  view.disabled = value || !result;
  download.disabled = value || !result;
}

function clearResult() {
  result = undefined;
  el("search").hidden = true;
  el("excerpt").hidden = true;
  el("excerpt-pages").replaceChildren();
  excerptPages.clear();
  updateExcerpt();
  el("query").value = "";
  clearSearch();
  preview.hidden = true;
  preview.removeAttribute("srcdoc");
  view.replaceChildren();
  view.disabled = true;
  download.disabled = true;
  el("notes").textContent = "預覽會保留原本頁碼。";
}

function selectSource(file) {
  chosen = file;
  el("password").value = "";
  source.textContent = (file ? file.name : sampleName) + " · 選取的檔案和密碼只在此頁使用。";
  clearResult();
  message("已選擇來源，請設定頁碼並轉換。");
}

async function inputBytes() {
  if (chosen) {
    if (!chosen.size || chosen.size > 20 * 1024 * 1024) throw new Error("請選擇大於 0 且不超過 20 MiB 的 PDF。");
    return new Uint8Array(await chosen.arrayBuffer());
  }
  const response = await fetch(new URL("./example.pdf", import.meta.url));
  if (!response.ok) throw new Error("範例無法載入（HTTP " + response.status + "）。");
  return new Uint8Array(await response.arrayBuffer());
}

function showPreview() {
  if (!result) return;
  const page = result.pages[view.selectedIndex];
  preview.srcdoc = exportHtml(result.title, [page], result.dpi, css, selectedMatch);
  preview.hidden = false;
}


function clearSearch() {
  selectedMatch = undefined;
  matchedPages = [];
  el("add-matches").hidden = true;
  el("matches").replaceChildren();
  el("search-status").textContent = "";
}

function findMatches(event) {
  event.preventDefault();
  if (!result) return;
  clearSearch();
  showPreview();
  const query = el("query").value.trim();
  if (!query) {
    el("search-status").textContent = "請輸入要找的文字。";
    return;
  }
  const { matches, total, pageNumbers } = findText(result.pages, query);
  matchedPages = pageNumbers;
  const add = el("add-matches");
  add.hidden = !matchedPages.length;
  add.textContent = "加入命中頁（" + matchedPages.length + " 頁）";
  const note = matches.length < total ? "，顯示前 " + matches.length + " 段" : "";
  el("search-status").textContent = total ? "找到 " + total + " 段文字" + note + "。"
    : "已轉換頁面沒有符合的可選文字。";
  for (const match of matches) {
    const row = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary match";
    button.setAttribute("aria-pressed", "false");
    button.textContent = "第 " + match.pageNumber + " 頁 · " + match.preview;
    button.onclick = () => {
      for (const candidate of el("matches").querySelectorAll("button")) {
        candidate.setAttribute("aria-pressed", String(candidate === button));
      }
      selectedMatch = match;
      view.value = String(match.pageNumber);
      showPreview();
    };
    row.append(button);
    el("matches").append(row);
  }
}

function updateExcerpt() {
  for (const box of el("excerpt-pages").querySelectorAll('input[type="checkbox"]')) {
    box.checked = excerptPages.has(Number(box.value));
  }
  el("excerpt-status").textContent = "已勾選 " + excerptPages.size + " 頁。";
  el("download-excerpt").disabled = !excerptPages.size;
  el("clear-excerpt").disabled = !excerptPages.size;
}

function showExcerptChoices(pages) {
  const choices = pages.map(({ pageNumber }) => {
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.value = String(pageNumber);
    box.onchange = () => {
      if (box.checked) excerptPages.add(pageNumber);
      else excerptPages.delete(pageNumber);
      updateExcerpt();
    };
    label.append(box, "第 " + pageNumber + " 頁");
    return label;
  });
  el("excerpt-pages").replaceChildren(...choices);
  updateExcerpt();
  el("excerpt").hidden = false;
}

async function convert() {
  const selection = el("pages").value.trim();
  const dpi = Number(el("dpi").value);
  const password = el("password").value || undefined;
  clearResult();
  busy(true);
  message("正在開啟 PDF…");
  try {
    const { pages, total } = await convertPdf(await inputBytes(), {
      selection, dpi, password, progress: (done, count) => message("已轉換 " + done + " / " + count + " 頁…"),
    });
    const title = chosen?.name || sampleName;
    result = { pages, title, dpi };
    view.replaceChildren(...pages.map(page => new Option("第 " + page.pageNumber + " 頁", String(page.pageNumber))));
    showPreview();
    el("search").hidden = false;
    showExcerptChoices(pages);
    const scans = pages.filter(page => !page.text.length).map(page => page.pageNumber);
    el("notes").textContent = scans.length ? "第 " + scans.join("、") + " 頁找不到可選文字，輸出保留頁面影像。"
      : "可在預覽中選取文字，下載後也能離線搜尋和列印。";
    message("已轉換 " + pages.length + " 頁，來源共 " + total + " 頁。");
  } catch (error) {
    message(error.message, true);
  } finally {
    el("password").value = "";
    busy(false);
  }
}

el("example").addEventListener("click", () => {
  el("file").value = "";
  selectSource();
  el("pages").value = "4,2";
  convert();
});

el("file").addEventListener("change", () => {
  selectSource(el("file").files[0]);
  el("pages").value = "";
});

el("form").addEventListener("submit", event => {
  event.preventDefault();
  convert();
});

for (const id of ["pages", "dpi"]) {
  el(id).addEventListener("input", () => {
    if (!result) return;
    clearResult();
    message("輸出設定已更新，請重新轉換。");
  });
}

view.addEventListener("change", () => {
  selectedMatch = undefined;
  for (const button of el("matches").querySelectorAll("button")) button.setAttribute("aria-pressed", "false");
  showPreview();
});
el("query").addEventListener("input", () => {
  const hadHighlight = selectedMatch !== undefined;
  clearSearch();
  if (hadHighlight) showPreview();
});
el("search-form").addEventListener("submit", findMatches);
el("add-matches").addEventListener("click", () => {
  for (const page of matchedPages) excerptPages.add(page);
  updateExcerpt();
});
el("clear-excerpt").addEventListener("click", () => {
  excerptPages.clear();
  updateExcerpt();
});

function saveHtml(pages, suffix = "") {
  const text = exportHtml(result.title, pages, result.dpi, css);
  const url = URL.createObjectURL(new Blob([text], { type: "text/html;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = result.title.replace(/\.pdf$/iu, "") + suffix + ".html";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
download.addEventListener("click", () => {
  if (result) saveHtml(result.pages);
});
el("download-excerpt").addEventListener("click", () => {
  if (result && excerptPages.size) {
    saveHtml(result.pages.filter(page => excerptPages.has(page.pageNumber)), "-excerpt");
  }
});
busy(false);
if (new URLSearchParams(location.search).get("mode") === "excerpt") el("example").click();