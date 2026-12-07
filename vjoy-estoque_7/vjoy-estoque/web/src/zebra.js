// Impressora Zebra: o arquivo de impressão do ZebraDesigner (.prn, em ZPL) e o programa Zebra Browser Print.
//
// Dois jeitos de imprimir a etiqueta EXATAMENTE como foi desenhada:
// - Direto (recomendado): o Zebra Browser Print (programa gratuito da Zebra, fica perto do relógio do Windows) recebe o .prn
//   e entrega para a impressora como está. São os mesmos comandos que o ZebraDesigner manda: sai idêntica e sem janela.
// - Pelo navegador: o .prn é desenhado aqui ponto a ponto, na resolução da impressora (Zebrash, em WebAssembly, num Worker),
//   e vai pelo driver do Windows como imagem no tamanho real.

const BROWSER_PRINT = 'http://127.0.0.1:9100';

// ---------------------------------------------------------------- Zebra Browser Print (serviço local do Windows)
async function browserPrint(caminho, corpo) {
  let r;
  try {
    // texto simples (text/plain): o navegador manda direto, sem a consulta prévia de CORS que o Browser Print não responde
    r = await fetch(BROWSER_PRINT + caminho, corpo === undefined ? { cache: 'no-store' }
      : { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify(corpo) });
  } catch {
    const e = new Error('O Zebra Browser Print não respondeu neste computador. Veja se ele está aberto (ícone da Zebra perto do relógio) e se este site foi aceito nele.');
    e.semConexao = true;
    throw e;
  }
  if (!r.ok) throw new Error(`O Zebra Browser Print recusou o pedido (erro ${r.status}).`);
  return r.text();
}

/** Impressoras que o Zebra Browser Print enxerga (USB pelo driver da Zebra, rede…) */
export async function impressorasZebra() {
  let lista = [];
  try {
    const j = JSON.parse(await browserPrint('/available'));
    lista = Array.isArray(j?.printer) ? j.printer : [];
  } catch (e) { if (e.semConexao) throw e; }
  if (!lista.length) {
    try {
      const d = JSON.parse(await browserPrint('/default?type=printer'));
      if (d && (d.uid || d.name)) lista = [d];
    } catch (e) { if (e.semConexao) throw e; }
  }
  return lista;
}

/** Entrega os comandos (ZPL) para a impressora escolhida, sem mudar nada */
export async function enviarZebra(impressora, dados) {
  if (!impressora) throw new Error('Escolha a impressora em "Configurar" (Zebra Browser Print).');
  await browserPrint('/write', { device: impressora, data: dados });
}

// ---------------------------------------------------------------- arquivo .prn (ZPL)
/** pontos por mm: as Zebra de "203 dpi" têm 8 pontos/mm e as de "300 dpi" têm 12 */
export const dpmmDe = (dpi) => (Number(dpi) >= 290 ? 12 : 8);

/** Bytes do .prn → texto (UTF-8 quando for, senão Latin-1), sem a marca BOM que alguns programas põem no começo */
export function textoDoPrn(bytes) {
  let t;
  try { t = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { t = new TextDecoder('latin1').decode(bytes); }
  return t.replace(/^﻿/, '');
}

const ultimoNumero = (texto, re) => { let m, v = null; const g = new RegExp(re, 'gi'); while ((m = g.exec(texto))) v = Number(m[1]); return v; };
/** Tamanho da etiqueta pelo próprio arquivo: ^PW (largura) e ^LL (comprimento), em pontos */
export const tamanhoDoPrn = (texto) => ({ largura: ultimoNumero(texto, '\\^PW(\\d+)'), altura: ultimoNumero(texto, '\\^LL(\\d+)') });

/**
 * O .prn pronto para mandar: igual ao arquivo, só com a quantidade de cópias (^PQ) e sem ^JUS. O ^JUS faz a impressora
 * gravar as configurações na memória permanente; o ZebraDesigner manda a cada impressão, mas a cada peça bipada isso
 * desgastaria a memória da impressora. A etiqueta sai igual (as configurações continuam valendo para a impressão).
 */
export function prepararPrn(texto, copias = 1) {
  const n = Math.max(1, Math.round(Number(copias)) || 1);
  let t = String(texto).replace(/^﻿/, '').replace(/\^JUS/gi, '');
  const pqs = [...t.matchAll(/\^PQ(\d+)/gi)];
  if (pqs.length) {
    const m = pqs[pqs.length - 1];
    t = t.slice(0, m.index) + '^PQ' + n + t.slice(m.index + m[0].length);
  } else {
    const fim = t.toUpperCase().lastIndexOf('^XZ');
    t = fim >= 0 ? t.slice(0, fim) + '^PQ' + n + t.slice(fim) : t;
  }
  return t;
}

/**
 * Etiquetas do arquivo para desenhar: cada bloco ^XA…^XZ com conteúdo. O ZebraDesigner manda antes um bloco só de
 * configuração (origem, orientação…); ele é juntado no começo de cada etiqueta para o desenho sair igual.
 */
export function etiquetasDoZpl(texto) {
  const blocos = String(texto).match(/\^XA[\s\S]*?\^XZ/gi) || [];
  const temConteudo = (b) => /\^(FD|GF|GB|GC|GD|GE|XG|IM)/i.test(b);
  const config = blocos.filter((b) => !temConteudo(b)).map((b) => b.slice(3, -3)).join('');
  return blocos.filter(temConteudo).map((b) => '^XA' + config + b.slice(3));
}

/**
 * A prévia na tela fica de pé: o ZebraDesigner costuma mandar a etiqueta girada 180° (conforme ela sai da impressora).
 * Pela orientação dos campos: código de barras (^B..I), fonte (^A.I) ou padrão (^FWI) invertidos, ou ^POI.
 */
export function previaInvertida(texto) {
  const t = String(texto);
  const campos = [...t.matchAll(/\^(?:B[0-9A-Z]|A[0-9A-Z@]|FW)([NRIB])/gi)].map((m) => m[1].toUpperCase());
  const invertidos = campos.filter((o) => o === 'I').length;
  const camposInvertidos = campos.length > 0 && invertidos * 2 > campos.length;
  return camposInvertidos !== /\^POI/i.test(t);
}

// ---------------------------------------------------------------- desenho do ZPL (Worker com o Zebrash)
let trabalhador = null, seq = 0;
const esperando = new Map();
function abrirTrabalhador() {
  if (trabalhador) return trabalhador;
  trabalhador = new Worker(new URL('./zpl-trabalhador.js', import.meta.url), { type: 'module' });
  trabalhador.onmessage = (e) => {
    const p = esperando.get(e.data.id);
    if (!p) return;
    esperando.delete(e.data.id);
    e.data.erro ? p.rejeitar(new Error('Não foi possível desenhar a etiqueta: ' + e.data.erro)) : p.resolver(e.data.png);
  };
  trabalhador.onerror = () => {
    for (const p of esperando.values()) p.rejeitar(new Error('Não foi possível abrir o desenho da etiqueta neste computador.'));
    esperando.clear();
    trabalhador = null;
  };
  return trabalhador;
}
/** Desenha UMA etiqueta ZPL (bloco ^XA…^XZ) no tamanho dado, em pontos da impressora. Devolve o PNG em base64. */
export function desenharZpl(zpl, larguraMm, alturaMm, dpmm = 8) {
  return new Promise((resolver, rejeitar) => {
    const id = ++seq;
    esperando.set(id, { resolver, rejeitar });
    abrirTrabalhador().postMessage({ id, zpl, largura: larguraMm, altura: alturaMm, dpmm });
  });
}

// ---------------------------------------------------------------- imagem → ZPL (etiqueta de PDF/PNG pela impressão direta)
/** Imagem preto e branco (já na resolução da impressora) → comando ^GFA, no tamanho real e centralizada na etiqueta */
export async function imagemParaZpl(url, larguraPontos, alturaPontos, copias = 1) {
  const img = new Image();
  img.src = url;
  await img.decode();
  const W = larguraPontos, H = alturaPontos;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  let k = Math.min(1, W / img.naturalWidth, H / img.naturalHeight);
  if (k > 0.99) k = 1;
  const w = Math.round(img.naturalWidth * k), h = Math.round(img.naturalHeight * k);
  g.imageSmoothingEnabled = k !== 1;
  g.drawImage(img, Math.floor((W - w) / 2), Math.floor((H - h) / 2), w, h);
  const d = g.getImageData(0, 0, W, H).data;
  const porLinha = Math.ceil(W / 8);
  const partes = [];
  for (let y = 0; y < H; y++) {
    let linha = '';
    for (let b = 0; b < porLinha; b++) {
      let v = 0;
      for (let i = 0; i < 8; i++) {
        const x = b * 8 + i;
        if (x < W) { const p = (y * W + x) * 4; if (0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2] < 128) v |= 0x80 >> i; }
      }
      linha += v.toString(16).padStart(2, '0');
    }
    partes.push(linha);
  }
  const total = porLinha * H;
  return `^XA^PW${W}^LL${H}^LH0,0^FO0,0^GFA,${total},${total},${porLinha},${partes.join('').toUpperCase()}^FS^PQ${Math.max(1, copias | 0)},0,1,Y^XZ`;
}

/** Etiqueta de teste (só moldura e texto, com a fonte da própria impressora): confere tamanho, posição e se a impressora responde */
export function zplDeTeste(larguraPontos, alturaPontos, texto) {
  const W = larguraPontos, H = alturaPontos, m = 12;
  const limpo = String(texto).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[\^~]/g, '');
  return `^XA^PW${W}^LL${H}^LH0,0^FO${m},${m}^GB${W - 2 * m},${H - 2 * m},4^FS`
    + `^FO0,${Math.round(H / 2) - 52}^FB${W},1,0,C^A0N,46,46^FDTESTE DE IMPRESSAO^FS`
    + `^FO0,${Math.round(H / 2) + 12}^FB${W},1,0,C^A0N,28,28^FD${limpo}^FS^PQ1,0,1,Y^XZ`;
}
