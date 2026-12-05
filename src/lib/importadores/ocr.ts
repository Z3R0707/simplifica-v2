// Reconhecimento de texto (OCR) de PRINTS da tela do app do banco, no
// navegador. O tesseract.js é carregado só quando um print é escolhido
// (arquivos próprios em /assets/ocr-<versão>, servidos pelo próprio site —
// nenhuma imagem sai do computador).
//
// O resultado tem o mesmo formato de linhas e células dos PDFs (LinhaPdf),
// com `pagina` = número do print (1, 2, …) e `y` = topo da linha em pixels,
// crescendo para baixo (ordem de leitura). Os leitores de cada banco recebem
// essas linhas e só aceitam o que conseguem conferir, como nos PDFs.
//
// Conferido com prints reais (Fase 0, docs/plano-leitura-print-fatura.md):
// sem tratamento o Tesseract erra dígitos e vírgulas em prints pequenos;
// ampliado para ~1800 px de largura, em tons de cinza e com contraste
// esticado, todos os valores saíram certos.
import type { LinhaPdf } from "./pdf.ts";

export type PalavraOcr = { texto: string; x0: number; x1: number; y0: number; y1: number; confianca: number };
export type LinhaImagem = LinhaPdf & { y0: number; y1: number; confianca: number };
export type PrintLido = { linhas: LinhaImagem[]; largura: number; altura: number };

/** Largura usada no reconhecimento: prints menores são ampliados até ela (nunca reduzidos). */
export const LARGURA_ALVO = 1800;

/** Quanto ampliar um print desta largura (1 a 4 vezes). */
export function escalaPara(largura: number): number {
  if (!(largura > 0)) return 1;
  return Math.min(4, Math.max(1, LARGURA_ALVO / largura));
}

/**
 * Tons de cinza, contraste esticado (1% mais escuro → preto, 1% mais claro →
 * branco) e, se o fundo for escuro (tema escuro do app), cores invertidas:
 * o Tesseract lê melhor texto escuro sobre fundo claro. Altera `rgba` no lugar.
 */
export function tratarPixels(rgba: Uint8ClampedArray): { invertido: boolean } {
  const n = rgba.length / 4;
  if (n === 0) return { invertido: false };
  const cinza = new Uint8Array(n);
  const hist = new Uint32Array(256);
  let soma = 0;
  for (let i = 0; i < n; i++) {
    const g = Math.round(0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]);
    cinza[i] = g;
    hist[g]++;
    soma += g;
  }
  const corte = Math.max(1, Math.floor(n * 0.01));
  let min = 0, acum = 0;
  while (min < 255 && acum + hist[min] <= corte) acum += hist[min++];
  let max = 255; acum = 0;
  while (max > 0 && acum + hist[max] <= corte) acum += hist[max--];
  if (max <= min) { min = 0; max = 255; }
  const invertido = soma / n < 110;
  for (let i = 0; i < n; i++) {
    let v = Math.round(((cinza[i] - min) * 255) / (max - min));
    v = v < 0 ? 0 : v > 255 ? 255 : v;
    if (invertido) v = 255 - v;
    rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = v;
    rgba[i * 4 + 3] = 255;
  }
  return { invertido };
}

/**
 * Junta as palavras em linhas (mesma altura) e, dentro da linha, em células:
 * um espaço maior que ~1 altura de letra separa colunas (ex.: a descrição à
 * esquerda e o valor à direita).
 */
export function palavrasParaLinhas(palavras: PalavraOcr[], pagina: number): LinhaImagem[] {
  const validas = palavras
    .map((p) => ({ ...p, texto: p.texto.replace(/\s+/g, " ").trim() }))
    .filter((p) => p.texto !== "" && p.y1 > p.y0 && p.x1 >= p.x0)
    .sort((a, b) => (a.y0 + a.y1) - (b.y0 + b.y1) || a.x0 - b.x0);
  type Grupo = { y0: number; y1: number; palavras: PalavraOcr[] };
  // Regras tiradas dos prints reais (Fase 0):
  //  * palavras de altura NORMAL (metade a dobro da altura típica do print)
  //    formam as linhas: mesma linha = sobreposição vertical de pelo menos
  //    15% da menor altura, medida contra a faixa típica da linha (mediana das
  //    palavras dela), para a linha não crescer e engolir a de baixo. O valor
  //    é maior e fica um pouco abaixo da data em alguns apps (~25%);
  //  * palavras BAIXAS (sinal "-"/"+" separado do valor) entram na linha cuja
  //    faixa contém o meio delas;
  //  * palavras ALTAS (ícones ao lado de duas linhas de texto) ficam sozinhas.
  //  Linhas de texto seguidas (descrição em 2–3 linhas) não se sobrepõem.
  const mediana = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];
  const altura = (p: PalavraOcr) => p.y1 - p.y0;
  const hTipica = validas.length ? mediana(validas.map(altura)) : 0;
  const normais = validas.filter((p) => altura(p) >= hTipica / 2 && altura(p) <= hTipica * 2);
  const baixas = validas.filter((p) => altura(p) < hTipica / 2);
  const altas = validas.filter((p) => altura(p) > hTipica * 2);
  // faixa típica = meio e altura medianos (o menor dos dois do meio, em número
  // par): não cresce quando um valor maior entra na linha, então a linha não
  // passa a "alcançar" a de baixo
  const medianaBaixa = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor((v.length - 1) / 2)];
  const faixa = (l: Grupo) => {
    const meio = medianaBaixa(l.palavras.map((p) => (p.y0 + p.y1) / 2));
    const h = medianaBaixa(l.palavras.map(altura));
    return { y0: meio - h / 2, y1: meio + h / 2 };
  };
  const sobrepoe = (a: { y0: number; y1: number }, b: { y0: number; y1: number }) =>
    (Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)) / Math.min(a.y1 - a.y0, b.y1 - b.y0);
  const juntar = (g: Grupo, p: PalavraOcr) => { g.palavras.push(p); g.y0 = Math.min(g.y0, p.y0); g.y1 = Math.max(g.y1, p.y1); };

  const grupos: Grupo[] = [];
  for (const p of normais) {
    let g: Grupo | undefined;
    let melhor = 0.15;
    for (const l of grupos) {
      const s = sobrepoe(faixa(l), p);
      if (s >= melhor) { melhor = s; g = l; }
    }
    if (g) juntar(g, p);
    else grupos.push({ y0: p.y0, y1: p.y1, palavras: [p] });
  }
  // a ordem das palavras pode abrir duas linhas para o que é uma só (ex.: o
  // ">" ao lado do valor abre a linha antes do valor): junta pela mesma regra
  grupos.sort((a, b) => a.y0 - b.y0);
  for (let i = 0; i + 1 < grupos.length; ) {
    if (sobrepoe(faixa(grupos[i]), faixa(grupos[i + 1])) >= 0.15) {
      for (const p of grupos[i + 1].palavras) juntar(grupos[i], p);
      grupos.splice(i + 1, 1);
    } else {
      i++;
    }
  }
  for (const p of baixas) {
    const meio = (p.y0 + p.y1) / 2;
    const g = grupos.find((l) => { const f = faixa(l); return meio >= f.y0 && meio <= f.y1; });
    if (g) juntar(g, p);
    else grupos.push({ y0: p.y0, y1: p.y1, palavras: [p] });
  }
  for (const p of altas) grupos.push({ y0: p.y0, y1: p.y1, palavras: [p] });
  return grupos
    .sort((a, b) => a.y0 - b.y0)
    .map((g) => {
      const ps = g.palavras.sort((a, b) => a.x0 - b.x0);
      const alturas = ps.map((p) => p.y1 - p.y0).sort((a, b) => a - b);
      const altura = alturas[Math.floor(alturas.length / 2)];
      const celulas: { x: number; x2: number; texto: string }[] = [];
      for (const p of ps) {
        const ultima = celulas[celulas.length - 1];
        if (ultima && p.x0 - ultima.x2 <= altura * 1.2) {
          ultima.texto += " " + p.texto;
          ultima.x2 = Math.max(ultima.x2, p.x1);
        } else {
          celulas.push({ x: p.x0, x2: p.x1, texto: p.texto });
        }
      }
      return {
        pagina, y: g.y0, y0: g.y0, y1: g.y1,
        confianca: Math.min(...ps.map((p) => p.confianca)),
        celulas, texto: celulas.map((c) => c.texto).join(" "),
      };
    });
}

// --- navegador -------------------------------------------------------------

type BlocoTess = { paragraphs: { lines: { words: { text: string; confidence: number; bbox: { x0: number; y0: number; x1: number; y1: number } }[] }[] }[] };
type WorkerTess = {
  recognize: (img: unknown, opcoes?: object, saida?: object) => Promise<{ data: { blocks: BlocoTess[] | null } }>;
  terminate: () => Promise<unknown>;
};
type ModuloTess = { createWorker: (idioma: string, oem: number, opcoes: object) => Promise<WorkerTess> };

/**
 * Carrega o tesseract.js do próprio site e reconhece os prints, na ordem.
 * As coordenadas voltam em pixels do print ORIGINAL (a ampliação é desfeita).
 */
export async function lerPrintsNoNavegador(
  imagens: Blob[], base: string, aoProgredir?: (feitos: number, total: number) => void,
): Promise<PrintLido[]> {
  const caminho = `${base}tesseract.esm.min.js`;
  const mod = (await import(/* carregado em tempo de execução */ caminho)) as { default: ModuloTess };
  // oem 1 = só LSTM (o idioma servido é o "best_int", só LSTM)
  const worker = await mod.default.createWorker("por", 1, {
    workerPath: `${base}worker.min.js`, corePath: `${base}nucleo`, langPath: `${base}idioma`,
    workerBlobURL: false, gzip: true,
  });
  try {
    const lidos: PrintLido[] = [];
    for (let i = 0; i < imagens.length; i++) {
      aoProgredir?.(i, imagens.length);
      const bitmap = await createImageBitmap(imagens[i]);
      const escala = escalaPara(bitmap.width);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(bitmap.width * escala);
      canvas.height = Math.round(bitmap.height * escala);
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("O navegador não permitiu preparar a imagem.");
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const px = ctx.getImageData(0, 0, canvas.width, canvas.height);
      tratarPixels(px.data);
      ctx.putImageData(px, 0, 0);
      const { data } = await worker.recognize(canvas, {}, { blocks: true });
      const palavras: PalavraOcr[] = [];
      for (const b of data.blocks ?? []) for (const p of b.paragraphs) for (const l of p.lines) for (const w of l.words) {
        palavras.push({
          texto: w.text, confianca: w.confidence,
          x0: w.bbox.x0 / escala, x1: w.bbox.x1 / escala, y0: w.bbox.y0 / escala, y1: w.bbox.y1 / escala,
        });
      }
      lidos.push({ linhas: palavrasParaLinhas(palavras, i + 1), largura: bitmap.width, altura: bitmap.height });
      bitmap.close();
    }
    aoProgredir?.(imagens.length, imagens.length);
    return lidos;
  } finally {
    await worker.terminate();
  }
}
