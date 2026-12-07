-- Etiqueta exatamente como foi desenhada (pedido de 16/11/2026: "o modelo da etiqueta tem que sair exatamente como mandei").
-- Além da imagem (PNG vinda de PDF/PNG), a tabela passa a guardar o ARQUIVO DE IMPRESSÃO do ZebraDesigner (.prn, em ZPL):
-- são os mesmos comandos que o ZebraDesigner manda para a impressora, então a etiqueta sai idêntica.
-- formato = 'PNG' (coluna imagem = PNG preto e branco) ou 'PRN' (coluna imagem = bytes do .prn, como vieram;
-- largura_px/altura_px = ^PW/^LL do arquivo, em pontos da impressora).
-- O modelo V-JOY desenhado pelo sistema (tabela produto_etiquetas, 010) deixou de ser impresso; os dados ficam guardados.
ALTER TABLE etiquetas_imagem ADD COLUMN IF NOT EXISTS formato TEXT NOT NULL DEFAULT 'PNG';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'etiquetas_imagem_formato_check') THEN
    ALTER TABLE etiquetas_imagem ADD CONSTRAINT etiquetas_imagem_formato_check CHECK (formato IN ('PNG', 'PRN'));
  END IF;
END $$;
