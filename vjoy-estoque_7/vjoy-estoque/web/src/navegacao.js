// Navegação dentro do app (pedido de 23/11/2026: "a roteirização também precisa funcionar dentro do app").
// Funções puras, sem tela (testadas no Node): onde o caminhão está na rota, qual a próxima manobra, quanto falta e o que falar.
// A rota vem de POST /rotas/:id/navegacao: coordenadas [[lat, lon]], passos (manobras com o índice do ponto onde acontecem)
// e destinos (as entregas que faltam e a volta, com o índice do ponto onde cada trecho termina).
const R = 6371008.8;
const rad = (g) => (g * Math.PI) / 180;
const M_GRAU = (R * Math.PI) / 180; // metros em um grau de latitude

/** Distância em metros entre [lat, lon] e [lat, lon] */
export function distancia(a, b) {
  const dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
/** Rumo em graus (0 = norte, 90 = leste) de a para b */
export function rumo(a, b) {
  const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
  const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}
/** Ponto p em relação ao segmento a→b (projeção local em metros): t = fração do segmento, d = distância até ele */
function noSegmento(p, a, b) {
  const kx = Math.cos(rad(p[0])) * M_GRAU;
  const ax = (a[1] - p[1]) * kx, ay = (a[0] - p[0]) * M_GRAU, bx = (b[1] - p[1]) * kx, by = (b[0] - p[0]) * M_GRAU;
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
  return { t, d: Math.hypot(ax + t * dx, ay + t * dy) };
}
/** Manobras que aparecem e são faladas (mudança de nome da rua e "siga em frente" não interrompem o motorista) */
export const importante = (p) => !['nome', 'continuar', 'partida'].includes(p.tipo);

/** Prepara a rota recebida: metros acumulados em cada ponto, onde começa cada passo (s) e onde termina cada trecho */
export function preparar(nav) {
  const c = nav.coordenadas || [];
  const ultimo = Math.max(0, c.length - 1);
  const acc = new Array(c.length).fill(0);
  for (let i = 1; i < c.length; i++) acc[i] = acc[i - 1] + distancia(c[i - 1], c[i]);
  const passos = (nav.passos || []).map((p, k) => ({ ...p, k, s: acc[Math.min(Math.max(p.i ?? 0, 0), ultimo)] ?? 0 }));
  let antes = 0;
  const destinos = (nav.destinos || []).map((d) => {
    let fim = Number.isInteger(d.fim) ? Math.min(Math.max(d.fim, 0), ultimo) : null;
    if (fim == null) { // sem o índice: o ponto da rota mais perto do destino, depois do trecho anterior
      let menor = Infinity;
      fim = ultimo;
      for (let i = antes; i < c.length; i++) { const x = distancia(c[i], [d.lat, d.lon]); if (x < menor) { menor = x; fim = i; } }
    }
    antes = fim;
    return { ...d, fim, s: acc[fim] ?? 0 };
  });
  return { ...nav, acc, passos, destinos, total: acc[ultimo] || 0 };
}

/**
 * Onde o caminhão está na rota: segmento, distância até o caminho (d, em metros) e metros já andados desde o começo (s).
 * sAnterior (metros andados na posição anterior): um trecho atrás dela, ou mais de 3 km à frente, só ganha se estiver 60 m mais
 * perto — assim, numa ida e volta pela mesma estrada, o caminhão não pula para o outro sentido. Empate: o mais perto do progresso.
 */
export function localizar(nav, pos, sAnterior = null) {
  const c = nav?.coordenadas, acc = nav?.acc;
  if (!c?.length || !pos) return null;
  const p = [pos.lat, pos.lon];
  if (c.length === 1) return { seg: 0, t: 0, d: distancia(c[0], p), s: 0 };
  const tem = Number.isFinite(sAnterior);
  let m = null;
  for (let i = 0; i < c.length - 1; i++) {
    const r = noSegmento(p, c[i], c[i + 1]);
    const s = acc[i] + (acc[i + 1] - acc[i]) * r.t;
    const foraDaJanela = tem && (s < sAnterior - 30 || s > sAnterior + 3000);
    const custo = r.d + (foraDaJanela ? 60 : 0) + (tem ? Math.abs(s - sAnterior) * 0.001 : s * 0.0001);
    if (!m || custo < m.custo) m = { seg: i, t: r.t, d: r.d, s, custo };
  }
  return { seg: m.seg, t: m.t, d: m.d, s: m.s };
}

/** Longe demais do caminho (considera a precisão do GPS) */
export function foraDaRota(local, precisao) {
  if (!local) return false;
  return local.d > Math.max(45, Math.min(precisao ?? 20, 60) + 30);
}

/**
 * Situação na rota: o destino atual (primeira entrega que falta, ou a volta), metros e segundos até ele, se já chegou,
 * a próxima manobra (prox) com os metros até ela (ate) e a seguinte, se vier logo depois (depois).
 * feitas: Set com a ordem das entregas já confirmadas.
 */
export function situacao(nav, s, feitas = new Set(), pos = null) {
  const k = nav.destinos.findIndex((d) => !(d.tipo === 'parada' && feitas.has(d.ordem)));
  if (k < 0) return { terminou: true };
  const destino = nav.destinos[k];
  const linhaReta = pos ? distancia([pos.lat, pos.lon], [destino.lat, destino.lon]) : Infinity;
  const falta = Math.max(0, destino.s - s);
  const chegou = falta <= 40 || linhaReta <= 60;
  const proximas = nav.passos.filter((p) => importante(p) && p.s > s + 3 && p.s <= destino.s + 1);
  const prox = proximas[0] || null;
  const depois = prox && proximas[1] && proximas[1].s - prox.s < 200 ? proximas[1] : null;
  let tempo = 0; // pela duração de cada passo (estrada e cidade têm velocidades diferentes)
  for (const p of nav.passos) {
    if (p.s >= destino.s) break;
    const fimP = p.s + (p.distancia_m || 0);
    if (fimP <= s) continue;
    const parte = p.distancia_m > 0 ? (fimP - Math.max(s, p.s)) / p.distancia_m : 0;
    tempo += (p.duracao_s || 0) * Math.max(0, Math.min(1, parte));
  }
  return { terminou: false, indice: k, destino, falta, tempo, chegou, linhaReta, prox, ate: prox ? Math.max(0, prox.s - s) : falta, depois };
}

// ---------------------------------------------------------------- textos e voz
/** Distância falada: "300 metros", "1,5 quilômetro", "12 quilômetros" */
export function falaDistancia(m) {
  if (m >= 950) {
    const km = Math.round(m / 100) / 10;
    return km === 1 ? '1 quilômetro' : `${String(km).replace('.', ',')} quilômetros`;
  }
  const r = m >= 300 ? Math.round(m / 100) * 100 : m >= 100 ? Math.round(m / 50) * 50 : Math.max(10, Math.round(m / 10) * 10);
  return `${r} metros`;
}
/** Distância no painel: "350 m", "1,2 km", "15 km" */
export function fmtDistancia(m) {
  if (m == null || !Number.isFinite(m)) return '—';
  if (m >= 1000) return `${(m / 1000).toFixed(m < 10000 ? 1 : 0).replace('.', ',')} km`;
  return `${m >= 100 ? Math.round(m / 10) * 10 : Math.max(0, Math.round(m))} m`;
}
export const minuscula = (t) => (t ? t[0].toLowerCase() + t.slice(1) : t);
const nomeDoDestino = (d) => (d ? (d.tipo === 'volta' ? d.nome : `${d.nome}`) : 'seu destino');
/** Texto da manobra no painel */
export function textoDaManobra(p, destino) {
  if (!p) return '';
  if (p.tipo === 'chegada') return destino ? `Chegada em ${destino.tipo === 'volta' ? destino.nome : `${destino.ordem}. ${destino.nome}`}` : 'Chegada ao destino';
  return p.texto || 'Siga em frente';
}
const frase = (p, destino) => (p.tipo === 'chegada' ? `você chega em ${nomeDoDestino(destino)}` : minuscula(p.texto || 'siga em frente'));
export const falaDaManobra = (p, metros, destino) => `Em ${falaDistancia(metros)}, ${frase(p, destino)}.`;
export function falaAgora(p, destino, depois) {
  if (p.tipo === 'chegada') return `Você chegou em ${nomeDoDestino(destino)}.${destino?.tipo === 'parada' ? ' Quando terminar a descarga, toque em Entreguei.' : ''}`;
  return `${p.texto || 'Siga em frente'}.${depois ? ` Depois, ${frase(depois, destino)}.` : ''}`;
}
/**
 * O que falar agora (ou null). Cada manobra é avisada no máximo três vezes: de longe, perto e na hora; as distâncias crescem com
 * a velocidade (m/s). ditas: Set das falas já feitas (chave "passo:momento").
 */
export function oQueFalar({ passo, ate, destino, velocidade = 0, ditas, depois = null }) {
  if (!passo) return null;
  const v = Math.min(40, Math.max(0, velocidade || 0));
  const longe = v > 22 ? 1500 : v > 14 ? 800 : 400;
  const perto = v > 22 ? 500 : v > 14 ? 300 : 150;
  const agora = Math.max(35, Math.min(120, v * 5));
  const k = passo.k;
  if (ate <= agora) return ditas.has(`${k}:agora`) ? null : { chave: `${k}:agora`, texto: falaAgora(passo, destino, depois) };
  if (ate <= perto) return ditas.has(`${k}:perto`) || ditas.has(`${k}:agora`) ? null : { chave: `${k}:perto`, texto: falaDaManobra(passo, ate, destino) };
  if (ate <= longe) return ditas.has(`${k}:longe`) || ditas.has(`${k}:perto`) || ate < perto + 80 ? null : { chave: `${k}:longe`, texto: falaDaManobra(passo, ate, destino) };
  if (ate > longe + 1000 && !ditas.has(`${k}:siga`)) return { chave: `${k}:siga`, texto: `Siga em frente por ${falaDistancia(ate)}.` };
  return null;
}
/** Ângulo da seta da manobra (0 = em frente, 90 = direita, -90 = esquerda, 180 = retorno) */
export function anguloDaSeta(p) {
  if (!p) return 0;
  if (p.tipo === 'retorno') return 180;
  const lado = p.lado === 'direita' ? 1 : p.lado === 'esquerda' ? -1 : 0;
  if (p.tipo === 'curva' || p.tipo === 'fim_da_via') return lado * (p.grau === 'leve' ? 45 : p.grau === 'forte' ? 135 : 90);
  if (['manter', 'sair', 'entrar'].includes(p.tipo)) return lado * 35;
  return 0;
}
/** Zoom do mapa conforme a velocidade (m/s): mais perto na cidade, mais longe na estrada */
export const zoomPara = (v) => (v < 9 ? 17 : v < 20 ? 16 : 15);
