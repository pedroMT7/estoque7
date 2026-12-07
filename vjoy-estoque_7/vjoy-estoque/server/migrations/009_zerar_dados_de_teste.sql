-- Início do uso real (pedido em 02/10/2026): zera TODOS os dados de teste de estoque e de carregamento.
-- Roda uma única vez, no primeiro deploy desta versão.
-- Apaga: entradas, saídas, ajustes (estoque fica zerado), carregamentos e romaneios (numeração volta a 00001),
--        histórico de bipagens, separações, conferências e expedições, leituras enviadas sem internet.
-- Mantém: produtos (catálogo), clientes, ruas, pedidos importados, pedidos mensais, usuários e o log de auditoria.
--
-- PROTEÇÃO (03/11/2026): só apaga se o banco ainda NÃO tem uso real. Se existir qualquer entrada, saída, carregamento
-- ou leitura feita a partir de 03/10/2026 (o dia seguinte ao pedido), isso é dado real: nada é apagado, só fica
-- registrado no log. Assim, um banco antigo que nunca recebeu esta migração (ex.: Railway numa versão anterior)
-- não perde nada ao atualizar o sistema.
DO $$
DECLARE resumo jsonb; uso_real boolean;
BEGIN
  SELECT jsonb_build_object(
    'movimentacoes', (SELECT count(*) FROM movimentacoes),
    'carregamentos', (SELECT count(*) FROM carregamentos),
    'leituras', (SELECT count(*) FROM leituras)) INTO resumo;
  SELECT EXISTS (SELECT 1 FROM movimentacoes WHERE criado_em >= '2026-10-03 00:00:00-03')
      OR EXISTS (SELECT 1 FROM carregamentos WHERE criado_em >= '2026-10-03 00:00:00-03')
      OR EXISTS (SELECT 1 FROM leituras WHERE criado_em >= '2026-10-03 00:00:00-03') INTO uso_real;
  IF uso_real THEN
    INSERT INTO logs(usuario_id, acao, entidade, detalhes) VALUES (NULL, 'ZERAR_TESTES_PULADO', 'sistema',
      resumo || '{"motivo": "o banco já tinha uso real depois de 02/10/2026; nada foi apagado"}');
    RETURN;
  END IF;
  -- TRUNCATE não passa pelas travas de "histórico imutável" (elas bloqueiam alteração/exclusão linha a linha)
  TRUNCATE movimentacao_itens, ajustes, leituras, envios_aparelho, movimentacoes, carregamento_itens, carregamentos,
           expedicao_conferencias, expedicoes, conferencia_itens, conferencias, separacoes RESTART IDENTITY;
  -- celulares: descartam as leituras de teste que tinham guardado sem internet
  INSERT INTO sistema_config(chave, valor, atualizado_em) VALUES ('base_versao', md5(random()::text), now())
    ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor, atualizado_em = now();
  INSERT INTO logs(usuario_id, acao, entidade, detalhes) VALUES (NULL, 'DADOS_ZERADOS', 'sistema', resumo || '{"motivo": "início do uso real — dados de teste de estoque e carregamento apagados"}');
END $$;
