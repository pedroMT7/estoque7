-- Etiqueta do produto para a impressora térmica (pedido de 13/11/2026): ao bipar no Carregamento, o sistema imprime
-- sozinho a etiqueta do produto (logo, empresa, descrição, GTIN, volume e código de barras EAN-13).
-- As etiquetas prontas da fábrica estão no formato .nlbl (ZebraDesigner/NiceLabel), que vem trancado e só o próprio programa abre.
-- Por isso o sistema desenha a etiqueta a partir destes dados: um registro por produto (e, se precisar, por cliente).
-- Etiqueta com desenho próprio de um cliente (ex.: EMMA) pode ser enviada em PDF/PNG: ver 011_etiquetas_imagem.sql.
CREATE TABLE produto_etiquetas (
  id             SERIAL PRIMARY KEY,
  codigo         TEXT NOT NULL,                                   -- código do produto (igual ao do catálogo); fica guardado mesmo se o produto ainda não estiver no catálogo
  cliente_id     INT REFERENCES clientes(id) ON DELETE CASCADE,   -- NULL = vale para todos os clientes; preenchido = etiqueta diferente só para este cliente
  gtin           TEXT NOT NULL CHECK (gtin ~ '^[0-9]{13}$'),      -- número do código de barras (EAN-13)
  descricao      TEXT,                                            -- texto que sai na etiqueta; NULL = descrição do catálogo
  volume         TEXT NOT NULL DEFAULT '1/1',
  origem         TEXT,                                            -- de onde veio: planilha, cadastro na tela…
  atualizado_em  TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_por INT REFERENCES usuarios(id)
);
CREATE UNIQUE INDEX produto_etiquetas_chave ON produto_etiquetas (codigo, COALESCE(cliente_id, 0));

-- Carga inicial: os GTINs das duas planilhas que vieram junto com as etiquetas (GTIN CORINO KING.xlsx e 3 EM 1.xlsx).
-- O texto da etiqueta é o da planilha (igual ao nome dos arquivos de etiqueta); quando é igual ao do catálogo fica NULL.
INSERT INTO produto_etiquetas (codigo, gtin, descricao, origem)
SELECT x.codigo, x.gtin, CASE WHEN p.descricao = x.descricao THEN NULL ELSE x.descricao END, x.origem
FROM (VALUES
    ('B3MV078BCL', 'BAU 3 EM 1 CAV MOLA VELUDO BG CLA 0,78 X 1,88 X 0,38', '7908444815880', 'Planilha 3 EM 1.xlsx'),
    ('B3MV088BCL', 'BAU 3 EM 1 CAV MOLA VELUDO BG CLA 0,88 X 1,88 X 0,38', '7908444815897', 'Planilha 3 EM 1.xlsx'),
    ('B3MV096BCL', 'BAU 3 EM 1 CAV MOLA VELUDO BG CLA 0,96 X 2,03 X 0,38', '7908444815903', 'Planilha 3 EM 1.xlsx'),
    ('B3V078BCL', 'BAU 3 EM 1 CAV VELUDO BG CLA 0,78 X 1,88 X 0,38', '7908444815859', 'Planilha 3 EM 1.xlsx'),
    ('B3V088BCL', 'BAU 3 EM 1 CAV VELUDO BG CLA 0,88 X 1,88 X 0,38', '7908444815866', 'Planilha 3 EM 1.xlsx'),
    ('B3V096BCL', 'BAU 3 EM 1 CAV VELUDO BG CLA 0,96 X 2,03 X 0,38', '7908444815873', 'Planilha 3 EM 1.xlsx'),
    ('BBK069BKLF', 'BAU FRT KINGSTAR LIGTH CORINO BRA 0,69 X 1,88 X 0,38', '7908444814630', 'Planilha GTIN CORINO KING.xlsx'),
    ('BBK069PKLF', 'BAU FRT KINGSTAR LIGTH CORINO PTO 0,69 X 1,88 X 0,38', '7908444814548', 'Planilha GTIN CORINO KING.xlsx'),
    ('BBK069TKLF', 'BAU FRT KINGSTAR LIGTH CORINO TAB 0,69 X 1,88 X 0,38', '7908444814562', 'Planilha GTIN CORINO KING.xlsx'),
    ('BBK078PKLL', 'BAU LAT KINGSTAR LIGTH CORINO PTO 0,78 X 1,88 X 0,38', '7908444814760', 'Planilha GTIN CORINO KING.xlsx'),
    ('BBK079BKLF', 'BAU FRT KINGSTAR LIGTH CORINO BRA 0,79 X 1,98 X 0,38', '7908444814388', 'Planilha GTIN CORINO KING.xlsx'),
    ('BBK079PKLF', 'BAU FRT KINGSTAR LIGHT CORINO PTO 0,79 X 1,98 X 0,38', '7908444814609', 'Planilha GTIN CORINO KING.xlsx'),
    ('BBK079TKLF', 'BAU FRT KINGSTAR LIGTH CORINO TAB 0,79 X 1,98 X 0,38', '7908444814678', 'Planilha GTIN CORINO KING.xlsx'),
    ('BBK088BKLL', 'BAU LAT KINGSTAR LIGTH CORINO BRA 0,88 X 1,88 X 0,38', '7908444814708', 'Planilha GTIN CORINO KING.xlsx'),
    ('BBK088PKLL', 'BAU LAT KINGSTAR LIGHT CORINO PTO 0,88 X 1,88 X 0,38', '7908444814692', 'Planilha GTIN CORINO KING.xlsx'),
    ('BBK088TKLL', 'BAU LAT KINGSTAR LIGTH CORINO TAB 0,88 X 1,88 X 0,38', '7908444814722', 'Planilha GTIN CORINO KING.xlsx'),
    ('BBK096BKLF', 'BAU FRT KINGSTAR LIGTH CORINO BRA 0,96 X 2,03 X 0,38', '7908444814647', 'Planilha GTIN CORINO KING.xlsx'),
    ('BBK096PKLF', 'BAU FRT KINGSTAR LIGHT CORINO PTO 0,96 X 2,03 X 0,38', '7908444814616', 'Planilha GTIN CORINO KING.xlsx'),
    ('BBK096PKLL', 'BAU LAT KINGSTAR LIGTH CORINO PTO 0,96 X 2,03 X 0,38', '7908444814715', 'Planilha GTIN CORINO KING.xlsx'),
    ('BBK096TKLF', 'BAU FRT KINGSTAR LIGTH CORINO TAB 0,96 X 2,03 X 0,38', '7908444814579', 'Planilha GTIN CORINO KING.xlsx'),
    ('BBK096TKLL', 'BAU LAT KINGSTAR LIGTH CORINO TAB 0,96 X 2,03 X 0,38', '7908444814739', 'Planilha GTIN CORINO KING.xlsx'),
    ('BBK128PKLF', 'BAU FRT KINGSTAR LIGTH CORINO PTO 1,28 X 1,88 X 0,38', '7908444814661', 'Planilha GTIN CORINO KING.xlsx'),
    ('BBK128TKLF', 'BAU FRT KINGSTAR LIGTH CORINO TAB 1,28 X 1,88 X 0,38', '7908444814685', 'Planilha GTIN CORINO KING.xlsx'),
    ('BBK138BKLF', 'BAU FRT KINGSTAR LIGTH CORINO BRA 1,38 X 1,88 X 0,38', '7908444814654', 'Planilha GTIN CORINO KING.xlsx'),
    ('BBK138PKLF', 'BAU FRT KINGSTAR LIGHT CORINO PTO 1,38 X 1,88 X 0,38', '7908444814623', 'Planilha GTIN CORINO KING.xlsx'),
    ('BBK138TKLF', 'BAU FRT KINGSTAR LIGTH CORINO TAB 1,38 X 1,88 X 0,38', '7908444814586', 'Planilha GTIN CORINO KING.xlsx'),
    ('BOK069PK', 'BOX KINGSTAR CORINO PTO 0,69 X 1,98 X 0,26', '7908444814777', 'Planilha GTIN CORINO KING.xlsx'),
    ('BOK079BK', 'BOX KINGSTAR CORINO BRA 0,79 X 1,98 X 0,26', '7908444814456', 'Planilha GTIN CORINO KING.xlsx'),
    ('BOK079PK', 'BOX KINGSTAR CORINO PTO 0,79 X 1,98 X 0,26', '7908444814395', 'Planilha GTIN CORINO KING.xlsx'),
    ('BOK079TK', 'BOX KINGSTAR CORINO TAB 0,79 X 1,98 X 0,26', '7908444814401', 'Planilha GTIN CORINO KING.xlsx'),
    ('BOK088BK', 'BOX KINGSTAR CORINO BRA 0,88 X 1,88 X 0,26', '7908444814487', 'Planilha GTIN CORINO KING.xlsx'),
    ('BOK088PK', 'BOX KINGSTAR CORINO PTO 0,88 X 1,88 X 0,26', '7908444814418', 'Planilha GTIN CORINO KING.xlsx'),
    ('BOK088TK', 'BOX KINGSTAR CORINO TAB 0,88 X 1,88 X 0,26', '7908444814425', 'Planilha GTIN CORINO KING.xlsx'),
    ('BOK096BK', 'BOX KINGSTAR CORINO BRA 0,96 X 2,03 X 0,26', '7908444814494', 'Planilha GTIN CORINO KING.xlsx'),
    ('BOK096PK', 'BOX CORINO PTO KINGSTAR 0,96 X 2,03 X 0,26', '7908444814784', 'Planilha GTIN CORINO KING.xlsx'),
    ('BOK096TK', 'BOX KINGSTAR CORINO TAB 0,96 X 2,03 X 0,26', '7908444814500', 'Planilha GTIN CORINO KING.xlsx'),
    ('BOK128BK', 'BOX KINGSTAR CORINO BRA 1,28 X 1,88 X 0,26', '7908444814746', 'Planilha GTIN CORINO KING.xlsx'),
    ('BOK128PK', 'BOX KINGSTAR CORINO PTO 1,28 X 1,88 X 0,26', '7908444814753', 'Planilha GTIN CORINO KING.xlsx'),
    ('BOK138BK', 'BOX KINGSTAR CORINO BRA 1,38 X 1,88 X 0,26', '7908444814470', 'Planilha GTIN CORINO KING.xlsx'),
    ('BOK138PK', 'BOX KINGSTAR CORINO PTO 1,38 X 1,88 X 0,26', '7908444814432', 'Planilha GTIN CORINO KING.xlsx'),
    ('BOK138TK', 'BOX KINGSTAR CORINO TAB 1,38 X 1,88 X 0,26', '7908444814449', 'Planilha GTIN CORINO KING.xlsx')
) AS x(codigo, descricao, gtin, origem)
LEFT JOIN produtos p ON p.codigo = x.codigo;
