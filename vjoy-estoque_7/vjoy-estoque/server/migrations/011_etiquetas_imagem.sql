-- Etiqueta com desenho próprio (pedido de 13/11/2026): quando a etiqueta de um produto não é do modelo V-JOY
-- (ex.: etiqueta da EMMA, com logo e SKU do cliente), ela sai do ZebraDesigner/NiceLabel em PDF e entra aqui como
-- imagem PNG (o navegador converte o PDF antes de enviar). Ao bipar, a imagem tem prioridade sobre o modelo V-JOY.
-- produto_id vazio = enviada e ainda não ligada a um produto (a pessoa escolhe o produto na tela ou no carregamento).
-- cliente_id vazio = vale para qualquer cliente; preenchido = só nos caminhões daquele cliente (tem prioridade).
-- Várias imagens no mesmo produto (ex.: VOLUME 1 e VOLUME 2) saem todas, em ordem de nome, para cada peça.
-- dpi = resolução em que a imagem foi preparada, a mesma da impressora (203 na TLP 2844): cada pixel vira um ponto da
-- térmica e a etiqueta sai no tamanho real, sem esticar (é o que mantém o código de barras legível).
CREATE TABLE IF NOT EXISTS etiquetas_imagem (
  id            SERIAL PRIMARY KEY,
  nome          TEXT NOT NULL,
  produto_id    INT REFERENCES produtos(id) ON DELETE SET NULL,
  cliente_id    INT REFERENCES clientes(id) ON DELETE SET NULL,
  largura_px    INT NOT NULL,
  altura_px     INT NOT NULL,
  dpi           INT NOT NULL DEFAULT 203 CHECK (dpi BETWEEN 100 AND 600),
  imagem        BYTEA NOT NULL,
  usuario_id    INT REFERENCES usuarios(id),
  criado_em     TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS etiquetas_imagem_produto ON etiquetas_imagem(produto_id);
