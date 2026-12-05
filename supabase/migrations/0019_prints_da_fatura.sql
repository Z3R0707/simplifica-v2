-- =====================================================================
-- Simplifica Finanças v2 — 0019 Fatura do cartão lida de PRINTS do app
--
-- Migração ADICIONAL sobre a 0018 (etapa "6.1f-data-da-compra"). Não apaga
-- nada, não cria tabelas e não altera dados já gravados. Tudo numa única
-- transação.
--
--   * Bucket "documentos": aceita também imagens PNG e JPEG (os prints da
--     fatura, guardados como originais da importação, igual ao PDF/CSV).
--     O limite de 10 MB por arquivo continua.
--   * Itaú: formato "print-fatura" homologado (leitor itau-fatura-print,
--     lido no navegador com OCR local; a soma tem que bater com o total do
--     mês mostrado no app — a mesma conferência das outras faturas).
-- =====================================================================
begin;

do $guarda$
begin
  if to_regclass('public.versao_esquema') is null
     or not exists (select 1 from public.versao_esquema where sistema = 'simplifica-v2' and etapa = '6.1f-data-da-compra') then
    raise exception 'ABORTADO: este banco não está na 0018 (data da compra) do Simplifica v2. Nada foi alterado.';
  end if;
end $guarda$;

update storage.buckets
   set allowed_mime_types = array['application/pdf', 'application/x-ofx', 'text/csv', 'text/plain', 'image/png', 'image/jpeg']
 where id = 'documentos';

update public.instituicoes
   set formatos_homologados = (select array(select distinct unnest(formatos_homologados || array['print-fatura']) order by 1))
 where codigo_compe = '341';

update public.versao_esquema set etapa = '6.2a-prints-da-fatura', aplicado_em = now() where sistema = 'simplifica-v2';
commit;
