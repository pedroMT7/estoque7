// Semelhança entre o nome de uma etiqueta (ex.: "BAU FRT KINGSTAR LIGTH VELUDO ALUMI 1,38 X 1,88 X 0,38") e a descrição de um
// produto do catálogo. Serve só para SUGERIR na tela: quem liga a etiqueta ao produto é sempre a pessoa (etiqueta errada no
// produto vai errada para o cliente).
const SINONIMOS = { CINZA: 'CIN', BEGE: 'BGE', PRETO: 'PTO', PRETA: 'PTO', MARROM: 'MRO', BRANCO: 'BRA', BRANCA: 'BRA', LIGHT: 'LIGTH', ALUMINIO: 'ALUMI', TABACO: 'TAB' };
const IGNORAR = new Set(['ETIQUETA', 'ADESIVA', 'VOLUME', 'VOL', 'DE', 'DA', 'DO', 'E', 'COM', 'X', 'PDF', 'PNG', 'JPG', 'JPEG']);
const semAcento = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
const MEDIDA3 = /(\d+[.,]\d+)\s*X\s*(\d+[.,]\d+)(?:\s*X\s*(\d+[.,]\d+))?/g; // 0,69 X 1,88 X 0,38
const COMPACTA = /\b(\d{3})X(\d{3})(?:X(\d{2,3}))?\b/g; // 069X188X37

/** Medidas em metros, na ordem em que aparecem: largura, comprimento, altura */
export function medidas(texto) {
  const s = semAcento(texto);
  const m = [];
  for (const g of s.matchAll(MEDIDA3)) for (const x of g.slice(1)) if (x) m.push(Math.round(parseFloat(x.replace(',', '.')) * 100) / 100);
  for (const g of s.matchAll(COMPACTA)) for (const x of g.slice(1)) if (x) m.push(Number(x) / 100);
  if (m.length) return m;
  // só a largura: "BOX AZUL 0.88", "BRAVUS 079", "EMMA 158"
  const solta = s.match(/\b(\d[.,]\d{2})\b/) || s.match(/\b([01]\d{2})\b/);
  return solta ? [solta[1].length === 3 && !/[.,]/.test(solta[1]) ? Number(solta[1]) / 100 : parseFloat(solta[1].replace(',', '.'))] : [];
}

export function palavras(texto) {
  const s = semAcento(texto).replace(MEDIDA3, ' ').replace(COMPACTA, ' ');
  const p = new Set();
  for (const w of s.match(/[A-Z]+/g) || []) { const x = SINONIMOS[w] || w; if (x.length >= 2 && !IGNORAR.has(x)) p.add(x); }
  return p;
}

export const preparar = (texto) => ({ p: palavras(texto), m: medidas(texto) });

/** 0 = nada a ver; ~1 = mesmas palavras; até +0,5 quando as medidas batem; −0,3 quando a largura/comprimento é outro */
export function semelhanca(a, b) {
  if (!a.p.size || !b.p.size) return 0;
  let comum = 0;
  for (const x of a.p) if (b.p.has(x)) comum++;
  if (!comum) return 0;
  let s = comum / (a.p.size + b.p.size - comum);
  if (a.m.length && b.m.length) {
    const n = Math.min(a.m.length, b.m.length);
    let iguais = 0;
    for (let i = 0; i < n; i++) if (Math.abs(a.m[i] - b.m[i]) < 0.005) iguais++;
    s += 0.5 * iguais / Math.max(a.m.length, b.m.length);
    if (Math.abs(a.m[0] - b.m[0]) >= 0.005 || (n > 1 && Math.abs(a.m[1] - b.m[1]) >= 0.005)) s -= 0.3;
  }
  return s;
}
