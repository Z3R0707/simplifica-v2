// Leitor da FATURA do cartão Itaú a partir de PRINTS da tela do app
// (cartão → fatura do mês → "Lançamentos"). Feito e conferido com prints
// reais de uma fatura aberta (dezembro/2026, 5 prints; a soma lida bateu com
// o total do mês mostrado pelo app).
//
// Layout de cada print (de cima para baixo):
//   barra de status · "<nome do cartão> •••• 4321"
//   faixa de meses:  Nov | Dez | Jan 27 | Fev 27 …
//                    R$ 500,00 | R$ 1.000,00 | R$ 250,00 | …   (total de cada fatura)
//   "Lançamentos  Filtros" (só no topo da lista)
//   "12 de novembro"                       ← data (sem ano), vale até a próxima
//   descrição em 1–3 linhas     R$ 60,14 > ← valor à direita
//                               Parcela 2 de 10 (só nas parceladas)
//   "Cartão físico" / "Cartão virtual"     ← fecha o lançamento
//   botões "Parcelar"/"Pagar" ou "Antecipar pagamento" (rodapé fixo)
//
// Regras:
//  * o lançamento cortado no topo de um print (sem a data acima dele no
//    próprio print) e o cortado no rodapé são descartados: aparecem inteiros
//    no print vizinho;
//  * os prints são postos na ordem da lista pela sobreposição entre eles
//    (ordenarSequencias: vale escolher em qualquer ordem) e emendados tirando
//    o pedaço repetido (juntarSequencias);
//  * "Pagamento …" com valor negativo é o pagamento da fatura anterior: vai
//    para a lista de pagamentos (não é lançamento desta fatura);
//  * a fatura é a da faixa de meses cujo total é IGUAL à soma lida. Se a soma
//    não bater com nenhum mês, nada é importado (como nos PDFs);
//  * a data das parcelas é a da compra original (como no PDF do Itaú);
//  * o vencimento vem do cadastro do cartão (o print não mostra o dia).
import { dataIso } from "./comum.ts";
import { dataCompraParcela, dataSemAno, subtipoEncargo, type FaturaLida, type ItemFatura } from "./fatura-comum.ts";
import type { LinhaImagem, PrintLido } from "./ocr.ts";
import { anoDoMes, diaDeMes, juntarSequencias, mesDoNome, ordenarSequencias, parcelaDoPrint, valorDoPrint } from "./print-comum.ts";

type Evento =
  | { tipo: "data"; dia: number; mes: number }
  | { tipo: "item"; descricao: string; valor: number; parcela: { atual: number; total: number } | null; cartao: string; print: number };

const ehCartao = (t: string) => /^Cart[aã]o\b/i.test(t) && (/f[ií]sic|virtual|adicional/i.test(t) || t.split(/\s+/).length <= 3);
const ehRodape = (t: string) => /^(Parcelar|Pagar|Antecipar pagamento)\b/i.test(t);
const valoresNaLinha = (l: LinhaImagem) => l.celulas.map((c) => valorDoPrint(c.texto)).filter((v): v is number => v !== null);

/** Linha da faixa de meses com os totais (2 ou mais valores na mesma linha). */
function linhaDosTotais(p: PrintLido): number {
  return p.linhas.findIndex((l, i) => i < 12 && valoresNaLinha(l).length >= 2);
}

export function reconheceItauPrint(prints: PrintLido[]): boolean {
  return prints.some((p) => {
    const topo = p.linhas.slice(0, 6).map((l) => l.texto).join(" ");
    return /Ita[uú]/i.test(topo) && linhaDosTotais(p) >= 0 && p.linhas.some((l) => ehCartao(l.texto));
  });
}

/** Totais da faixa de meses: cada valor casa com o nome do mês logo acima (mais perto no eixo x). */
function totaisDosMeses(p: PrintLido, hoje: string): { mes: number; ano: number; rotulo: string; centavos: number }[] {
  const i = linhaDosTotais(p);
  if (i < 1) return [];
  const nomes = p.linhas[i - 1].celulas
    .map((c) => ({ c, m: /^([A-Za-zç]{3})\.?\s*(\d{2})?$/.exec(c.texto.trim()) }))
    .filter((x) => x.m && mesDoNome(x.m[1]));
  const res: { mes: number; ano: number; rotulo: string; centavos: number }[] = [];
  for (const c of p.linhas[i].celulas) {
    const v = valorDoPrint(c.texto);
    if (v === null) continue;
    const meio = (c.x + c.x2) / 2;
    const n = nomes.sort((a, b) => Math.abs((a.c.x + a.c.x2) / 2 - meio) - Math.abs((b.c.x + b.c.x2) / 2 - meio))[0];
    if (!n || Math.abs((n.c.x + n.c.x2) / 2 - meio) > p.largura * 0.12) continue;
    const mes = mesDoNome(n.m![1])!;
    const ano = n.m![2] ? 2000 + Number(n.m![2]) : anoDoMes(mes, hoje);
    res.push({ mes, ano, rotulo: n.c.texto.trim(), centavos: v });
  }
  return res;
}

/** Eventos (datas e lançamentos completos) de um print, sem cabeçalho, rodapé e pedaços cortados. */
function eventosDoPrint(p: PrintLido, n: number, erros: FaturaLida["erros"]): Evento[] {
  const inicio = linhaDosTotais(p) + 1;
  const linhas: LinhaImagem[] = [];
  for (const l of p.linhas.slice(Math.max(inicio, 0))) {
    if (ehRodape(l.texto)) break;
    if (/^Lan[cç]amentos\b/i.test(l.texto)) continue;
    linhas.push(l);
  }
  const eventos: Evento[] = [];
  let bloco: LinhaImagem[] = [];
  let viuData = false;
  let primeiro = true;
  for (const l of linhas) {
    const d = diaDeMes(l.texto);
    if (d) {
      bloco = []; // o que veio antes da data no topo do print é pedaço cortado
      eventos.push({ tipo: "data", ...d });
      viuData = true;
      primeiro = false;
      continue;
    }
    if (!ehCartao(l.texto)) { bloco.push(l); continue; }
    // "Cartão físico/virtual" fecha um lançamento. O PRIMEIRO do print, sem
    // uma data acima dele no próprio print, pode estar cortado no topo:
    // descartado (aparece inteiro no print anterior). Os seguintes estão
    // inteiros e ficam com a data que vinha do print anterior.
    const cortado = primeiro && !viuData;
    primeiro = false;
    const linhasBloco = bloco;
    bloco = [];
    if (cortado) continue;
    const item = lancamento(linhasBloco, l.texto, p, n);
    if (typeof item === "string") erros.push({ linha: n, motivo: `print ${n}: ${item}` });
    else eventos.push(item);
  }
  // sobra depois do último "Cartão": lançamento cortado no rodapé (descartado)
  return eventos;
}

function lancamento(linhas: LinhaImagem[], cartao: string, p: PrintLido, n: number): Evento | string {
  const meioTela = p.largura * 0.5;
  const valores: number[] = [];
  let parcela: { atual: number; total: number } | null = null;
  const partes: string[] = [];
  for (const l of linhas) {
    const par = parcelaDoPrint(l.texto);
    if (par) parcela = par;
    for (const c of l.celulas) {
      if (c.x >= meioTela) {
        const v = valorDoPrint(c.texto);
        if (v !== null) valores.push(v);
        continue;
      }
      if (/^Parcela\b/i.test(c.texto)) continue;
      partes.push(c.texto);
    }
  }
  const descricao = limparDescricao(partes.join(" "));
  if (valores.length !== 1) {
    return valores.length === 0
      ? `não consegui ler o valor de "${descricao || "um lançamento"}" (mande este print de novo, mais nítido)`
      : `li mais de um valor em "${descricao || "um lançamento"}"`;
  }
  return { tipo: "item", descricao: descricao || "(descrição ilegível)", valor: valores[0], parcela, cartao: /virtual/i.test(cartao) ? "virtual" : "fisico", print: n };
}

/**
 * Tira sobras do OCR (símbolos, letras e dígitos soltos, como "|", ">", "É",
 * "9") e corrige "lof" → "Iof" no começo (o OCR troca o I maiúsculo por l).
 * Ficam as palavras com 2+ letras/dígitos e os conectivos "e", "a", "o".
 */
function limparDescricao(t: string): string {
  const alfanum = (w: string) => (w.match(/[A-Za-zÀ-ÿ0-9]/g) ?? []).length;
  return t
    .split(/\s+/)
    .filter((w) => alfanum(w) >= 2 || /^[eao]$/.test(w))
    .join(" ")
    .replace(/^lof\b/i, "Iof")
    .trim();
}

export function lerItauFaturaPrint(prints: PrintLido[], opcoes: { diaVencimento: number | null; hoje: string }): FaturaLida {
  const f: FaturaLida = {
    leitor: "itau-fatura-print", banco: "341", finais: [], vencimento: "", fechamento: null,
    total_lancamentos_centavos: null, total_a_pagar_centavos: null, itens: [], pagamentos: [], erros: [], avisos: [],
  };
  if (prints.length === 0) {
    f.erros.push({ linha: 0, motivo: "nenhum print escolhido" });
    return f;
  }
  for (const p of prints) {
    const cab = p.linhas.slice(0, 6).find((l) => /Ita[uú]/i.test(l.texto));
    // "Itau Uniclass… •••• 4321": os pontos viram "----"/"«---" no OCR
    const fin = cab && /[•·.\-–—«]{2,}\s*(\d{4})\b/.exec(cab.texto);
    if (fin && !f.finais.includes(fin[1])) f.finais.push(fin[1]);
  }
  const chave = (e: Evento) => (e.tipo === "data" ? `d:${e.dia}/${e.mes}` : `i:${e.valor}:${e.parcela ? `${e.parcela.atual}/${e.parcela.total}` : ""}:${e.cartao}`);
  const eventos = juntarSequencias(ordenarSequencias(prints.map((p, i) => eventosDoPrint(p, i + 1, f.erros)), chave), chave);

  // lançamentos (com dia/mês) e pagamentos; o ano depende do vencimento
  type Bruto = { dia: number; mes: number; descricao: string; valor: number; parcela: { atual: number; total: number } | null };
  const brutos: Bruto[] = [];
  const pagos: Bruto[] = [];
  let data: { dia: number; mes: number } | null = null;
  for (const e of eventos) {
    if (e.tipo === "data") { data = { dia: e.dia, mes: e.mes }; continue; }
    if (!data) { f.erros.push({ linha: e.print, motivo: `print ${e.print}: lançamento "${e.descricao}" sem data acima dele` }); continue; }
    const b = { ...data, descricao: e.descricao, valor: e.valor, parcela: e.parcela };
    if (e.valor < 0 && /pagamento/i.test(e.descricao)) pagos.push(b);
    else brutos.push(b);
  }
  if (brutos.length === 0) {
    f.erros.push({ linha: 0, motivo: "nenhum lançamento encontrado nos prints" });
    return f;
  }

  // qual fatura: o mês da faixa cujo total é igual à soma lida
  const soma = brutos.reduce((s, b) => s + b.valor, 0);
  const totais = prints.flatMap((p) => totaisDosMeses(p, opcoes.hoje));
  const r = (c: number) => (c / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const doMes = totais.find((t) => t.centavos === soma);
  if (!doMes) {
    const lista = [...new Map(totais.map((t) => [t.rotulo, t])).values()].map((t) => `${t.rotulo} R$ ${r(t.centavos)}`).join(", ");
    f.erros.push({
      linha: 0,
      motivo: `a soma dos ${brutos.length} lançamentos lidos (R$ ${r(soma)}) não bate com o total de nenhum mês mostrado no app` +
        (lista ? ` (${lista})` : "") + ". Confira se os prints cobrem a lista inteira, com um pedaço repetido entre um e outro.",
    });
    return f;
  }
  f.total_lancamentos_centavos = doMes.centavos;
  if (!opcoes.diaVencimento) {
    f.erros.push({ linha: 0, motivo: "informe o dia de vencimento no cadastro do cartão (o print não mostra)" });
    return f;
  }
  const ultimoDia = new Date(Date.UTC(doMes.ano, doMes.mes, 0)).getUTCDate();
  f.vencimento = dataIso(doMes.ano, doMes.mes, Math.min(opcoes.diaVencimento, ultimoDia))!;

  for (const b of brutos) {
    const data = b.parcela ? dataCompraParcela(b.dia, b.mes, f.vencimento, b.parcela.atual) : dataSemAno(b.dia, b.mes, f.vencimento);
    if (!data) { f.erros.push({ linha: 0, motivo: `data inválida em "${b.descricao}" (${b.dia}/${b.mes})` }); continue; }
    const sub = subtipoEncargo(b.descricao);
    let item: ItemFatura;
    if (b.valor < 0) item = { data, descricao: b.descricao.slice(0, 200), valor_centavos: b.valor, tipo: "credito" };
    else if (sub && !b.parcela) item = { data, descricao: b.descricao.slice(0, 200), valor_centavos: b.valor, tipo: "encargo", subtipo: sub };
    else item = { data, descricao: b.descricao.slice(0, 200), valor_centavos: b.valor, tipo: "compra", parcela_atual: b.parcela?.atual ?? null, parcelas_total: b.parcela?.total ?? null };
    f.itens.push(item);
  }
  for (const b of pagos) {
    const data = dataSemAno(b.dia, b.mes, f.vencimento);
    if (data) f.pagamentos.push({ data, descricao: b.descricao.slice(0, 200), valor_centavos: b.valor });
  }
  f.avisos.push(`Conferido: a soma dos ${f.itens.length} lançamentos lidos bate com o total de ${doMes.rotulo} mostrado no app (R$ ${r(doMes.centavos)}).`);
  f.avisos.push("Lido de prints da tela: as descrições podem vir com erros de leitura; os valores foram conferidos pelo total.");
  return f;
}
