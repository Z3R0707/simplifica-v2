// OCR de prints: tratamento da imagem e montagem das linhas a partir das
// palavras reconhecidas. Dados SINTÉTICOS (caixas no formato do Tesseract,
// layout parecido com o do app do Itaú) — nenhum dado real do usuário.
import { test } from "node:test";
import assert from "node:assert/strict";
import { escalaPara, palavrasParaLinhas, tratarPixels, type PalavraOcr } from "../../src/lib/importadores/ocr.ts";

const pal = (texto: string, x0: number, y0: number, x1: number, y1: number, confianca = 90): PalavraOcr => ({ texto, x0, x1, y0, y1, confianca });

test("escala: prints pequenos são ampliados até ~1800 px; grandes não encolhem", () => {
  assert.equal(escalaPara(600), 3);
  assert.equal(escalaPara(1170), 1800 / 1170);
  assert.equal(escalaPara(2000), 1);
  assert.equal(escalaPara(100), 4);
  assert.equal(escalaPara(0), 1);
});

test("linhas: palavras na mesma altura viram uma linha; descrição e valor em células separadas", () => {
  const linhas = palavrasParaLinhas([
    pal("R$", 420, 330, 445, 350), pal("52,30", 450, 330, 515, 350),
    pal("hamburguer", 35, 328, 270, 352), pal("Ifd*lanchonete", 35, 298, 150, 322),
    pal("Cartão", 35, 388, 95, 410), pal("físico", 100, 388, 165, 410),
  ], 2);
  assert.deepEqual(linhas.map((l) => l.texto), ["Ifd*lanchonete", "hamburguer R$ 52,30", "Cartão físico"]);
  assert.deepEqual(linhas[1].celulas.map((c) => c.texto), ["hamburguer", "R$ 52,30"]);
  assert.equal(linhas[1].pagina, 2);
  assert.equal(linhas[1].y, 328);
  assert.ok(linhas[0].y < linhas[1].y && linhas[1].y < linhas[2].y, "ordem de leitura, de cima para baixo");
});

test("linhas: valor um pouco mais alto/baixo que a descrição continua na mesma linha", () => {
  const linhas = palavrasParaLinhas([pal("Mercado", 106, 990, 190, 1012), pal("-R$12,34", 470, 994, 566, 1016)], 1);
  assert.equal(linhas.length, 1);
  assert.equal(linhas[0].celulas.length, 2);
});

test("linhas: valor maior e deslocado para baixo junta com a data; linhas de texto seguidas não se juntam", () => {
  // caixas medidas no print real: data 198,3–212,7 e valor 209,1–231,3 (~25% de sobreposição)
  const linhas = palavrasParaLinhas([
    pal("Loja", 82, 160, 150, 178), pal("exemplo", 155, 160, 200, 178),
    pal("03/02/2026", 82, 198.3, 200, 212.7), pal("R$99,90", 415, 209.1, 530, 231.3), pal(">", 545, 210, 555, 230),
  ], 1);
  assert.deepEqual(linhas.map((l) => l.texto), ["Loja exemplo", "03/02/2026 R$99,90 >"]);
  // descrição em duas linhas (Itaú): 30 px entre linhas de 22 px não se sobrepõem
  const duas = palavrasParaLinhas([pal("Ifd*lanchonete", 35, 298, 150, 320), pal("hamburguer", 35, 328, 270, 350)], 1);
  assert.equal(duas.length, 2);
});

test("linhas: ícone alto ao lado de duas linhas (Mercado Pago) não junta as duas", () => {
  const linhas = palavrasParaLinhas([
    pal("&", 25, 240, 95, 310, 10),
    pal("Mercado", 106, 250, 190, 272), pal("Livre", 195, 250, 245, 272), pal("-", 455, 259, 463, 262), pal("R$12,34", 470, 250, 566, 272),
    pal("Compra", 106, 285, 180, 305), pal("Parcela", 425, 285, 500, 305), pal("1", 505, 285, 512, 305), pal("de", 517, 285, 540, 305), pal("12", 545, 285, 566, 305),
  ], 1);
  assert.deepEqual(linhas.filter((l) => l.texto !== "&").map((l) => l.celulas.map((c) => c.texto)), [
    ["Mercado Livre", "- R$12,34"],
    ["Compra", "Parcela 1 de 12"],
  ]);
});

test("linhas: confiança da linha é a da pior palavra; palavras vazias são ignoradas", () => {
  const linhas = palavrasParaLinhas([pal("R$", 420, 10, 445, 30, 95), pal("1,23", 450, 10, 500, 30, 41), pal("  ", 10, 10, 20, 30)], 1);
  assert.equal(linhas.length, 1);
  assert.equal(linhas[0].confianca, 41);
  assert.equal(linhas[0].texto, "R$ 1,23");
});

test("tratamento: cinza com contraste esticado; fundo escuro é invertido", () => {
  // 90% fundo claro (200) e 10% texto médio (120): texto vira preto, fundo branco
  const claro = new Uint8ClampedArray([...Array(100)].flatMap((_, i) => (i < 90 ? [200, 200, 200, 255] : [120, 120, 120, 255])));
  assert.deepEqual(tratarPixels(claro), { invertido: false });
  assert.equal(claro[0], 255);
  assert.equal(claro[95 * 4], 0);
  // tema escuro: fundo 30, texto 220 → invertido (fundo branco, texto preto)
  const escuro = new Uint8ClampedArray([...Array(100)].flatMap((_, i) => (i < 90 ? [30, 30, 30, 255] : [220, 220, 220, 255])));
  assert.deepEqual(tratarPixels(escuro), { invertido: true });
  assert.equal(escuro[0], 255);
  assert.equal(escuro[95 * 4], 0);
});
