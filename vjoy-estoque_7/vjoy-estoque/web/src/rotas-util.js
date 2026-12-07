// Formatação e utilidades das telas de rota, rastreamento e Minha viagem
export const fmtKm = (m) => (m == null ? '—' : `${(m / 1000).toLocaleString('pt-BR', { maximumFractionDigits: m < 10000 ? 1 : 0, minimumFractionDigits: m < 10000 ? 1 : 0 })} km`);
export const fmtDuracao = (s) => {
  if (s == null) return '—';
  const min = Math.round(s / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), r = min % 60;
  return r ? `${h} h ${String(r).padStart(2, '0')} min` : `${h} h`;
};
export const fmtReais = (v) => (v == null ? '—' : v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
export const fmtHora = (iso) => (iso ? new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '—');
export const fmtDiaHora = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
export const num = (v) => { if (v === '' || v == null) return null; const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) ? n : null; };
export const temLugar = (p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lon);

/** "agora", "há 4 min", "há 2 h", "ontem às 17:40", "12/11 às 09:15" */
export function haQuanto(iso, agora = Date.now()) {
  if (!iso) return 'nunca';
  const t = new Date(iso).getTime(), s = Math.max(0, (agora - t) / 1000);
  if (s < 60) return 'agora';
  if (s < 3600) return `há ${Math.floor(s / 60)} min`;
  const d = new Date(t), hoje = new Date(agora);
  const mesmoDia = d.toDateString() === hoje.toDateString();
  if (mesmoDia && s < 6 * 3600) { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return `há ${h} h${m ? ` ${m} min` : ''}`; }
  const hora = fmtHora(iso);
  if (mesmoDia) return `hoje às ${hora}`;
  const ontem = new Date(agora - 86400000);
  if (d.toDateString() === ontem.toDateString()) return `ontem às ${hora}`;
  return `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} às ${hora}`;
}
/** Cor da última posição: verde até 5 min, amarelo até 1 h, cinza depois disso */
export const frescor = (iso, agora = Date.now()) => {
  if (!iso) return 'sem';
  const s = (agora - new Date(iso).getTime()) / 1000;
  return s <= 300 ? 'agora' : s <= 3600 ? 'recente' : 'velha';
};
export const FONTES = { CELULAR: 'celular do motorista', APP: 'app Traccar Client', RASTREADOR: 'rastreador', MANUAL: 'colada à mão' };
/** Localizador do Google (Encontre meu dispositivo / Find Hub), onde ficam as tags dos caminhões; e o app dele no Android (Play Store → Abrir) */
export const LOCALIZADOR_GOOGLE = 'https://www.google.com/android/find';
export const APP_LOCALIZADOR_ANDROID = 'https://play.google.com/store/apps/details?id=com.google.android.apps.adm';

/** Lê/grava preferências do aparelho (não quebra em janela anônima) */
export const lembrar = (chave, padrao) => { try { const v = localStorage.getItem(chave); return v === null ? padrao : JSON.parse(v); } catch { return padrao; } };
export const guardar = (chave, valor) => { try { valor === undefined ? localStorage.removeItem(chave) : localStorage.setItem(chave, JSON.stringify(valor)); } catch { /* sem espaço ou bloqueado */ } };

/** Data e hora local no formato do campo datetime-local (AAAA-MM-DDTHH:MM) */
export const paraCampoDataHora = (d) => { const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000); return z.toISOString().slice(0, 16); };
/** Saída padrão: hoje → agora arredondado para os próximos 15 min; outro dia → 07:00 */
export function saidaPadrao(dia) {
  const hoje = new Date().toLocaleDateString('sv-SE');
  if (!dia || dia === hoje) { const d = new Date(); d.setSeconds(0, 0); d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15); return paraCampoDataHora(d); }
  return `${dia}T07:00`;
}
/** Nome curto de um lugar do OpenStreetMap ("Rua X, 100, Bairro, Cidade, ...") */
export const nomeCurto = (nome) => String(nome || '').split(',').slice(0, 3).join(',').trim();
export const enderecoDoCliente = (c) => [[c.logradouro, c.numero].filter(Boolean).join(', '), c.bairro, [c.cidade, c.uf].filter(Boolean).join(' - ')].filter(Boolean).join(' · ');

// ---------------------------------------------------------------- distâncias no aparelho (Minha viagem e Rastreamento)
const R_TERRA = 6371008.8, rad = (g) => (g * Math.PI) / 180;
/** Distância em metros entre dois pontos { lat, lon } */
export const metros = (a, b) => { const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2; return 2 * R_TERRA * Math.asin(Math.min(1, Math.sqrt(h))); };
/** Paradas de N minutos ou mais num trajeto (pontos em ordem de hora): posições seguidas a até `raio` m da primeira */
export function paradasDoTrajeto(pontos, minutos = 5, raio = 150) {
  const lista = [];
  let i = 0;
  while (i < pontos.length) {
    let j = i;
    while (j + 1 < pontos.length && metros(pontos[i], pontos[j + 1]) <= raio) j++;
    const ini = new Date(pontos[i].registrado_em).getTime(), fim = new Date(pontos[j].registrado_em).getTime();
    if (fim - ini >= minutos * 60000) { lista.push({ lat: pontos[i].lat, lon: pontos[i].lon, ini, fim }); i = j + 1; } else i += 1;
  }
  return lista;
}
/** Km rodados e tempo em movimento (trechos acima de 5 km/h, sem buracos de mais de 10 min sem posição) */
export function resumoDoTrajeto(pontos) {
  let m = 0, s = 0;
  for (let k = 1; k < pontos.length; k++) {
    const d = metros(pontos[k - 1], pontos[k]), dt = (new Date(pontos[k].registrado_em) - new Date(pontos[k - 1].registrado_em)) / 1000;
    if (d < 50000) m += d; // salto de mais de 50 km = posição errada
    if (dt > 0 && dt <= 600 && d / dt > 5 / 3.6) s += dt;
  }
  return { metros: m, movimento_s: s };
}

// ---------------------------------------------------------------- rota para o motorista (WhatsApp) e celular
/** 5547999991234 → (47) 99999-1234 */
export const fmtTelefone = (t) => {
  const d = String(t || '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return t || '';
};
/** Texto da rota para mandar ao motorista: paradas na ordem, horários, pedágio e o link do Google Maps */
export function textoDaRota(res, { titulo, placa, linkApp } = {}) {
  const l = [];
  l.push(`🚛 ${titulo || 'Rota de entrega'}${placa && !String(titulo || '').includes(placa) ? ` — ${placa}` : ''}`);
  l.push(`Saída: ${fmtDiaHora(res.saida)} · ${fmtKm(res.distancia_m)} · ${fmtDuracao(res.duracao_total_s)} no total`);
  l.push('');
  for (const p of res.paradas) {
    l.push(`${p.ordem}. ${p.nome} — chega ${fmtHora(p.chegada)}`);
    if (p.endereco) l.push(`   ${p.endereco}`);
  }
  if (res.volta) l.push(`🏭 Volta para ${res.origem?.nome || 'a fábrica'} — ${fmtHora(res.volta.chegada)}`);
  l.push('');
  if (res.pedagios?.length) l.push(`Pedágio: ${fmtReais(res.pedagio_total)} (${res.pedagios.length} praça${res.pedagios.length > 1 ? 's' : ''})`);
  else if (res.evitar_pedagio && res.desvio_pedagio) l.push('Rota sem pedágio');
  (res.links?.google || []).forEach((g, i, todos) => l.push(`Rota no Google Maps${todos.length > 1 ? ` (parte ${i + 1})` : ''}: ${g}`));
  if (linkApp) l.push(`Navegar pelo app e confirmar as entregas (Minha viagem): ${linkApp}`);
  return l.join('\n');
}
export const linkWhatsApp = (texto, telefone) => `https://wa.me/${String(telefone || '').replace(/\D/g, '')}?text=${encodeURIComponent(texto)}`;
