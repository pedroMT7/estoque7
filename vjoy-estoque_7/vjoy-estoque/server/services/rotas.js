// Rotas de entrega "igual ao Rotas Brasil" (pedido de 16/11/2026): mapa, km, tempo, melhor ordem das entregas, horário de
// chegada em cada cliente, pedágios com valor pelos eixos do caminhão e diesel. Monta pelo carregamento (clientes do caminhão
// no dia) ou avulsa. Só serviços grátis (ver geo.js); o valor de cada praça de pedágio é informado pela empresa uma vez.
import { q } from '../db.js';
import { falha } from '../erros.js';
import { log } from '../auth.js';
import * as G from './geo.js';
import { melhorOrdem } from './ordemEntrega.js';

const TZ = (typeof process !== 'undefined' && process.env?.TZ_EMPRESA) || 'America/Sao_Paulo';
const numero = (v) => { if (v === '' || v == null) return null; const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) ? n : null; };
const dinheiro = (v) => Math.round(v * 100) / 100;
export const normalizarPlaca = (p) => String(p || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const idDe = (v) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };
const coordValida = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);

// ---------------------------------------------------------------- configuração (sistema_config)
async function lerChaves(chaves) {
  const { rows } = await q('SELECT chave, valor FROM sistema_config WHERE chave = ANY($1)', [chaves]);
  return Object.fromEntries(rows.map((r) => [r.chave, r.valor]));
}
async function gravarChave(chave, valor) {
  if (valor == null || valor === '') return q('DELETE FROM sistema_config WHERE chave=$1', [chave]);
  return q(`INSERT INTO sistema_config(chave, valor) VALUES ($1,$2) ON CONFLICT (chave) DO UPDATE SET valor=EXCLUDED.valor, atualizado_em=now()`, [chave, String(valor)]);
}

/** Saída padrão (fábrica), preço do diesel, tempo de descarga por cliente e se há chave do OpenRouteService (a chave não sai daqui) */
export async function lerConfig() {
  const c = await lerChaves(['rota_origem', 'rota_diesel', 'rota_descarga_min', 'ors_chave']);
  let origem = null;
  try { origem = c.rota_origem ? JSON.parse(c.rota_origem) : null; } catch { origem = null; }
  return {
    origem, diesel: numero(c.rota_diesel), descarga_min: numero(c.rota_descarga_min) ?? 30,
    tem_chave_ors: !!c.ors_chave, chave_ors_final: c.ors_chave ? c.ors_chave.slice(-4) : null,
  };
}
export async function salvarConfig({ origem, diesel, descarga_min, ors_chave }, usuario) {
  if (origem !== undefined) {
    if (origem === null) await gravarChave('rota_origem', null);
    else {
      const lat = numero(origem.lat), lon = numero(origem.lon);
      if (!coordValida(lat, lon)) falha('Marque no mapa onde fica a saída dos caminhões.');
      await gravarChave('rota_origem', JSON.stringify({ nome: String(origem.nome || 'Fábrica').slice(0, 80), endereco: String(origem.endereco || '').slice(0, 200), lat, lon }));
    }
  }
  if (diesel !== undefined) {
    const d = numero(diesel);
    if (d != null && !(d > 0 && d < 50)) falha('Preço do diesel inválido.');
    await gravarChave('rota_diesel', d);
  }
  if (descarga_min !== undefined) {
    const d = numero(descarga_min);
    if (d != null && !(d >= 0 && d <= 600)) falha('Tempo de descarga inválido (0 a 600 minutos).');
    await gravarChave('rota_descarga_min', d);
  }
  if (ors_chave !== undefined) await gravarChave('ors_chave', String(ors_chave || '').trim() || null);
  await log(usuario.id, 'ROTAS_CONFIG', 'sistema_config', null, { origem: origem ? 'alterada' : undefined, diesel, descarga_min, chave: ors_chave === undefined ? undefined : !!ors_chave });
  return lerConfig();
}

// ---------------------------------------------------------------- caminhões
export async function listarVeiculos({ todos } = {}) {
  return (await q(`SELECT id, placa, descricao, eixos, consumo_km_l::float8 consumo_km_l, motorista, link_rastreador, ativo, telefone,
      altura_m::float8 altura_m, largura_m::float8 largura_m, comprimento_m::float8 comprimento_m, peso_t::float8 peso_t, peso_eixo_t::float8 peso_eixo_t
    FROM veiculos ${todos ? '' : 'WHERE ativo'} ORDER BY ativo DESC, placa`)).rows;
}
/** Celular com DDD → 55 + DDD + número (só números). Aceita com ou sem o 55, com espaços, traços e parênteses. */
export function normalizarCelular(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (!d) return null;
  if (d.startsWith('0')) d = d.replace(/^0+/, ''); // 0 + DDD
  if (d.length === 10 || d.length === 11) d = '55' + d;
  if (!/^55\d{10,11}$/.test(d)) falha('Celular do motorista inválido. Use o DDD e o número, ex.: (47) 99999-1234.');
  return d;
}
// medidas do caminhão: nome do campo, limite e texto do aviso
const MEDIDAS = [
  ['altura_m', 6, 'Altura inválida (em metros, até 6).'], ['largura_m', 4, 'Largura inválida (em metros, até 4).'],
  ['comprimento_m', 30, 'Comprimento inválido (em metros, até 30).'], ['peso_t', 80, 'Peso total inválido (em toneladas, até 80).'],
  ['peso_eixo_t', 20, 'Peso por eixo inválido (em toneladas, até 20).'],
];
export async function salvarVeiculo(id, b, usuario) {
  const placa = normalizarPlaca(b.placa);
  if (!/^[A-Z0-9]{5,8}$/.test(placa)) falha('Placa inválida (ex.: ABC1D23).');
  const eixos = Math.trunc(numero(b.eixos) ?? 2);
  if (!(eixos >= 2 && eixos <= 9)) falha('Número de eixos inválido (2 a 9).');
  const consumo = numero(b.consumo_km_l);
  if (consumo != null && !(consumo > 0 && consumo < 30)) falha('Consumo inválido (km por litro).');
  const link = String(b.link_rastreador || '').trim();
  if (link && !/^https?:\/\//i.test(link)) falha('O link do rastreador precisa começar com http:// ou https://');
  const medidas = MEDIDAS.map(([k, max, aviso]) => {
    const v = numero(b[k]);
    const escrito = b[k] != null && String(b[k]).trim() !== '';
    if ((escrito && v == null) || (v != null && !(v > 0 && v <= max))) falha(aviso);
    return v;
  });
  const telefone = normalizarCelular(b.telefone);
  const valores = [placa, String(b.descricao || '').trim() || null, eixos, consumo, String(b.motorista || '').trim() || null, link || null, b.ativo !== false, ...medidas, telefone];
  try {
    const r = id
      ? (await q(`UPDATE veiculos SET placa=$1, descricao=$2, eixos=$3, consumo_km_l=$4, motorista=$5, link_rastreador=$6, ativo=$7,
          altura_m=$8, largura_m=$9, comprimento_m=$10, peso_t=$11, peso_eixo_t=$12, telefone=$13 WHERE id=$14 RETURNING id`, [...valores, id])).rows[0]
      : (await q(`INSERT INTO veiculos(placa, descricao, eixos, consumo_km_l, motorista, link_rastreador, ativo, altura_m, largura_m, comprimento_m, peso_t, peso_eixo_t, telefone)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`, valores)).rows[0];
    if (!r) falha('Caminhão não encontrado.', { status: 404 });
    await log(usuario.id, id ? 'VEICULO_ALTERADO' : 'VEICULO_CRIADO', 'veiculos', r.id, { placa });
    return (await listarVeiculos({ todos: true })).find((v) => v.id === r.id);
  } catch (e) {
    if (e.code === '23505') falha(`Já existe um caminhão com a placa ${placa}.`, { status: 409 });
    throw e;
  }
}

// ---------------------------------------------------------------- endereço dos clientes
export async function listarEnderecos() {
  return (await q(`SELECT id, codigo, nome, cep, logradouro, numero, bairro, cidade, uf, lat, lon FROM clientes WHERE status='ATIVO' ORDER BY nome`)).rows;
}
export async function salvarEndereco(id, b, usuario) {
  const campos = ['cep', 'logradouro', 'numero', 'bairro', 'cidade', 'uf'].map((k) => {
    const v = String(b[k] ?? '').trim();
    return v ? (k === 'cep' ? v.replace(/\D/g, '').slice(0, 8) : k === 'uf' ? v.toUpperCase().slice(0, 2) : v.slice(0, 120)) : null;
  });
  let lat = numero(b.lat), lon = numero(b.lon);
  if ((lat != null || lon != null) && !coordValida(lat, lon)) falha('Posição no mapa inválida.');
  if (lat == null || lon == null) { lat = null; lon = null; }
  const r = (await q(`UPDATE clientes SET cep=$1, logradouro=$2, numero=$3, bairro=$4, cidade=$5, uf=$6, lat=$7, lon=$8 WHERE id=$9
    RETURNING id, codigo, nome, cep, logradouro, numero, bairro, cidade, uf, lat, lon`, [...campos, lat, lon, id])).rows[0];
  if (!r) falha('Cliente não encontrado.', { status: 404 });
  await log(usuario.id, 'CLIENTE_ENDERECO', 'clientes', id, { cidade: r.cidade, uf: r.uf, no_mapa: lat != null });
  return r;
}
const enderecoTexto = (c) => [[c.logradouro, c.numero].filter(Boolean).join(', '), c.bairro, [c.cidade, c.uf].filter(Boolean).join(' - ')].filter(Boolean).join(' · ');

// ---------------------------------------------------------------- carregamentos do dia (para montar a rota)
/** Carregamentos do dia escolhido e do dia anterior (o caminhão carregado à tarde entrega na manhã seguinte) */
export async function carregamentosDoDia(data) {
  const dia = /^\d{4}-\d{2}-\d{2}$/.test(String(data || '')) ? data : null;
  const { rows } = await q(`WITH d AS (SELECT COALESCE($1::date, (now() AT TIME ZONE '${TZ}')::date) dia)
    SELECT ca.id, ca.status, ca.placa, ca.motorista, ca.criado_em, ca.cliente_id, cl.nome cliente,
      cl.lat, cl.lon, cl.logradouro, cl.numero, cl.bairro, cl.cidade, cl.uf,
      (ca.criado_em AT TIME ZONE '${TZ}')::date::text dia, ((ca.criado_em AT TIME ZONE '${TZ}')::date < d.dia) dia_anterior,
      COALESCE((SELECT SUM(quantidade) FROM carregamento_itens WHERE carregamento_id=ca.id),0)::int pecas
    FROM carregamentos ca JOIN clientes cl ON cl.id=ca.cliente_id CROSS JOIN d
    WHERE ca.status <> 'CANCELADO'
      AND ca.criado_em >= ((d.dia - 1)::timestamp AT TIME ZONE '${TZ}') AND ca.criado_em < ((d.dia + 1)::timestamp AT TIME ZONE '${TZ}')
    ORDER BY ca.placa NULLS LAST, ca.id`, [dia]);
  return rows.map((r) => ({ ...r, placa: r.placa ? normalizarPlaca(r.placa) : null, endereco: enderecoTexto(r), no_mapa: r.lat != null }));
}

// ---------------------------------------------------------------- praças de pedágio
export async function listarPracas() {
  return (await q(`SELECT osm_id::text osm_id, nome, lat, lon, valor_eixo::float8 valor_eixo, ignorar, atualizado_em FROM pracas_pedagio
    ORDER BY (valor_eixo IS NULL) DESC, nome NULLS LAST`)).rows.map((r) => ({ ...r, osm_id: Number(r.osm_id) }));
}
/** Valor por eixo (= valor do carro) de uma praça; vale para todas as cabines dela (as duas pistas). */
export async function salvarPraca({ cabines, nome, valor_eixo, ignorar, lat, lon }, usuario) {
  const ids = [...new Set((Array.isArray(cabines) ? cabines : [cabines]).map(Number).filter((n) => Number.isSafeInteger(n) && n !== 0))];
  if (!ids.length) falha('Praça de pedágio não informada.');
  const v = numero(valor_eixo);
  if (v != null && !(v >= 0 && v < 1000)) falha('Valor do pedágio inválido.');
  for (const id of ids) {
    await q(`INSERT INTO pracas_pedagio(osm_id, nome, lat, lon, valor_eixo, ignorar, atualizado_em, usuario_id) VALUES ($1,$2,$3,$4,$5,$6,now(),$7)
      ON CONFLICT (osm_id) DO UPDATE SET nome=COALESCE(EXCLUDED.nome, pracas_pedagio.nome), valor_eixo=EXCLUDED.valor_eixo, ignorar=EXCLUDED.ignorar,
        atualizado_em=now(), usuario_id=EXCLUDED.usuario_id`,
    [id, String(nome || '').trim() || null, numero(lat) ?? 0, numero(lon) ?? 0, v, !!ignorar, usuario.id]);
  }
  await log(usuario.id, 'PEDAGIO_VALOR', 'pracas_pedagio', null, { cabines: ids, nome, valor_eixo: v, ignorar: !!ignorar });
  return { ok: true, cabines: ids, valor_eixo: v, ignorar: !!ignorar };
}

// ---------------------------------------------------------------- cálculo da rota
function pontoDe(p) {
  const lat = numero(p?.lat), lon = numero(p?.lon);
  if (!coordValida(lat, lon)) return null;
  return {
    tipo: p.tipo === 'cliente' ? 'cliente' : 'endereco', cliente_id: p.cliente_id ? Number(p.cliente_id) : null,
    nome: String(p.nome || 'Parada').slice(0, 120), endereco: String(p.endereco || '').slice(0, 200), lat, lon,
    carregamento_ids: Array.isArray(p.carregamento_ids) ? p.carregamento_ids.map(Number).filter(Boolean) : [],
    chave: p.chave != null ? String(p.chave).slice(0, 40) : null, // identificação da parada na tela (volta na ordem calculada)
  };
}
/** Links para o motorista: Google Maps (até 9 paradas por link; mais que isso, vários links em sequência) e Waze (uma parada) */
function linksDeNavegacao(origem, seq, voltar) {
  const pts = [origem, ...seq, ...(voltar ? [origem] : [])];
  const c = (p) => `${Number(p.lat.toFixed(6))},${Number(p.lon.toFixed(6))}`; // 6 casas (~10 cm): link curto e sem "…99999994"
  const google = [];
  for (let i = 0; i < pts.length - 1; i += 10) {
    const parte = pts.slice(i, i + 11);
    const o = parte[0], d = parte[parte.length - 1], w = parte.slice(1, -1);
    google.push(`https://www.google.com/maps/dir/?api=1&origin=${c(o)}&destination=${c(d)}${w.length ? '&waypoints=' + w.map(c).join('%7C') : ''}&travelmode=driving`);
  }
  return { google, waze: seq.map((p) => `https://waze.com/ul?ll=${c(p)}&navigate=yes`) };
}

/** Medidas do caminhão (só a rota de caminhão do OpenRouteService usa): metros e toneladas */
const restricoesDe = (v) => (v ? Object.fromEntries([['height', v.altura_m], ['width', v.largura_m], ['length', v.comprimento_m],
  ['weight', v.peso_t], ['axleload', v.peso_eixo_t]].filter(([, x]) => x != null)) : {});

/**
 * Calcula a rota: ordem das entregas (se otimizar), traçado, km e tempo de cada trecho, horário de chegada (com o tempo de
 * descarga em cada cliente), pedágios no caminho (valor por eixo × eixos do caminhão) e diesel (km ÷ consumo × preço).
 */
export async function calcularRota(b) {
  const cfg = await lerConfig();
  const origem = pontoDe(b.origem) || (cfg.origem && pontoDe({ ...cfg.origem, tipo: 'origem' }));
  if (!origem) falha('Configure o lugar de saída dos caminhões (a fábrica) em Rotas → Configurar.', { codigo: 'SEM_ORIGEM' });
  origem.nome = b.origem?.nome || cfg.origem?.nome || 'Saída';
  origem.tipo = 'origem';
  const paradas = (b.paradas || []).map(pontoDe);
  if (paradas.some((p) => !p)) falha('Tem parada sem lugar no mapa. Cadastre o endereço do cliente em Rotas → Endereços dos clientes.', { codigo: 'PARADA_SEM_MAPA' });
  if (!paradas.length) falha('Escolha ao menos um cliente ou endereço para a rota.');
  if (paradas.length > 40) falha('No máximo 40 paradas por rota.');

  const veiculo = b.veiculo_id ? (await q(`SELECT id, placa, eixos, consumo_km_l::float8 consumo, motorista, telefone,
      altura_m::float8 altura_m, largura_m::float8 largura_m, comprimento_m::float8 comprimento_m, peso_t::float8 peso_t, peso_eixo_t::float8 peso_eixo_t
    FROM veiculos WHERE id=$1`, [idDe(b.veiculo_id)])).rows[0] : null;
  const eixos = Math.trunc(numero(b.eixos) ?? veiculo?.eixos ?? 2);
  const consumo = numero(b.consumo_km_l) ?? veiculo?.consumo ?? null;
  const diesel = numero(b.diesel) ?? cfg.diesel;
  const descarga = numero(b.descarga_min) ?? cfg.descarga_min;
  const voltar = b.voltar !== false;
  const otimizar = b.otimizar !== false;
  const evitarPedagio = b.evitar_pedagio === true;
  const restricoes = restricoesDe(veiculo);

  let ordem = paradas.map((_, i) => i);
  let fonteMatriz = null;
  if (otimizar && paradas.length > 1) {
    const mz = await G.matriz([origem, ...paradas], { evitarPedagio });
    ordem = melhorOrdem(mz.duracoes, voltar).map((k) => k - 1);
    fonteMatriz = mz.fonte;
  }
  const seq = ordem.map((i) => paradas[i]);
  const tr = await G.tracado([origem, ...seq, ...(voltar ? [origem] : [])], { evitarPedagio, restricoes });
  const avisos = [];
  if (evitarPedagio && !tr.desvio_pedagio) avisos.push('O serviço de mapas não conseguiu desviar dos pedágios agora: a rota mostrada passa por eles.');
  if (tr.fonte === 'ORS' && Object.keys(restricoes).length && !tr.restricoes_usadas) avisos.push('Com as medidas e o peso deste caminhão não achei caminho: a rota mostrada não considera essas medidas. Confira antes de sair.');

  const saida = b.saida && !Number.isNaN(Date.parse(b.saida)) ? new Date(b.saida) : new Date();
  let t = saida.getTime();
  const trecho = (i) => tr.trechos[i] || { distancia_m: 0, duracao_s: 0 };
  const paradasRota = seq.map((p, i) => {
    t += trecho(i).duracao_s * 1000;
    const chegada = new Date(t);
    t += descarga * 60000;
    return { ...p, ordem: i + 1, trecho: trecho(i), chegada: chegada.toISOString(), saida: new Date(t).toISOString() };
  });
  const volta = voltar ? { trecho: trecho(seq.length), chegada: new Date(t + trecho(seq.length).duracao_s * 1000).toISOString() } : null;
  const termino = volta ? volta.chegada : paradasRota[paradasRota.length - 1].chegada;

  // pedágios: posição das praças do OpenStreetMap + valor por eixo cadastrado pela empresa
  let pedagios = [], aviso_pedagio = null;
  try {
    const pracas = await G.pracasNoCaminho(tr.coordenadas);
    for (const p of pracas) for (const id of p.cabines) {
      await q(`INSERT INTO pracas_pedagio(osm_id, nome, lat, lon) VALUES ($1,$2,$3,$4) ON CONFLICT (osm_id) DO UPDATE SET nome=COALESCE(pracas_pedagio.nome, EXCLUDED.nome)`, [id, p.nome, p.lat, p.lon]);
    }
    const ids = [...new Set(pracas.flatMap((p) => p.cabines))];
    const cad = new Map((ids.length ? (await q('SELECT osm_id::text osm_id, nome, valor_eixo::float8 valor_eixo, ignorar FROM pracas_pedagio WHERE osm_id = ANY($1::bigint[])', [ids])).rows : []).map((r) => [r.osm_id, r]));
    pedagios = pracas.map((p) => {
      const regs = p.cabines.map((id) => cad.get(String(id))).filter(Boolean);
      const comValor = regs.find((r) => r.valor_eixo != null);
      const ignorar = regs.some((r) => r.ignorar);
      const ve = comValor ? comValor.valor_eixo : null;
      return {
        cabines: p.cabines, nome: p.nome || regs.find((r) => r.nome)?.nome || 'Praça de pedágio', lat: p.lat, lon: p.lon, km: p.km,
        valor_eixo: ve, ignorar, valor: ve != null && !ignorar ? dinheiro(ve * eixos) : null,
      };
    });
  } catch (e) {
    aviso_pedagio = `Não deu para consultar as praças de pedágio agora (${e.message}). O resto da rota está certo; calcule de novo daqui a pouco.`;
  }
  const pedagio_total = dinheiro(pedagios.reduce((s, p) => s + (p.valor || 0), 0));
  const pedagio_sem_valor = pedagios.filter((p) => p.valor_eixo == null && !p.ignorar).length;

  const km = tr.distancia_m / 1000;
  const litros = consumo ? Math.round((km / consumo) * 10) / 10 : null;
  const combustivel = { litros, valor: litros != null && diesel != null ? dinheiro(litros * diesel) : null };

  let coordenadas = G.simplificar(tr.coordenadas, 8);
  for (let tol = 16; coordenadas.length > 3000; tol *= 2) coordenadas = G.simplificar(tr.coordenadas, tol);

  return {
    fonte: tr.fonte, fonte_matriz: fonteMatriz, perfil: tr.fonte === 'ORS' ? 'caminhao' : 'carro',
    evitar_pedagio: evitarPedagio, desvio_pedagio: !!tr.desvio_pedagio, restricoes_usadas: !!tr.restricoes_usadas,
    restricoes: Object.keys(restricoes).length ? restricoes : null, aviso_rota: avisos.join(' ') || null,
    origem, paradas: paradasRota, volta, voltar, otimizar,
    distancia_m: Math.round(tr.distancia_m), duracao_s: Math.round(tr.duracao_s),
    duracao_total_s: Math.round(tr.duracao_s + descarga * 60 * paradasRota.length),
    saida: saida.toISOString(), termino, descarga_min: descarga,
    veiculo: veiculo ? { id: veiculo.id, placa: veiculo.placa, motorista: veiculo.motorista || null, telefone: veiculo.telefone || null } : null, eixos, consumo_km_l: consumo, diesel,
    pedagios, pedagio_total, pedagio_sem_valor, aviso_pedagio, combustivel,
    custo_total: dinheiro(pedagio_total + (combustivel.valor || 0)),
    coordenadas, links: linksDeNavegacao(origem, seq, voltar),
  };
}

// ---------------------------------------------------------------- rotas salvas (o motorista abre no celular)
export async function salvarRota({ data, veiculo_id, titulo, resultado }, usuario) {
  if (!resultado?.paradas?.length || !resultado?.origem) falha('Calcule a rota antes de salvar.');
  const dia = /^\d{4}-\d{2}-\d{2}$/.test(String(data || '')) ? data : resultado.saida?.slice(0, 10);
  const vid = veiculo_id ? idDe(veiculo_id) : idDe(resultado.veiculo?.id);
  if (veiculo_id && !vid) falha('Caminhão inválido.');
  if (vid && !(await q('SELECT 1 FROM veiculos WHERE id=$1', [vid])).rows[0]) falha('Caminhão não encontrado.', { status: 404 });
  const r = (await q(`INSERT INTO rotas(data, veiculo_id, titulo, paradas, resultado, usuario_id) VALUES ($1::date,$2,$3,$4,$5,$6) RETURNING id`,
    [dia, vid, String(titulo || '').trim().slice(0, 120) || null, JSON.stringify(resultado.paradas), JSON.stringify(resultado), usuario.id])).rows[0];
  await log(usuario.id, 'ROTA_SALVA', 'rotas', r.id, { data: dia, veiculo_id: vid, paradas: resultado.paradas.length });
  return rota(r.id);
}
export async function listarRotas({ data, veiculo_id } = {}) {
  const w = [], p = [];
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(data || ''))) { p.push(data); w.push(`r.data = $${p.length}::date`); }
  if (idDe(veiculo_id)) { p.push(idDe(veiculo_id)); w.push(`r.veiculo_id = $${p.length}`); }
  return (await q(`SELECT r.id, r.data::text data, r.veiculo_id, v.placa, r.titulo, r.criado_em, u.nome usuario,
      jsonb_array_length(r.paradas) paradas, (r.resultado->>'distancia_m')::float8 distancia_m, (r.resultado->>'duracao_total_s')::float8 duracao_total_s,
      (r.resultado->>'custo_total')::float8 custo_total, (SELECT COUNT(*) FROM entregas e WHERE e.rota_id=r.id)::int entregues
    FROM rotas r LEFT JOIN veiculos v ON v.id=r.veiculo_id LEFT JOIN usuarios u ON u.id=r.usuario_id
    ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY r.data DESC, r.id DESC LIMIT 100`, p)).rows;
}
export async function rota(id) {
  const r = (await q(`SELECT r.id, r.data::text data, r.veiculo_id, v.placa, r.titulo, r.paradas, r.resultado, r.criado_em
    FROM rotas r LEFT JOIN veiculos v ON v.id=r.veiculo_id WHERE r.id=$1`, [id])).rows[0];
  if (!r) falha('Rota não encontrada.', { status: 404 });
  r.entregas = (await q(`SELECT e.id, e.parada, e.cliente_id, e.em, e.lat, e.lon, e.observacao, u.nome usuario
    FROM entregas e LEFT JOIN usuarios u ON u.id=e.usuario_id WHERE e.rota_id=$1 ORDER BY e.em`, [id])).rows;
  return r;
}
/** Rota do dia de um caminhão (a mais recente salva para a data), para a tela Minha viagem */
export async function rotaDoDia(veiculo_id, data) {
  const dia = /^\d{4}-\d{2}-\d{2}$/.test(String(data || '')) ? data : null;
  const r = (await q(`SELECT id FROM rotas WHERE veiculo_id=$1 AND data = COALESCE($2::date, (now() AT TIME ZONE '${TZ}')::date) ORDER BY id DESC LIMIT 1`, [idDe(veiculo_id), dia])).rows[0];
  return r ? rota(r.id) : null;
}
export async function excluirRota(id, usuario) {
  const r = (await q('DELETE FROM rotas WHERE id=$1 RETURNING id', [id])).rows[0];
  if (!r) falha('Rota não encontrada.', { status: 404 });
  await log(usuario.id, 'ROTA_EXCLUIDA', 'rotas', id, {});
  return { ok: true };
}

// ---------------------------------------------------------------- navegação no app (pedido de 23/11/2026)
// O caminho com as manobras, da posição do motorista até as entregas que faltam (na ordem da rota) e a volta para a fábrica.
// Pedido de novo quando o motorista sai da rota. No máximo 12 por minuto por usuário: os serviços grátis de mapa são compartilhados.
const pedidosNavegacao = new Map();
const seis = (x) => Math.round(x * 1e6) / 1e6;
export async function navegacao(id, b, usuario) {
  const rid = idDe(id);
  if (!rid) falha('Rota inválida.', { status: 400 });
  const lat = numero(b?.lat), lon = numero(b?.lon);
  if (!coordValida(lat, lon)) falha('Sem a posição do GPS: não dá para calcular o caminho.', { codigo: 'SEM_POSICAO' });
  const agora = Date.now(), quem = usuario?.id ?? 0;
  const recentes = (pedidosNavegacao.get(quem) || []).filter((t) => agora - t < 60000);
  if (recentes.length >= 12) falha('Muitos cálculos de caminho seguidos. Espere alguns segundos e tente de novo.', { status: 429, codigo: 'MUITOS_RECALCULOS' });
  recentes.push(agora);
  pedidosNavegacao.set(quem, recentes);

  const r = await rota(rid);
  const res = r.resultado || {};
  const feitas = new Set([...(r.entregas || []).map((e) => Number(e.parada)), ...(Array.isArray(b?.feitas) ? b.feitas.map(Number).filter(Number.isFinite) : [])]);
  const destinos = (res.paradas || []).filter((p) => !feitas.has(Number(p.ordem)) && coordValida(p.lat, p.lon))
    .map((p) => ({ tipo: 'parada', ordem: p.ordem, nome: p.nome, endereco: p.endereco || '', lat: p.lat, lon: p.lon }));
  const origem = res.origem;
  if ((res.voltar || res.volta) && origem && coordValida(origem.lat, origem.lon)) {
    destinos.push({ tipo: 'volta', ordem: null, nome: origem.nome || 'Fábrica', endereco: origem.endereco || '', lat: origem.lat, lon: origem.lon });
  }
  const base = { rota_id: r.id, calculada_em: new Date().toISOString(), origem: { lat, lon } };
  if (!destinos.length) return { ...base, fim: true, destinos: [], passos: [], coordenadas: [], distancia_m: 0, duracao_s: 0 };

  const v = r.veiculo_id ? (await q(`SELECT altura_m::float8 altura_m, largura_m::float8 largura_m, comprimento_m::float8 comprimento_m,
      peso_t::float8 peso_t, peso_eixo_t::float8 peso_eixo_t FROM veiculos WHERE id=$1`, [r.veiculo_id])).rows[0] : null;
  const tr = await G.tracado([{ lat, lon }, ...destinos], { evitarPedagio: !!res.evitar_pedagio, restricoes: restricoesDe(v), passos: true });
  const n = tr.coordenadas.length;
  const fins = destinos.map((_, k) => {
    const f = tr.fins?.[k];
    return Number.isInteger(f) && f >= 0 && f < n ? f : k === destinos.length - 1 ? n - 1 : null;
  });
  // traçado mais leve para o celular, sem perder o ponto exato das manobras e das entregas
  const fixos = [...tr.passos.map((p) => p.i), ...fins.filter((f) => f != null)];
  let tol = 3, s = G.simplificarComFixos(tr.coordenadas, tol, fixos);
  while (s.pontos.length > 15000 && tol < 100) { tol *= 2; s = G.simplificarComFixos(tr.coordenadas, tol, fixos); }
  return {
    ...base, fim: false, fonte: tr.fonte, perfil: tr.fonte === 'ORS' ? 'caminhao' : 'carro',
    desvio_pedagio: !!tr.desvio_pedagio, restricoes_usadas: !!tr.restricoes_usadas,
    distancia_m: Math.round(tr.distancia_m), duracao_s: Math.round(tr.duracao_s),
    coordenadas: s.pontos.map(([a, o]) => [seis(a), seis(o)]),
    passos: tr.passos.map((p) => ({ ...p, i: s.indice(p.i) })),
    destinos: destinos.map((d, k) => ({
      ...d, distancia_m: Math.round(tr.trechos[k]?.distancia_m ?? 0), duracao_s: Math.round(tr.trechos[k]?.duracao_s ?? 0),
      fim: fins[k] != null ? s.indice(fins[k]) : null,
    })),
  };
}
