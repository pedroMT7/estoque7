-- Carregamento por pedido (04/12/2026: "quando o pessoal da expedição for bipar pro carregamento, eles escolhem o pedido que vão
-- carregar"). O caminhão leva um ou mais pedidos do cliente (escolha opcional). Cada peça bipada conta para o pedido mais antigo
-- que ainda precisa dela. Produto fora dos pedidos, ou acima do que eles pedem, só entra com a senha de liberação e fica fora da conta.
CREATE TABLE IF NOT EXISTS carregamento_pedidos (
  carregamento_id INT NOT NULL REFERENCES carregamentos(id) ON DELETE CASCADE,
  pedido_id       INT NOT NULL REFERENCES pedidos(id),
  PRIMARY KEY (carregamento_id, pedido_id)
);
CREATE INDEX IF NOT EXISTS carregamento_pedidos_pedido ON carregamento_pedidos (pedido_id);

-- quanto de cada produto deste caminhão conta para cada pedido
CREATE TABLE IF NOT EXISTS carregamento_pedido_itens (
  carregamento_id INT NOT NULL REFERENCES carregamentos(id) ON DELETE CASCADE,
  pedido_id       INT NOT NULL REFERENCES pedidos(id),
  produto_id      INT NOT NULL REFERENCES produtos(id),
  quantidade      INT NOT NULL CHECK (quantidade > 0),
  PRIMARY KEY (carregamento_id, pedido_id, produto_id)
);
CREATE INDEX IF NOT EXISTS carregamento_pedido_itens_pedido ON carregamento_pedido_itens (pedido_id, produto_id);
