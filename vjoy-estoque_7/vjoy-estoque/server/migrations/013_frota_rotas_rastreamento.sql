-- Rotas de entrega e rastreamento da frota (pedido de 16/11/2026: "uma aba de rastreamento de motoristas, temos tags nos
-- caminhões, e uma aba que faz a rota igual Rota Brasil"). Só serviços grátis: OpenStreetMap (mapa, endereço, praças de
-- pedágio), OSRM ou OpenRouteService com chave grátis (rota), ViaCEP (CEP).

-- Caminhões da empresa: eixos (pedágio), consumo (diesel), motorista e o link do rastreador (ex.: tag Basike)
CREATE TABLE IF NOT EXISTS veiculos (
  id              SERIAL PRIMARY KEY,
  placa           TEXT NOT NULL UNIQUE,             -- maiúsculas, sem traço (ABC1D23)
  descricao       TEXT,
  eixos           INT NOT NULL DEFAULT 2 CHECK (eixos BETWEEN 2 AND 9),
  consumo_km_l    NUMERIC(5,2) CHECK (consumo_km_l > 0),
  motorista       TEXT,
  link_rastreador TEXT,                             -- página da tag/rastreador, para abrir com um toque
  ativo           BOOLEAN NOT NULL DEFAULT true,
  criado_em       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Endereço do cliente para a rota. lat/lon: achado pelo endereço (OpenStreetMap), ajustado no mapa ou colado do Google Maps.
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS cep TEXT;
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS logradouro TEXT;
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS numero TEXT;
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS bairro TEXT;
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS cidade TEXT;
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS uf TEXT;
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS lat DOUBLE PRECISION;
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS lon DOUBLE PRECISION;

-- Praças de pedágio: a posição vem do OpenStreetMap (barrier=toll_booth); o valor por eixo (= valor do carro) é informado
-- pela empresa na primeira vez que a praça aparece numa rota e fica guardado. Caminhão paga valor por eixo × eixos.
CREATE TABLE IF NOT EXISTS pracas_pedagio (
  osm_id        BIGINT PRIMARY KEY,
  nome          TEXT,
  lat           DOUBLE PRECISION NOT NULL,
  lon           DOUBLE PRECISION NOT NULL,
  valor_eixo    NUMERIC(8,2) CHECK (valor_eixo >= 0),
  ignorar       BOOLEAN NOT NULL DEFAULT false,     -- não cobra (ex.: praça desativada ou do outro sentido)
  atualizado_em TIMESTAMPTZ,
  usuario_id    INT REFERENCES usuarios(id)
);

-- Rotas calculadas e salvas: o motorista abre a do dia no celular (tela Minha viagem)
CREATE TABLE IF NOT EXISTS rotas (
  id          SERIAL PRIMARY KEY,
  data        DATE NOT NULL,
  veiculo_id  INT REFERENCES veiculos(id) ON DELETE SET NULL,
  titulo      TEXT,
  paradas     JSONB NOT NULL,                       -- na ordem de entrega
  resultado   JSONB NOT NULL,                       -- km, tempo, trechos, pedágios, combustível, traçado simplificado
  usuario_id  INT REFERENCES usuarios(id),
  criado_em   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rotas_data_veiculo ON rotas(data, veiculo_id);

-- Posições dos caminhões: celular do motorista (tela Minha viagem ou app Traccar Client), rastreador com envio automático,
-- ou localização colada (link do Google Maps / mensagem da tag). Ficam 120 dias.
CREATE TABLE IF NOT EXISTS posicoes (
  id             BIGSERIAL PRIMARY KEY,
  veiculo_id     INT NOT NULL REFERENCES veiculos(id) ON DELETE CASCADE,
  lat            DOUBLE PRECISION NOT NULL,
  lon            DOUBLE PRECISION NOT NULL,
  precisao_m     REAL,
  velocidade_kmh REAL,
  fonte          TEXT NOT NULL CHECK (fonte IN ('CELULAR', 'APP', 'RASTREADOR', 'MANUAL')),
  usuario_id     INT REFERENCES usuarios(id),
  registrado_em  TIMESTAMPTZ NOT NULL,             -- hora em que o aparelho pegou a posição
  recebido_em    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS posicoes_veiculo_hora ON posicoes(veiculo_id, registrado_em DESC);

-- Entregas confirmadas pelo motorista (com a posição e a hora)
CREATE TABLE IF NOT EXISTS entregas (
  id          SERIAL PRIMARY KEY,
  rota_id     INT REFERENCES rotas(id) ON DELETE SET NULL,
  parada      INT,                                  -- posição da parada na rota (1, 2, 3…)
  cliente_id  INT REFERENCES clientes(id),
  veiculo_id  INT REFERENCES veiculos(id) ON DELETE SET NULL,
  lat         DOUBLE PRECISION,
  lon         DOUBLE PRECISION,
  observacao  TEXT,
  usuario_id  INT REFERENCES usuarios(id),
  em          TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- uma confirmação por parada (o celular sem internet pode reenviar o mesmo toque quando a conexão volta)
CREATE UNIQUE INDEX IF NOT EXISTS entregas_rota_parada ON entregas(rota_id, parada);
CREATE INDEX IF NOT EXISTS entregas_veiculo_em ON entregas(veiculo_id, em);

-- Perfil do motorista: só vê a tela Minha viagem
ALTER TABLE usuarios DROP CONSTRAINT IF EXISTS usuarios_perfil_check;
ALTER TABLE usuarios ADD CONSTRAINT usuarios_perfil_check CHECK (perfil IN ('ADMIN', 'ESTOQUE', 'EXPEDICAO', 'CONFERENCIA', 'GESTAO', 'MOTORISTA'));
