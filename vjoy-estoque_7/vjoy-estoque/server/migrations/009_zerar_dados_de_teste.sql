-- Início do uso real (pedido em 02/10/2026): zera TODOS os dados de teste de estoque e de carregamento.
-- Roda uma única vez, no primeiro deploy desta versão.
-- Apaga: entradas, saídas, ajustes (estoque fica zerado), carregamentos e romaneios (numeração volta a 00001),
--        histórico de bipagens, separações, conferências e expedições, leituras enviadas sem internet.
-- Mantém: produtos (catálogo), clientes, ruas, pedidos importados, pedidos mensais, usuários e o log de auditoria.
DO $$
DECLARE resumo jsonb;
BEGIN
  SELECT jsonb_build_object(
    'movimentacoes', (SELECT count(*) FROM movimentacoes),
    'carregamentos', (SELECT count(*) FROM carregamentos),
    'leituras', (SELECT count(*) FROM leituras)) INTO resumo;
  -- TRUNCATE não passa pelas travas de "histórico imutável" (elas bloqueiam alteração/exclusão linha a linha)
  TRUNCATE movimentacao_itens, ajustes, leituras, envios_aparelho, movimentacoes, carregamento_itens, carregamentos,
           expedicao_conferencias, expedicoes, conferencia_itens, conferencias, separacoes RESTART IDENTITY;
  -- celulares: descartam as leituras de teste que tinham guardado sem internet
  INSERT INTO sistema_config(chave, valor, atualizado_em) VALUES ('base_versao', md5(random()::text), now())
    ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor, atualizado_em = now();
  INSERT INTO logs(usuario_id, acao, entidade, detalhes) VALUES (NULL, 'DADOS_ZERADOS', 'sistema', resumo || '{"motivo": "início do uso real — dados de teste de estoque e carregamento apagados"}');
END $$;
