// Serviços de mapa GRÁTIS usados nas rotas e no rastreamento (pedido de 16/11/2026: "só grátis").
// - ViaCEP: CEP → rua, bairro, cidade, UF.
// - Nominatim (OpenStreetMap): endereço → coordenadas. Regra de uso: no máximo 1 pedido por segundo e identificar o sistema.
// - Rota, distância, tempo e matriz: OpenRouteService com chave grátis (perfil de CAMINHÃO) quando a chave está configurada;
//   senão o servidor público do OSRM (perfil de carro: o tempo de caminhão real é maior).
// - Overpass (OpenStreetMap): praças de pedágio (barrier=toll_booth) perto do traçado da rota. O OpenStreetMap não tem o preço.
// Os endereços dos serviços podem ser trocados por variáveis de ambiente (usado nos testes, que rodam sem internet).
import { q } from '../db.js';
import { falha } from '../erros.js';

const env = (k, padrao) => (typeof process !== 'undefined' && process.env?.[k]) || padrao;
const URL_VIACEP = env('GEO_VIACEP_URL', 'https://viacep.com.br/ws');
const URL_NOMINATIM = env('GEO_NOMINATIM_URL', 'https://nominatim.openstreetmap.org');
const URL_OSRM = env('GEO_OSRM_URL', 'https://router.project-osrm.org');
const URL_ORS = env('GEO_ORS_URL', 'https://api.openrouteservice.org');
const URL_OVERPASS = env('GEO_OVERPASS_URL', 'https://overpass-api.de/api/interpreter');
const AGENTE = 'VJOY-Estoque/1.0 (rotas de entrega de uma fabrica de moveis)';
// no servidor o sistema se identifica (regra do OpenStreetMap); na versão de teste, que roda no navegador, o próprio navegador se identifica
const IDENTIFICACAO = typeof window === 'undefined' ? { 'User-Agent': AGENTE } : {};

async function pedir(url, opcoes, servico) {
  let r;
  try {
    r = await fetch(url, { ...opcoes, headers: { ...IDENTIFICACAO, Accept: 'application/json', ...(opcoes?.headers || {}) }, signal: AbortSignal.timeout(opcoes?.tempo || 25000) });
  } catch {
    falha(`O serviço de mapas (${servico}) não respondeu. Tente de novo em instantes.`, { status: 502, codigo: 'MAPA_FORA' });
  }
  if (r.status === 429) falha(`O serviço de mapas (${servico}) pediu para esperar um pouco: muitos pedidos seguidos. Tente de novo em 1 minuto.`, { status: 503, codigo: 'MAPA_LIMITE' });
  if (r.status === 401 || r.status === 403) falha(`O serviço de mapas (${servico}) recusou a chave. Confira a chave do OpenRouteService em Rotas → Configurar.`, { status: 502, codigo: 'MAPA_CHAVE' });
  if (!r.ok) {
    let detalhe = '';
    try { detalhe = (await r.text()).slice(0, 300); } catch { /* sem detalhe */ }
    falha(`O serviço de mapas (${servico}) não conseguiu responder (erro ${r.status}).`, { status: 502, codigo: 'MAPA_ERRO', dados: { detalhe, status_servico: r.status } });
  }
  return r.json();
}
/** Pedido recusado pelo serviço por causa de uma opção (ex.: desviar de pedágio): dá para tentar de novo sem ela */
const recusouOpcao = (e) => e?.codigo === 'MAPA_ERRO' && [400, 404].includes(e?.dados?.status_servico);

// ---------------------------------------------------------------- distâncias e simplificação do traçado
const R_TERRA = 6371008.8;
const rad = (g) => (g * Math.PI) / 180;
/** Distância em metros entre dois pontos [lat, lon] */
export function metros(a, b) {
  const dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R_TERRA * Math.asin(Math.min(1, Math.sqrt(h)));
}
/** Douglas-Peucker em metros (projeção local): menos pontos, mesmo desenho. Sem recursão (traçados longos têm milhares de pontos). */
export function simplificar(pts, tolerancia) {
  if (pts.length <= 2) return pts.slice();
  const lat0 = rad(pts[0][0]);
  const xy = pts.map(([la, lo]) => [rad(lo) * Math.cos(lat0) * R_TERRA, rad(la) * R_TERRA]);
  const manter = new Uint8Array(pts.length);
  manter[0] = manter[pts.length - 1] = 1;
  const pilha = [[0, pts.length - 1]];
  while (pilha.length) {
    const [i, j] = pilha.pop();
    const [ax, ay] = xy[i], [bx, by] = xy[j];
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    let maior = -1, onde = -1;
    for (let k = i + 1; k < j; k++) {
      const [px, py] = xy[k];
      let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (d > maior) { maior = d; onde = k; }
    }
    if (maior > tolerancia) { manter[onde] = 1; pilha.push([i, onde], [onde, j]); }
  }
  return pts.filter((_, k) => manter[k]);
}

// ---------------------------------------------------------------- CEP e endereço
export async function buscarCep(cep) {
  const c = String(cep || '').replace(/\D/g, '');
  if (c.length !== 8) falha('O CEP precisa ter 8 números.');
  const j = await pedir(`${URL_VIACEP}/${c}/json/`, {}, 'ViaCEP');
  if (j.erro) falha('CEP não encontrado.', { status: 404, codigo: 'CEP_INEXISTENTE' });
  return { cep: c, logradouro: j.logradouro || '', bairro: j.bairro || '', cidade: j.localidade || '', uf: j.uf || '' };
}

// Nominatim: um pedido por vez, com 1,1 s entre eles (regra de uso do OpenStreetMap)
let filaNominatim = Promise.resolve(), ultimoNominatim = 0;
function naFilaNominatim(fn) {
  const t = filaNominatim.then(async () => {
    const espera = ultimoNominatim + 1100 - Date.now();
    if (espera > 0) await new Promise((ok) => setTimeout(ok, espera));
    try { return await fn(); } finally { ultimoNominatim = Date.now(); }
  });
  filaNominatim = t.catch(() => {});
  return t;
}
const cacheEndereco = new Map();
async function nominatim(params) {
  const chave = params.toString();
  if (cacheEndereco.has(chave)) return cacheEndereco.get(chave);
  const lista = await naFilaNominatim(() => pedir(`${URL_NOMINATIM}/search?${chave}`, {}, 'OpenStreetMap'));
  const r = (Array.isArray(lista) ? lista : []).map((x) => ({ lat: Number(x.lat), lon: Number(x.lon), nome: x.display_name, tipo: x.addresstype || x.type || null }));
  if (cacheEndereco.size > 500) cacheEndereco.clear();
  cacheEndereco.set(chave, r);
  return r;
}
/**
 * Endereço → lugares possíveis (até 5). Por texto livre, ou pelos campos do endereço. Se não achar com o número, tenta sem
 * ele; se não achar a rua, devolve o centro da cidade marcado como aproximado (a pessoa ajusta no mapa).
 */
export async function procurarEndereco({ texto, logradouro, numero, bairro, cidade, uf } = {}) {
  const base = () => new URLSearchParams({ format: 'jsonv2', countrycodes: 'br', limit: '5', 'accept-language': 'pt-BR' });
  if (texto && String(texto).trim()) {
    const p = base(); p.set('q', String(texto).trim().slice(0, 200));
    return { lugares: await nominatim(p), aproximado: false };
  }
  if (!cidade) falha('Informe ao menos a cidade.');
  const estruturado = (comNumero) => {
    const p = base();
    if (logradouro) p.set('street', [comNumero ? numero : '', logradouro].filter(Boolean).join(' '));
    p.set('city', cidade); if (uf) p.set('state', uf); p.set('country', 'Brasil');
    return p;
  };
  let lugares = logradouro ? await nominatim(estruturado(!!numero)) : [];
  if (!lugares.length && logradouro && numero) lugares = await nominatim(estruturado(false));
  if (!lugares.length && logradouro && bairro) { const p = base(); p.set('q', `${logradouro}, ${bairro}, ${cidade} ${uf || ''}`); lugares = await nominatim(p); }
  if (lugares.length) return { lugares, aproximado: false };
  const p = base(); p.set('city', cidade); if (uf) p.set('state', uf); p.set('country', 'Brasil');
  return { lugares: await nominatim(p), aproximado: true };
}

const cacheLugar = new Map();
/**
 * Coordenada → nome do lugar ("Rua X, 10 · Bairro · Cidade - UF"), para mostrar onde o caminhão está. Usado só quando a
 * pessoa abre um caminhão; passa pela mesma fila do OpenStreetMap (1 pedido por segundo) e fica guardado na memória.
 */
export async function ondeFica(lat, lon) {
  const la = Number(lat), lo = Number(lon);
  if (!valida(la, lo)) falha('Posição inválida.');
  const chave = `${la.toFixed(4)},${lo.toFixed(4)}`; // ~10 m: o caminhão parado não gera pedidos novos
  if (cacheLugar.has(chave)) return cacheLugar.get(chave);
  const p = new URLSearchParams({ format: 'jsonv2', lat: la.toFixed(6), lon: lo.toFixed(6), zoom: '17', addressdetails: '1', 'accept-language': 'pt-BR' });
  const j = await naFilaNominatim(() => pedir(`${URL_NOMINATIM}/reverse?${p}`, {}, 'OpenStreetMap'));
  const a = j?.address || {};
  const rua = [a.road || a.pedestrian || a.highway || '', a.house_number || ''].filter(Boolean).join(', ');
  const bairro = a.suburb || a.neighbourhood || a.quarter || a.city_district || '';
  const cidade = a.city || a.town || a.village || a.municipality || '';
  const uf = String(a['ISO3166-2-lvl4'] || '').replace(/^BR-/, '');
  const texto = [rua, bairro, [cidade, uf].filter(Boolean).join(' - ')].filter(Boolean).join(' · ') || j?.display_name || null;
  const r = { texto, rua, bairro, cidade, uf };
  if (cacheLugar.size > 2000) cacheLugar.clear();
  cacheLugar.set(chave, r);
  return r;
}

// ---------------------------------------------------------------- rota (OpenRouteService com chave grátis, ou OSRM)
async function chaveOrs() {
  const r = (await q(`SELECT valor FROM sistema_config WHERE chave='ors_chave'`)).rows[0];
  return (r?.valor || env('ORS_CHAVE', '') || '').trim() || null;
}

/**
 * Tempo (s) e distância (m) entre todos os pontos [{lat, lon}], para escolher a ordem das entregas.
 * evitarPedagio: no OSRM a matriz também desvia dos pedágios (exclude=toll); a matriz do OpenRouteService não tem essa opção.
 */
export async function matriz(pontos, { evitarPedagio = false } = {}) {
  const chave = await chaveOrs();
  if (chave) {
    const j = await pedir(`${URL_ORS}/v2/matrix/driving-hgv`, {
      method: 'POST', headers: { Authorization: chave, 'Content-Type': 'application/json' },
      body: JSON.stringify({ locations: pontos.map((p) => [p.lon, p.lat]), metrics: ['duration', 'distance'], units: 'm' }),
    }, 'OpenRouteService');
    return { duracoes: j.durations, distancias: j.distances, fonte: 'ORS' };
  }
  const coords = pontos.map((p) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
  const base = `${URL_OSRM}/table/v1/driving/${coords}?annotations=duration,distance`;
  let j;
  try { j = await pedir(base + (evitarPedagio ? '&exclude=toll' : ''), {}, 'OSRM'); } catch (e) {
    if (!evitarPedagio || !recusouOpcao(e)) throw e;
    j = await pedir(base, {}, 'OSRM'); // servidor sem a opção de desviar: a ordem sai pelo caminho normal
  }
  if (j.code !== 'Ok') falha('O serviço de mapas não achou caminho entre alguns desses lugares. Confira os endereços no mapa.', { status: 422, codigo: 'SEM_CAMINHO' });
  return { duracoes: j.durations, distancias: j.distances, fonte: 'OSRM' };
}

/**
 * Traçado da rota passando pelos pontos na ordem: distância, tempo, cada trecho e as coordenadas [[lat, lon]].
 * - evitarPedagio: OSRM `exclude=toll`; OpenRouteService `options.avoid_features: ['tollways']`.
 * - restricoes (só OpenRouteService, perfil de caminhão): { height, width, length, weight, axleload } em metros e toneladas,
 *   enviadas em `options.profile_params.restrictions` com `vehicle_type: 'hgv'`.
 * Se o serviço recusar uma opção (ou não achar caminho com ela), calcula sem ela e devolve desvio_pedagio / restricoes_usadas
 * = false para a tela avisar.
 * - passos (navegação no app): também devolve as manobras em português (passos, com o índice do ponto onde cada uma acontece)
 *   e o índice do ponto onde termina cada trecho (fins). OSRM `steps=true`; OpenRouteService `language: 'pt'`.
 */
export async function tracado(pontos, { evitarPedagio = false, restricoes = null, passos = false } = {}) {
  const chave = await chaveOrs();
  const coordsOrs = pontos.map((p) => [p.lon, p.lat]);
  const temRestricoes = !!restricoes && Object.keys(restricoes).length > 0;
  if (chave) {
    // se o serviço recusar: primeiro abre mão do desvio de pedágio (custo), só depois das medidas do caminhão (por onde ele passa)
    const combinacoes = [[evitarPedagio, temRestricoes], [false, temRestricoes], [evitarPedagio, false], [false, false]]
      .filter(([p, r], i, todas) => (!p || evitarPedagio) && (!r || temRestricoes) && todas.findIndex(([p2, r2]) => p2 === p && r2 === r) === i);
    let ultimoErro = null;
    for (const [pedagio, medidas] of combinacoes) {
      const opcoes = {};
      if (pedagio) opcoes.avoid_features = ['tollways'];
      if (medidas) { opcoes.vehicle_type = 'hgv'; opcoes.profile_params = { restrictions: restricoes }; }
      let j;
      try {
        j = await pedir(`${URL_ORS}/v2/directions/driving-hgv/geojson`, {
          method: 'POST', headers: { Authorization: chave, 'Content-Type': 'application/json' },
          body: JSON.stringify({ coordinates: coordsOrs, units: 'm', instructions: true, ...(passos ? { language: 'pt' } : {}), geometry_simplify: false, ...(Object.keys(opcoes).length ? { options: opcoes } : {}) }),
        }, 'OpenRouteService');
      } catch (e) {
        if (!pedagio && !medidas && e?.dados?.status_servico === 404) falha('O serviço de mapas não achou caminho de caminhão entre esses lugares. Confira os endereços no mapa.', { status: 422, codigo: 'SEM_CAMINHO' });
        if (!recusouOpcao(e) || (!pedagio && !medidas)) throw e;
        ultimoErro = e; continue;
      }
      const f = j.features?.[0];
      if (!f) { ultimoErro = null; if (pedagio || medidas) continue; falha('O serviço de mapas não achou caminho de caminhão entre esses lugares.', { status: 422, codigo: 'SEM_CAMINHO' }); }
      const coordenadas = f.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
      return {
        distancia_m: f.properties.summary.distance, duracao_s: f.properties.summary.duration,
        trechos: (f.properties.segments || []).map((s) => ({ distancia_m: s.distance, duracao_s: s.duration })),
        coordenadas, fonte: 'ORS',
        desvio_pedagio: pedagio, restricoes_usadas: medidas,
        ...(passos ? passosOrs(f, coordenadas.length) : {}),
      };
    }
    if (ultimoErro) throw ultimoErro;
    falha('O serviço de mapas não achou caminho de caminhão entre esses lugares.', { status: 422, codigo: 'SEM_CAMINHO' });
  }
  const coords = pontos.map((p) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
  const base = `${URL_OSRM}/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=${passos ? 'true' : 'false'}`;
  let j, desvio = evitarPedagio;
  try { j = await pedir(base + (evitarPedagio ? '&exclude=toll' : ''), {}, 'OSRM'); } catch (e) {
    if (!evitarPedagio || !recusouOpcao(e)) throw e;
    j = await pedir(base, {}, 'OSRM'); desvio = false;
  }
  const rt = j.routes?.[0];
  if (j.code !== 'Ok' || !rt) falha('O serviço de mapas não achou caminho entre esses lugares. Confira os endereços no mapa.', { status: 422, codigo: 'SEM_CAMINHO' });
  const coordenadas = rt.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
  return {
    distancia_m: rt.distance, duracao_s: rt.duration,
    trechos: rt.legs.map((l) => ({ distancia_m: l.distance, duracao_s: l.duration })),
    coordenadas, fonte: 'OSRM',
    desvio_pedagio: desvio, restricoes_usadas: false,
    ...(passos ? passosOsrm(rt, coordenadas) : {}),
  };
}

// ---------------------------------------------------------------- navegação: manobras em português (pedido de 23/11/2026)
// Cada passo: { i (índice do ponto da manobra), tipo, lado ('direita'|'esquerda'), grau ('leve'|'forte'), saida (rotatória),
// nome e ref da via, destino (placa da rampa), distancia_m e duracao_s até a próxima manobra, perna (trecho), texto }.
const ORDINAIS = ['primeira', 'segunda', 'terceira', 'quarta', 'quinta', 'sexta', 'sétima', 'oitava', 'nona'];
const MASCULINOS = /^(viaduto|acesso|anel|contorno|elevado|t[uú]nel|largo|caminho|trevo|ramal|corredor|eixo|parque|beco|bin[aá]rio|retorno|calçadão)\b/i;
function nomeDaVia(p) {
  const n = String(p.nome || '').trim(), r = String(p.ref || '').trim();
  if (n && r && !n.toUpperCase().includes(r.toUpperCase())) return `${n} (${r})`;
  return n || r;
}
/** Frase da manobra: "Vire à direita na Rua XV de Novembro", "Na rotatória, pegue a segunda saída para a BR-470"… */
export function textoDoPasso(p) {
  const v = nomeDaVia(p), masc = MASCULINOS.test(v);
  const naVia = v ? ` ${masc ? 'no' : 'na'} ${v}` : '', pelaVia = v ? ` ${masc ? 'pelo' : 'pela'} ${v}` : '';
  const lado = p.lado === 'direita' ? 'à direita' : p.lado === 'esquerda' ? 'à esquerda' : '';
  const para = p.destino || v;
  const continue_ = v ? `Continue${pelaVia}` : 'Continue em frente';
  switch (p.tipo) {
    case 'partida': return v ? `Siga${pelaVia}` : 'Siga em frente';
    case 'curva':
      if (!lado) return continue_;
      return p.grau === 'leve' ? `Vire levemente ${lado}${naVia}` : p.grau === 'forte' ? `Faça a curva fechada ${lado}${naVia}` : `Vire ${lado}${naVia}`;
    case 'fim_da_via': return lado ? `No fim da via, vire ${lado}${naVia}` : continue_;
    case 'manter': return lado ? `Mantenha-se ${lado}${v ? ` e siga${pelaVia}` : ''}` : continue_;
    case 'entrar': return `Pegue o acesso${lado ? ' ' + lado : ''}${para ? ` para ${para}` : ''}`;
    case 'sair': return `Pegue a saída${lado ? ' ' + lado : ''}${para ? ` para ${para}` : ''}`;
    case 'convergir': return v ? `Entre${naVia}` : 'Siga em frente';
    case 'rotatoria': return p.saida >= 1 && p.saida <= 9 ? `Na rotatória, pegue a ${ORDINAIS[p.saida - 1]} saída${v ? ` para ${v}` : ''}` : `Entre na rotatória${v ? ` e siga para ${v}` : ''}`;
    case 'sair_rotatoria': return v ? `Saia da rotatória para ${v}` : 'Saia da rotatória';
    case 'retorno': return `Faça o retorno${naVia}`;
    case 'chegada': return 'Você chegou ao destino';
    case 'nome': return continue_;
    default: return v ? `Continue em frente${pelaVia}` : 'Continue em frente';
  }
}
function montarPasso(p) {
  const passo = {
    i: p.i, tipo: p.tipo, lado: p.lado || null, grau: p.grau || null, saida: Number.isInteger(p.saida) ? p.saida : null,
    nome: p.nome || '', ref: p.ref || '', destino: p.destino || '',
    distancia_m: Math.round((Number(p.distancia_m) || 0) * 10) / 10, duracao_s: Math.round((Number(p.duracao_s) || 0) * 10) / 10, perna: p.perna,
  };
  passo.texto = textoDoPasso(passo);
  return passo;
}
// tipos de instrução do OpenRouteService → [tipo, lado, grau]
const TIPOS_ORS = {
  0: ['curva', 'esquerda'], 1: ['curva', 'direita'], 2: ['curva', 'esquerda', 'forte'], 3: ['curva', 'direita', 'forte'],
  4: ['curva', 'esquerda', 'leve'], 5: ['curva', 'direita', 'leve'], 6: ['continuar'], 7: ['rotatoria'], 8: ['sair_rotatoria'],
  9: ['retorno'], 10: ['chegada'], 11: ['partida'], 12: ['manter', 'esquerda'], 13: ['manter', 'direita'],
};
function passosOrs(f, n) {
  const passos = [];
  (f.properties.segments || []).forEach((s, perna) => {
    for (const st of s.steps || []) {
      const [tipo, lado = null, grau = null] = TIPOS_ORS[st.type] || ['continuar'];
      const i = Math.min(n - 1, Math.max(0, Number(st.way_points?.[0]) || 0));
      passos.push(montarPasso({ i, tipo, lado, grau, saida: st.exit_number, nome: st.name && st.name !== '-' ? st.name : '', distancia_m: st.distance, duracao_s: st.duration, perna }));
    }
  });
  const wp = f.properties.way_points;
  const fins = Array.isArray(wp) && wp.length > 1 ? wp.slice(1) : (f.properties.segments || []).map((s) => s.steps?.[s.steps.length - 1]?.way_points?.[0] ?? null);
  return { passos, fins };
}
// manobras do OSRM (type + modifier) → tipo, lado e grau
function tipoOsrm(type, modifier) {
  const mod = String(modifier || '');
  const lado = /right/.test(mod) ? 'direita' : /left/.test(mod) ? 'esquerda' : null;
  const grau = /slight/.test(mod) ? 'leve' : /sharp/.test(mod) ? 'forte' : null;
  const r = (tipo, l = null, g = null) => ({ tipo, lado: l, grau: g });
  switch (type) {
    case 'depart': return r('partida');
    case 'arrive': return r('chegada');
    case 'turn': case 'roundabout turn': return mod === 'uturn' ? r('retorno') : lado ? r('curva', lado, grau) : r('continuar');
    case 'end of road': return lado ? r('fim_da_via', lado, grau) : r('continuar');
    case 'fork': return lado ? r('manter', lado) : r('continuar');
    case 'on ramp': return r('entrar', lado);
    case 'off ramp': return r('sair', lado);
    case 'merge': return r('convergir');
    case 'roundabout': case 'rotary': return r('rotatoria');
    case 'exit roundabout': case 'exit rotary': return r('sair_rotatoria');
    case 'new name': return r('nome');
    case 'continue': return mod === 'uturn' ? r('retorno') : lado && grau !== 'leve' ? r('curva', lado, grau) : lado ? r('manter', lado) : r('continuar');
    default: return r('continuar'); // notification, use lane…
  }
}
/** Índice do ponto do traçado onde fica a manobra (procura para a frente, a partir da manobra anterior) */
function indiceDoPonto(coords, alvo, desde) {
  let melhor = desde, menor = Infinity;
  for (let i = desde; i < coords.length; i++) {
    const d = metros(coords[i], alvo);
    if (d < menor) { menor = d; melhor = i; if (d < 1) break; }
    if (menor < 30 && d > menor + 500) break; // já passou do ponto
  }
  return melhor;
}
function passosOsrm(rt, coords) {
  const passos = [], fins = [];
  let desde = 0;
  (rt.legs || []).forEach((leg, perna) => {
    for (const st of leg.steps || []) {
      const m = st.maneuver || {};
      const i = Array.isArray(m.location) ? indiceDoPonto(coords, [m.location[1], m.location[0]], desde) : desde;
      desde = i;
      const placa = String(st.destinations || ''); // "BR-470: Blumenau, Itajaí" → "Blumenau"
      const destino = (placa.includes(':') ? placa.split(':').slice(1).join(':') : placa).split(',')[0].trim();
      passos.push(montarPasso({ i, ...tipoOsrm(m.type, m.modifier), saida: m.exit, nome: st.name || '', ref: st.ref || '', destino, distancia_m: st.distance, duracao_s: st.duration, perna }));
    }
    fins.push(desde);
  });
  return { passos, fins };
}
/** Simplifica o traçado sem perder os pontos marcados (manobras e fins de trecho); devolve os pontos e o novo índice de cada marcado */
export function simplificarComFixos(pts, tolerancia, fixos = []) {
  if (pts.length <= 2) return { pontos: pts.slice(), indice: (i) => Math.min(Math.max(i, 0), pts.length - 1) };
  const marcos = [...new Set([0, pts.length - 1, ...fixos.filter((i) => Number.isInteger(i) && i >= 0 && i < pts.length)])].sort((a, b) => a - b);
  const pontos = [pts[0]], novo = new Map([[0, 0]]);
  for (let k = 0; k < marcos.length - 1; k++) {
    const a = marcos[k], b = marcos[k + 1];
    pontos.push(...simplificar(pts.slice(a, b + 1), tolerancia).slice(1));
    novo.set(b, pontos.length - 1);
  }
  return { pontos, indice: (i) => (novo.has(i) ? novo.get(i) : null) };
}

// ---------------------------------------------------------------- praças de pedágio no caminho (OpenStreetMap)
const PERTO_DA_CABINE_M = 80; // cabine a até 80 m do caminho = o caminhão passa por ela (pistas dos dois sentidos entram juntas)
/** Caixas [sul, oeste, norte, leste] cobrindo o caminho em pedaços de ~150 km, com ~1 km de folga. Caixa dentro de outra (ida e volta) sai. */
function caixasDoCaminho(coordenadas, pedacoM = 150000, folga = 0.01) {
  const caixas = [];
  let c = null, andado = 0;
  for (let k = 0; k < coordenadas.length; k++) {
    const [la, lo] = coordenadas[k];
    if (k) andado += metros(coordenadas[k - 1], coordenadas[k]);
    c = c ? [Math.min(c[0], la), Math.min(c[1], lo), Math.max(c[2], la), Math.max(c[3], lo)] : [la, lo, la, lo];
    if (andado >= pedacoM && k < coordenadas.length - 1) { caixas.push(c); c = [la, lo, la, lo]; andado = 0; }
  }
  if (c) caixas.push(c);
  const comFolga = caixas.map(([s, o, n, l]) => [s - folga, o - folga, n + folga, l + folga]);
  return comFolga.filter((a, i) => !comFolga.some((b, j) => j !== i && b[0] <= a[0] && b[1] <= a[1] && b[2] >= a[2] && b[3] >= a[3] && (j < i || b.some((v, x) => v !== a[x]))));
}
/**
 * Praças de pedágio por onde o caminho passa, na ordem, com o km da rota. Uma consulta pequena ao Overpass por pedaço de
 * ~150 km (todas as cabines da região) e a conta de "passa perto" feita aqui. Cabines da mesma praça (várias pistas, os dois
 * sentidos) viram uma só. Devolve [{ osm_id, nome, lat, lon, km, cabines }]; o valor vem do cadastro da empresa.
 */
export async function pracasNoCaminho(coordenadas) {
  if (!coordenadas?.length) return [];
  const achados = new Map();
  for (const [s, o, n, l] of caixasDoCaminho(coordenadas)) {
    const consulta = `[out:json][timeout:30];nwr["barrier"="toll_booth"](${s.toFixed(4)},${o.toFixed(4)},${n.toFixed(4)},${l.toFixed(4)});out center tags;`;
    const j = await pedir(URL_OVERPASS, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(consulta), tempo: 40000,
    }, 'OpenStreetMap/Overpass');
    for (const e of j.elements || []) {
      const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
      if (lat == null || lon == null) continue;
      const id = e.type === 'node' ? e.id : -e.id; // id de via fica negativo (nós e vias têm numerações separadas no OpenStreetMap)
      achados.set(id, { osm_id: id, lat, lon, nome: e.tags?.name || e.tags?.operator || null });
    }
  }
  if (!achados.size) return [];
  // Cada passagem do traçado perto da cabine vira uma cobrança (na ida e volta a mesma praça aparece duas vezes), com o km
  // da rota no ponto mais perto. A distância é medida até o trecho de estrada (os pontos do traçado podem ficar longe entre si).
  const acumulado = [0];
  for (let k = 1; k < coordenadas.length; k++) acumulado[k] = acumulado[k - 1] + metros(coordenadas[k - 1], coordenadas[k]);
  const passagens = [];
  // a consulta traz todas as cabines da região: antes da conta fina, descarta as longe de um desenho grosso do caminho
  const grossa = simplificar(coordenadas, 100);
  const distLinha = (c, linha) => {
    const kx = Math.cos(rad(c.lat)) * R_TERRA, xy = (p) => [rad(p[1] - c.lon) * kx, rad(p[0] - c.lat) * R_TERRA];
    let menor = Infinity;
    for (let k = 1; k < linha.length; k++) {
      const [ax, ay] = xy(linha[k - 1]), [bx, by] = xy(linha[k]);
      const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
      menor = Math.min(menor, Math.hypot(ax + t * dx, ay + t * dy));
    }
    return linha.length === 1 ? metros(linha[0], [c.lat, c.lon]) : menor;
  };
  for (const c of achados.values()) {
    if (distLinha(c, grossa) > PERTO_DA_CABINE_M + 250) continue;
    const kx = Math.cos(rad(c.lat)) * R_TERRA, ky = R_TERRA;
    const xy = (p) => [rad(p[1] - c.lon) * kx, rad(p[0] - c.lat) * ky]; // cabine na origem
    let emPassagem = false, melhor = Infinity, kmMelhor = 0;
    for (let k = 1; k < coordenadas.length; k++) {
      const [ax, ay] = xy(coordenadas[k - 1]), [bx, by] = xy(coordenadas[k]);
      const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      if (d < PERTO_DA_CABINE_M) {
        if (!emPassagem) { emPassagem = true; melhor = Infinity; }
        if (d < melhor) { melhor = d; kmMelhor = (acumulado[k - 1] + t * (acumulado[k] - acumulado[k - 1])) / 1000; }
      } else if (emPassagem) { emPassagem = false; passagens.push({ ...c, km: kmMelhor }); }
    }
    if (emPassagem) passagens.push({ ...c, km: kmMelhor });
  }
  passagens.sort((a, b) => a.km - b.km);
  const pracas = [];
  for (const c of passagens) {
    const ultima = pracas[pracas.length - 1];
    if (ultima && c.km - ultima.km_fim < 0.6) { ultima.km_fim = c.km; if (!ultima.cabines.includes(c.osm_id)) ultima.cabines.push(c.osm_id); if (!ultima.nome && c.nome) ultima.nome = c.nome; continue; }
    pracas.push({ ...c, km_fim: c.km, cabines: [c.osm_id] });
  }
  return pracas.map(({ km_fim, ...p }) => ({ ...p, km: Math.round(p.km * 10) / 10 }));
}

// ---------------------------------------------------------------- coordenadas coladas (Google Maps, localizador do Google, mensagem do rastreador)
const num = (s) => Number(String(s).replace(',', '.'));
const valida = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);
const ponto = (lat, lon) => (valida(lat, lon) ? { lat, lon } : null);
const N = '(-?\\d+(?:\\.\\d+)?)';
const SEP = '\\s*(?:,|%2C)\\s*(?:\\+|%20)?\\s*'; // vírgula entre latitude e longitude, às vezes codificada ou com "+"
const PAR = new RegExp(`^(?:loc:)?${N}${SEP}${N}$`, 'i'); // um pedaço do endereço que é só "lat,lon"
// 26°55'09.8"S 49°03'57.2"W — como o Google Maps mostra um alfinete marcado
const GMS = /(\d{1,2})\s*°\s*(\d{1,2})\s*['′’]\s*(\d{1,2}(?:[.,]\d+)?)\s*(?:["″”]|'')?\s*([NS])[\s,;+]*(\d{1,3})\s*°\s*(\d{1,2})\s*['′’]\s*(\d{1,2}(?:[.,]\d+)?)\s*(?:["″”]|'')?\s*([EWLO])/i;
const grau = (g, m, s) => Math.round((num(g) + num(m) / 60 + num(s) / 3600) * 1e6) / 1e6;
/**
 * Link de rotas do Google Maps (/maps/dir/origem/destino — é o que sai do botão de rotas do localizador do Google): a posição
 * que interessa é o destino (onde a tag foi vista), nunca a origem (o celular de quem abriu) nem o centro do mapa.
 */
function destinoDaRota(t) {
  const q = t.match(new RegExp(`[?&](?:destination|daddr)=(?:loc:)?${N}${SEP}${N}`, 'i'));
  if (q) return ponto(num(q[1]), num(q[2]));
  const caminho = (t.match(/\/maps\/dir\/([^?#\s]*)/i) || [])[1] || '';
  const partes = caminho.split('/').filter((p) => p && !/^(?:@|data=)/i.test(p));
  const ultimo = partes[partes.length - 1];
  if (!ultimo) return null;
  const c = ultimo.match(PAR);
  if (c) return ponto(num(c[1]), num(c[2]));
  // destino com nome ou endereço: a coordenada vem codificada no fim do link, um par por parada (!1d = longitude, !2d = latitude)
  const pares = [...t.matchAll(/!1d(-?\d+(?:\.\d+)?)!2d(-?\d+(?:\.\d+)?)/g)];
  const comNome = partes.filter((p) => !PAR.test(p)).length;
  if (pares.length && pares.length >= comNome) { const [, lon, lat] = pares[pares.length - 1]; return ponto(num(lat), num(lon)); }
  return null; // sem o destino, melhor avisar do que pôr o caminhão no lugar errado
}
/**
 * Acha a coordenada num link do Google Maps (!3dlat!4dlon · /place/lat,lon · q=lat,lon · link de rotas → destino · @lat,lon),
 * em graus e minutos (26°55'09.8"S 49°03'57.2"W), num texto "lat, lon" ou numa mensagem de rastreador
 * ("lat:-23.5 lon:-46.6", "Lat:S23.5 Lon:W46.6"). Devolve { lat, lon } ou null.
 */
export function coordenadaDoTexto(texto) {
  let t = String(texto || '');
  try { t = decodeURIComponent(t); } catch { /* % solto: lê como veio */ }
  if (/\/maps\/dir\//i.test(t)) return destinoDaRota(t);
  const exatos = [
    /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/, // alfinete de um lugar
    new RegExp(`/maps/(?:place|search)/(?:loc:)?${N}${SEP}${N}(?=[/?#\\s]|$)`, 'i'), // lugar pela coordenada
    new RegExp(`[?&](?:destination|daddr)=(?:loc:)?${N}${SEP}${N}`, 'i'),
    new RegExp(`[?&](?:q|query)=(?:loc:)?${N}${SEP}${N}`, 'i'),
  ];
  for (const re of exatos) { const m = t.match(re); if (m && valida(num(m[1]), num(m[2]))) return { lat: num(m[1]), lon: num(m[2]) }; }
  const gms = t.match(GMS);
  if (gms) {
    const lat = grau(gms[1], gms[2], gms[3]) * (/s/i.test(gms[4]) ? -1 : 1);
    const lon = grau(gms[5], gms[6], gms[7]) * (/[wo]/i.test(gms[8]) ? -1 : 1);
    if (valida(lat, lon)) return { lat, lon };
  }
  const centro = [
    /@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/, // centro do mapa
    new RegExp(`[?&](?:ll|center|sll)=${N}${SEP}${N}`, 'i'),
  ];
  for (const re of centro) { const m = t.match(re); if (m && valida(num(m[1]), num(m[2]))) return { lat: num(m[1]), lon: num(m[2]) }; }
  const rotulado = t.match(/lat(?:itude)?\s*[:=]?\s*([NS])?\s*(-?\d+(?:[.,]\d+)?)[^\d-]{1,20}?(?:lon|lng|long|longitude)\s*[:=]?\s*([EWLO])?\s*(-?\d+(?:[.,]\d+)?)/i);
  if (rotulado) {
    let lat = num(rotulado[2]), lon = num(rotulado[4]);
    if (/s/i.test(rotulado[1] || '')) lat = -Math.abs(lat);
    if (/[wo]/i.test(rotulado[3] || '')) lon = -Math.abs(lon);
    if (valida(lat, lon)) return { lat, lon };
  }
  const solto = t.match(/(-?\d{1,2}[.,]\d{3,})\s*[,;\s]\s*(-?\d{1,3}[.,]\d{3,})/);
  if (solto && valida(num(solto[1]), num(solto[2]))) return { lat: num(solto[1]), lon: num(solto[2]) };
  return null;
}
/** Link curto do Google Maps (maps.app.goo.gl, goo.gl/maps): segue o redirecionamento (sem baixar a página) e lê a coordenada */
export async function coordenadaDoLink(texto) {
  const direto = coordenadaDoTexto(texto);
  if (direto) return direto;
  const m = String(texto || '').match(/https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps)\/[\w-]+/i);
  if (!m) return null;
  let url = m[0];
  for (let i = 0; i < 4; i++) {
    let r;
    try { r = await fetch(url, { method: 'GET', redirect: 'manual', headers: IDENTIFICACAO, signal: AbortSignal.timeout(10000) }); } catch { return null; }
    const destino = r.headers.get('location');
    if (!destino) return null;
    let legivel = destino;
    try { legivel = decodeURIComponent(destino); } catch { /* endereço com % solto: lê como veio */ }
    const c = coordenadaDoTexto(legivel);
    if (c) return c;
    let proximo;
    try { proximo = new URL(destino, url); } catch { return null; }
    // só segue para endereços do próprio Google (o servidor não visita outros sites por causa de um link colado)
    if (!/^https?:$/.test(proximo.protocol) || !/(^|\.)(google\.[a-z.]{2,8}|goo\.gl)$/i.test(proximo.hostname)) return null;
    url = proximo.toString();
  }
  return null;
}
