// Importação da FATURA de um cartão (PDF, CSV ou prints do app): leitura no navegador com
// conferência do total, prévia no banco (o que já está lançado, o que é
// novo, antecipações e ajustes de centavos), confirmação e histórico.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { guardarArquivo, listar, rpc, sessaoAtual } from "../lib/api";
import { OCR_BASE, PDFJS_BASE } from "../config";
import { formatarData, hoje } from "../lib/datas";
import { formatarCentavos } from "../lib/dinheiro";
import { decodificar, sha256 } from "../lib/importadores/comum";
import { lerNubankFaturaCsv, reconheceNubankFaturaCsv, vencimentoDoNome } from "../lib/importadores/nubank-fatura-csv";
import type { FaturaLida } from "../lib/importadores/fatura-comum";
import { LEITORES_FATURA } from "../lib/importadores/faturas";
import { reconheceItauExtrato } from "../lib/importadores/itau-extrato-pdf";
import { lerItauFaturaPrint, reconheceItauPrint } from "../lib/importadores/itau-fatura-print";
import { lerMercadoPagoFaturaPrint, reconheceMercadoPagoPrint } from "../lib/importadores/mercadopago-fatura-print";
import { lerSantanderFaturaPrint, reconheceSantanderPrint } from "../lib/importadores/santander-fatura-print";
import { lerPrintsNoNavegador, type PrintLido } from "../lib/importadores/ocr";
import { lerLinhasPdfNoNavegador } from "../lib/importadores/pdf";
import type { Cartao, LinhaCartao } from "../lib/tipos";
import { Alerta, Campo, Carregando, Confirmar, TituloPagina, Valor, mensagemDeErro, useCadastros, useCarregar, useEnvio } from "../ui";

type Sugestao = "novo" | "ja_importado" | "ja_lancado" | "possivel_duplicado" | "antecipar";
type ImportacaoFatura = {
  id: string; versao: number; situacao: string; fatura_id: string; vencimento: string; itens_total: number;
  itens_lancados: number; itens_existentes: number; itens_antecipados: number; itens_ajustados: number; itens_ignorados: number;
};
type ItemFatura = {
  item_id: string; ordem: number; data: string; descricao: string; descricao_original: string; valor_centavos: number;
  tipo: "compra" | "encargo" | "credito"; parcela_atual: number | null; parcelas_total: number | null; antecipada: boolean; final: string | null;
  sugestao: Sugestao; ajuste_centavos: number; existente_descricao: string | null; existente_data: string | null; existente_competencia: string | null;
  vinculo_ordem: number | null; incluir: boolean; categoria_id: string | null; situacao: string;
};
type LinhaHistorico = {
  importacao_id: string; arquivo_nome: string; leitor: string; situacao: "previa" | "confirmada" | "cancelada"; competencia: string; vencimento: string;
  total_lancamentos_centavos: number; total_fatura_centavos: number; itens_total: number; itens_lancados: number; itens_existentes: number;
  itens_antecipados: number; itens_ajustados: number; itens_ignorados: number; criado_em: string; cancelada_motivo: string | null; versao: number;
};

const SUGESTAO: Record<Sugestao, { nome: string; classe: string }> = {
  novo: { nome: "Novo", classe: "selo-ok" },
  ja_importado: { nome: "Já importado", classe: "" },
  ja_lancado: { nome: "Já lançado", classe: "" },
  possivel_duplicado: { nome: "Possível duplicado", classe: "selo-previsto" },
  antecipar: { nome: "Antecipar", classe: "selo-neutro" },
};
const TRAVADAS: Sugestao[] = ["ja_importado", "ja_lancado"];
const LEITORES: Record<string, string> = {
  ...Object.fromEntries(LEITORES_FATURA.map((l) => [l.id, `Fatura do cartão ${l.banco} (PDF) — leitor conferido com arquivo real.`])),
  "nubank-fatura-csv": "Fatura do cartão Nubank (CSV) — leitor conferido com arquivo real.",
  "itau-fatura-print": "Fatura do cartão Itaú lida de prints da tela do app — confira a prévia com o app.",
  "mercadopago-fatura-print": "Fatura do cartão Mercado Pago lida de prints da tela do app — confira a prévia com o app.",
  "santander-fatura-print": "Fatura do cartão Santander lida de prints da tela do app — confira a prévia com o app.",
};
const mesAno = (iso: string) => `${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

// texto: conteúdo do CSV (para reler quando o vencimento muda); null no PDF.
// Prints: cada imagem é guardada como original, e `bytes` é o MANIFESTO (lista
// das imagens pelo hash): o hash dele identifica o conjunto de prints.
type Print = { nome: string; bytes: Uint8Array; mime: "image/png" | "image/jpeg"; hash: string; url: string };
type Arquivo = { nome: string; bytes: Uint8Array; tipo: "pdf" | "csv" | "print"; texto: string | null; prints?: Print[] };

const MAX_PRINTS = 30;
// leitores de prints, na ordem em que são testados (cada um reconhece a tela do seu app)
type OpcoesPrint = { diaVencimento: number | null; diaFechamento: number | null; hoje: string };
const LEITORES_PRINT: { banco: string; reconhece: (p: PrintLido[]) => boolean; ler: (p: PrintLido[], o: OpcoesPrint) => FaturaLida }[] = [
  { banco: "Itaú", reconhece: reconheceItauPrint, ler: lerItauFaturaPrint },
  { banco: "Mercado Pago", reconhece: reconheceMercadoPagoPrint, ler: lerMercadoPagoFaturaPrint },
  { banco: "Santander", reconhece: reconheceSantanderPrint, ler: lerSantanderFaturaPrint },
];
const TAMANHO_MAXIMO = 10 * 1024 * 1024;
const mimeDaImagem = (f: File): Print["mime"] | null =>
  f.type === "image/png" || /\.png$/i.test(f.name) ? "image/png" : f.type === "image/jpeg" || /\.jpe?g$/i.test(f.name) ? "image/jpeg" : null;

export function TelaImportarFatura({ cartaoId }: { cartaoId: string }) {
  const { instituicoes } = useCadastros();
  const cartaoQ = useCarregar(async () => {
    const [cad] = await listar<Cartao>("cartoes", { id: `eq.${cartaoId}` });
    const resumo = (await rpc<LinhaCartao[]>("cartoes_resumo")).find((r) => r.cartao_id === cartaoId) ?? null;
    return { cad: cad ?? null, resumo };
  }, [cartaoId]);
  const [arquivo, setArquivo] = useState<Arquivo | null>(null);
  const [lida, setLida] = useState<FaturaLida | null>(null);
  const [lendo, setLendo] = useState<string | null>(null);
  const [erroArquivo, setErroArquivo] = useState<string | null>(null);
  const [previa, setPrevia] = useState<{ imp: ImportacaoFatura; itens: ItemFatura[] } | null>(null);
  const [resultado, setResultado] = useState<ImportacaoFatura | null>(null);
  const historico = useCarregar(() => rpc<LinhaHistorico[]>("importacoes_fatura_do_cartao", { p_cartao_id: cartaoId }), [cartaoId, previa?.imp.id, resultado?.id]);
  const cartao = cartaoQ.dados?.cad ?? null;
  const nome = cartaoQ.dados?.resumo?.apelido ?? cartao?.apelido ?? "Cartão";

  const avisos = useMemo(() => {
    if (!lida || !cartao) return [];
    const a: string[] = [];
    const cod = instituicoes.find((i) => i.id === cartao.instituicao_id)?.codigo_compe;
    if (cod && lida.banco && Number(cod) !== Number(lida.banco)) a.push(`A fatura é do banco ${lida.banco}, mas este cartão está cadastrado em outro banco (${cod}). Confira se escolheu o cartão certo.`);
    if (cartao.final && lida.finais.length > 0 && !lida.finais.includes(cartao.final)) {
      a.push(`A fatura mostra os finais ${lida.finais.join(", ")}; o cadastro deste cartão diz ${cartao.final}. Confira (cartões virtuais têm outro final).`);
    }
    const dia = Number(lida.vencimento.slice(8, 10));
    // no CSV o vencimento vem do nome do arquivo (dia nominal), então não serve para corrigir o cadastro
    if (arquivo?.tipo === "pdf" && dia !== cartao.dia_vencimento) {
      a.push(`A fatura vence no dia ${dia}, mas o cadastro do cartão diz dia ${cartao.dia_vencimento}. A fatura importada fica com as datas do banco; corrija o cadastro em "Editar" para as próximas compras caírem na fatura certa.`);
    }
    // a mesma fatura importada em outro formato (PDF × CSV) tem outro arquivo: o sistema não recusa sozinho
    if (lida.vencimento && (historico.dados ?? []).some((h) => h.situacao === "confirmada" && h.vencimento.slice(0, 7) === lida.vencimento.slice(0, 7))) {
      a.push(`A fatura de ${mesAno(lida.vencimento)} deste cartão já foi importada. Importar de novo (por exemplo, o CSV depois do PDF) pode repetir lançamentos: na prévia, confira o que aparece como novo.`);
    }
    return a;
  }, [lida, cartao, instituicoes, arquivo, historico.dados]);

  // miniaturas dos prints: as URLs são liberadas quando os prints saem da tela
  useEffect(() => () => arquivo?.prints?.forEach((p) => URL.revokeObjectURL(p.url)), [arquivo]);

  // CSV: o vencimento é informado na tela; ao mudar, a leitura é refeita
  const relerCsv = (texto: string, vencimento: string | null) => setLida(lerNubankFaturaCsv(texto, vencimento));

  async function escolher(lista: FileList | null) {
    setErroArquivo(null); setLida(null); setArquivo(null);
    const arquivos = [...(lista ?? [])];
    if (arquivos.length === 0) return;
    if (arquivos.some((f) => mimeDaImagem(f))) return escolherPrints(arquivos);
    if (arquivos.length > 1) return setErroArquivo("Escolha um arquivo só (PDF ou CSV). Vários arquivos de uma vez, só prints da tela.");
    const f = arquivos[0];
    if (f.size > TAMANHO_MAXIMO) return setErroArquivo("Arquivo grande demais (máximo 10 MB).");
    const bytes = new Uint8Array(await f.arrayBuffer());
    if (f.name.toLowerCase().endsWith(".csv")) {
      const texto = decodificar(bytes);
      if (!reconheceNubankFaturaCsv(texto)) {
        return setErroArquivo("Não reconheci este CSV como fatura do cartão. É lida a fatura em CSV do Nubank (date, title, amount). Para o extrato da conta, use Saldos → conta → Importar extrato.");
      }
      setArquivo({ nome: f.name, bytes, tipo: "csv", texto });
      setLida(lerNubankFaturaCsv(texto, vencimentoDoNome(f.name)));
      return;
    }
    if (!(f.name.toLowerCase().endsWith(".pdf") || new TextDecoder("latin1").decode(bytes.slice(0, 5)) === "%PDF-")) {
      return setErroArquivo("Escolha a fatura em PDF ou o CSV do Nubank, baixados do app ou do site do banco.");
    }
    setLendo("Lendo o PDF…");
    try {
      const linhas = await lerLinhasPdfNoNavegador(bytes, PDFJS_BASE);
      if (linhas.length === 0) return setErroArquivo("Este PDF não tem texto (parece uma imagem ou digitalização). Baixe a fatura pelo app do banco.");
      const leitor = LEITORES_FATURA.find((l) => l.reconhece(linhas));
      if (!leitor) {
        const inicio = linhas.slice(0, 80).map((l) => l.texto).join(" ");
        // fatura do Itaú cujo PDF veio com o texto picotado (versão reduzida da fatura): as
        // palavras chegam com espaços no meio e não dá para saber quais espaços são reais
        const itauPicotado = /Resumo da fatura em R\$/.test(inicio) && /Total desta fatura/.test(inicio);
        return setErroArquivo(reconheceItauExtrato(linhas)
          ? "Isto é o extrato da conta, não a fatura do cartão. Importe pela conta (Saldos → conta → Importar extrato)."
          : itauPicotado
            ? "Esta fatura do Itaú veio num PDF com o texto quebrado (as palavras chegam com espaços no meio), e não dá para ler com segurança. Baixe a fatura de novo, de preferência pelo site do Itaú (Cartões → Fatura → Salvar PDF), ou use outra cópia dela."
            : `Não reconheci esta fatura. São lidas as faturas em PDF de: ${LEITORES_FATURA.map((l) => l.banco).join(", ")}.`);
      }
      setLida(leitor.ler(linhas));
      setArquivo({ nome: f.name, bytes, tipo: "pdf", texto: null });
    } catch (e) {
      const msg = String((e as Error)?.name ?? "") + String((e as Error)?.message ?? "");
      setErroArquivo(/password/i.test(msg) ? "Este PDF tem senha. Baixe a fatura sem senha pelo app ou site do banco." : "Não consegui abrir este PDF. Confira se o arquivo está inteiro.");
    } finally {
      setLendo(null);
    }
  }

  // prints da tela do app do banco: texto lido com OCR aqui no navegador (nada sai do aparelho)
  async function escolherPrints(arquivos: File[]) {
    if (arquivos.some((f) => !mimeDaImagem(f))) return setErroArquivo("Escolha só os prints (imagens PNG ou JPEG), sem misturar com PDF ou CSV.");
    if (arquivos.length > MAX_PRINTS) return setErroArquivo(`São no máximo ${MAX_PRINTS} prints de uma vez.`);
    if (arquivos.reduce((s, f) => s + f.size, 0) > TAMANHO_MAXIMO) return setErroArquivo("Os prints passam de 10 MB juntos. Escolha menos prints ou diminua a qualidade das imagens.");
    if (!cartao) return;
    const prints: Print[] = [];
    for (const f of arquivos) {
      const bytes = new Uint8Array(await f.arrayBuffer());
      prints.push({ nome: f.name, bytes, mime: mimeDaImagem(f)!, hash: await sha256(bytes), url: URL.createObjectURL(new Blob([bytes], { type: mimeDaImagem(f)! })) });
    }
    const soltar = () => prints.forEach((p) => URL.revokeObjectURL(p.url));
    setLendo("Preparando a leitura dos prints (na primeira vez baixa o leitor, cerca de 5 MB)…");
    try {
      const lidos = await lerPrintsNoNavegador(prints.map((p) => new Blob([p.bytes], { type: p.mime })), OCR_BASE,
        (feitos, total) => setLendo(`Lendo o print ${feitos + 1} de ${total}…`));
      const leitor = LEITORES_PRINT.find((l) => l.reconhece(lidos));
      if (!leitor) {
        soltar();
        return setErroArquivo(`Não reconheci estes prints como a fatura do cartão. São lidos os prints da tela de faturas do app: ${LEITORES_PRINT.map((l) => l.banco).join(", ")}.`);
      }
      const lida = leitor.ler(lidos, { diaVencimento: cartao.dia_vencimento ?? null, diaFechamento: cartao.dia_fechamento ?? null, hoje: hoje() });
      // o conjunto de prints é o mesmo em qualquer ordem: o manifesto lista as imagens pelo hash, em ordem
      const ordenados = [...prints].sort((a, b) => a.hash.localeCompare(b.hash));
      const manifesto = { formato: "prints-fatura", leitor: lida.leitor, prints: ordenados.map((p) => ({ hash: p.hash, tipo: p.mime, tamanho: p.bytes.length })) };
      const nome = prints.length === 1 ? prints[0].nome : `${prints.length} prints da fatura`;
      setLida(lida);
      setArquivo({ nome, bytes: new TextEncoder().encode(JSON.stringify(manifesto)), tipo: "print", texto: null, prints });
    } catch {
      soltar();
      setErroArquivo("Não consegui ler os prints. Confira a conexão (na primeira vez o leitor é baixado) e se as imagens abrem normalmente.");
    } finally {
      setLendo(null);
    }
  }

  function recomecar() { setArquivo(null); setLida(null); setPrevia(null); setResultado(null); setErroArquivo(null); }

  if (cartaoQ.carregando && !cartaoQ.dados) return <Carregando />;
  if (cartaoQ.erro) return <Alerta>{cartaoQ.erro}</Alerta>;
  if (!cartao) return <Alerta>Cartão não encontrado. <a href="#/cartoes">Voltar para cartões</a></Alerta>;

  return (
    <>
      <p className="trilha"><a href="#/cartoes">Cartões</a> · <a href={`#/cartao/${cartaoId}`}>{nome}</a></p>
      <TituloPagina titulo="Importar fatura" />
      {!previa && !resultado && (
        <section className="secao estreita importar-passo">
          <Campo rotulo="Fatura do cartão (PDF, CSV do Nubank ou prints do app)">
            {(id) => <input id={id} type="file" multiple disabled={lendo !== null} accept=".pdf,application/pdf,.csv,text/csv,.png,image/png,.jpg,.jpeg,image/jpeg"
              onChange={(e) => { void escolher(e.target.files); e.target.value = ""; }} />}
          </Campo>
          <p className="campo-ajuda">
            Cada lançamento da fatura é comparado com o que já está no cartão: parcelas já lançadas não se repetem, e os centavos de
            arredondamento ficam como o banco cobrou. Pagamentos da fatura não viram compras. Nada muda antes de você confirmar a prévia.
          </p>
          <p className="campo-ajuda">
            Fatura aberta (Itaú, Mercado Pago ou Santander): tire prints da tela de faturas do app, do topo (com o total) até o último
            lançamento, de preferência com um pedaço repetido entre um print e o seguinte, e escolha todos de uma vez. A leitura é feita
            aqui no navegador, e a soma tem que bater com o total mostrado no app.
          </p>
          {lendo && <p className="texto-suave" role="status">{lendo}</p>}
          {erroArquivo && <Alerta>{erroArquivo}</Alerta>}
        </section>
      )}
      {arquivo && lida && !previa && !resultado && (
        <ResumoFatura lida={lida} arquivo={arquivo} cartaoId={cartaoId} avisos={avisos} aoCriar={(imp, itens) => setPrevia({ imp, itens })}
          aoMudarVencimento={arquivo.tipo === "csv" && arquivo.texto !== null ? (v) => relerCsv(arquivo.texto!, v || null) : undefined} />
      )}
      {previa && !resultado && (
        <PreviaFatura previa={previa} aoConfirmar={(r) => { setPrevia(null); setResultado(r); }} aoDescartar={recomecar} />
      )}
      {resultado && (
        <section className="secao estreita">
          <h2>Fatura importada</h2>
          <ul className="lista-resultado">
            <li><strong>{resultado.itens_lancados}</strong> lançamento(s) novo(s)</li>
            {resultado.itens_existentes > 0 && <li><strong>{resultado.itens_existentes}</strong> já estavam no cartão e não foram repetidos</li>}
            {resultado.itens_antecipados > 0 && <li><strong>{resultado.itens_antecipados}</strong> parcela(s) antecipada(s) para esta fatura</li>}
            {resultado.itens_ajustados > 0 && <li><strong>{resultado.itens_ajustados}</strong> parcela(s) com centavos acertados pelo valor do banco</li>}
            {resultado.itens_ignorados > 0 && <li><strong>{resultado.itens_ignorados}</strong> deixado(s) de fora</li>}
          </ul>
          <PagamentosDaFatura importacaoId={resultado.id} />
          <div className="acoes acoes-esquerda">
            <a className="botao" href={`#/cartao/${cartaoId}/${resultado.vencimento.slice(0, 7)}`}>Ver a fatura</a>
            <button type="button" className="botao-secundario" onClick={recomecar}>Importar outra fatura</button>
          </div>
        </section>
      )}
      {!previa && (
        <HistoricoFatura dados={historico.dados ?? []} carregando={historico.carregando && !historico.dados} erro={historico.erro}
          aoRetomar={async (l) => {
            const itens = await rpc<ItemFatura[]>("importacao_fatura_itens_lista", { p_importacao_id: l.importacao_id });
            setResultado(null);
            setPrevia({ imp: { id: l.importacao_id, versao: l.versao, situacao: "previa", fatura_id: "", vencimento: l.vencimento, itens_total: l.itens_total,
              itens_lancados: 0, itens_existentes: 0, itens_antecipados: 0, itens_ajustados: 0, itens_ignorados: 0 }, itens });
          }}
          aoAlterar={historico.recarregar} />
      )}
    </>
  );
}

// ------------------------------------------------------------ resumo da leitura
function ResumoFatura({ lida, arquivo, cartaoId, avisos, aoCriar, aoMudarVencimento }: {
  lida: FaturaLida; arquivo: Arquivo; cartaoId: string; avisos: string[]; aoCriar: (imp: ImportacaoFatura, itens: ItemFatura[]) => void;
  aoMudarVencimento?: (vencimento: string) => void;
}) {
  const { chave, enviando, erro, enviar } = useEnvio("importacao-fatura-criar");
  // o CSV não traz o total da fatura: a soma só segue depois de a pessoa conferir com o app
  const csv = arquivo.tipo === "csv";
  const [conferiu, setConferiu] = useState(false);
  // CSV sem total, ou print com o total ilegível: a pessoa confere com o app antes de seguir
  const conferirManual = csv || !!lida.conferencia_manual;
  const bloqueado = lida.erros.length > 0 || lida.itens.length === 0 || (conferirManual && !conferiu);
  const compras = lida.itens.filter((i) => i.valor_centavos > 0).reduce((s, i) => s + i.valor_centavos, 0);
  const creditos = lida.itens.filter((i) => i.valor_centavos < 0).reduce((s, i) => s + i.valor_centavos, 0);
  return (
    <section className="secao estreita importar-passo">
      <h2>{arquivo.nome}</h2>
      <p className="texto-suave">{LEITORES[lida.leitor] ?? lida.leitor}</p>
      {arquivo.prints && (
        <div className="miniaturas-prints">
          {arquivo.prints.map((p, i) => (
            <a key={p.hash + i} href={p.url} target="_blank" rel="noreferrer" title={p.nome}><img src={p.url} alt={`Print ${i + 1}: ${p.nome}`} /></a>
          ))}
        </div>
      )}
      {aoMudarVencimento && (
        <Campo rotulo="Vencimento da fatura" ajuda="O CSV não traz o vencimento: veio do nome do arquivo. Ajuste se for outro (vale o mês).">
          {(id) => <input id={id} type="date" value={lida.vencimento} onChange={(e) => aoMudarVencimento(e.target.value)} />}
        </Campo>
      )}
      <ul className="lista-resultado">
        {lida.vencimento && <li>Fatura de <strong>{mesAno(lida.vencimento)}</strong>: vence em {formatarData(lida.vencimento)}{lida.fechamento ? `, fechou em ${formatarData(lida.fechamento)}` : ""}</li>}
        <li><strong>{lida.itens.length}</strong> lançamento(s) · compras e encargos <Valor centavos={compras} /> · créditos <Valor centavos={creditos} /></li>
        {!csv && lida.total_lancamentos_centavos !== null && <li>Total dos lançamentos segundo o banco: <Valor centavos={lida.total_lancamentos_centavos} /></li>}
        {csv && lida.total_lancamentos_centavos !== null && <li>Soma dos lançamentos do CSV: <strong><Valor centavos={lida.total_lancamentos_centavos} /></strong></li>}
        {lida.total_a_pagar_centavos !== null && lida.total_a_pagar_centavos !== lida.total_lancamentos_centavos && (
          <li className="texto-suave">Total a pagar da fatura: {formatarCentavos(lida.total_a_pagar_centavos)} (inclui saldo anterior e pagamentos feitos antes do vencimento)</li>
        )}
        {lida.pagamentos.length > 0 && (
          <li className="texto-suave">Pagamentos na fatura (não viram compras): {lida.pagamentos.map((p) => `${formatarData(p.data)} ${formatarCentavos(p.valor_centavos)}`).join(" · ")}</li>
        )}
      </ul>
      {lida.avisos.map((a) => <Alerta key={a} tipo="aviso">{a}</Alerta>)}
      {avisos.map((a) => <Alerta key={a} tipo="aviso">{a}</Alerta>)}
      {lida.erros.length > 0 && (
        <Alerta>
          {csv ? "A leitura do CSV encontrou problemas e, por segurança, nada será importado deste arquivo:"
            : arquivo.tipo === "print" ? "A leitura dos prints não fechou com a fatura mostrada no app e, por segurança, nada será importado:"
              : "A leitura não fechou com a fatura do banco e, por segurança, nada será importado deste arquivo:"}
          <ul className="lista-erros">{lida.erros.slice(0, 8).map((e) => <li key={`${e.linha}-${e.motivo}`}>{e.linha && arquivo.tipo !== "print" ? `lançamento ${e.linha}: ` : ""}{e.motivo}</li>)}</ul>
        </Alerta>
      )}
      {!csv && lida.conferencia_manual && lida.erros.length === 0 && (
        <div className="campo">
          <p className="campo-ajuda">{lida.conferencia_manual}</p>
          <label className="opcao-check">
            <input type="checkbox" checked={conferiu} onChange={(e) => setConferiu(e.target.checked)} /> Conferi: o total bate com a fatura no app
          </label>
        </div>
      )}
      {csv && lida.erros.length === 0 && lida.total_lancamentos_centavos !== null && (
        <div className="campo">
          <p className="campo-ajuda">
            O CSV não traz o total da fatura, então o Simplifica não consegue conferir sozinho se veio tudo. Compare a soma acima
            ({formatarCentavos(lida.total_lancamentos_centavos)}) com as compras da fatura no app do Nubank (ou no PDF). Centavos de IOF
            de compras em moeda estrangeira podem vir diferentes.
          </p>
          <label className="opcao-check">
            <input type="checkbox" checked={conferiu} onChange={(e) => setConferiu(e.target.checked)} /> Conferi: a soma bate com a fatura no app
          </label>
        </div>
      )}
      {erro && <Alerta>{erro}</Alerta>}
      <div className="acoes acoes-esquerda">
        <button type="button" className="botao" disabled={enviando || bloqueado} onClick={() => void enviar(async () => {
          const uid = sessaoAtual()?.usuario.id;
          if (!uid) throw new Error("sessão");
          const hash = await sha256(arquivo.bytes);
          let caminho: string, tamanho = arquivo.bytes.length;
          if (arquivo.prints) {
            // cada print guardado pelo próprio hash; o manifesto (texto) é o "arquivo" da importação
            for (const p of arquivo.prints) {
              await guardarArquivo(`${uid}/importacoes/prints/${p.hash}.${p.mime === "image/png" ? "png" : "jpg"}`, new Blob([p.bytes], { type: p.mime }), p.mime);
              tamanho += p.bytes.length;
            }
            caminho = `${uid}/importacoes/${hash}.json`;
            await guardarArquivo(caminho, new Blob([arquivo.bytes], { type: "text/plain" }), "text/plain");
          } else {
            caminho = `${uid}/importacoes/${hash}.${arquivo.tipo}`;
            await guardarArquivo(caminho, new Blob([arquivo.bytes]), csv ? "text/csv" : "application/pdf");
          }
          const imp = await rpc<ImportacaoFatura>("importacao_fatura_criar", {
            p_cartao_id: cartaoId, p_leitor: lida.leitor, p_arquivo_nome: arquivo.nome, p_arquivo_hash: hash, p_arquivo_caminho: caminho,
            p_arquivo_tamanho: Math.min(tamanho, TAMANHO_MAXIMO), p_finais: lida.finais.join(",") || null, p_vencimento: lida.vencimento, p_fechamento: lida.fechamento,
            p_total_lancamentos_centavos: lida.total_lancamentos_centavos, p_total_a_pagar_centavos: lida.total_a_pagar_centavos,
            p_itens: lida.itens, p_pagamentos: lida.pagamentos, p_chave_idempotencia: `${chave}-${hash.slice(0, 16)}`,
          });
          const itens = await rpc<ItemFatura[]>("importacao_fatura_itens_lista", { p_importacao_id: imp.id });
          aoCriar(imp, itens);
        })}>{enviando ? "Preparando a prévia…" : "Ver prévia"}</button>
      </div>
    </section>
  );
}

// ------------------------------------------------------------ prévia
function detalhe(i: ItemFatura, itens: ItemFatura[]): string | null {
  const parc = i.parcela_atual ? `${i.parcela_atual}/${i.parcelas_total}` : "";
  const dif = i.ajuste_centavos !== 0 ? ` · centavos acertados para o valor do banco (${i.ajuste_centavos > 0 ? "+" : "−"}${formatarCentavos(Math.abs(i.ajuste_centavos))})` : "";
  switch (i.sugestao) {
    case "ja_lancado":
      return i.parcela_atual ? `Parcela ${parc} já lançada: ${i.existente_descricao}${dif}`
        : `Desconto já lançado na antecipação de: ${i.existente_descricao}`;
    case "ja_importado": return "Já entrou por outra importação desta fatura";
    case "possivel_duplicado":
      return i.parcela_atual
        ? `Parcela ${parc} de "${i.existente_descricao}" já está na fatura de ${i.existente_competencia ? mesAno(i.existente_competencia) : "outro mês"}`
        : `Parecido com: ${i.existente_descricao}${i.existente_data ? ` em ${formatarData(i.existente_data)}` : ""}`;
    case "antecipar": {
      if (i.vinculo_ordem) {
        const base = itens.find((x) => x.ordem === i.vinculo_ordem);
        return `Antecipa a parcela ${parc} da compra "${base?.descricao ?? i.descricao}" desta mesma fatura`;
      }
      return `Antecipa a parcela ${parc} de "${i.existente_descricao}", que estava na fatura de ${i.existente_competencia ? mesAno(i.existente_competencia) : "outro mês"}${dif}`;
    }
    case "novo":
      if (i.antecipada) return `Parcela ${parc} antecipada sem a compra no Simplifica: entra como lançamento único`;
      if (i.parcela_atual) return i.parcela_atual === 1 ? `Compra em ${i.parcelas_total}x (as próximas parcelas vão para as faturas seguintes)`
        : `Compra em ${i.parcelas_total}x lançada a partir da parcela ${i.parcela_atual}`;
      if (i.tipo === "encargo") return "Encargo";
      if (i.tipo === "credito") return "Crédito na fatura";
      return null;
  }
}

function PreviaFatura({ previa, aoConfirmar, aoDescartar }: {
  previa: { imp: ImportacaoFatura; itens: ItemFatura[] }; aoConfirmar: (r: ImportacaoFatura) => void; aoDescartar: () => void;
}) {
  const { categorias } = useCadastros();
  const [itens, setItens] = useState(previa.itens);
  const [descartando, setDescartando] = useState(false);
  const { chave, enviando, erro, enviar } = useEnvio("importacao-fatura-confirmar");
  const original = useMemo(() => new Map(previa.itens.map((i) => [i.item_id, i])), [previa.itens]);
  const mudar = (id: string, campos: Partial<ItemFatura>) => setItens((l) => l.map((i) => (i.item_id === id ? { ...i, ...campos } : i)));
  const entram = itens.filter((i) => i.incluir && !TRAVADAS.includes(i.sugestao));
  const contagem = itens.reduce<Record<string, number>>((m, i) => ({ ...m, [i.sugestao]: (m[i.sugestao] ?? 0) + 1 }), {});
  const despesas = categorias.filter((c) => c.ativa && c.tipo === "despesa");
  return (
    <section className="importar-passo">
      <div className="totais">
        <div><p className="texto-suave">Vão entrar</p><p className="valor-destaque">{entram.length} de {itens.length}</p></div>
        <div><p className="texto-suave">Fatura de</p><p className="valor-destaque">{mesAno(previa.imp.vencimento)}</p></div>
        <div className="texto-suave previa-contagem">
          {(Object.keys(SUGESTAO) as Sugestao[]).filter((k) => contagem[k]).map((k) => <span key={k} className={`selo ${SUGESTAO[k].classe}`}>{SUGESTAO[k].nome}: {contagem[k]}</span>)}
        </div>
      </div>
      {contagem.possivel_duplicado > 0 && (
        <Alerta tipo="aviso">
          {contagem.possivel_duplicado} lançamento(s) parecem com algum que já está no cartão e ficaram desmarcados: marque só os que forem realmente outros.
        </Alerta>
      )}
      <div className="tabela-rolagem">
        <table className="tabela extrato previa">
          <thead><tr><th><span className="sr">Incluir</span></th><th>Data</th><th>Descrição</th><th className="num">Valor</th><th>Categoria</th></tr></thead>
          <tbody>
            {itens.map((i) => {
              const travado = TRAVADAS.includes(i.sugestao);
              const marcado = i.incluir && !travado;
              const d = detalhe(i, itens);
              return (
                <tr key={i.item_id} className={marcado ? "" : "linha-fora"}>
                  <td><input type="checkbox" aria-label={`Incluir ${i.descricao}`} checked={marcado} disabled={travado}
                    onChange={(e) => mudar(i.item_id, { incluir: e.target.checked })} /></td>
                  <td className="data">{formatarData(i.data)}</td>
                  <td>
                    <input className="campo-inline" aria-label="Descrição" value={i.descricao} maxLength={200} disabled={travado}
                      onChange={(e) => mudar(i.item_id, { descricao: e.target.value })} />
                    {i.parcela_atual && <span className="selo selo-neutro">{i.antecipada ? "Antecipada " : ""}{i.parcela_atual}/{i.parcelas_total}</span>}
                    <span className={`selo ${SUGESTAO[i.sugestao].classe}`}>{SUGESTAO[i.sugestao].nome}</span>
                    {d && <span className="texto-suave">{d}</span>}
                  </td>
                  <td className="num"><Valor centavos={i.valor_centavos} /></td>
                  <td>
                    {!travado && i.sugestao !== "antecipar" && (
                      <select aria-label="Categoria" value={i.categoria_id ?? ""} onChange={(e) => mudar(i.item_id, { categoria_id: e.target.value || null })}>
                        <option value="">Sem categoria</option>
                        {despesas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
                      </select>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {erro && <Alerta>{erro}</Alerta>}
      <div className="acoes">
        <button type="button" className="botao-secundario" onClick={() => setDescartando(true)}>Descartar prévia</button>
        <button type="button" className="botao" disabled={enviando} onClick={() => void enviar(async () => {
          const ajustes = itens.filter((i) => {
            const o = original.get(i.item_id)!;
            return o.incluir !== i.incluir || o.descricao !== i.descricao || o.categoria_id !== i.categoria_id;
          }).map((i) => ({ id: i.item_id, incluir: i.incluir, descricao: i.descricao, categoria_id: i.categoria_id }));
          const r = await rpc<ImportacaoFatura>("importacao_fatura_confirmar", { p_id: previa.imp.id, p_versao_esperada: previa.imp.versao, p_ajustes: ajustes, p_chave_idempotencia: chave });
          aoConfirmar(r);
        })}>{enviando ? "Importando…" : "Importar fatura"}</button>
      </div>
      {descartando && (
        <Confirmar titulo="Descartar prévia" rotuloAcao="Descartar" perigo
          texto={<p>Nada desta prévia entra no cartão. O arquivo continua guardado e pode ser importado de novo depois.</p>}
          aoFechar={() => setDescartando(false)}
          aoConfirmar={async () => { await rpc("importacao_fatura_desfazer", { p_id: previa.imp.id, p_versao_esperada: previa.imp.versao, p_motivo: "Prévia descartada", p_chave_idempotencia: null }); aoDescartar(); }} />
      )}
    </section>
  );
}

// ------------------------------------------------------------ histórico
function HistoricoFatura({ dados, carregando, erro, aoRetomar, aoAlterar }: {
  dados: LinhaHistorico[]; carregando: boolean; erro: string | null; aoRetomar: (l: LinhaHistorico) => Promise<void>; aoAlterar: () => void;
}) {
  const [desfazendo, setDesfazendo] = useState<LinhaHistorico | null>(null);
  const [aberta, setAberta] = useState<string | null>(null);
  const [erroRetomar, setErroRetomar] = useState<string | null>(null);
  if (carregando) return <Carregando />;
  if (erro) return <Alerta>{erro}</Alerta>;
  // importações desfeitas ficam guardadas no banco, mas não aparecem
  const lista = dados.filter((l) => l.situacao !== "cancelada");
  if (lista.length === 0) return null;
  return (
    <section className="secao">
      <h2>Faturas importadas deste cartão</h2>
      {erroRetomar && <Alerta>{erroRetomar}</Alerta>}
      <ul className="lista-simples">
        {lista.map((l) => {
          const dif = l.total_fatura_centavos - l.total_lancamentos_centavos;
          return (
            <li key={l.importacao_id} className={l.situacao === "cancelada" ? "linha-arquivada" : ""}>
              <div>
                <strong>Fatura de {mesAno(l.competencia)}</strong> <span className="texto-suave">{l.arquivo_nome}</span>
                <span className="texto-suave">
                  {l.situacao === "previa" ? `prévia com ${l.itens_total} lançamento(s), não confirmada`
                    : `${l.itens_lancados} novo(s), ${l.itens_existentes} já lançado(s), ${l.itens_antecipados} antecipado(s), ${l.itens_ajustados} ajuste(s) de centavos, ${l.itens_ignorados} de fora`}
                </span>
                {l.situacao === "confirmada" && (
                  <span className={`selo ${dif === 0 ? "selo-ok" : "selo-previsto"}`}>
                    {dif === 0 ? `Fatura confere com o banco (${formatarCentavos(l.total_lancamentos_centavos)})`
                      : `Banco ${formatarCentavos(l.total_lancamentos_centavos)}, aqui ${formatarCentavos(l.total_fatura_centavos)}`}
                  </span>
                )}
                {l.situacao === "cancelada" && <span className="selo">Desfeita{l.cancelada_motivo ? `: ${l.cancelada_motivo}` : ""}</span>}
                {aberta === l.importacao_id && <PagamentosDaFatura importacaoId={l.importacao_id} />}
              </div>
              <span className="acoes-linha">
                {l.situacao === "confirmada" && (
                  <button type="button" className="botao-texto" aria-expanded={aberta === l.importacao_id}
                    onClick={() => setAberta(aberta === l.importacao_id ? null : l.importacao_id)}>Pagamentos da fatura</button>
                )}
                {l.situacao === "previa" && <button type="button" className="botao-texto" onClick={() => { setErroRetomar(null); aoRetomar(l).catch((e) => setErroRetomar(mensagemDeErro(e))); }}>Continuar prévia</button>}
                {l.situacao !== "cancelada" && <button type="button" className="botao-texto botao-texto-perigo" onClick={() => setDesfazendo(l)}>{l.situacao === "previa" ? "Descartar" : "Desfazer"}</button>}
              </span>
            </li>
          );
        })}
      </ul>
      {desfazendo && (
        <Confirmar titulo={desfazendo.situacao === "previa" ? "Descartar prévia" : "Desfazer importação da fatura"} rotuloAcao={desfazendo.situacao === "previa" ? "Descartar" : "Desfazer"}
          perigo pedirMotivo="obrigatorio"
          texto={desfazendo.situacao === "previa" ? <p>Nada desta prévia entra no cartão.</p>
            : <p>As compras criadas por esta importação são canceladas (ficam no histórico, com o motivo), as parcelas antecipadas voltam para as faturas de origem
              e os centavos acertados voltam ao valor anterior. O que já estava lançado continua como estava.</p>}
          aoFechar={() => setDesfazendo(null)}
          aoConfirmar={async (motivo) => { await rpc("importacao_fatura_desfazer", { p_id: desfazendo.importacao_id, p_versao_esperada: desfazendo.versao, p_motivo: motivo, p_chave_idempotencia: null }); setDesfazendo(null); aoAlterar(); }} />
      )}
    </section>
  );
}

// ------------------------------------------------------------ pagamentos mostrados na fatura
const MAX_CENTAVOS_A_MAIS = 99; // o mesmo limite do banco (migração 0017)

export type PagamentoFatura = {
  ordem: number; data: string; descricao: string; valor_centavos: number; tipo: "fatura_anterior" | "antecipado";
  obrigacao_id: string | null; obrigacao: string | null; obrigacao_restante_centavos: number | null; registrado: boolean;
  pagamento_id: string | null; conta_sugerida_id: string | null; movimento_sugerido_id: string | null; movimento_sugerido: string | null;
};

export function PagamentosDaFatura({ importacaoId }: { importacaoId: string }) {
  const q = useCarregar(() => rpc<PagamentoFatura[]>("importacao_fatura_pagamentos", { p_importacao_id: importacaoId }), [importacaoId]);
  if (q.carregando && !q.dados) return <Carregando />;
  if (q.erro) return <Alerta>{q.erro}</Alerta>;
  const lista = q.dados ?? [];
  if (lista.length === 0) return null;
  return (
    <div className="pagamentos-fatura">
      <h3>Pagamentos mostrados na fatura</h3>
      <p className="campo-ajuda">
        Pagamentos não são compras. O pagamento da fatura anterior quita a anterior; o pagamento feito antes do vencimento desta fatura
        (antecipado) abate o que falta pagar nela — registre-o para o valor a pagar ficar igual ao do banco. Você decide cada um:
        vincular a uma saída do extrato, registrar saindo de uma conta, registrar <strong>sem conta</strong> (pago por fora, nenhum saldo
        muda) ou deixar sem registrar.
      </p>
      <ul className="lista-conciliacao">
        {lista.map((p) => <LinhaPagamentoFatura key={p.ordem} p={p} importacaoId={importacaoId} aoAlterar={q.recarregar} />)}
      </ul>
    </div>
  );
}

function LinhaPagamentoFatura({ p, importacaoId, aoAlterar }: { p: PagamentoFatura; importacaoId: string; aoAlterar: () => void }) {
  const { contas } = useCadastros();
  const ativas = contas.filter((c) => c.ativa);
  const [conta, setConta] = useState(p.conta_sugerida_id ?? ativas[0]?.id ?? "");
  const { chave, enviando, erro, enviar } = useEnvio("fatura-pagamento");
  const registrar = (alvo: { p_conta_id: string | null; p_movimento_id: string | null; p_sem_conta?: boolean }) => void enviar(async () => {
    await rpc("importacao_fatura_registrar_pagamento", { p_importacao_id: importacaoId, p_ordem: p.ordem, ...alvo, p_chave_idempotencia: `${chave}-${p.ordem}` });
    aoAlterar();
  });
  const tipo = p.tipo === "antecipado" ? "Pagamento antecipado desta fatura" : "Pagamento da fatura anterior";
  const restante = p.obrigacao_restante_centavos ?? 0;
  // até R$ 0,99 a mais: centavos que o banco cobrou junto (saldo da fatura anterior); entram como acréscimo
  const sobra = p.valor_centavos - restante;
  let situacao: ReactNode;
  if (p.registrado) situacao = <span className="selo selo-ok">Registrado{p.obrigacao ? ` em ${p.obrigacao}` : ""}</span>;
  else if (!p.obrigacao_id) situacao = <span className="texto-suave">A fatura que ele quita não está em aberto no Simplifica — nada a registrar.</span>;
  else if (restante <= 0) situacao = <span className="texto-suave">{p.obrigacao} já está paga no Simplifica — nada a registrar.</span>;
  else if (sobra > MAX_CENTAVOS_A_MAIS) situacao = <span className="texto-suave">O pagamento passa {formatarCentavos(sobra)} do que falta em {p.obrigacao} — confira os pagamentos já registrados nela.</span>;
  else situacao = (
    <span className="acoes-pendente">
      {sobra > 0 && <span className="texto-suave">{formatarCentavos(sobra)} a mais (centavos cobrados pelo banco) entram como acréscimo e quitam a fatura.</span>}
      {p.movimento_sugerido_id && (
        <button type="button" className="botao-secundario" disabled={enviando}
          onClick={() => registrar({ p_conta_id: null, p_movimento_id: p.movimento_sugerido_id })}>Vincular ao lançamento {p.movimento_sugerido}</button>
      )}
      <select aria-label={`Conta de onde saiu o pagamento de ${formatarData(p.data)}`} value={conta} onChange={(e) => setConta(e.target.value)}>
        {ativas.map((c) => <option key={c.id} value={c.id}>{c.apelido}</option>)}
      </select>
      <button type="button" className={p.movimento_sugerido_id ? "botao-texto" : "botao-secundario"} disabled={enviando || !conta}
        onClick={() => registrar({ p_conta_id: conta, p_movimento_id: null })}>Registrar saindo desta conta</button>
      <button type="button" className="botao-texto" disabled={enviando}
        onClick={() => registrar({ p_conta_id: null, p_movimento_id: null, p_sem_conta: true })}>Registrar sem conta (pago por fora)</button>
    </span>
  );
  return (
    <li>
      <div>
        <strong>{formatarData(p.data)} · <Valor centavos={p.valor_centavos} /></strong> <span className="texto-suave">{p.descricao}</span>
        <span className="texto-suave">{tipo}{p.obrigacao && !p.registrado ? ` → ${p.obrigacao} (falta pagar ${formatarCentavos(p.obrigacao_restante_centavos ?? 0)})` : ""}</span>
        {situacao}
        {erro && <Alerta>{erro}</Alerta>}
      </div>
    </li>
  );
}
