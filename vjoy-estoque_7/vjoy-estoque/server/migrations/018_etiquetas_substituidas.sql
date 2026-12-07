-- Etiqueta nova troca a anterior do mesmo produto (26/11/2026: "faça isso pra mim" — refazer uma etiqueta no ZebraDesigner e
-- mandar de novo não pode deixar as duas saindo a cada peça). A anterior fica guardada, sem produto, com a marca de quando foi
-- substituída, de qual produto era e por qual etiqueta; na tela dá para usar as duas (ex.: volume 1 e volume 2 em arquivos
-- separados) ou voltar a usar a antiga.
ALTER TABLE etiquetas_imagem ADD COLUMN IF NOT EXISTS substituida_em TIMESTAMPTZ;
ALTER TABLE etiquetas_imagem ADD COLUMN IF NOT EXISTS substituida_produto_id INT REFERENCES produtos(id) ON DELETE SET NULL;
ALTER TABLE etiquetas_imagem ADD COLUMN IF NOT EXISTS substituida_por INT REFERENCES etiquetas_imagem(id) ON DELETE SET NULL;
