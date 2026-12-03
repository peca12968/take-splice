export const maxPages = 20;

export function selectPages(total, selection, limit = maxPages) {
  if (selection === "") {
    if (total < 1 || total > limit) throw new Error("PDF 頁數必須介於 1 與 " + limit + " 頁之間。");
    return Array.from({ length: total }, (_, index) => index + 1);
  }
  const ranges = selection.split(",").map(part => {
    const match = part.trim().match(/^([0-9]{1,10})(?:\s*-\s*([0-9]{1,10}))?$/u);
    if (!match) throw new Error("頁碼請使用逗號分隔，例如 2,5-7。");
    const first = Number(match[1]);
    const last = match[2] ? Number(match[2]) : first;
    if (first < 1 || last < first) throw new Error("頁碼從 1 開始，範圍終點不得小於起點。");
    return [first, last];
  });
  const selected = new Set();
  for (const [first, last] of ranges) {
    if (last > total) throw new Error("指定第 " + last + " 頁，但來源 PDF 只有 " + total + " 頁。");
    if (last - first + 1 > limit) throw new Error("選取頁數超過 " + limit + " 頁的輸出上限。");
    for (let page = first; page <= last; page += 1) selected.add(page);
    if (selected.size > limit) throw new Error("選取頁數超過 " + limit + " 頁的輸出上限。");
  }
  return [...selected].sort((a, b) => a - b);
}

function escape(value) {
  const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "\0": "\uFFFD" };
  return String(value).replace(/[&<>"'\0]/gu, character => entities[character]);
}

function number(value) {
  return Number(value.toFixed(5));
}

export function attachText(content, transform) {
  const [a, b, c, d, tx, ty] = transform;
  const result = [];
  for (const item of content.items) {
    if (!item.str?.trim()) continue;
    const { vertical, fontFamily } = content.styles[item.fontName] ?? {};
    const [g, h, i, j, x, y] = item.transform;
    const baselineX = a * g + c * h;
    const baselineY = b * g + d * h;
    const fontSize = Math.hypot(a * i + c * j, b * i + d * j);
    const left = a * x + c * y + tx;
    const top = b * x + d * y + ty;
    const angle = Math.atan2(baselineY, baselineX) * 180 / Math.PI + (vertical ? 90 : 0);
    const advance = vertical ? item.height : item.width;
    if (fontSize <= 0 || ![fontSize, left, top, angle, advance].every(Number.isFinite)) continue;
    result.push({
      text: item.str, left: number(left), top: number(top), angle: number(angle), fontSize: number(fontSize),
      advance: number(advance), rtl: item.dir === "rtl",
      family: ["serif", "monospace"].includes(fontFamily) ? fontFamily : "sans-serif",
    });
  }
  return result;
}


const normalizedText = value => value.normalize("NFKC").replace(/\s+/gu, " ").trim();

export function findText(pages, query) {
  const normalized = normalizedText(query);
  if (!normalized) return { matches: [], total: 0, pageNumbers: [] };
  const literal = normalized.replace(/[.*+?^$(){}|[\]\\]/gu, "\\$&");
  const pattern = new RegExp(literal, "iu");
  const matches = [];
  const matchedPages = new Set();
  let total = 0;
  for (const page of pages) {
    for (const [rowIndex, row] of page.text.entries()) {
      const text = normalizedText(row.text);
      const hit = pattern.exec(text);
      if (!hit) continue;
      total++;
      matchedPages.add(page.pageNumber);
      if (matches.length < 100) {
        const start = Math.max(0, hit.index - 32);
        const end = Math.min(text.length, hit.index + hit[0].length + 42);
        const preview = (start ? "…" : "") + text.slice(start, end).toWellFormed() + (end < text.length ? "…" : "");
        matches.push({ pageNumber: page.pageNumber, rowIndex, preview });
      }
    }
  }
  return { matches, total, pageNumbers: [...matchedPages] };
}


function matchedArea(row, placement) {
  const width = row.advance > 0 ? row.advance : row.fontSize;
  const left = row.rtl ? -width : 0;
  return '<rect class="text-hit" aria-hidden="true" transform="' + placement +
    '" x="' + number(left - 1) + '" y="' + number(-row.fontSize) +
    '" width="' + number(width + 2) + '" height="' + number(row.fontSize * 1.24) +
    '" rx="1" fill="#ffbf3f" fill-opacity="0.45" stroke="#8b5300" stroke-width="0.8"></rect>';
}

function pageMarkup(page, highlight) {
  const { width, height, pixelWidth, pixelHeight, pageNumber, image, text } = page;
  const pageName = "pdf-page-" + pageNumber;
  const section = '<section class="page" aria-label="第 ' + pageNumber + ' 頁" data-page="' + pageNumber +
    '" style="width:' + number(width * 4 / 3) + 'px;aspect-ratio:' + width + '/' + height + ';page:' + pageName + '">';
  const paper = '<style>@page ' + pageName + '{size:' + width + 'pt ' + height + 'pt;margin:0}</style>';
  const png = '<img class="page-image" alt="" aria-hidden="true" width="' + pixelWidth +
    '" height="' + pixelHeight + '" src="' + escape(image) + '">';
  const textNodes = text.map((row, index) => {
    const placement = 'translate(' + row.left + ' ' + row.top + ') rotate(' + row.angle + ')';
    const length = row.advance > 0 ? ' textLength="' + row.advance + '" lengthAdjust="spacingAndGlyphs"' : '';
    const direction = row.rtl ? ' direction="rtl" unicode-bidi="embed"' : '';
    const mark = highlight?.pageNumber === pageNumber && highlight.rowIndex === index ? matchedArea(row, placement) : "";
    return mark + '<text class="text-line" transform="' + placement + '" font-family="' + row.family +
      '" font-size="' + row.fontSize + '"' + length + direction + ' xml:space="preserve">' + escape(row.text) + '</text>';
  }).join("");
  const svg = textNodes ? '<svg class="text-layer" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
    width + ' ' + height + '" preserveAspectRatio="none">' + textNodes + '</svg>' : '';
  return paper + section + png + svg + "</section>";
}

export function exportHtml(title, pages, dpi, css, highlight) {
  const name = escape(title);
  const policy = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
  return '<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="' + policy + '">' +
    '<title>' + name + '</title><style>' + css + '</style></head><body><header><h1>' +
    name + '</h1><p>' + pages.length + ' 頁 · ' + dpi + ' DPI</p></header><main>' +
    pages.map(page => pageMarkup(page, highlight)).join("") +
    '</main><footer>頁面以 PNG 保留外觀。PDF 原有文字可選取與搜尋。</footer></body></html>';
}