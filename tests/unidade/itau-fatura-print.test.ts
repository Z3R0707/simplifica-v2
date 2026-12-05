// Fatura Itaú lida de PRINTS da tela do app. Dados SINTÉTICOS no layout dos
// prints reais (linhas e células como o OCR entrega, com as trocas típicas
// dele: "R5" no lugar de "R$", "lof" no lugar de "Iof", sobras de símbolos)
// — nenhum dado real do usuário.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { LinhaImagem, PrintLido } from "../../src/lib/importadores/ocr.ts";
import { lerItauFaturaPrint, reconheceItauPrint } from "../../src/lib/importadores/itau-fatura-print.ts";
import { anoDoMes, diaDeMes, juntarSequencias, ordenarSequencias, parcelaDoPrint, valorDoPrint } from "../../src/lib/importadores/print-comum.ts";

const LARGURA = 736;
/** Uma linha do print: células separadas por " | "; células a partir da 2ª ficam à direita quando `direita`. */
function print(linhas: (string | [string, string])[]): PrintLido {
  return {
    largura: LARGURA, altura: 1600,
    linhas: linhas.map((l, i): LinhaImagem => {
      const [esq, dir] = typeof l === "string" ? [l, null] : l;
      const celulas = [
        ...esq.split(" | ").map((t, j) => ({ x: 40 + j * 160, x2: 40 + j * 160 + 120, texto: t })),
        ...(dir ? [{ x: 500, x2: 690, texto: dir }] : []),
      ];
      return { pagina: 1, y: 100 + i * 40, y0: 100 + i * 40, y1: 120 + i * 40, confianca: 90, celulas, texto: celulas.map((c) => c.texto).join(" ") };
    }),
  };
}
const CABECALHO = ["13:41 | ll", "< | ItauUniclass... ---- 4321 | O", "Nov | Dez | Jan 27 | Fev 27", "R$ 500,00 | R$ 1.000,00 | R$ 250,00 | R:"];

// Fatura de dezembro: 500,00 + 3,00 (IOF) + 100,00 + 45,50 (2/10) + 251,50 (3/3) + 100,00 (5/5) = 1.000,00
const P1 = print([
  ...CABECALHO,
  "Lançamentos | & Filtros",
  "12 de novembro",
  ["Loja internacional", "R$ 500,00 >"],
  "exemplocity",
  "Cartão físico",
  "lof internacional -",
  ["loja internacional", "R$ 3,00"],
  "Cartão físico",
  "11 de novembro",
  "Mercado do",
  ["Bairro", "R5 100,00 >"],
  "Cartão virtual",
  "ANN Ada eacianalheva", // data cortada no rodapé (vira lixo)
]);
const P2 = print([
  ...CABECALHO,
  "Cartao fisico | Vos TESTA", // final do lançamento anterior, cortado no topo
  "11 de novembro",
  ["Bairro", "R5 100,00 >"], // repetido (sobreposição)
  "Cartão virtual",
  "6 de novembro",
  ["Pagamento com saldo", "-R$ 500,00"],
  "Cartão físico",
  "17 de outubro",
  ["Loja parcelada | i 9", "R$ 45,50 >"],
  "Parcela 2 de 10",
  "Cartão o físico",
  "5 de setembro",
  ["Outra loja", "R$ 251,50 '"],
  "Parcela 3 de 3",
  "Cartão físico",
  "10 de maio",
  ["Loja antiga", "R$ 100,00"], // cortado no rodapé (sem "Cartão")
]);
const P3 = print([
  ...CABECALHO,
  "P areia la 2 é de OF TO",
  "Cartão físico", // final cortado no topo
  "10 de maio",
  ["Loja antiga | sc", "R$ 100,00 ?"],
  "Parcela 5 de 5",
  "Cartão PES físico",
]);
const OPC = { diaVencimento: 14, hoje: "2026-12-05" };

test("print-comum: valores com as trocas do OCR", () => {
  assert.equal(valorDoPrint("R$ 1.234,56"), 123456);
  assert.equal(valorDoPrint("-R$ 1.234,56"), -123456);
  assert.equal(valorDoPrint("- R$12,34"), -1234);
  assert.equal(valorDoPrint("+ R$56,78"), 5678);
  assert.equal(valorDoPrint("R5 123,45 >"), 12345);
  assert.equal(valorDoPrint("R51,23"), 123, "o caractere depois do R é o $");
  assert.equal(valorDoPrint("|R$ 1.234,56/"), 123456);
  assert.equal(valorDoPrint("R:"), null);
  assert.equal(valorDoPrint("12.345.678 fulano"), null);
  assert.equal(valorDoPrint("R$72.50"), null, "ponto no lugar da vírgula não é aceito");
});

test("print-comum: datas, parcelas e ano do mês", () => {
  assert.deepEqual(diaDeMes("12 de novembro"), { dia: 12, mes: 11 });
  assert.deepEqual(diaDeMes("12de novembro"), { dia: 12, mes: 11 });
  assert.deepEqual(diaDeMes("4 de março"), { dia: 4, mes: 3 });
  assert.equal(diaDeMes("N de novembro"), null);
  assert.equal(diaDeMes("Pagamento do cartão"), null);
  assert.deepEqual(parcelaDoPrint("Parcela 2 de 10"), { atual: 2, total: 10 });
  assert.deepEqual(parcelaDoPrint("Parcela O5 de O6"), { atual: 5, total: 6 });
  assert.equal(parcelaDoPrint("Parcela 7 de 3"), null);
  assert.equal(anoDoMes(12, "2026-12-05"), 2026);
  assert.equal(anoDoMes(12, "2027-01-10"), 2026);
  assert.equal(anoDoMes(1, "2026-12-05"), 2027);
});

test("print-comum: junta prints tirando a maior sobreposição", () => {
  assert.deepEqual(juntarSequencias([["a", "b", "c"], ["b", "c", "d"], ["e"]], (x) => x), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(juntarSequencias([["a", "b"], ["a", "b"]], (x) => x), ["a", "b"], "print repetido");
  assert.deepEqual(juntarSequencias([["a", "x"], ["y", "a"]], (x) => x), ["a", "x", "y", "a"], "sem sobreposição: emenda");
});

test("print-comum: põe os prints na ordem da lista pela sobreposição", () => {
  const id = (x: string) => x;
  const ordem = (seqs: string[][]) => ordenarSequencias(seqs, id).map((s) => s.join(""));
  assert.deepEqual(ordem([["c", "d", "e"], ["a", "b", "c"], ["e", "f"]]), ["abc", "cde", "ef"]);
  assert.deepEqual(ordem([["e", "f"], ["c", "d", "e"], ["a", "b", "c"]]), ["abc", "cde", "ef"]);
  assert.deepEqual(ordem([["a", "b"], ["a", "b"], ["b", "c"]]), ["ab", "bc"], "repetido sai");
  assert.deepEqual(ordem([["a", "b", "c", "d"], ["b", "c"]]), ["abcd"], "contido em outro sai");
  assert.deepEqual(ordem([["x", "y"], ["a", "b"]]), ["xy", "ab"], "sem ligação: na ordem em que vieram");
  assert.deepEqual(ordem([["a", "b", "a"], ["b", "a", "b"]]), ["aba", "bab"], "sem ciclo");
});

test("Itaú print: reconhece e lê a fatura inteira, conferindo com o total do mês", () => {
  assert.equal(reconheceItauPrint([P1, P2, P3]), true);
  const f = lerItauFaturaPrint([P1, P2, P3], OPC);
  assert.deepEqual(f.erros, []);
  assert.equal(f.leitor, "itau-fatura-print");
  assert.equal(f.banco, "341");
  assert.deepEqual(f.finais, ["4321"]);
  assert.equal(f.vencimento, "2026-12-14");
  assert.equal(f.total_lancamentos_centavos, 100000);
  assert.deepEqual(f.itens.map((i) => [i.data, i.tipo, i.subtipo ?? null, i.valor_centavos, i.parcela_atual ?? null, i.parcelas_total ?? null, i.descricao]), [
    ["2026-11-12", "compra", null, 50000, null, null, "Loja internacional exemplocity"],
    ["2026-11-12", "encargo", "iof", 300, null, null, "Iof internacional loja internacional"],
    ["2026-11-11", "compra", null, 10000, null, null, "Mercado do Bairro"],
    ["2026-10-17", "compra", null, 4550, 2, 10, "Loja parcelada"],
    ["2026-09-05", "compra", null, 25150, 3, 3, "Outra loja"],
    ["2026-05-10", "compra", null, 10000, 5, 5, "Loja antiga sc"],
  ]);
  assert.deepEqual(f.pagamentos, [{ data: "2026-11-06", descricao: "Pagamento com saldo", valor_centavos: -50000 }]);
  assert.ok(f.avisos.some((a) => a.includes("bate com o total de Dez")));
});

test("Itaú print: faltando um print, a soma não bate e nada é importado", () => {
  const f = lerItauFaturaPrint([P1, P3], OPC);
  assert.equal(f.total_lancamentos_centavos, null);
  assert.equal(f.erros.length, 1);
  assert.match(f.erros[0].motivo, /não bate com o total de nenhum mês mostrado no app \(Nov R\$ 500,00, Dez R\$ 1\.000,00/);
});

test("Itaú print: prints escolhidos fora de ordem dão a mesma leitura", () => {
  const certo = lerItauFaturaPrint([P1, P2, P3], OPC);
  for (const ordem of [[P3, P1, P2], [P2, P3, P1], [P3, P2, P1], [P2, P1, P3]]) {
    const f = lerItauFaturaPrint(ordem, OPC);
    assert.deepEqual(f.erros, []);
    assert.deepEqual(f.itens, certo.itens);
    assert.deepEqual(f.pagamentos, certo.pagamentos);
  }
});

test("Itaú print: print repetido não duplica lançamento", () => {
  const f = lerItauFaturaPrint([P1, P1, P2, P2, P3], OPC);
  assert.deepEqual(f.erros, []);
  assert.equal(f.itens.length, 6);
});

test("Itaú print: sem dia de vencimento no cadastro do cartão, pede para informar", () => {
  const f = lerItauFaturaPrint([P1, P2, P3], { diaVencimento: null, hoje: "2026-12-05" });
  assert.match(f.erros[0].motivo, /dia de vencimento/);
  assert.equal(f.itens.length, 0);
});

test("Itaú print: valor ilegível vira erro, nunca chute", () => {
  const ruim = print([...CABECALHO, "Lançamentos", "12 de novembro", ["Loja", "R$ 5OO,00 >"], "Cartão físico"]);
  const f = lerItauFaturaPrint([ruim], OPC);
  assert.ok(f.erros.some((e) => /não consegui ler o valor de "Loja"/.test(e.motivo)));
});

test("Itaú print: não reconhece print de outro app", () => {
  const outro = print(["08:03", "< | Faturas", "Fulano | Online 9999 | R$ 999,99", "Loja | 14/11/2026 | R$149,80 >"]);
  assert.equal(reconheceItauPrint([outro]), false);
});
