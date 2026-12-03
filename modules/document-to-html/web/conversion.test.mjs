import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { attachText, exportHtml, findText, selectPages } from "./conversion.mjs";
import css from "./dist/native-style.mjs";

test("page range acceptance, ordering and errors match the Python CLI", () => {
  const cases = [
    [4, ""], [4, "4,2"], [4, "2-4,1-3,2"], [4, " 01 - 02 ,4 "], [4, "4,4"],
    [4, "0"], [4, "4-2"], [4, "1,"], [4, "２"], [4, "1e1"], [4, "1-5"], [4, "10000000000"],
    [25, ""], [100, "20-40"], [100, "1-11,22-31"], [100, "10-12,99"], [1, "1"],
  ];
  const source = [
    "import json, sys, types",
    "pkg=types.ModuleType('document_to_html')",
    "pkg.__path__=['src/document_to_html']",
    "sys.modules[pkg.__name__]=pkg",
    "from document_to_html.page_selection import ConversionError, parse_page_ranges, select_indices",
    "out=[]",
    "for count, query in json.load(sys.stdin):",
    "    try: out.append([index+1 for index in select_indices(count, 20, parse_page_ranges(query or None))])",
    "    except ConversionError as e: out.append(str(e))",
    "print(json.dumps(out))",
  ].join("\n");
  const expected = JSON.parse(execFileSync(process.env.PYTHON || "python", ["-B", "-X", "utf8", "-c", source], {
    cwd: fileURLToPath(new URL("../", import.meta.url)), encoding: "utf8", input: JSON.stringify(cases),
  }));
  const actual = cases.map(([total, query]) => {
    try { return selectPages(total, query); }
    catch (error) { return error.message; }
  });
  assert.deepEqual(actual, expected);
});

test("offline HTML uses original page IDs and safely preserves rotated text geometry", () => {
  const text = attachText({
    styles: { first: { fontFamily: "serif" } },
    items: [{ fontName: "first", str: '<script> & "text"', transform: [12, 0, 0, 12, 30, 45], width: 38, height: 12 }],
  }, [0, 1, 1, 0, 0, 0]);
  assert.deepEqual(text, [{
    text: '<script> & "text"', left: 45, top: 30, angle: 90, fontSize: 12, advance: 38, rtl: false, family: "serif",
  }]);
  const markup = exportHtml("</title><img src=x>", [{
    pageNumber: 4, width: 320, height: 240, pixelWidth: 640, pixelHeight: 480, image: "data:image/png;base64,c2FtcGxl", text,
  }], 144, css);
  assert.match(markup, /data-page="4"/u);
  assert.match(markup, /@page pdf-page-4\{size:320pt 240pt/u);
  assert.match(markup, /transform="translate\(45 30\) rotate\(90\)"/u);
  assert.match(markup, /&lt;script&gt; &amp; &quot;text&quot;/u);
  assert.match(markup, /default-src 'none'; img-src data:/u);
  assert.doesNotMatch(markup, /<script|<img src=x/u);
});

test("search scopes to converted pages, normalizes case and width, and caps displayed hits", () => {
  const pages = [
    { pageNumber: 2, text: [{ text: "Sign Ａ２ Q4" }, { text: "Price [x]+ (3)" }] },
    { pageNumber: 4, text: [{ text: "Other A2   q4" }, { text: "A2" }] },
  ];
  assert.deepEqual(findText(pages, "a2 q４"), { total: 2, pageNumbers: [2, 4], matches: [
    { pageNumber: 2, rowIndex: 0, preview: "Sign A2 Q4" },
    { pageNumber: 4, rowIndex: 0, preview: "Other A2 q4" },
  ] });
  assert.equal(findText(pages, "[x]+ (3)").matches[0].rowIndex, 1);
  assert.deepEqual(findText(pages, "   "), { matches: [], total: 0, pageNumbers: [] });
  const many = findText([
    { pageNumber: 5, text: Array.from({ length: 110 }, () => ({ text: "item" })) },
    { pageNumber: 8, text: [] },
    { pageNumber: 13, text: [{ text: "item" }] },
  ], "item");
  assert.equal(many.total, 111);
  assert.deepEqual(many.pageNumbers, [5, 13]);
  assert.equal(many.matches.length, 100);
  assert.equal(many.matches.at(-1).rowIndex, 99);
});

test("the preview marks only the selected text run using its original placement", () => {
  const row = { text: "usable <tag>", left: 45, top: 30, angle: 90, fontSize: 12, advance: 38,
    rtl: false, family: "serif" };
  const page = { pageNumber: 4, width: 320, height: 240, pixelWidth: 640, pixelHeight: 480,
    image: "data:image/png;base64,c2FtcGxl", text: [row, { ...row, left: 75, rtl: true }] };
  const preview = exportHtml("file", [page], 144, css, { pageNumber: 4, rowIndex: 1 });
  assert.equal((preview.match(/class="text-hit"/gu) ?? []).length, 1);
  assert.match(preview, /<rect class="text-hit" aria-hidden="true" transform="translate\(75 30\) rotate\(90\)" x="-39"/u);
  assert.match(preview, /usable &lt;tag&gt;/u);
  assert.doesNotMatch(exportHtml("file", [page], 144, css, { pageNumber: 2, rowIndex: 1 }), /class="text-hit"/u);
  assert.doesNotMatch(exportHtml("file", [page], 144, css), /class="text-hit"/u);
});
