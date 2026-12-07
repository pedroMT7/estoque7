-- Melhorias das rotas (17/11/2026, pedido "faça do melhor jeito possível"):
-- - medidas e peso do caminhão: com a chave grátis do OpenRouteService, a rota de caminhão evita ruas, pontes e viadutos
--   onde ele não passa (altura, largura, comprimento, peso total e peso por eixo);
-- - celular do motorista: enviar a rota pelo WhatsApp com um toque.
ALTER TABLE veiculos ADD COLUMN IF NOT EXISTS altura_m      NUMERIC(4,2) CHECK (altura_m > 0 AND altura_m <= 6);
ALTER TABLE veiculos ADD COLUMN IF NOT EXISTS largura_m     NUMERIC(4,2) CHECK (largura_m > 0 AND largura_m <= 4);
ALTER TABLE veiculos ADD COLUMN IF NOT EXISTS comprimento_m NUMERIC(5,2) CHECK (comprimento_m > 0 AND comprimento_m <= 30);
ALTER TABLE veiculos ADD COLUMN IF NOT EXISTS peso_t        NUMERIC(6,2) CHECK (peso_t > 0 AND peso_t <= 80);       -- peso bruto total (carregado)
ALTER TABLE veiculos ADD COLUMN IF NOT EXISTS peso_eixo_t   NUMERIC(5,2) CHECK (peso_eixo_t > 0 AND peso_eixo_t <= 20); -- maior peso por eixo
ALTER TABLE veiculos ADD COLUMN IF NOT EXISTS telefone      TEXT;                                                    -- celular do motorista: 55 + DDD + número

-- carregamentos do dia e do dia anterior (a rota de amanhã usa o caminhão carregado hoje)
CREATE INDEX IF NOT EXISTS carregamentos_criado_em ON carregamentos(criado_em);
