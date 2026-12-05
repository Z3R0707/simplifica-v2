// Faturas do Mercado Pago e do Santander lidas de PRINTS do app. Dados
// SINTÉTICOS no layout dos prints reais (linhas e células como o OCR entrega,
// com as sobras típicas: pedaços de ícones, centavos do total ilegíveis,
// data coberta pelo botão flutuante) — nenhum dado real do usuário.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { LinhaImagem, PrintLido } from "../../src/lib/importadores/ocr.ts";
import { lerMercadoPagoFaturaPrint, reconheceMercadoPagoPrint } from "../../src/lib/importadores/mercadopago-fatura-print.ts";
import { lerSantanderFaturaPrint, reconheceSantanderPrint } from "../../src/lib/importadores/santander-fatura-print.ts";
import { reconheceItauPrint } from "../../src/lib/importadores/itau-fatura-print.ts";

const LARGURA = 589;
type Celula = [number, string]; // [x, texto]
/** Uma linha: lista de células [x, texto]; string = uma célula em x=105. */
function print(linhas: (string | Celula[])[]): PrintLido {
  return {
    largura: LARGURA, altura: 1280,
    linhas: linhas.map((l, i): LinhaImagem => {
      const cels = (typeof l === "string" ? [[105, l]] : l) as Celula[];
      const celulas = cels.map(([x, texto]) => ({ x, x2: x + 100, texto }));
      return { pagina: 1, y: 100 + i * 40, y0: 100 + i * 40, y1: 120 + i * 40, confianca: 90, celulas, texto: celulas.map((c) => c.texto).join(" ") };
    }),
  };
}
const OPC = { diaVencimento: 14, hoje: "2026-12-05" };

// ---------------------------------------------------------------- Mercado Pago
// compras 100,00 + 50,00 (1/10) + 30,00 (3/3) + 20,00 (21/21) = 200,00; pagamento 40,00 → total 160,00
const MP1 = print([
  [[30, "08:07 4"], [300, "ll"]],
  [[24, "<"]],
  [[24, "Faturas"]],
  [[24, "Dezembro"], [450, "<"], [520, ">"]],
  [[60, "160”?"]],
  [[24, "R$"]],
  [[24, "Fecha em 9/dez - Vence em 14/dez vw"]],
  [[24, "R$ 31 mil"]],
  [[24, "Set"], [100, "Out"], [180, "Nov"], [260, "Dez"]],
  [[24, "Movimentações"]],
  [[24, "24 de novembro"]],
  [[105, "Pagamento do cartão"], [430, "+ R$40,00"]],
  [[105, "Pagamento"]],
  [[24, "23 de novembro"]],
  [[105, "Loja um"], [430, "-R$100,00"]],
  [[105, "+ +"]],
  [[105, "Compra"]],
  [[30, "<>\""], [105, "LOJA DOIS"], [430, "- R$50.00"]], // cortado no rodapé (e valor com ponto)
  [[24, "Antecipar pagamento"]],
]);
const MP2 = print([
  [[24, "<"], [105, "Faturas"]],
  [[24, "23 de novembro"]],
  [[105, "Loja um"], [430, "-R$100,00"]],
  [[105, "Compra"]],
  [[30, "OS"], [105, "LOJA DOIS"], [430, "- R$50,00"]],
  [[105, "Compra"], [400, "Parcela 1 de 10"]],
  [[24, "19 de setembro"]],
  [[30, "&"], [105, "LOJA TRES"], [430, "-R$30,00"]],
  [[105, "Compra"], [400, "Parcela 3 de 3"]],
  [[24, "Antecipar pagamento"]],
]);
const MP3 = print([
  [[24, "<"], [105, "Faturas"]],
  [[105, "Compra"], [400, "Parcela 3 de 3"]], // cortado no topo
  [[24, "c"], [130, "ço"]], // "9 de março" coberto pelo botão amarelo
  [[105, "+"]],
  [[30, "Ó"], [105, "LOJA QUATRO"], [430, "-R$20,00"]],
  [[105, "Compra"], [400, "Parcela 21 de 21"]],
  [[24, "Antecipar pagamento"]],
]);

test("Mercado Pago print: reconhece (e não confunde com o Itaú)", () => {
  assert.equal(reconheceMercadoPagoPrint([MP1, MP2, MP3]), true);
  assert.equal(reconheceItauPrint([MP1, MP2, MP3]), false);
  assert.equal(reconheceSantanderPrint([MP1, MP2, MP3]), false);
});

test("Mercado Pago print: lê a fatura, total líquido e centavos ilegíveis pedem conferência", () => {
  // fora de ordem, e entre MP2 e MP3 não há pedaço repetido: a ordem vem do topo e das datas
  for (const ordem of [[MP3, MP1, MP2], [MP2, MP3, MP1], [MP3, MP2, MP1]]) {
    const g = lerMercadoPagoFaturaPrint(ordem, OPC);
    assert.deepEqual(g.erros, []);
    assert.deepEqual(g.itens.map((i) => i.descricao), ["Loja um", "LOJA DOIS", "LOJA TRES", "LOJA QUATRO"]);
  }
  const f = lerMercadoPagoFaturaPrint([MP3, MP1, MP2], OPC);
  assert.deepEqual(f.erros, []);
  assert.equal(f.leitor, "mercadopago-fatura-print");
  assert.equal(f.banco, "323");
  assert.equal(f.vencimento, "2026-12-14");
  assert.equal(f.fechamento, "2026-12-09");
  assert.equal(f.total_lancamentos_centavos, 20000);
  assert.equal(f.total_a_pagar_centavos, 16000);
  assert.deepEqual(f.itens.map((i) => [i.data, i.valor_centavos, i.parcela_atual ?? null, i.parcelas_total ?? null, i.descricao]), [
    ["2026-11-23", 10000, null, null, "Loja um"],
    ["2026-11-23", 5000, 1, 10, "LOJA DOIS"],
    ["2026-09-19", 3000, 3, 3, "LOJA TRES"],
    ["2025-03-01", 2000, 21, 21, "LOJA QUATRO"], // dia coberto: 1º de março
  ]);
  assert.deepEqual(f.pagamentos, [{ data: "2026-11-24", descricao: "Pagamento do cartão", valor_centavos: -4000 }]);
  assert.match(f.conferencia_manual ?? "", /R\$ 160,00/);
  assert.ok(f.avisos.some((a) => /coberta pelo botão amarelo/.test(a) && /LOJA QUATRO/.test(a)));
  // entre MP2 e MP3 não há pedaço repetido, mas MP3 começa com uma data: nada fica com data herdada
  assert.ok(!f.avisos.some((a) => /não há pedaço repetido/.test(a)));
});

test("Mercado Pago print: com os centavos legíveis, confere sozinho", () => {
  const topo = print(MP1.linhas.map((l) => (l.texto === "160”?" ? [[60, "16000"]] as Celula[] : l.celulas.map((c) => [c.x, c.texto] as Celula))));
  const f = lerMercadoPagoFaturaPrint([topo, MP2, MP3], OPC);
  assert.deepEqual(f.erros, []);
  assert.equal(f.conferencia_manual, undefined);
  assert.ok(f.avisos.some((a) => a.startsWith("Conferido")));
});

test("Mercado Pago print: faltando um print, a soma não bate e nada é importado", () => {
  const f = lerMercadoPagoFaturaPrint([MP1, MP3], OPC);
  assert.equal(f.itens.length, 0);
  assert.match(f.erros[0].motivo, /não bate com o total da fatura de dezembro no app \(R\$ 160,\?\?\)/);
});

// ---------------------------------------------------------------- Santander
// 100,00 + 50,00 (1/4) + 25,00 (2/3) = 175,00
const S1 = print([
  [[20, "08:03 4"]],
  [[20, "<"], [250, "Faturas"]],
  [[20, "—"], [75, "Fulano de Tal"], [400, "R$"]],
  [[420, "175,00 1"]],
  [[75, "Online 1234"]],
  [[30, "O"], [83, "Restaurante exemplo"]],
  [[83, "17/11/2026"], [420, "R$100,00 >"]],
  [[30, "O"], [83, "Loja parcelada"], [350, "Parcela 01 de 04"]],
  [[83, "15/11/2026"], [420, "R$50,00 >"]],
  [[30, "O"], [83, "Loja cortada"]], // cortado no rodapé
]);
const S2 = print([
  [[20, "<"], [250, "Faturas"]],
  [[83, "17/11/2026"], [420, "R$100,00 >"]], // cortado no topo
  [[30, "O"], [83, "Loja parcelada"], [350, "Parcela 01 de 04"]],
  [[83, "15/11/2026"], [420, "R$50,00 >"]],
  [[30, "Oo"], [83, "Outra loja"], [350, "Parcela 02 de O3"]],
  [[83, "03/10/2026"], [420, "R$25,00 >"]],
]);
const OPC_S = { diaVencimento: 10, diaFechamento: 1, hoje: "2026-12-05" };

test("Santander print: reconhece (e não confunde com Itaú ou Mercado Pago)", () => {
  assert.equal(reconheceSantanderPrint([S1, S2]), true);
  assert.equal(reconheceItauPrint([S1, S2]), false);
  assert.equal(reconheceMercadoPagoPrint([S1, S2]), false);
});

test("Santander print: lê a fatura conferindo com o total do cartão; vencimento pelo cadastro", () => {
  const f = lerSantanderFaturaPrint([S2, S1], OPC_S); // fora de ordem
  assert.deepEqual(f.erros, []);
  assert.equal(f.leitor, "santander-fatura-print");
  assert.equal(f.banco, "033");
  assert.deepEqual(f.finais, ["1234"]);
  assert.equal(f.total_lancamentos_centavos, 17500);
  assert.deepEqual(f.itens.map((i) => [i.data, i.valor_centavos, i.parcela_atual ?? null, i.parcelas_total ?? null, i.descricao]), [
    ["2026-11-17", 10000, null, null, "Restaurante exemplo"],
    ["2026-11-15", 5000, 1, 4, "Loja parcelada"],
    ["2026-10-03", 2500, 2, 3, "Outra loja"],
  ]);
  // última compra 17/11, fecha dia 1 → fecha 01/12, vence 10/12
  assert.equal(f.fechamento, "2026-12-01");
  assert.equal(f.vencimento, "2026-12-10");
});

test("Santander print: faltando o fim da lista, diz quanto falta", () => {
  const f = lerSantanderFaturaPrint([S1], OPC_S);
  assert.equal(f.itens.length, 0);
  assert.match(f.erros[0].motivo, /faltam R\$ 25,00/);
});

test("Santander print: sem os dias no cadastro do cartão, pede para informar", () => {
  const f = lerSantanderFaturaPrint([S1, S2], { diaVencimento: 10, diaFechamento: null, hoje: "2026-12-05" });
  assert.match(f.erros[0].motivo, /fechamento e de vencimento/);
});
