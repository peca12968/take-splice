import { execFileSync } from "node:child_process";
import { copyFile, cp, mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const vendor = dirname(require.resolve("pdfjs-dist/package.json"));
const dist = new URL("./dist/", import.meta.url);
const assets = new URL("pdfjs/", dist);
await mkdir(assets, { recursive: true });
for (const file of ["index.html", "style.css", "pdf.mjs", "workbench.mjs", "conversion.mjs"]) {
  await copyFile(new URL(file, import.meta.url), new URL(file, dist));
}
for (const file of ["pdf.min.mjs", "pdf.worker.min.mjs"]) {
  await copyFile(join(vendor, "build", file), new URL(file, assets));
}
for (const resource of ["LICENSE", "cmaps", "iccs", "standard_fonts", "wasm"]) {
  await cp(join(vendor, resource), new URL(resource, assets), { recursive: true });
}
const native = [
  "import ast, json, sys",
  "from pathlib import Path",
  "from scripts.synthetic_pdf import make_pdf",
  "p=Path('src/document_to_html/html_writer.py')",
  "node=next(n for n in ast.parse(p.read_text(encoding='utf-8')).body if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id=='STYLE' for t in n.targets))",
  "print(json.dumps(ast.literal_eval(node.value)))",
  "make_pdf(Path(sys.argv[1]), pages=4)",
].join("\n");
const css = execFileSync(process.env.PYTHON || "python", ["-B", "-X", "utf8", "-c", native, fileURLToPath(new URL("example.pdf", dist))], {
  cwd: fileURLToPath(new URL("../", import.meta.url)), encoding: "utf8",
});
await writeFile(new URL("native-style.mjs", dist), "export default " + JSON.stringify(JSON.parse(css)) + ";\n");