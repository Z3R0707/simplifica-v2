// Fatura do cartão Mercado Pago lida de PRINTS da tela "Faturas" do app (texto
// vindo do OCR no navegador, ver ocr.ts). Layout (de cima para baixo):
//
//   "Faturas"
//   "Dezembro"  < >                         ← mês da fatura (só no 1º print)
//   "R$ 1.234⁵⁶"                            ← total (centavos pequenos, no alto)
//   "Fecha em 9/dez · Vence em 14/dez"
//   gráfico de barras · "Movimentações"
//   "23 de novembro"                        ← data (vale para os de baixo)
//   [ícone] "Mercado Livre"       "-R$ 45,97"
//           "Compra"        "Parcela 1 de 12"   ← tipo (fecha o lançamento)
//   botão "Antecipar pagamento" (rodapé fixo) e um botão amarelo flutuante
//
// Regras:
//  * lançamento = linha do nome (com o valor à direita) + linha do tipo
//    ("Compra", "Pagamento"…). Sem a linha do tipo (cortado no rodapé) ou sem
//    o nome (cortado no topo), o pedaço é descartado: aparece inteiro no
//    print vizinho;
//  * "-R$" é gasto; "+R$" é pagamento (tipo "Pagamento") ou crédito;
//  * o total do app é o LÍQUIDO: lançamentos menos os pagamentos da fatura.
//    Os centavos dele saem pequenos e o OCR quase nunca lê: com os reais
//    batendo, a tela pede para a pessoa conferir os centavos no app;
//  * o botão amarelo flutuante pode cobrir uma data. Se sobra o fim do nome
//    do mês ("ço" de março), o lançamento fica com o dia 1º desse mês e um
//    aviso para corrigir depois; sem o mês, é erro (nunca chute).
import { dataIso } from "./comum.ts";
import { dataCompraParcela, dataSemAno, subtipoEncargo, type FaturaLida, type ItemFatura } from "./fatura-comum.ts";
import type { LinhaImagem, PrintLido } from "./ocr.ts";
import { anoDoMes, diaDeMes, juntarSequencias, limparDescricaoPrint, mesDoNome, ordenarSequencias, parcelaDoPrint, textoAPartirDe, valorDoPrint } from "./print-comum.ts";

type Evento =
  | { tipo: "data"; dia: number | null; mes: number; print: number }
  | { tipo: "item"; descricao: string; valor: number | null; parcela: { atual: number; total: number } | null; pagamento: boolean; print: number };

const TIPO = /^(Compra|Pagamento|Estorno|Reembolso|Devolu[cç][aã]o|Cancelamento|Tarifa|Anuidade|Juros|Multa|IOF|Saque|Encargo|Cr[eé]dito|Ajuste|Assinatura)\b/i;
const ehRodape = (t: string) => /^(Antecipar pagamento|Pagar)\b/i.test(t);
const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

/** Começo do nome (depois do ícone redondo à esquerda). */
const inicioNome = (p: PrintLido) => p.largura * 0.15;
const celulaValor = (l: LinhaImagem, p: PrintLido) => l.celulas.find((c) => c.x >= p.largura * 0.5 && /R\s?[$S5s]|\d,\d{2}/.test(c.texto));

/** Pedaço de data coberto pelo botão flutuante: sobra só o fim do nome do mês ("ço" de março). */
function mesCoberto(l: LinhaImagem): number | null {
  for (const w of l.texto.split(/\s+/)) {
    if (w.length < 2 || w !== w.toLowerCase() || !/^[a-zç]+$/.test(w)) continue;
    const meses = MESES.map((m, i) => (m.endsWith(w) && m !== w ? i + 1 : 0)).filter(Boolean);
    if (meses.length === 1) return meses[0];
  }
  return null;
}

function inicioDaLista(p: PrintLido): number {
  const mov = p.linhas.findIndex((l) => /Movimenta[cç][oõ]es/i.test(l.texto));
  if (mov >= 0) return mov + 1;
  const fat = p.linhas.findIndex((l, i) => i < 5 && /\bFaturas\b/.test(l.texto));
  return fat + 1;
}

export function reconheceMercadoPagoPrint(prints: PrintLido[]): boolean {
  return prints.some((p) => {
    const topo = p.linhas.slice(0, 5).map((l) => l.texto).join(" ");
    if (!/\bFaturas\b/.test(topo) || /Ita[uú]/i.test(topo)) return false;
    return p.linhas.some((l) => TIPO.test(textoAPartirDe(l.celulas, inicioNome(p)))) && p.linhas.some((l) => diaDeMes(l.texto) !== null);
  });
}

function eventosDoPrint(p: PrintLido, n: number): Evento[] {
  const eventos: Evento[] = [];
  let nome: { descricao: string; valor: number | null; pagamento: boolean } | null = null;
  for (const l of p.linhas.slice(Math.max(inicioDaLista(p), 0))) {
    if (ehRodape(l.texto)) break;
    const d = diaDeMes(textoAPartirDe(l.celulas, 0));
    if (d) { eventos.push({ tipo: "data", ...d, print: n }); nome = null; continue; }
    const cv = celulaValor(l, p);
    const esquerda = textoAPartirDe(l.celulas, inicioNome(p), p.largura * 0.5);
    if (cv) {
      const v = valorDoPrint(cv.texto);
      nome = { descricao: limparDescricaoPrint(esquerda), valor: v === null ? null : -v, pagamento: false };
      continue;
    }
    if (TIPO.test(esquerda)) {
      if (!nome) continue; // nome cortado no topo do print
      const pagamento = /^Pagamento\b/i.test(esquerda) && (nome.valor ?? 0) < 0;
      eventos.push({ tipo: "item", descricao: nome.descricao, valor: nome.valor, parcela: parcelaDoPrint(l.texto), pagamento, print: n });
      nome = null;
      continue;
    }
    const mes = mesCoberto(l);
    if (mes) { eventos.push({ tipo: "data", dia: null, mes, print: n }); nome = null; }
    // o resto é sobra do OCR (ícones, gráfico)
  }
  return eventos; // nome sem a linha do tipo no fim: cortado no rodapé
}

/** Cabeçalho do 1º print: mês da fatura, total (reais e, se legíveis, centavos), fechamento e vencimento. */
function cabecalho(prints: PrintLido[], hoje: string) {
  for (const p of prints) {
    const i = p.linhas.findIndex((l, k) => k < 6 && l.celulas.length > 0 && mesDoNome(l.celulas[0].texto) !== null && /^[A-Za-zç]{4,}$/.test(l.celulas[0].texto.trim()));
    if (i < 0) continue;
    const mes = mesDoNome(p.linhas[i].celulas[0].texto)!;
    let reais: number | null = null, centavos: number | null = null;
    for (const l of p.linhas.slice(i + 1, i + 4)) {
      for (const c of l.celulas) {
        const m = /^(?:R\s?[$S5s]\s*)?(\d{1,3}(?:\.\d{3})*)(?:[,.\s]?(\d{2}))?(?!\d)/.exec(c.texto.trim());
        if (m && reais === null) { reais = Number(m[1].replace(/\./g, "")); centavos = m[2] ? Number(m[2]) : null; }
      }
    }
    const texto = p.linhas.slice(i + 1, i + 6).map((l) => l.texto).join(" ");
    const dm = (re: RegExp) => {
      const m = re.exec(texto);
      const ms = m && mesDoNome(m[2]);
      return m && ms ? dataIso(anoDoMes(ms, hoje), ms, Number(m[1])) : null;
    };
    return { mes, ano: anoDoMes(mes, hoje), reais, centavos, fecha: dm(/Fecha em (\d{1,2})\s*\/\s*([A-Za-zç]{3})/i), vence: dm(/Vence em (\d{1,2})\s*\/\s*([A-Za-zç]{3})/i) };
  }
  return null;
}

const r = (c: number) => (c / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function lerMercadoPagoFaturaPrint(prints: PrintLido[], opcoes: { diaVencimento: number | null; hoje: string }): FaturaLida {
  const f: FaturaLida = {
    leitor: "mercadopago-fatura-print", banco: "323", finais: [], vencimento: "", fechamento: null,
    total_lancamentos_centavos: null, total_a_pagar_centavos: null, itens: [], pagamentos: [], erros: [], avisos: [],
  };
  if (prints.length === 0) {
    f.erros.push({ linha: 0, motivo: "nenhum print escolhido" });
    return f;
  }
  const cab = cabecalho(prints, opcoes.hoje);
  if (!cab || cab.reais === null) {
    f.erros.push({ linha: 0, motivo: "não achei o mês e o total da fatura: inclua o print do topo da tela Faturas (com o mês, o total e o vencimento)" });
    return f;
  }

  const chave = (e: Evento) => (e.tipo === "data" ? `d:${e.dia ?? "?"}/${e.mes}` : `i:${e.valor ?? "?"}:${e.parcela ? `${e.parcela.atual}/${e.parcela.total}` : ""}:${e.pagamento ? "p" : ""}`);
  const porPrint = prints.map((p, i) => eventosDoPrint(p, i + 1));
  // prints sem pedaço repetido entre si: o do topo (com o mês) primeiro, depois do mais recente ao mais antigo
  const peso = (indices: number[]) => {
    if (indices.some((i) => inicioDaLista(prints[i]) > 0 && prints[i].linhas.some((l) => /Movimenta[cç][oõ]es/i.test(l.texto)))) return -1;
    const d = indices.flatMap((i) => porPrint[i]).find((e) => e.tipo === "data");
    return d && d.tipo === "data" ? ((cab.mes - d.mes + 12) % 12) * 32 + (32 - (d.dia ?? 0)) : 1000;
  };
  const semEmenda: Evento[] = [];
  const eventos = juntarSequencias(ordenarSequencias(porPrint, chave, peso), chave, (seq, repetidos) => {
    if (repetidos === 0 && seq[0]?.tipo === "item") semEmenda.push(seq[0]);
  });

  if (cab.vence) f.vencimento = cab.vence;
  else if (opcoes.diaVencimento) {
    const ultimo = new Date(Date.UTC(cab.ano, cab.mes, 0)).getUTCDate();
    f.vencimento = dataIso(cab.ano, cab.mes, Math.min(opcoes.diaVencimento, ultimo))!;
  } else {
    f.erros.push({ linha: 0, motivo: "não li o vencimento no print (\"Vence em …\"): informe o dia de vencimento no cadastro do cartão" });
    return f;
  }
  f.fechamento = cab.fecha;

  let data: { dia: number | null; mes: number } | null = null;
  const cobertas: string[] = [];
  for (const e of eventos) {
    if (e.tipo === "data") { data = { dia: e.dia, mes: e.mes }; continue; }
    if (!data) { f.erros.push({ linha: e.print, motivo: `print ${e.print}: lançamento "${e.descricao}" sem data acima dele` }); continue; }
    if (e.valor === null) { f.erros.push({ linha: e.print, motivo: `print ${e.print}: não consegui ler o valor de "${e.descricao || "um lançamento"}" (mande este print de novo, mais nítido)` }); continue; }
    const dia = data.dia ?? 1;
    const iso = e.parcela ? dataCompraParcela(dia, data.mes, f.vencimento, e.parcela.atual) : dataSemAno(dia, data.mes, f.vencimento);
    if (!iso) { f.erros.push({ linha: e.print, motivo: `data inválida em "${e.descricao}"` }); continue; }
    if (data.dia === null) cobertas.push(`"${e.descricao}" (ficou ${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)})`);
    const descricao = (e.descricao || "(descrição ilegível)").slice(0, 200);
    if (e.pagamento) { f.pagamentos.push({ data: iso, descricao, valor_centavos: e.valor }); continue; }
    const sub = subtipoEncargo(descricao);
    let item: ItemFatura;
    if (e.valor < 0) item = { data: iso, descricao, valor_centavos: e.valor, tipo: "credito" };
    else if (sub && !e.parcela) item = { data: iso, descricao, valor_centavos: e.valor, tipo: "encargo", subtipo: sub };
    else item = { data: iso, descricao, valor_centavos: e.valor, tipo: "compra", parcela_atual: e.parcela?.atual ?? null, parcelas_total: e.parcela?.total ?? null };
    f.itens.push(item);
  }
  if (f.erros.length > 0) { f.itens = []; f.pagamentos = []; return f; }
  if (f.itens.length === 0) {
    f.erros.push({ linha: 0, motivo: "nenhum lançamento encontrado nos prints" });
    return f;
  }

  // conferência: o total do app é o líquido (lançamentos menos pagamentos)
  const soma = f.itens.reduce((s, i) => s + i.valor_centavos, 0);
  const liquido = soma + f.pagamentos.reduce((s, p) => s + p.valor_centavos, 0);
  const nomeMes = MESES[cab.mes - 1];
  const totalLido = cab.centavos !== null ? cab.reais * 100 + cab.centavos : null;
  const conta = `${f.itens.length} lançamento(s) somando R$ ${r(soma)}` + (f.pagamentos.length ? ` menos ${f.pagamentos.length} pagamento(s) de R$ ${r(-(liquido - soma))}` : "");
  const bateReais = Math.floor(liquido / 100) === cab.reais;
  if (totalLido !== null ? liquido !== totalLido : !bateReais) {
    f.erros.push({
      linha: 0,
      motivo: `${conta} dá R$ ${r(liquido)}, que não bate com o total da fatura de ${nomeMes} no app (R$ ${totalLido !== null ? r(totalLido) : `${cab.reais.toLocaleString("pt-BR")},??`}). ` +
        "Confira se os prints cobrem a lista inteira, com um pedaço repetido entre um e outro.",
    });
    f.itens = []; f.pagamentos = [];
    return f;
  }
  f.total_lancamentos_centavos = soma;
  f.total_a_pagar_centavos = liquido;
  if (totalLido !== null) f.avisos.push(`Conferido: ${conta} dá R$ ${r(liquido)}, igual ao total da fatura de ${nomeMes} no app.`);
  else {
    f.avisos.push(`Os reais conferem: ${conta} dá R$ ${r(liquido)}, e o app mostra R$ ${cab.reais.toLocaleString("pt-BR")} na fatura de ${nomeMes}.`);
    f.conferencia_manual = `Os centavos do total aparecem pequenos no app e não dá para ler no print. Confira no app se a fatura de ${nomeMes} é de R$ ${r(liquido)}.`;
  }
  if (cobertas.length) {
    f.avisos.push(`A data de ${cobertas.join(", ")} ficou coberta pelo botão amarelo do app: o mês foi lido, o dia não. Entrou com o dia 1º; depois de importar, corrija em Editar → Data da compra.`);
  }
  if (semEmenda.length) {
    f.avisos.push(`Entre alguns prints não há pedaço repetido (${semEmenda.map((e) => `antes de "${e.tipo === "item" ? e.descricao : ""}"`).join(", ")}). A soma confere, mas se uma data ficou escondida entre eles, a data desses lançamentos pode estar errada: confira na prévia.`);
  }
  f.avisos.push("Lido de prints da tela: as descrições podem vir com erros de leitura; os valores foram conferidos pelo total.");
  return f;
}
