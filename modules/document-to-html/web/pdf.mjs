import { getDocument, GlobalWorkerOptions, PasswordResponses } from "./pdfjs/pdf.min.mjs";
import { attachText, selectPages } from "./conversion.mjs";

const asset = name => new URL("./pdfjs/" + name, import.meta.url).href;
GlobalWorkerOptions.workerSrc = asset("pdf.worker.min.mjs");

export async function convertPdf(bytes, { selection, dpi, password, progress }) {
  const task = getDocument({
    data: bytes,
    password,
    cMapUrl: asset("cmaps/"),
    iccUrl: asset("iccs/"),
    standardFontDataUrl: asset("standard_fonts/"),
    wasmUrl: asset("wasm/"),
    enableXfa: false,
    canvasMaxAreaInBytes: 32_000_000,
  });
  try {
    const pdf = await task.promise;
    const selected = selectPages(pdf.numPages, selection);
    const pages = [];
    let serialized = 0;
    for (const pageNumber of selected) {
      const page = await pdf.getPage(pageNumber);
      const canvas = document.createElement("canvas");
      try {
        const source = page.getViewport({ scale: 1 });
        const target = page.getViewport({ scale: dpi / 72 });
        const width = Math.ceil(target.width);
        const height = Math.ceil(target.height);
        if (width < 1 || height < 1 || !Number.isFinite(width * height) || width * height > 8_000_000) {
          throw new Error("第 " + pageNumber + " 頁超過影像尺寸上限，請降低 DPI。");
        }
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d", { alpha: false });
        if (!context) throw new Error("無法建立頁面影像。");
        await page.render({ canvas, canvasContext: context, viewport: target, background: "white" }).promise;
        const image = canvas.toDataURL("image/png");
        if (!image.startsWith("data:image/png;base64,")) throw new Error("無法編碼第 " + pageNumber + " 頁。");
        const text = attachText(await page.getTextContent(), source.transform);
        serialized += image.length + text.reduce((size, row) => size + row.text.length * 6 + 300, 0);
        if (serialized > 60 * 1024 * 1024) throw new Error("輸出超過 60 MiB，請減少頁數或降低 DPI。");
        pages.push({
          pageNumber, width: source.width, height: source.height, pixelWidth: width, pixelHeight: height, image, text,
        });
        progress(pages.length, selected.length);
      } finally {
        canvas.width = 0;
        canvas.height = 0;
        page.cleanup();
      }
    }
    return { pages, total: pdf.numPages };
  } catch (error) {
    if (error.name === "PasswordException") {
      throw new Error(error.code === PasswordResponses.INCORRECT_PASSWORD ? "密碼不正確。" : "此 PDF 需要密碼。");
    }
    if (error.name === "InvalidPDFException") throw new Error("PDF 無法開啟，請確認檔案完整。");
    throw error;
  } finally {
    await task.destroy();
  }
}