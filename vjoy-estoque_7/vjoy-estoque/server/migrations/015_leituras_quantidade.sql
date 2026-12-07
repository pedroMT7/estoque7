-- Estação de etiquetas (25/11/2026: "lembrando que estamos bipando no celular"): o celular bipa e a etiqueta sai no
-- computador da impressora, que lê as leituras de carregamento novas. A leitura passa a guardar quantas peças foram
-- carregadas nela (bipar com quantidade), para sair uma etiqueta por peça. Leituras antigas ficam sem (contam como 1).
ALTER TABLE leituras ADD COLUMN IF NOT EXISTS quantidade INT CHECK (quantidade IS NULL OR quantidade >= 1);
CREATE INDEX IF NOT EXISTS leituras_carregamento_ok ON leituras (id) WHERE operacao = 'CARREGAMENTO' AND produto_id IS NOT NULL;
