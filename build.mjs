// Monta o site em dist/ com esbuild (o mesmo usado nos testes locais).
// Variáveis obrigatórias (configuradas no Netlify → Environment variables):
//   SUPABASE_URL       ex.: https://xxxx.supabase.co
//   SUPABASE_ANON_KEY  chave pública "anon" do projeto (pode ficar no navegador)
import { build } from "esbuild";
import { mkdirSync, rmSync, readFileSync, writeFileSync, copyFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";

const url = (process.env.SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
const anon = (process.env.SUPABASE_ANON_KEY ?? "").trim();
const faltando = [];
if (!/^https?:\/\/[^/]+$/.test(url)) faltando.push("SUPABASE_URL (ex.: https://xxxx.supabase.co)");
if (anon.length < 20) faltando.push("SUPABASE_ANON_KEY (chave pública anon do Supabase)");
if (faltando.length) {
  console.error("\nBuild interrompido: configure no Netlify (Project configuration → Environment variables):\n  - " + faltando.join("\n  - ") + "\n");
  process.exit(1);
}

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });

// pdf.js (leitura de extratos em PDF no navegador): servido pelo próprio
// site, numa pasta com a versão no nome (o cache de /assets é permanente).
const raizesPdfjs = ["node_modules", ...(process.env.NODE_PATH ? process.env.NODE_PATH.split(":") : [])];
const raizPdfjs = raizesPdfjs.map((r) => `${r}/pdfjs-dist`).find((r) => existsSync(`${r}/package.json`));
if (!raizPdfjs) {
  console.error("Build interrompido: pacote pdfjs-dist não encontrado (rode npm install).");
  process.exit(1);
}
const versaoPdfjs = JSON.parse(readFileSync(`${raizPdfjs}/package.json`, "utf8")).version;
const basePdfjs = `/assets/pdfjs-${versaoPdfjs}/`;
mkdirSync(`dist${basePdfjs}`, { recursive: true });
// copiados como .js: todo servidor entrega .js como JavaScript (exigido para módulos)
for (const f of ["pdf.min", "pdf.worker.min"]) copyFileSync(`${raizPdfjs}/legacy/build/${f}.mjs`, `dist${basePdfjs}${f}.js`);

// Tesseract (reconhecimento de texto de prints da fatura, no navegador):
// também servido pelo próprio site, para nada ir a CDN. Só o modo LSTM é
// usado; o navegador baixa UM dos três núcleos (conforme o suporte a SIMD).
const acharPacote = (nome) => raizesPdfjs.map((r) => `${r}/${nome}`).find((r) => existsSync(`${r}/package.json`));
const raizTess = acharPacote("tesseract.js");
const raizCore = acharPacote("tesseract.js-core");
const raizPor = acharPacote("@tesseract.js-data/por");
if (!raizTess || !raizCore || !raizPor) {
  console.error("Build interrompido: pacotes do tesseract.js não encontrados (rode npm install).");
  process.exit(1);
}
const versaoTess = JSON.parse(readFileSync(`${raizTess}/package.json`, "utf8")).version;
const baseOcr = `/assets/ocr-${versaoTess}/`;
mkdirSync(`dist${baseOcr}nucleo`, { recursive: true });
mkdirSync(`dist${baseOcr}idioma`, { recursive: true });
copyFileSync(`${raizTess}/dist/tesseract.esm.min.js`, `dist${baseOcr}tesseract.esm.min.js`);
copyFileSync(`${raizTess}/dist/worker.min.js`, `dist${baseOcr}worker.min.js`);
for (const f of ["tesseract-core-lstm", "tesseract-core-simd-lstm", "tesseract-core-relaxedsimd-lstm"]) {
  copyFileSync(`${raizCore}/${f}.wasm.js`, `dist${baseOcr}nucleo/${f}.wasm.js`);
}
copyFileSync(`${raizPor}/4.0.0_best_int/por.traineddata.gz`, `dist${baseOcr}idioma/por.traineddata.gz`);

const resultado = await build({
  entryPoints: ["src/main.tsx"],
  bundle: true,
  minify: process.env.SEM_MINIFICAR !== "1",
  sourcemap: false,
  format: "esm",
  target: ["es2022", "safari15"],
  jsx: "automatic",
  outdir: "dist/assets",
  entryNames: "app-[hash]",
  assetNames: "[name]-[hash]",
  metafile: true,
  legalComments: "none",
  define: {
    __SUPABASE_URL__: JSON.stringify(url),
    __SUPABASE_ANON_KEY__: JSON.stringify(anon),
    __PDFJS_BASE__: JSON.stringify(basePdfjs),
    __OCR_BASE__: JSON.stringify(baseOcr),
    "process.env.NODE_ENV": '"production"',
  },
  nodePaths: process.env.NODE_PATH ? process.env.NODE_PATH.split(":") : [],
  logLevel: "warning",
});

const saidas = Object.keys(resultado.metafile.outputs);
const js = saidas.find((s) => s.endsWith(".js"));
const css = saidas.find((s) => s.endsWith(".css"));
if (!js || !css) {
  console.error("Build incompleto: JS ou CSS não gerado.");
  process.exit(1);
}
const nomeWeb = (p) => "/" + p.replace(/^dist\//, "");
const html = readFileSync("index.html", "utf8")
  .replace("<!--CSS-->", `<link rel="stylesheet" href="${nomeWeb(css)}">`)
  .replace("<!--JS-->", `<script type="module" src="${nomeWeb(js)}"></script>`);
writeFileSync("dist/index.html", html);
if (existsSync("public")) {
  for (const f of ["favicon.svg", "robots.txt"]) if (existsSync(`public/${f}`)) copyFileSync(`public/${f}`, `dist/${f}`);
}
const versao = createHash("sha256").update(readFileSync(js)).digest("hex").slice(0, 12);
writeFileSync("dist/versao.txt", versao + "\n");
console.log(`Build concluído: ${nomeWeb(js)} e ${nomeWeb(css)} (versão ${versao}) — Supabase: ${url}`);
