# Plano — importar a fatura do cartão a partir de prints (leitura local)

Situação: **proposta**, nada implementado. Revisto em 05/12/2026, quando trocamos a leitura por IA
pela leitura local.

## Objetivo

Importar a fatura **aberta** (ou fechada) a partir de prints da tela do app do banco, sem lançar
compra por compra. Isso cobre os bancos que não deixam exportar a fatura aberta.

A ideia é seguir **o mesmo modelo dos leitores de PDF e CSV**:

- tudo acontece no navegador, e nenhuma imagem sai do computador;
- não há IA, chave de API nem custo por uso;
- cada banco tem um leitor próprio, feito e conferido com prints reais;
- a leitura só é aceita quando a soma bate com o total que o banco mostra.

## Como funciona

```
PDF hoje:  arquivo → pdf.js extrai o texto ─────────────→ linhas → leitor do banco → FaturaLida
Print:     imagens → reconhecimento de texto (Tesseract) → linhas → leitor do banco → FaturaLida
                                                             ↑
                                     mesmo formato LinhaPdf (pagina = nº do print)
```

O único passo novo é o **reconhecimento de texto** (OCR), que transforma a imagem em palavras com
posição. Essas palavras viram o mesmo formato de linhas e células (`LinhaPdf`) que os leitores de
PDF já usam. Do leitor em diante é igual: `FaturaLida` → `importacao_fatura_criar` → prévia →
confirmar.

## O que não muda (já conferido no banco, `0010_etapa5_importacao_faturas.sql`)

- **Reimportar a fatura aberta toda semana**: cada conjunto de prints tem outro hash. Na prévia:
  - o que já veio antes aparece como **já importado**, travado;
  - a mesma compra com a descrição lida um pouco diferente aparece como **possível duplicado**,
    desmarcada;
  - parcela já lançada aparece como **já lançada**, porque casa pelo valor.
- **O PDF da fatura fechada depois** passa pelas mesmas regras e não duplica.
- **Total**: o servidor recusa se a soma ≠ total. É isso que protege contra erro do reconhecimento
  (um 8 lido como 3 não passa).
- Não precisa de Edge Function, segredo nem mudança nas funções do banco.

## Fases

### Fase 0 — teste de viabilidade (decide se segue)

1. Você manda 1 ou 2 conjuntos de prints da fatura aberta do banco que mais faz falta. Se usar tema
   escuro no app, mandar um print assim também.
2. Rodo o Tesseract aqui, fora do projeto, nos prints e comparo o texto lido com o que o print
   mostra:
   - valores e datas lidos certo (meta: 100% dos valores — sem isso a conferência recusa sempre);
   - descrições legíveis;
   - total da fatura aberta presente no print;
   - como aparecem pendentes, parcelas, estornos e IOF.
3. **Decisão**: se os valores saírem limpos, segue. Se não, testar um tratamento da imagem antes do
   reconhecimento (ampliar, tons de cinza, inverter o tema escuro). Se ainda assim falhar, paramos
   e reavaliamos.

⚠️ Os prints **nunca vão para o git** (são dados financeiros). Nos testes automáticos entra só o
texto reconhecido, com nomes e valores trocados.

#### Resultado da Fase 0 — 1ª rodada (05/12/2026)

Teste com 8 prints de 3 apps (Itaú, Mercado Pago e um terceiro app de tema laranja), usando
`tesseract.js` 7.0.0 com o idioma português. Os prints chegaram reduzidos para 589×1280 em JPEG;
o print original do celular tem resolução maior. Os valores não estão aqui de propósito.

| | Sem tratamento | Ampliado 3×, tons de cinza, contraste |
|---|---|---|
| Valores dos lançamentos | 1 erro (vírgula lida como `;` e dígito trocado) | **todos certos**, exceto 1 linha cortada no rodapé do print |
| Datas ("12 de novembro", "14/11/2026") | 1 erro ("11" lido como "N") | todas certas |
| "Parcela n de N" | certas; "O5" no lugar de "05" | certas; ainda "O6" (corrigir no campo) |
| Total no topo | Itaú sem a vírgula | Itaú e app laranja certos; **Mercado Pago não**: os centavos vêm em sobrescrito ("1.234⁵⁶") e se perdem |
| Descrições | espaços somem, `l`↔`i`; texto do Itaú embaralha quando "Parcela" está na mesma linha | melhora, mas não fica perfeito; só afeta o nome, não a deduplicação por valor |
| Tempo | ~1,2 s por print | ~2 s por print |

Conclusões:
- **Viável**, desde que a imagem seja **ampliada e tratada** antes do reconhecimento (entra na
  Fase 1).
- Linha **cortada** no rodapé ou no topo do print é descartada. Ela aparece inteira no print
  seguinte.
- **Mercado Pago**: o total do topo não serve. Usar a confirmação manual, ou o total de outra tela.
- O que cada app mostra:
  - **Itaú**: datas por grupo ("12 de novembro"); parcela com a data original da compra; total do
    mês na faixa do topo; "Pagamento com saldo" negativo, que é o pagamento da fatura anterior.
  - **Mercado Pago**: compras com sinal "−" e pagamento com "+", ao contrário do Simplifica, então
    o leitor inverte o sinal. Datas por grupo. Mostra "Fecha em … · Vence em …", então dá
    fechamento e vencimento.
  - **App laranja**: data completa por lançamento; agrupado por cartão (final), com subtotal por
    cartão.
- Faltam conjuntos **completos** (do topo ao fim da lista) para testar a junção dos prints e a
  conferência do total.

### Fase 1 — reconhecimento de texto no site

> **Andamento (05/12/2026): feito, não commitado.** Os arquivos estão listados abaixo.
>
> **Testado no navegador** com a mesma CSP do site: os 8 prints foram lidos em ~21 s (~2,6 s por
> print, contando o primeiro carregamento). Não apareceu nenhum erro no console. Todos os valores
> dos lançamentos saíram certos, inclusive o total do mês do Itaú.
>
> **Pendente:**
> - total em sobrescrito do Mercado Pago;
> - descrições às vezes embaralhadas: só o nome, os valores não são afetados.

- Feito:
  - `tesseract.js` 7.0.0 e `@tesseract.js-data/por` 1.0.0 com versão exata no `package.json`;
  - o `build.mjs` copia worker, núcleos LSTM e `por.traineddata.gz` (best_int) para
    `/assets/ocr-<versão>/`;
  - `OCR_BASE` em `src/config.ts`;
  - `'wasm-unsafe-eval'` no `netlify.toml`;
  - `src/lib/importadores/ocr.ts`;
  - testes em `tests/unidade/ocr.test.ts`.
- Tamanho baixado na primeira leitura: ~3,9 MB do núcleo (um dos três, conforme o navegador) +
  1,4 MB do idioma + ~0,2 MB de scripts. Depois fica no cache.
- Agrupamento em linhas, ajustado com as caixas reais:
  - o valor maior e deslocado entra na linha da data;
  - o sinal "-" solto entra na linha do valor;
  - o ícone alto fica sozinho;
  - a faixa da linha é a mediana, para a linha não crescer;
  - no Itaú, a linha do valor pode juntar duas linhas da descrição. O leitor do banco monta a
    descrição pelo bloco inteiro, então não atrapalha.

- Dependência `tesseract.js` com versão exata no `package.json`, como o `pdfjs-dist`.
- **Servido pelo próprio site**, como o pdf.js: o `build.mjs` copia o worker, o núcleo WASM e o
  idioma português (`por.traineddata`) para `/assets/ocr-<versão>/`. Por padrão o Tesseract baixa
  isso de um CDN, e a política de segurança do site (CSP) bloqueia; queremos que nada vá para fora
  mesmo.
- **CSP** no `netlify.toml`:
  - incluir `'wasm-unsafe-eval'` em `script-src` (exigido para rodar WASM);
  - worker carregado de arquivo, sem `blob:` (`workerBlobURL: false`);
  - `blob:` em `img-src`, para as miniaturas.
- Carregado **só quando um print é escolhido**: o download de alguns MB acontece uma vez e fica no
  cache.
- `src/lib/importadores/ocr.ts`: `extrairLinhasDeImagens(imagens) → LinhaPdf[]`.
  - Antes do reconhecimento, preparar cada imagem num canvas: ampliar, tons de cinza e inverter se
    o fundo for escuro.
  - Agrupar as palavras em linhas pela altura, como faz o `pdf.ts`, guardando o número do print em
    `pagina`.
- Testes em `tests/unidade/ocr.test.ts`, só do agrupamento em linhas, com caixas de palavras
  fixas.

### Fases 2 e 3 — andamento (05/12/2026): feito para o Itaú, não commitado

- `src/lib/importadores/print-comum.ts` reúne o que serve para todos os bancos:
  - `juntarSequencias` (a maior sobreposição entre prints; sem sobreposição, emenda);
  - `valorDoPrint` (aceita "R5"/"RS" no lugar de "R$");
  - `diaDeMes`;
  - `parcelaDoPrint` (aceita "O" no lugar de "0");
  - `anoDoMes`.
- `src/lib/importadores/itau-fatura-print.ts` (`reconheceItauPrint`, `lerItauFaturaPrint`).
  - A junção trabalha com **eventos** (datas e lançamentos completos), não com linhas de texto.
  - O lançamento cortado no topo ou no rodapé de cada print é descartado.
  - A fatura é a do mês da faixa do topo cujo total é **igual** à soma lida. Assim não é preciso
    saber qual mês está selecionado no app.
  - O vencimento vem do cadastro do cartão.
- **Prints reais** (5 prints de uma fatura aberta, lidos no navegador):
  - 16 lançamentos, com a soma igual ao total do mês;
  - datas e parcelas certas, IOF como encargo, pagamento da fatura anterior separado;
  - final do cartão lido.
- **Casos de erro testados:**
  - os 3 prints antigos, com buracos, foram recusados com a soma e os totais de cada mês na
    mensagem;
  - prints repetidos dão o mesmo resultado;
  - prints escolhidos fora de ordem: `ordenarSequencias` põe na ordem da lista pela sobreposição
    (antes, fora de ordem, a soma passava do total e a leitura era recusada).
- Testes em `tests/unidade/itau-fatura-print.test.ts`, com dados sintéticos no layout real.
- As descrições de linhas com parcela saem com sobras do OCR; os valores não são afetados.

### Fases 4 e 5 — andamento (05/12/2026): tela ligada, não commitado

- Tela "Importar fatura": o campo aceita vários prints (PNG/JPEG) de uma vez, até 30 e 10 MB
  juntos. Mostra "Lendo o print N de M…", as miniaturas dos prints ao lado do resumo e as
  mensagens de erro (prints não reconhecidos, soma que não bate, sem dia de vencimento).
- Guardados no Storage: cada print em `{uid}/importacoes/prints/{hash}.jpg|png` e um
  **manifesto** (texto, lista dos prints pelo hash, em ordem de hash) em
  `{uid}/importacoes/{hash}.json`. O hash do manifesto identifica o conjunto: o mesmo conjunto,
  em qualquer ordem, não é importado duas vezes.
- CSP: `img-src` ganhou `blob:` (miniaturas).
- Migração `0019_prints_da_fatura.sql`: o bucket aceita `image/png` e `image/jpeg`; o Itaú ganha o
  formato `print-fatura`; etapa `6.2a-prints-da-fatura`. Validação:
  `validacao/18_validar_prints_da_fatura_no_supabase.sql`.
- Testado no navegador (site montado contra um Supabase simulado, com a CSP do site), com os 5
  prints reais escolhidos fora de ordem: todos os lançamentos lidos e a soma igual ao total do mês, 5 imagens
  e o manifesto enviados, prévia com todos os lançamentos. Sem erros no console.
- 0019 aplicada no Supabase real em 05/12/2026 e validação 18 aprovada (5 de 5); registro em
  `docs/homologacao-prints-da-fatura-0019-supabase-real.txt`.
- Falta: importar uma fatura de verdade pelos prints (site publicado em 05/12/2026).

### Mercado Pago e Santander — andamento (05/12/2026): leitores feitos, não commitados

- `mercadopago-fatura-print.ts`:
  - lançamento = linha do nome (valor à direita) + linha do tipo ("Compra", "Pagamento"…);
  - o total do app é o líquido (lançamentos menos pagamentos);
  - os centavos do total saem pequenos e o OCR não lê. Com os reais batendo, a tela pede para a
    pessoa marcar que conferiu no app (`conferencia_manual`);
  - vencimento e fechamento lidos do print ("Fecha em 9/dez · Vence em 14/dez");
  - data coberta pelo botão amarelo: se sobra o fim do nome do mês, entra o dia 1º com aviso
    para corrigir depois. Se não sobra nada do mês, não dá para perceber (limite conhecido).
- `santander-fatura-print.ts`:
  - lançamento = linha do nome (parcela à direita) + linha da data completa com o valor;
  - total e final do cartão no bloco do topo;
  - vencimento pelo cadastro do cartão (fecha dia X, vence dia Y), a partir da compra mais recente.
- `ordenarSequencias` ganhou `pesoDaCadeia`: prints sem pedaço repetido entre si vão na ordem do
  topo da tela e depois das datas, e não mais na ordem em que foram escolhidos.
- Prints reais:
  - Mercado Pago (3 prints, escolhidos fora de ordem): todos os lançamentos e o pagamento lidos;
    os reais do total conferem;
  - Santander (2 prints): a lista não estava inteira, e o leitor recusou dizendo quanto falta.
    Falta homologar com a lista inteira.

### Fase 2 — juntar prints sobrepostos

Fatura aberta no celular pede vários prints rolando a tela, e o fim de um repete o começo do
próximo.

- `juntarPrints(linhasPorPrint)`: entre o print N e o N+1, procura a maior sequência de linhas do
  fim de N que se repete no começo de N+1 e remove a repetição.
  - Só considera sequência de **2 linhas ou mais**. Assim, dois cafés de R$ 6,00 no mesmo dia não
    são confundidos com sobreposição.
  - Ignora o cabeçalho fixo do app, que aparece em todos os prints.
- Se mesmo assim sobrar ou faltar linha, a conferência do total recusa e a tela pede os prints de
  novo, com mais sobreposição.
- Na tela, os prints vão em ordem (pelo horário do arquivo, com opção de reordenar).
- Testes com sequências fixas: sobreposição de 1, 2 e 5 linhas, sem sobreposição e compras iguais
  legítimas.

### Fase 3 — leitor do primeiro banco

- `src/lib/importadores/<banco>-fatura-print.ts` com `reconhece` e `ler`, como os de PDF, e uma
  lista `LEITORES_PRINT` ao lado de `LEITORES_FATURA`.
- Regras herdadas dos leitores de PDF:
  - datas sem ano ("12 NOV") via `dataSemAno` e `dataCompraParcela`;
  - valores só pelo `valorBr` (rígido): o que não for reconhecido como valor vira **erro**, nunca
    chute;
  - correção de troca de letra por número (O→0, l→1, S→5) **só dentro do campo de valor**;
  - parcelas "n/N", estornos e IOF conforme o layout do banco.
- **Total**: o "fatura atual R$ X" do print vira `total_lancamentos_centavos`. Se o print não
  mostrar o total, vale a confirmação manual, como no CSV do Nubank.
- **Pendentes**: regra definida na Fase 0, a partir de como o banco mostra e soma.
- **Vencimento**: do print, ou do cadastro do cartão, editável na tela.
- Testes em `tests/unidade/<banco>-fatura-print.test.ts` com o texto reconhecido dos prints reais,
  anonimizado.

### Fase 4 — tela `src/telas/importar-fatura.tsx`

- O campo aceita também imagens (`image/png, image/jpeg`), várias de uma vez.
- Progresso "Lendo print 2 de 4…".
- Na conferência, miniaturas dos prints ao lado da lista lida.
- Guarda no Storage os prints e um manifesto, `{uid}/importacoes/print-{hash}.json` com a lista
  dos prints. O manifesto atende a exigência de **um** arquivo original, sem mudar a função do
  banco.
- `DESCRICAO_LEITOR`: "Fatura do cartão <Banco> lida de prints da tela — confira com o app".
- Mensagens claras para: banco não reconhecido, valor ilegível ("mande o print N de novo, mais
  nítido") e total que não bate.

### Fase 5 — migração pequena, homologação e documentação

- Migração `0019`: registrar o formato `print-fatura` como homologado para o banco, como a 0012
  fez com os PDFs, e `versao_esquema`. Validação em `validacao/` e teste em `supabase/tests/`.
- Testes locais: `npm test` e `supabase/tests/rodar_testes.sh`.
- No site real, com prints reais:
  - importar a fatura aberta;
  - reimportar uma semana depois;
  - importar o PDF fechado.

  Conferir que nada duplica. Registrar em `docs/homologacao-leitura-print-supabase-real.txt`.
- Seção nova no `LEIA-ME.md`.
- Bancos seguintes: um leitor por vez, cada um com prints reais, só a Fase 3.

## Riscos

| Risco | Como fica coberto |
|---|---|
| Reconhecimento erra um número | Total precisa bater; valor fora do padrão vira erro; miniaturas na conferência |
| Linha repetida ou faltando entre prints | Junção exige 2+ linhas iguais; o total recusa o resto |
| Banco muda a tela do app | `reconhece` deixa de reconhecer → mensagem clara; ajusta o leitor com prints novos |
| Tema escuro, print pequeno | Tratamento da imagem na Fase 1; testado na Fase 0 |
| Download pesado | Só quando escolhe print; cache permanente em `/assets` |
| Compra pendente que muda depois | Regra da Fase 0; na reimportação o valor novo aparece e o antigo pode ser excluído |
