// Fatura do cartão Santander lida de PRINTS da tela "Faturas" do app (texto
// vindo do OCR no navegador, ver ocr.ts). Layout (de cima para baixo):
//
//   "Faturas"
//   [cartão] "<nome do titular>"     "R$ 1.234,56"  ^   ← um bloco por cartão
//            "Online 1234"                              (final do cartão)
//   •  "Ifd*restaurante"         ["Parcela 01 de 04"]   ← nome (e parcela)
//      "17/11/2026"                 "R$ 50,06 >"         ← data e valor (fecha)
//
// Regras:
//  * lançamento = linha do nome + linha da data com o valor. A linha da data
//    sem o nome acima (cortado no topo) e o nome sem a data (cortado no
//    rodapé) são descartados: aparecem inteiros no print vizinho;
//  * a soma dos lançamentos tem que ser IGUAL ao total do bloco do cartão
//    (ou à soma dos blocos, com cartão adicional). Se não bater, nada é
//    importado;
//  * a tela não mostra o vencimento: ele vem do cadastro do cartão (fecha
//    no dia X, vence no dia Y), a partir da compra mais recente da lista.
import { dataIso } from "./comum.ts";
import { subtipoEncargo, type FaturaLida, type ItemFatura } from "./fatura-comum.ts";
import type { LinhaImagem, PrintLido } from "./ocr.ts";
import { juntarSequencias, limparDescricaoPrint, ordenarSequencias, parcelaDoPrint, textoAPartirDe, valorDoPrint } from "./print-comum.ts";

type Evento =
  | { tipo: "cartao"; final: string; total: number | null }
  | { tipo: "item"; data: string; descricao: string; valor: number | null; parcela: { atual: number; total: number } | null; print: number };

const DATA = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const FINAL = /^(?:Online|Virtual|F[ií]sico|Adicional|Titular|Cart[aã]o|Final)?\s*(\d{4})$/i;
const inicioNome = (p: PrintLido) => p.largura * 0.12;
const celulaData = (l: LinhaImagem) => l.celulas.find((c) => DATA.test(c.texto.trim()));
const VALOR_SOLTO = /(\d{1,3}(?:\.\d{3})*,\d{2})/;

export function reconheceSantanderPrint(prints: PrintLido[]): boolean {
  return prints.some((p) => {
    const topo = p.linhas.slice(0, 4).map((l) => l.texto).join(" ");
    if (!/\bFaturas\b/.test(topo) || /Ita[uú]/i.test(topo)) return false;
    const comData = p.linhas.filter((l) => celulaData(l) && l.celulas.some((c) => valorDoPrint(c.texto) !== null)).length;
    return comData >= 2;
  });
}

function eventosDoPrint(p: PrintLido, n: number): Evento[] {
  const eventos: Evento[] = [];
  let nome: LinhaImagem | null = null;
  const linhas = p.linhas;
  const inicio = Math.max(linhas.findIndex((l, i) => i < 4 && /\bFaturas\b/.test(l.texto)) + 1, 0);
  for (let i = inicio; i < linhas.length; i++) {
    const l = linhas[i];
    const texto = textoAPartirDe(l.celulas, inicioNome(p));
    const fin = FINAL.exec(texto);
    if (fin) {
      // bloco do cartão: o total está nesta linha ou nas 2 de cima (o "R$" e o número podem vir separados)
      const perto = linhas.slice(Math.max(i - 2, inicio), i + 1).map((x) => x.texto).join(" ");
      const m = VALOR_SOLTO.exec(perto);
      eventos.push({ tipo: "cartao", final: fin[1], total: m ? valorDoPrint(m[1]) : null });
      nome = null;
      continue;
    }
    const cd = celulaData(l);
    if (cd) {
      if (!nome) continue; // nome cortado no topo do print
      const [, d, m, a] = DATA.exec(cd.texto.trim())!;
      const cv = l.celulas.find((c) => c !== cd && c.x >= p.largura * 0.5);
      const v = cv ? valorDoPrint(cv.texto) : null;
      const esquerda = nome.celulas.filter((c) => c.x >= inicioNome(p) && c.x < p.largura * 0.55 && !/^Parcela\b/i.test(c.texto)).map((c) => c.texto).join(" ");
      eventos.push({ tipo: "item", data: dataIso(Number(a), Number(m), Number(d)) ?? "", descricao: limparDescricaoPrint(esquerda), valor: v, parcela: parcelaDoPrint(nome.texto), print: n });
      nome = null;
      continue;
    }
    if (texto.replace(/[^A-Za-zÀ-ÿ0-9]/g, "").length >= 2) nome = l;
  }
  return eventos;
}

const r = (c: number) => (c / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const formatar = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** Fechamento e vencimento da fatura que contém a compra mais recente, pelo cadastro do cartão. */
function datasDaFatura(ultimaCompra: string, diaFechamento: number, diaVencimento: number): { fechamento: string; vencimento: string } {
  const [a, m, d] = ultimaCompra.split("-").map(Number);
  const noMes = (ano: number, mes: number, dia: number) => {
    const ultimo = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
    return dataIso(ano, mes, Math.min(dia, ultimo))!;
  };
  let fa = a, fm = m;
  if (d > diaFechamento) { fm++; if (fm > 12) { fm = 1; fa++; } }
  const fechamento = noMes(fa, fm, diaFechamento);
  let va = fa, vm = fm;
  if (diaVencimento <= diaFechamento) { vm++; if (vm > 12) { vm = 1; va++; } }
  return { fechamento, vencimento: noMes(va, vm, diaVencimento) };
}

export function lerSantanderFaturaPrint(prints: PrintLido[], opcoes: { diaVencimento: number | null; diaFechamento?: number | null; hoje: string }): FaturaLida {
  const f: FaturaLida = {
    leitor: "santander-fatura-print", banco: "033", finais: [], vencimento: "", fechamento: null,
    total_lancamentos_centavos: null, total_a_pagar_centavos: null, itens: [], pagamentos: [], erros: [], avisos: [],
  };
  if (prints.length === 0) {
    f.erros.push({ linha: 0, motivo: "nenhum print escolhido" });
    return f;
  }
  const chave = (e: Evento) => (e.tipo === "cartao" ? `c:${e.final}` : `i:${e.data}:${e.valor ?? "?"}:${e.parcela ? `${e.parcela.atual}/${e.parcela.total}` : ""}`);
  const porPrint = prints.map((p, i) => eventosDoPrint(p, i + 1));
  // prints sem pedaço repetido entre si: o do topo (com o cartão) primeiro, depois do mais recente ao mais antigo
  const peso = (indices: number[]) => {
    const ev = indices.flatMap((i) => porPrint[i]);
    if (ev.some((e) => e.tipo === "cartao")) return -Infinity;
    const it = ev.find((e) => e.tipo === "item");
    return it && it.tipo === "item" && it.data ? -Date.parse(it.data) : Infinity;
  };
  const eventos = juntarSequencias(ordenarSequencias(porPrint, chave, peso), chave);

  const totais: number[] = [];
  for (const e of eventos) {
    if (e.tipo === "cartao") {
      if (!f.finais.includes(e.final)) f.finais.push(e.final);
      if (e.total !== null) totais.push(e.total);
      continue;
    }
    if (!e.data) { f.erros.push({ linha: e.print, motivo: `print ${e.print}: data inválida em "${e.descricao}"` }); continue; }
    if (e.valor === null) { f.erros.push({ linha: e.print, motivo: `print ${e.print}: não consegui ler o valor de "${e.descricao || "um lançamento"}" (mande este print de novo, mais nítido)` }); continue; }
    const descricao = (e.descricao || "(descrição ilegível)").slice(0, 200);
    if (e.valor < 0 && /pagamento/i.test(descricao)) { f.pagamentos.push({ data: e.data, descricao, valor_centavos: e.valor }); continue; }
    const sub = subtipoEncargo(descricao);
    let item: ItemFatura;
    if (e.valor < 0) item = { data: e.data, descricao, valor_centavos: e.valor, tipo: "credito" };
    else if (sub && !e.parcela) item = { data: e.data, descricao, valor_centavos: e.valor, tipo: "encargo", subtipo: sub };
    else item = { data: e.data, descricao, valor_centavos: e.valor, tipo: "compra", parcela_atual: e.parcela?.atual ?? null, parcelas_total: e.parcela?.total ?? null };
    f.itens.push(item);
  }
  if (f.erros.length > 0) { f.itens = []; f.pagamentos = []; return f; }
  if (f.itens.length === 0) {
    f.erros.push({ linha: 0, motivo: "nenhum lançamento encontrado nos prints" });
    return f;
  }
  if (totais.length === 0) {
    f.erros.push({ linha: 0, motivo: "não achei o total da fatura: inclua o print do topo da tela Faturas (com o nome, o total e o final do cartão)" });
    f.itens = []; f.pagamentos = [];
    return f;
  }
  const soma = f.itens.reduce((s, i) => s + i.valor_centavos, 0);
  const total = totais.reduce((s, t) => s + t, 0);
  if (soma !== total) {
    const falta = total - soma;
    f.erros.push({
      linha: 0,
      motivo: `a soma dos ${f.itens.length} lançamentos lidos (R$ ${r(soma)}) não bate com o total da fatura no app (R$ ${r(total)})` +
        (falta > 0 ? `: faltam R$ ${r(falta)}. Tire prints até o fim da lista, com um pedaço repetido entre um e outro.` : ". Confira se não há prints de outra fatura misturados."),
    });
    f.itens = []; f.pagamentos = [];
    return f;
  }
  f.total_lancamentos_centavos = soma;
  if (!opcoes.diaVencimento || !opcoes.diaFechamento) {
    f.erros.push({ linha: 0, motivo: "informe os dias de fechamento e de vencimento no cadastro do cartão (o print não mostra)" });
    return f;
  }
  // a compra mais recente que não é parcela antiga (parcelas mostram a data da compra original)
  const datas = f.itens.filter((i) => !i.parcela_atual || i.parcela_atual === 1).map((i) => i.data);
  const ultima = (datas.length ? datas : f.itens.map((i) => i.data)).sort().at(-1)!;
  const { fechamento, vencimento } = datasDaFatura(ultima, opcoes.diaFechamento, opcoes.diaVencimento);
  f.vencimento = vencimento;
  f.fechamento = fechamento;
  f.avisos.push(`Conferido: a soma dos ${f.itens.length} lançamentos lidos bate com o total da fatura no app (R$ ${r(total)}).`);
  f.avisos.push(`O app não mostra o vencimento nesta tela: pelo cadastro do cartão (fecha dia ${opcoes.diaFechamento}, vence dia ${opcoes.diaVencimento}), é a fatura que fecha em ${formatar(fechamento)} e vence em ${formatar(vencimento)}. Confira com o app.`);
  f.avisos.push("Lido de prints da tela: as descrições podem vir com erros de leitura; os valores foram conferidos pelo total.");
  return f;
}
