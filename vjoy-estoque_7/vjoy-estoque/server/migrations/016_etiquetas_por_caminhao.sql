-- Etiquetas por caminhão (25/11/2026: "quando for bipando vai formando uma lista e imprime tudo de uma vez").
-- Para cada caminhão e produto: quantas etiquetas já saíram (ou foram dispensadas). Para imprimir = peças no caminhão − impressas.
-- Quem imprime (Estação de etiquetas ou o computador da impressora no Carregamento) reserva antes de imprimir — assim a mesma
-- peça nunca sai duas vezes — e devolve o que não saiu (impressora sem responder).
-- Peça retirada do caminhão sai da conta sozinha (a quantidade do caminhão diminui).
-- As peças que já estavam nos caminhões quando esta versão entrou contam como impressas (não aparecem todas de uma vez na lista).
CREATE TABLE IF NOT EXISTS carregamento_etiquetas (
  carregamento_id INT NOT NULL REFERENCES carregamentos(id) ON DELETE CASCADE,
  produto_id      INT NOT NULL REFERENCES produtos(id) ON DELETE CASCADE,
  impressas       INT NOT NULL DEFAULT 0 CHECK (impressas >= 0),
  atualizado_em   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (carregamento_id, produto_id)
);
INSERT INTO carregamento_etiquetas(carregamento_id, produto_id, impressas)
  SELECT carregamento_id, produto_id, quantidade FROM carregamento_itens WHERE quantidade > 0
  ON CONFLICT (carregamento_id, produto_id) DO NOTHING;
