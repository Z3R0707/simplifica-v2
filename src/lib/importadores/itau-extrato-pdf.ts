// Leitor do EXTRATO DA CONTA do Itaú em PDF (app/internet banking). Feito e
// conferido com arquivo real, nos dois layouts do banco:
//
// * antigo ("extrato conta / lançamentos"): colunas data | lançamentos |
//   valor (R$) | saldo (R$); cada dia tem uma linha "SALDO DO DIA" com o
//   saldo (com sinal) na coluna da direita;
// * novo, desde dez/2026 ("Extrato conta corrente"): colunas data |
//   lançamentos (o tipo: "PIX ENVIADO", "COMPRA DÉBITO"…) | descrição |
//   valor | saldo. Descrições longas continuam na linha de baixo. O saldo do
//   dia vem numa linha só com a data e o saldo — SEM o sinal de menos
//   (conta no limite aparece positiva). Antes da lista há "Lançamentos
//   futuros" (agendados, ainda não aconteceram: ficam de fora) e, no fim, a
//   "Posição consolidada".
//
// Os dias vêm do mais recente para o mais antigo. O leitor confere, dia a dia:
//   saldo do dia anterior + lançamentos do dia = saldo do dia.
// No layout novo, o sinal de cada saldo sai dessa mesma conta, de trás para
// frente, a partir do "Saldo em conta" do topo (que vem com sinal).
// Se algum dia não fechar, a leitura é recusada com o dia e a diferença.
import { valorParaCentavos, type ExtratoLido, type ItemLido } from "./comum.ts";
import type { LinhaPdf } from "./pdf.ts";

const DATA = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const VALOR = /^-?\d{1,3}(\.\d{3})*,\d{2}$/;

export function reconheceItauExtrato(linhas: LinhaPdf[]): boolean {
  const topo = linhas.slice(0, 40).map((l) => l.texto.toLowerCase()).join(" | ");
  return (topo.includes("extrato conta / lançamentos") || topo.includes("extrato conta corrente")) && topo.includes("saldo (r$)") && /período de visualização/.test(topo);
}

type Lido = { itens: ItemLido[]; porDia: Map<string, number>; saldos: Map<string, number> };

/** Layout antigo: "SALDO DO DIA" com sinal; descrição numa coluna só. */
function corpoAntigo(linhas: LinhaPdf[], fronteira: number, res: ExtratoLido): Lido {
  const lido: Lido = { itens: [], porDia: new Map(), saldos: new Map() };
  let n = 0;
  for (const l of linhas) {
    const c = l.celulas;
    if (c.length < 3 || !DATA.test(c[0].texto)) continue;
    n++;
    const data = iso(c[0].texto);
    const ultima = c[c.length - 1];
    if (!VALOR.test(ultima.texto)) {
      res.erros.push({ linha: n, motivo: `valor não reconhecido: "${l.texto}"` });
      continue;
    }
    const valor = valorParaCentavos(ultima.texto)!;
    const descricao = c.slice(1, -1).map((x) => x.texto).join(" ").replace(/\s+/g, " ").trim();
    const naColunaSaldo = ultima.x2 > fronteira;
    if (/^SALDO DO DIA$/i.test(descricao)) {
      if (!naColunaSaldo) res.avisos.push(`SALDO DO DIA de ${c[0].texto} fora da coluna de saldo; conferido mesmo assim.`);
      lido.saldos.set(data, valor);
      continue;
    }
    if (naColunaSaldo) {
      res.erros.push({ linha: n, motivo: `valor na coluna de saldo para um lançamento: "${l.texto}"` });
      continue;
    }
    if (!descricao) {
      res.erros.push({ linha: n, motivo: "lançamento sem descrição" });
      continue;
    }
    if (valor === 0) continue;
    lido.itens.push({ data, descricao: descricao.slice(0, 200), valor_centavos: valor });
    lido.porDia.set(data, (lido.porDia.get(data) ?? 0) + valor);
  }
  return lido;
}

/**
 * Layout novo: tipo e descrição em colunas separadas (com continuação na
 * linha de baixo); saldo do dia numa linha só com a data, sem sinal (os
 * saldos voltam em valor absoluto; o sinal é resolvido depois).
 */
function corpoNovo(linhas: LinhaPdf[], fronteira: number, xDescricao: number, res: ExtratoLido): Lido {
  const lido: Lido = { itens: [], porDia: new Map(), saldos: new Map() };
  let futuros = false;
  let n = 0;
  let ultimo: { item: ItemLido; tipo: string[]; detalhe: string[] } | null = null;
  const fechar = () => {
    if (!ultimo) return;
    ultimo.item.descricao = [...ultimo.tipo, ...ultimo.detalhe].join(" ").replace(/\s+/g, " ").trim().slice(0, 200);
    ultimo = null;
  };
  for (const l of linhas) {
    const c = l.celulas;
    const texto = l.texto.trim();
    if (/^Posi[cç][aã]o consolidada$/i.test(texto)) break;
    if (/^Lan[cç]amentos futuros$/i.test(texto)) { fechar(); futuros = true; continue; }
    if (/^Lan[cç]amentos$/i.test(texto)) { fechar(); futuros = false; continue; }
    if (futuros) continue; // agendados: ainda não aconteceram
    if (c.length === 0 || !DATA.test(c[0].texto)) {
      // continuação da descrição (tipo ou detalhe que não coube na linha)
      if (ultimo && c.length > 0 && c.every((x) => x.x >= 90 && x.x2 <= fronteira) && !c.some((x) => VALOR.test(x.texto))) {
        for (const x of c) (x.x >= xDescricao - 5 ? ultimo.detalhe : ultimo.tipo).push(x.texto);
      }
      continue;
    }
    fechar();
    n++;
    const data = iso(c[0].texto);
    const resto = c.slice(1);
    const ultima = resto[resto.length - 1];
    if (!ultima) continue;
    if (!VALOR.test(ultima.texto)) {
      res.erros.push({ linha: n, motivo: `valor não reconhecido: "${l.texto}"` });
      continue;
    }
    const valor = valorParaCentavos(ultima.texto)!;
    const meio = resto.slice(0, -1);
    if (meio.length === 0) {
      // só a data e um valor: o saldo do dia (sem sinal), na coluna de saldo
      if (ultima.x2 <= fronteira) { res.erros.push({ linha: n, motivo: `linha sem descrição fora da coluna de saldo: "${l.texto}"` }); continue; }
      lido.saldos.set(data, Math.abs(valor));
      continue;
    }
    if (ultima.x2 > fronteira) {
      res.erros.push({ linha: n, motivo: `valor na coluna de saldo para um lançamento: "${l.texto}"` });
      continue;
    }
    if (valor === 0) continue;
    const item: ItemLido = { data, descricao: "", valor_centavos: valor };
    lido.itens.push(item);
    lido.porDia.set(data, (lido.porDia.get(data) ?? 0) + valor);
    ultimo = { item, tipo: meio.filter((x) => x.x < xDescricao - 5).map((x) => x.texto), detalhe: meio.filter((x) => x.x >= xDescricao - 5).map((x) => x.texto) };
  }
  fechar();
  return lido;
}

/**
 * Sinal dos saldos do layout novo (impressos sem o "-"): do dia mais recente
 * para trás, saldo do dia anterior = saldo do dia − lançamentos do dia; o
 * sinal é o dessa conta, o valor é o impresso. O mais recente tem o sinal do
 * "Saldo em conta" do topo quando os valores batem; sem isso, fica o sinal
 * com que a conferência inteira fecha.
 */
function saldosComSinal(abs: Map<string, number>, porDia: Map<string, number>, saldoEmConta: number | null): Map<string, number> {
  const dias = [...abs.keys()].sort();
  const montar = (sinalUltimo: 1 | -1) => {
    const s = new Map<string, number>();
    let atual = sinalUltimo * abs.get(dias[dias.length - 1])!;
    s.set(dias[dias.length - 1], atual);
    for (let i = dias.length - 1; i > 0; i--) {
      const anterior = atual - (porDia.get(dias[i]) ?? 0);
      atual = (anterior < 0 ? -1 : 1) * abs.get(dias[i - 1])!;
      s.set(dias[i - 1], atual);
    }
    return s;
  };
  if (dias.length === 0) return new Map();
  const ultimoAbs = abs.get(dias[dias.length - 1])!;
  if (saldoEmConta !== null && Math.abs(saldoEmConta) === ultimoAbs) return montar(saldoEmConta < 0 ? -1 : 1);
  const falhas = (s: Map<string, number>) => dias.slice(1).filter((d, i) => s.get(dias[i])! + (porDia.get(d) ?? 0) !== s.get(d)).length;
  const pos = montar(1), neg = montar(-1);
  return falhas(neg) < falhas(pos) ? neg : pos;
}

const reais = (c: number) => `R$ ${(c / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const iso = (d: string) => {
  const m = DATA.exec(d)!;
  return `${m[3]}-${m[2]}-${m[1]}`;
};

export function lerItauExtratoPdf(linhas: LinhaPdf[]): ExtratoLido {
  const res: ExtratoLido = {
    formato: "pdf", leitor: "itau-extrato-pdf", tipo: "extrato", banco: "341", conta: null,
    saldo_centavos: null, saldo_data: null, inicio: null, fim: null, itens: [], erros: [], avisos: [], estrito: true,
  };
  // fronteira entre as colunas "valor" e "saldo", pela posição dos títulos
  const cab = linhas.find((l) => l.celulas.some((c) => /^valor \(R\$\)$/i.test(c.texto)) && l.celulas.some((c) => /^saldo \(R\$\)$/i.test(c.texto)));
  const xValor = cab?.celulas.find((c) => /^valor/i.test(c.texto));
  const xSaldo = cab?.celulas.find((c) => /^saldo/i.test(c.texto));
  const fronteira = xValor && xSaldo ? (xValor.x2 + xSaldo.x) / 2 : 490;
  const contaCab = linhas.slice(0, 5).map((l) => /conta:\s*([\d-]+)/i.exec(l.texto)?.[1]).find(Boolean);
  res.conta = contaCab ?? null;
  const emissao = linhas.slice(0, 40).map((l) => /emitido em:\s*(\d{2}\/\d{2}\/\d{4})(?:\s*\|?\s*(\d{2}):\d{2})?/i.exec(l.texto)).find(Boolean);
  const emitidoEm = emissao ? iso(emissao[1]) : null;
  // emitido de madrugada (antes das 6h): o banco ainda está fechando o dia anterior
  // (rendimento da aplicação automática entra no saldo antes de aparecer como lançamento)
  const madrugada = emissao?.[2] !== undefined && Number(emissao[2]) < 6;
  const diaAnterior = emitidoEm && madrugada
    ? new Date(Date.UTC(+emitidoEm.slice(0, 4), +emitidoEm.slice(5, 7) - 1, +emitidoEm.slice(8, 10) - 1)).toISOString().slice(0, 10)
    : null;
  const emAndamento = (d: string) => d === emitidoEm || d === diaAnterior;

  const topo = linhas.slice(0, 40).map((l) => l.texto.toLowerCase()).join(" | ");
  const layoutNovo = topo.includes("extrato conta corrente");
  let lido: Lido;
  if (layoutNovo) {
    const xDescricao = cab?.celulas.find((c) => /^descri[cç][aã]o$/i.test(c.texto))?.x ?? 250;
    lido = corpoNovo(linhas, fronteira, xDescricao, res);
    // fim de semana e feriado não têm saldo próprio: entram no saldo do dia útil seguinte
    const diasSaldo = [...lido.saldos.keys()].sort();
    const juntos: string[] = [];
    for (const d of [...lido.porDia.keys()].sort()) {
      if (lido.saldos.has(d)) continue;
      const seguinte = diasSaldo.find((x) => x > d);
      if (!seguinte) continue; // depois do último saldo: tratado na conferência
      lido.porDia.set(seguinte, (lido.porDia.get(seguinte) ?? 0) + lido.porDia.get(d)!);
      lido.porDia.delete(d);
      juntos.push(d.split("-").reverse().join("/"));
    }
    if (juntos.length) res.avisos.push(`Dias sem saldo próprio no extrato (fim de semana ou feriado), conferidos junto com o dia útil seguinte: ${juntos.join(", ")}.`);
    // "Saldo em conta" do topo, com sinal: "R$ -100,00" na linha de baixo
    const iSaldo = linhas.slice(0, 12).findIndex((l) => /^saldo em conta$/i.test(l.texto.trim()));
    const mSaldo = iSaldo >= 0 ? /^R\$\s*(-?\d{1,3}(?:\.\d{3})*,\d{2})$/.exec(linhas[iSaldo + 1]?.texto.trim() ?? "") : null;
    lido.saldos = saldosComSinal(lido.saldos, lido.porDia, mSaldo ? valorParaCentavos(mSaldo[1]) : null);
  } else {
    lido = corpoAntigo(linhas, fronteira, res);
  }
  const { saldos, porDia } = lido;
  res.itens.push(...lido.itens);

  // conferência dia a dia com o SALDO DO DIA
  const dias = [...saldos.keys()].sort();
  for (const d of porDia.keys()) {
    if (!saldos.has(d)) res.erros.push({ linha: 0, motivo: `dia ${d.split("-").reverse().join("/")} sem linha de SALDO DO DIA para conferir` });
  }
  let falhas = 0;
  for (let i = 1; i < dias.length; i++) {
    const anterior = saldos.get(dias[i - 1])!;
    const esperado = anterior + (porDia.get(dias[i]) ?? 0);
    const informado = saldos.get(dias[i])!;
    if (esperado !== informado) {
      const texto = `conferência do dia ${dias[i].split("-").reverse().join("/")} não fecha: saldo anterior + lançamentos = ${reais(esperado)}, mas o banco informa ${reais(informado)} (diferença de ${reais(informado - esperado)})`;
      if (emAndamento(dias[i])) {
        // o dia ainda está em andamento no banco: avisa, não bloqueia
        res.avisos.push(dias[i] === emitidoEm
          ? `Atenção: ${texto}. O extrato foi emitido nesse mesmo dia, que ainda estava em andamento no banco; confira o saldo depois de importar.`
          : `Atenção: ${texto}. O extrato foi emitido logo depois da meia-noite, quando o banco ainda fechava esse dia (por exemplo, o rendimento da aplicação automática); confira o saldo depois de importar.`);
      } else {
        falhas++;
        res.erros.push({ linha: 0, motivo: texto });
      }
    }
  }
  if (dias.length >= 1) {
    const primeiro = dias[0];
    if ((porDia.get(primeiro) ?? 0) !== 0) {
      res.avisos.push(`O primeiro dia do extrato (${primeiro.split("-").reverse().join("/")}) não tem saldo anterior para conferir.`);
    }
    const ultimo = dias[dias.length - 1];
    res.saldo_centavos = saldos.get(ultimo)!;
    res.saldo_data = ultimo;
  }
  if (falhas === 0 && dias.length > 1) {
    const comAviso = res.avisos.some((a) => a.startsWith("Atenção: conferência"));
    res.avisos.push(comAviso
      ? `Os demais ${dias.length - 2} dia(s) conferem com o SALDO DO DIA do banco.`
      : `Conferido dia a dia com o SALDO DO DIA do banco (${dias.length - 1} dia(s)).`);
  }
  if (res.itens.length === 0) res.erros.push({ linha: 0, motivo: "nenhum lançamento encontrado no extrato" });
  const datas = res.itens.map((x) => x.data).sort();
  res.inicio = datas[0] ?? null;
  res.fim = datas[datas.length - 1] ?? null;
  return res;
}
