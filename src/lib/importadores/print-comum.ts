// Utilidades dos leitores de FATURA a partir de PRINTS da tela do app do
// banco (texto vindo do OCR, ver ocr.ts). Cada banco tem o seu leitor; aqui
// fica o que vale para todos: juntar prints sobrepostos, ler valores e datas
// com as trocas típicas do OCR.

/**
 * Junta as sequências de cada print (na ordem) tirando a sobreposição: entre
 * um print e o seguinte, a maior sequência no FIM do anterior que se repete no
 * COMEÇO do seguinte (comparada pela chave) aparece uma vez só. Sem
 * sobreposição, os prints são só emendados. Se dois lançamentos iguais de
 * verdade caírem bem na emenda, um some — e a conferência do total recusa a
 * leitura (nunca importa a mais).
 */
export function juntarSequencias<T>(seqs: T[][], chave: (x: T) => string, aoEmendar?: (seq: T[], repetidos: number) => void): T[] {
  const junto: T[] = [];
  for (const seq of seqs) {
    const a = junto.map(chave), b = seq.map(chave);
    let k = Math.min(a.length, b.length);
    for (; k > 0; k--) {
      let igual = true;
      for (let i = 0; i < k && igual; i++) igual = a[a.length - k + i] === b[i];
      if (igual) break;
    }
    if (junto.length > 0) aoEmendar?.(seq, k);
    junto.push(...seq.slice(k));
  }
  return junto;
}

/**
 * Tira sobras do OCR da descrição (símbolos, letras e dígitos soltos, como
 * "|", ">", "É", "9", pedaços de ícones) e corrige "lof" → "Iof" no começo
 * (o OCR troca o I maiúsculo por l). Ficam as palavras com 2+ letras/dígitos
 * e os conectivos "e", "a", "o".
 */
export function limparDescricaoPrint(t: string): string {
  const alfanum = (w: string) => (w.match(/[A-Za-zÀ-ÿ0-9]/g) ?? []).length;
  return t
    .split(/\s+/)
    .filter((w) => alfanum(w) >= 2 || /^[eao]$/.test(w))
    .join(" ")
    .replace(/^lof\b/i, "Iof")
    .trim();
}

/** Texto a partir de um ponto da tela (x ≥ início), juntando as células. */
export function textoAPartirDe(celulas: { x: number; texto: string }[], inicio: number, fim = Infinity): string {
  return celulas.filter((c) => c.x >= inicio && c.x < fim).map((c) => c.texto).join(" ").trim();
}

/**
 * Põe os prints na ordem da lista, seja qual for a ordem em que foram
 * escolhidos: liga cada print ao que continua a lista depois dele (o FIM de um
 * repete o COMEÇO do outro), preferindo as maiores sobreposições. Prints
 * repetidos ou contidos inteiros em outro saem. Prints sem ligação com nenhum
 * (sem pedaço repetido) ficam na ordem em que vieram, ou na ordem dada por
 * `pesoDaCadeia` (menor primeiro) — se faltar algo, a conferência do total
 * recusa a leitura.
 */
export function ordenarSequencias<T>(seqs: T[][], chave: (x: T) => string, pesoDaCadeia?: (indices: number[]) => number): T[][] {
  const SEP = "\u0001";
  const chaves = seqs.map((s) => s.map(chave));
  const texto = chaves.map((c) => SEP + c.join(SEP) + SEP);
  // fora: vazio, repetido (fica o primeiro) ou contido inteiro em outro maior
  const vivos = seqs.map((_, i) => i).filter((i) => chaves[i].length > 0 && !chaves.some((c, j) => j !== i && (
    texto[j] === texto[i] ? j < i : c.length > chaves[i].length && texto[j].includes(texto[i]))));
  const sobreposicao = (a: string[], b: string[]) => {
    for (let k = Math.min(a.length, b.length) - (a.length === b.length ? 1 : 0); k > 0; k--) {
      let igual = true;
      for (let i = 0; i < k && igual; i++) igual = a[a.length - k + i] === b[i];
      if (igual) return k;
    }
    return 0;
  };
  const ligacoes: { de: number; para: number; k: number }[] = [];
  for (const de of vivos) for (const para of vivos) {
    if (de === para) continue;
    const k = sobreposicao(chaves[de], chaves[para]);
    if (k > 0) ligacoes.push({ de, para, k });
  }
  ligacoes.sort((x, y) => y.k - x.k || x.de - y.de || x.para - y.para);
  const proximo = new Map<number, number>(), anterior = new Map<number, number>();
  const inicioDaCadeia = (i: number) => { while (anterior.has(i)) i = anterior.get(i)!; return i; };
  for (const { de, para } of ligacoes) {
    if (proximo.has(de) || anterior.has(para) || inicioDaCadeia(de) === para) continue; // sem ciclos
    proximo.set(de, para);
    anterior.set(para, de);
  }
  // cadeias de prints ligados; sem ligação entre elas, o leitor do banco diz
  // a ordem (pela data, ou o print do topo da tela primeiro)
  const cadeias: number[][] = [];
  for (const i of vivos) {
    if (anterior.has(i)) continue;
    const c: number[] = [];
    for (let j: number | undefined = i; j !== undefined; j = proximo.get(j)) c.push(j);
    cadeias.push(c);
  }
  if (pesoDaCadeia) {
    const peso = new Map(cadeias.map((c) => [c, pesoDaCadeia(c)]));
    cadeias.sort((x, y) => peso.get(x)! - peso.get(y)!); // estável: empate fica na ordem escolhida
  }
  return cadeias.flatMap((c) => c.map((j) => seqs[j]));
}

/**
 * Valor em reais escrito na tela ("R$ 1.234,56", "-R$ 1.234,56", "- R$12,34",
 * "+ R$56,78") → centavos. O OCR às vezes lê o "$" como "5", "S" ou "s"
 * ("R5 123,45"): o caractere logo depois do R é sempre tratado como o "$".
 * Sobras como ">" no fim são ignoradas. Só o padrão brasileiro, com centavos.
 */
export function valorDoPrint(texto: string): number | null {
  // sobras do OCR antes do valor (borda do botão lida como "|", aspas…)
  const t = texto.replace(/[−–—]/g, "-").trim().replace(/^[^\dR+-]+/, "");
  const m = /^([-+]?)\s*(?:R\s?[$S5sº:]\s*)?([-+]?)\s*(\d{1,3}(?:\.\d{3})*,\d{2})(?![\d,.])/.exec(t);
  if (!m) return null;
  const [inteiro, cent] = m[3].replace(/\./g, "").split(",");
  const v = Number(inteiro) * 100 + Number(cent);
  return m[1] === "-" || m[2] === "-" ? -v : v;
}

const MES_ABREV = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** "novembro", "Nov", "março", "Mar" → 11, 3 (pelas 3 primeiras letras). */
export function mesDoNome(nome: string): number | null {
  const i = MES_ABREV.indexOf(semAcento(nome.trim()).slice(0, 3));
  return i < 0 ? null : i + 1;
}

/** "12 de novembro" (ou "12de novembro") → { dia: 12, mes: 11 }. */
export function diaDeMes(texto: string): { dia: number; mes: number } | null {
  const m = /^(\d{1,2})\s*de\s+([A-Za-zÀ-ÿ]{4,})$/.exec(texto.trim());
  if (!m) return null;
  const dia = Number(m[1]), mes = mesDoNome(m[2]);
  return mes && dia >= 1 && dia <= 31 ? { dia, mes } : null;
}

/** "Parcela 2 de 10" / "Parcela O5 de 06" (O lido no lugar de 0) → { atual, total }. */
export function parcelaDoPrint(texto: string): { atual: number; total: number } | null {
  const m = /Parcela\s+([0-9Oo]{1,2})\s+de\s+([0-9Oo]{1,2})\b/i.exec(texto);
  if (!m) return null;
  const n = (s: string) => Number(s.replace(/[Oo]/g, "0"));
  const atual = n(m[1]), total = n(m[2]);
  return atual >= 1 && total >= 2 && atual <= total && total <= 99 ? { atual, total } : null;
}

/**
 * Ano de um mês sem ano ("Dez" na faixa de meses): o mais perto da data de
 * hoje (o app só omite o ano no ano corrente e vizinhança).
 */
export function anoDoMes(mes: number, hoje: string): number {
  const [a, m] = hoje.split("-").map(Number);
  const candidatos = [a - 1, a, a + 1];
  return candidatos.sort((x, y) => Math.abs((x - a) * 12 + mes - m) - Math.abs((y - a) * 12 + mes - m))[0];
}
