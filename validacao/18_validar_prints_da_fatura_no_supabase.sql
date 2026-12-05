-- =====================================================================
-- Simplifica Finanças v2 — VALIDAÇÃO DOS PRINTS DA FATURA NO SUPABASE (0019)
-- Confere que o bucket "documentos" aceita PNG/JPEG (os prints guardados
-- como originais da importação), que o limite de 10 MB continua e que o
-- Itaú está com o formato "print-fatura" homologado.
--
-- Como usar: SQL Editor do projeto simplifica-v2 → cole tudo → Run.
-- Só LÊ a configuração: não cria usuários nem grava nada.
--
-- O resultado aparece como uma mensagem de "erro" — é proposital:
--   "VALIDAÇÃO APROVADA ..."  → tudo certo
--   "VALIDAÇÃO REPROVADA ..." → copie a mensagem inteira e me envie
-- =====================================================================
do $validacao$
declare
  v_res    text;
  v_falhas text[] := '{}';
  v_total  integer := 0;
  v_b      record;
begin
  if to_regclass('public.versao_esquema') is null then
    raise exception 'ABORTADO: este banco não é o do Simplifica v2. Nenhuma verificação foi executada.';
  end if;
  execute $$select etapa from public.versao_esquema where sistema = 'simplifica-v2'$$ into v_res;
  if v_res is null or v_res < '6.2a-prints-da-fatura' then
    raise exception 'ABORTADO: a 0019 (prints da fatura) ainda não está instalada (etapa atual: %). Nenhuma verificação foi executada.', v_res;
  end if;

  select file_size_limit, allowed_mime_types into v_b from storage.buckets where id = 'documentos';
  v_total := v_total + 1;
  if not (v_b.allowed_mime_types @> array['image/png', 'image/jpeg']) then
    v_falhas := v_falhas || format('#1 bucket não aceita PNG/JPEG: %s', v_b.allowed_mime_types);
  end if;
  v_total := v_total + 1;
  if not (v_b.allowed_mime_types @> array['application/pdf', 'application/x-ofx', 'text/csv', 'text/plain']) then
    v_falhas := v_falhas || format('#2 bucket perdeu um tipo antigo: %s', v_b.allowed_mime_types);
  end if;
  v_total := v_total + 1;
  if v_b.file_size_limit is distinct from 10485760 then
    v_falhas := v_falhas || format('#3 limite do bucket mudou: %s', v_b.file_size_limit);
  end if;
  v_total := v_total + 1;
  if not exists (select 1 from public.instituicoes where codigo_compe = '341' and 'print-fatura' = any (formatos_homologados)) then
    v_falhas := v_falhas || '#4 Itaú sem o formato print-fatura homologado'::text;
  end if;
  v_total := v_total + 1;
  if not exists (select 1 from public.instituicoes where codigo_compe = '341' and 'pdf-fatura' = any (formatos_homologados)) then
    v_falhas := v_falhas || '#5 Itaú perdeu o formato pdf-fatura'::text;
  end if;

  if cardinality(v_falhas) = 0 then
    raise exception E'VALIDAÇÃO APROVADA: % de % verificações OK.\nNada foi gravado.', v_total, v_total;
  else
    raise exception E'VALIDAÇÃO REPROVADA: % de % OK, % falha(s):\n%',
      v_total - cardinality(v_falhas), v_total, cardinality(v_falhas), array_to_string(v_falhas, E'\n');
  end if;
end
$validacao$;
