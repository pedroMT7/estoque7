// Rastreamento da frota (pedido de 16/11/2026: "uma aba de rastreamento de motoristas, temos tags nos caminhões").
// De onde vem a posição de cada caminhão:
// - CELULAR: tela Minha viagem aberta no celular do motorista (manda a posição a cada minuto, ou quando anda 150 m).
// - APP: app gratuito Traccar Client no celular do motorista (funciona com a tela desligada), protocolo OsmAnd.
// - RASTREADOR: rastreador/plataforma que envia posições para outro sistema (endereço com chave secreta).
// - MANUAL: localização colada (link do Google Maps ou mensagem da tag/rastreador).
import { q } from '../db.js';
import { falha } from '../erros.js';
import { log } from '../auth.js';
import { coordenadaDoLink, coordenadaDoTexto, metros } from './geo.js';
import { normalizarPlaca } from './rotas.js';

const TZ = (typeof process !== 'undefined' && process.env?.TZ_EMPRESA) || 'America/Sao_Paulo';
const numero = (v) => { if (v === '' || v == null) return null; const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) ? n : null; };
const coordValida = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);
const DIA = /^\d{4}-\d{2}-\d{2}$/;
/** Número de registro (id) vindo da tela: inteiro positivo, senão null (evita erro interno com "abc" ou vazio) */
export const idDe = (v) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };

// ---------------------------------------------------------------- chave do endereço de entrada (rastreador / app)
function chaveNova() {
  const letras = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = new Uint8Array(24);
  globalThis.crypto.getRandomValues(b);
  return [...b].map((x) => letras[x % letras.length]).join('');
}
export async function chaveDeEntrada() {
  const r = (await q(`SELECT valor FROM sistema_config WHERE chave='rastreio_token'`)).rows[0];
  if (r?.valor) return r.valor;
  const nova = chaveNova();
  await q(`INSERT INTO sistema_config(chave, valor) VALUES ('rastreio_token',$1) ON CONFLICT (chave) DO NOTHING`, [nova]);
  return (await q(`SELECT valor FROM sistema_config WHERE chave='rastreio_token'`)).rows[0].valor;
}
export async function trocarChave(usuario) {
  const nova = chaveNova();
  await q(`INSERT INTO sistema_config(chave, valor) VALUES ('rastreio_token',$1) ON CONFLICT (chave) DO UPDATE SET valor=EXCLUDED.valor, atualizado_em=now()`, [nova]);
  await log(usuario.id, 'RASTREIO_CHAVE_TROCADA', 'sistema_config', null, {});
  return nova;
}
const mesmaChave = (a, b) => {
  const x = String(a || ''), y = String(b || '');
  if (!x || x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return d === 0;
};

// ---------------------------------------------------------------- gravar posições
async function veiculoPorIdentificador(ident) {
  const s = String(ident ?? '').trim();
  if (!s) return null;
  const placa = normalizarPlaca(s);
  const r = (await q(`SELECT id, placa FROM veiculos WHERE ativo AND (placa=$1 OR id::text=$2) LIMIT 1`, [placa, s])).rows[0];
  return r || null;
}
/** Hora da posição: ISO, segundos ou milissegundos desde 1970. Futuro (relógio adiantado) vira agora; mais de 7 dias, recusa. */
function horaDe(v) {
  let ms = null;
  if (v != null && v !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) ms = n > 1e12 ? n : n * 1000;
    else if (!Number.isNaN(Date.parse(v))) ms = Date.parse(v);
  }
  const agora = Date.now();
  if (ms == null || ms > agora + 2 * 60000) return new Date(agora);
  if (ms < agora - 7 * 86400000) return null;
  return new Date(ms);
}
let ultimaLimpeza = 0;
/** Grava posições [{ lat, lon, precisao_m, velocidade_kmh, em }] de um caminhão. Devolve quantas entraram. */
export async function registrarPosicoes(veiculo_id, lista, fonte, usuario_id = null) {
  const boas = [];
  for (const p of (Array.isArray(lista) ? lista : [lista]).slice(0, 500)) {
    const lat = numero(p?.lat), lon = numero(p?.lon), em = horaDe(p?.em);
    if (!coordValida(lat, lon) || !em) continue;
    const prec = numero(p.precisao_m), vel = numero(p.velocidade_kmh);
    boas.push([lat, lon, prec != null && prec >= 0 ? Math.min(prec, 1e5) : null, vel != null && vel >= 0 && vel < 300 ? vel : null, em.toISOString()]);
  }
  if (!boas.length) return 0;
  const valores = [], params = [];
  for (const b of boas) {
    params.push(veiculo_id, ...b, fonte, usuario_id);
    const k = params.length;
    valores.push(`($${k - 7},$${k - 6},$${k - 5},$${k - 4},$${k - 3},$${k - 2}::timestamptz,$${k - 1},$${k})`);
  }
  await q(`INSERT INTO posicoes(veiculo_id, lat, lon, precisao_m, velocidade_kmh, registrado_em, fonte, usuario_id) VALUES ${valores.join(',')}`, params);
  // posições ficam 120 dias (limpa no máximo uma vez por hora)
  if (Date.now() - ultimaLimpeza > 3600e3) {
    ultimaLimpeza = Date.now();
    q(`DELETE FROM posicoes WHERE registrado_em < now() - interval '120 days'`).catch(() => {});
  }
  return boas.length;
}

/** Celular do motorista (tela Minha viagem): posições guardadas no aparelho chegam em lote quando a internet volta */
export async function posicoesDoCelular({ veiculo_id, posicoes }, usuario) {
  const v = (await q('SELECT id FROM veiculos WHERE id=$1 AND ativo', [idDe(veiculo_id)])).rows[0];
  if (!v) falha('Caminhão não encontrado. Escolha o caminhão de novo na tela Minha viagem.', { status: 404 });
  return { gravadas: await registrarPosicoes(v.id, posicoes, 'CELULAR', usuario.id) };
}

// limite por caminhão no endereço sem login: 30 posições por minuto (o app manda 1 por minuto; acima disso é defeito ou abuso)
const ultimasEntradas = new Map();
function dentroDoLimite(veiculoId, agora = Date.now()) {
  const lista = (ultimasEntradas.get(veiculoId) || []).filter((t) => agora - t < 60000);
  const ok = lista.length < 30;
  if (ok) lista.push(agora);
  if (ultimasEntradas.size > 5000) ultimasEntradas.clear();
  ultimasEntradas.set(veiculoId, lista);
  return ok;
}

/**
 * Entrada de posições de fora (sem login, protegida pela chave no endereço):
 * - app Traccar Client / protocolo OsmAnd: ?id=PLACA&lat=..&lon=..&timestamp=..&speed=(nós)&accuracy=..
 * - app Traccar Client novo (JSON): { device_id, location: { timestamp, coords: { latitude, longitude, speed (m/s), accuracy } } }
 * - rastreador/plataforma (JSON): { placa, lat, lon, data_hora, velocidade (km/h) } ou { placa, texto } com link do Google Maps
 */
export async function entradaExterna(chave, consulta = {}, corpo = {}) {
  if (!mesmaChave(chave, await chaveDeEntrada())) falha('Chave inválida.', { status: 403, codigo: 'CHAVE_INVALIDA' });
  const c = typeof corpo === 'object' && corpo ? corpo : { texto: String(corpo || '') };
  const loc = c.location && typeof c.location === 'object' ? (Array.isArray(c.location) ? c.location[0] : c.location) : null;
  const ident = consulta.id ?? consulta.deviceid ?? c.device_id ?? c.deviceId ?? c.id ?? c.placa ?? consulta.placa;
  const v = await veiculoPorIdentificador(ident);
  if (!v) falha(`Caminhão "${ident ?? '(sem identificação)'}" não está cadastrado. No app ou rastreador, use a placa como identificação (ex.: ABC1D23).`, { status: 404, codigo: 'VEICULO_DESCONHECIDO' });
  if (!dentroDoLimite(v.id)) falha('Posições demais em pouco tempo para este caminhão. No app, use um intervalo de 30 segundos ou mais.', { status: 429, codigo: 'MUITAS_POSICOES' });
  let lat, lon, em, vel = null, prec = null, fonte = 'RASTREADOR';
  if (consulta.lat != null && consulta.lon != null) {
    lat = numero(consulta.lat); lon = numero(consulta.lon); em = consulta.timestamp;
    vel = numero(consulta.speed) != null ? numero(consulta.speed) * 1.852 : null; // OsmAnd manda em nós
    prec = numero(consulta.accuracy); fonte = 'APP';
  } else if (loc?.coords) {
    lat = numero(loc.coords.latitude); lon = numero(loc.coords.longitude); em = loc.timestamp;
    vel = numero(loc.coords.speed) != null && numero(loc.coords.speed) >= 0 ? numero(loc.coords.speed) * 3.6 : null; // m/s
    prec = numero(loc.coords.accuracy); fonte = 'APP';
  } else {
    lat = numero(c.lat ?? c.latitude); lon = numero(c.lon ?? c.lng ?? c.longitude);
    em = c.data_hora ?? c.timestamp ?? c.time; vel = numero(c.velocidade ?? c.speed); prec = numero(c.precisao ?? c.accuracy);
    if (!coordValida(lat, lon)) { const achou = coordenadaDoTexto(c.texto ?? c.text ?? c.mensagem ?? c.message ?? ''); if (achou) ({ lat, lon } = achou); }
  }
  if (!coordValida(lat, lon)) falha('Posição sem latitude e longitude.', { status: 400, codigo: 'SEM_POSICAO' });
  const n = await registrarPosicoes(v.id, [{ lat, lon, em, velocidade_kmh: vel, precisao_m: prec }], fonte, null);
  if (!n) falha('Posição recusada (hora muito antiga).', { status: 400 });
  return { ok: true, placa: v.placa };
}

/** Localização colada pelo escritório: link do Google Maps (inclusive o curto), coordenadas ou mensagem da tag */
export async function colarLocalizacao({ veiculo_id, texto }, usuario) {
  const v = (await q('SELECT id, placa FROM veiculos WHERE id=$1', [idDe(veiculo_id)])).rows[0];
  if (!v) falha('Caminhão não encontrado.', { status: 404 });
  const c = await coordenadaDoLink(texto);
  if (!c) falha('Não achei a localização nesse texto. Cole o link do Google Maps com a posição da tag (Rotas → Compartilhar rotas) ou a latitude e longitude, ex.: -26.93, -48.95.', { codigo: 'SEM_COORDENADA' });
  await registrarPosicoes(v.id, [{ lat: c.lat, lon: c.lon }], 'MANUAL', usuario.id);
  await log(usuario.id, 'POSICAO_COLADA', 'veiculos', v.id, { placa: v.placa, lat: c.lat, lon: c.lon });
  return { ok: true, ...c };
}

// ---------------------------------------------------------------- consultas do mapa
/**
 * Parado ou andando, pelas posições mais recentes (da mais nova para a mais velha). Parado: as últimas posições ficam a até
 * 150 m uma da outra por 3 minutos ou mais (devolve desde quando). Sem posição nos últimos 20 minutos: não dá para dizer.
 */
export function situacaoDe(pos, agora = Date.now()) {
  const nada = { situacao: null, parado_desde: null };
  if (!pos?.length) return nada;
  const ult = pos[0], tUlt = new Date(ult.registrado_em).getTime(), aqui = [ult.lat, ult.lon];
  if (agora - tUlt > 20 * 60000) return nada;
  let desde = tUlt;
  for (const p of pos) { if (metros([p.lat, p.lon], aqui) > 150) break; desde = new Date(p.registrado_em).getTime(); }
  if (tUlt - desde >= 3 * 60000 && !(ult.velocidade_kmh >= 8)) return { situacao: 'parado', parado_desde: new Date(desde).toISOString() };
  const antes = pos.find((p) => metros([p.lat, p.lon], aqui) > 150);
  if (ult.velocidade_kmh >= 8 || (antes && tUlt - new Date(antes.registrado_em).getTime() < 15 * 60000)) return { situacao: 'andando', parado_desde: null };
  return nada;
}

/** Cada caminhão ativo com a última posição, se está parado ou andando e quantas entregas fez hoje */
export async function frota() {
  const lista = await frotaBase();
  if (!lista.length) return lista;
  const { rows } = await q(`SELECT veiculo_id, lat, lon, velocidade_kmh, registrado_em FROM posicoes
    WHERE veiculo_id = ANY($1::int[]) AND registrado_em > now() - interval '6 hours' ORDER BY veiculo_id, registrado_em DESC`, [lista.map((v) => v.id)]);
  const por = new Map();
  for (const r of rows) { if (!por.has(r.veiculo_id)) por.set(r.veiculo_id, []); por.get(r.veiculo_id).push(r); }
  return lista.map((v) => ({ ...v, ...situacaoDe(por.get(v.id) || []) }));
}
async function frotaBase() {
  return (await q(`SELECT v.id, v.placa, v.descricao, v.motorista, v.link_rastreador, v.eixos, v.telefone,
      p.lat, p.lon, p.velocidade_kmh, p.precisao_m, p.fonte, p.registrado_em,
      (SELECT COUNT(*) FROM entregas e WHERE e.veiculo_id=v.id AND (e.em AT TIME ZONE '${TZ}')::date = (now() AT TIME ZONE '${TZ}')::date)::int entregas_hoje,
      (SELECT r.id FROM rotas r WHERE r.veiculo_id=v.id AND r.data = (now() AT TIME ZONE '${TZ}')::date ORDER BY r.id DESC LIMIT 1) rota_hoje
    FROM veiculos v LEFT JOIN LATERAL (
      SELECT lat, lon, velocidade_kmh, precisao_m, fonte, registrado_em FROM posicoes WHERE veiculo_id=v.id ORDER BY registrado_em DESC LIMIT 1
    ) p ON true WHERE v.ativo ORDER BY v.placa`)).rows;
}
/** Por onde o caminhão passou no dia (até 5.000 pontos) e as entregas registradas */
export async function trajeto(veiculo_id, data) {
  const dia = DIA.test(String(data || '')) ? data : null;
  const id = idDe(veiculo_id);
  const pontos = (await q(`SELECT lat, lon, velocidade_kmh, fonte, registrado_em FROM posicoes
    WHERE veiculo_id=$1 AND (registrado_em AT TIME ZONE '${TZ}')::date = COALESCE($2::date, (now() AT TIME ZONE '${TZ}')::date)
    ORDER BY registrado_em LIMIT 5000`, [id, dia])).rows;
  const entregas = (await q(`SELECT e.id, e.parada, e.lat, e.lon, e.em, e.observacao, c.nome cliente, u.nome usuario
    FROM entregas e LEFT JOIN clientes c ON c.id=e.cliente_id LEFT JOIN usuarios u ON u.id=e.usuario_id
    WHERE e.veiculo_id=$1 AND (e.em AT TIME ZONE '${TZ}')::date = COALESCE($2::date, (now() AT TIME ZONE '${TZ}')::date) ORDER BY e.em`, [id, dia])).rows;
  return { pontos, entregas };
}

/** Motorista confirma a entrega de uma parada da rota (com a posição do celular, se tiver) */
export async function registrarEntrega({ rota_id, parada, lat, lon, observacao, em }, usuario) {
  const r = (await q('SELECT id, veiculo_id, paradas FROM rotas WHERE id=$1', [idDe(rota_id)])).rows[0];
  if (!r) falha('Rota não encontrada.', { status: 404 });
  const n = Math.trunc(numero(parada) ?? 0);
  const p = r.paradas?.[n - 1];
  if (!p) falha('Parada não encontrada nesta rota.');
  const la = numero(lat), lo = numero(lon);
  const tem = coordValida(la, lo);
  const quando = horaDe(em) || new Date(); // hora do toque (o celular sem internet manda depois, com a hora certa)
  const nova = (await q(`INSERT INTO entregas(rota_id, parada, cliente_id, veiculo_id, lat, lon, observacao, usuario_id, em) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
    ON CONFLICT (rota_id, parada) DO NOTHING RETURNING id`,
  [r.id, n, p.cliente_id || null, r.veiculo_id, tem ? la : null, tem ? lo : null, String(observacao || '').trim().slice(0, 300) || null, usuario.id, quando.toISOString()])).rows[0];
  if (!nova) return { ok: true, ja_registrada: true }; // toque repetido (ou reenviado quando a internet voltou)
  if (tem && r.veiculo_id) await registrarPosicoes(r.veiculo_id, [{ lat: la, lon: lo, em: quando.toISOString() }], 'CELULAR', usuario.id);
  await log(usuario.id, 'ENTREGA_REGISTRADA', 'rotas', r.id, { parada: n, cliente: p.nome });
  return { ok: true };
}
