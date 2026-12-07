// Etiqueta do produto na impressora térmica (Zebra TLP 2844), EXATAMENTE como foi desenhada no ZebraDesigner.
//
// Pedido de 16/11/2026: "o modelo da etiqueta tem que sair exatamente como mandei". Por isso o sistema não desenha etiqueta
// nenhuma: imprime o arquivo da própria etiqueta, enviado em Etiquetas → Térmica:
// - .prn (ZPL): o que o ZebraDesigner manda para a impressora, salvo em arquivo (impressora "TLP 2844 - Arquivo", porta FILE:).
// - PDF/PNG: viram imagem preto e branco na resolução da impressora (ver pages/EtiquetasTermica.jsx).
//
// Como sai na impressora (escolha por computador, em "Configurar"):
// - Direto (Zebra Browser Print): o .prn vai como está; sai idêntico ao ZebraDesigner e sem janela (ver zebra.js).
// - Pelo navegador: o .prn é desenhado ponto a ponto e vai pelo driver do Windows, no tamanho real. Sem a janela de
//   impressão só com o Chrome/Edge aberto com --kiosk-printing e a térmica como impressora padrão.
//
// O computador da impressora guarda uma cópia da lista (localStorage) e os arquivos (memória): a bipagem não espera a internet.
import { api, get, post, token } from './api.js';
import { dpmmDe, textoDoPrn, tamanhoDoPrn, prepararPrn, etiquetasDoZpl, previaInvertida, desenharZpl, enviarZebra, imagemParaZpl, zplDeTeste } from './zebra.js';

// ---------------------------------------------------------------- configuração deste aparelho
const K_CFG = 'vjoy_etq_cfg';
const K_DADOS = 'vjoy_etq_dados';
const PADRAO = { ativo: false, modo: 'navegador', largura: 100, altura: 50, dpi: 203, impressora: null };
export const TAMANHOS = [[100, 50], [100, 70], [100, 75], [100, 100], [100, 150], [80, 40], [60, 40]];
export const MAX_POR_VEZ = 50; // etiquetas numa mesma leitura (bipar com quantidade)

const ler = (k, padrao) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : padrao; } catch { return padrao; } };
const gravar = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
const limite = (v, min, max, padrao) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : padrao; };

export function configEtiqueta() {
  const c = { ...PADRAO, ...ler(K_CFG, {}) };
  return {
    ativo: !!c.ativo,
    modo: c.modo === 'direto' ? 'direto' : 'navegador',
    largura: limite(c.largura, 25, 110, PADRAO.largura),
    altura: limite(c.altura, 20, 300, PADRAO.altura),
    dpi: [203, 300].includes(+c.dpi) ? +c.dpi : 203,
    impressora: c.impressora && typeof c.impressora === 'object' ? c.impressora : null,
  };
}
export function salvarConfigEtiqueta(mudanca) {
  gravar(K_CFG, { ...configEtiqueta(), ...mudanca });
  window.dispatchEvent(new Event('vjoy-etq'));
  if (configEtiqueta().ativo) atualizarEtiquetas();
}
export const aoMudarEtiqueta = (fn) => { window.addEventListener('vjoy-etq', fn); return () => window.removeEventListener('vjoy-etq', fn); };
const avisar = () => window.dispatchEvent(new Event('vjoy-etq'));

// ---------------------------------------------------------------- cópia da lista no aparelho
let indice = null; // "CODIGO|cliente" → [{ id, nome, mm: [largura, altura], formato }]
function montarIndice(d) {
  indice = new Map();
  for (const [codigo, cliente, id, nome, mmL, mmA, formato] of d?.imagens || []) {
    const k = codigo + '|' + (cliente || 0);
    if (!indice.has(k)) indice.set(k, []);
    indice.get(k).push({ id, nome, mm: mmL > 0 && mmA > 0 ? [mmL, mmA] : null, formato: formato || 'PNG' });
  }
}
function garantirIndice() { if (!indice) { const d = ler(K_DADOS, null); montarIndice(d); } }

/** Baixa a lista (pequena) se a cópia do aparelho tiver mais de 6 horas, ou sempre com forcar=true */
export async function atualizarEtiquetas(forcar = false) {
  const d = ler(K_DADOS, null);
  if (d && !indice) montarIndice(d);
  if (forcar || !d || Date.now() - Date.parse(d.gerado_em) >= 6 * 3600e3) {
    try {
      const novo = await get('/etiquetas-produto/offline');
      gravar(K_DADOS, novo); montarIndice(novo);
      avisar();
    } catch { /* sem internet: usa a cópia que já existe */ }
  }
  if (configEtiqueta().ativo) deixarProntas();
  return etiquetasNoAparelho();
}

/** Etiquetas do produto para o cliente do caminhão: primeiro as só daquele cliente, depois as gerais. null = nenhuma. */
export function etiquetasDoProduto(codigo, clienteId) {
  garantirIndice();
  const cod = String(codigo || '').trim().toUpperCase();
  return (clienteId && indice.get(cod + '|' + clienteId)) || indice.get(cod + '|0') || null;
}
export const etiquetasNoAparelho = () => { garantirIndice(); return indice.size; };

// ---------------------------------------------------------------- arquivos (baixados uma vez, com o login)
const arquivos = new Map(); // id → Promise<{ formato, texto?, url? }>
const PNG_ASSINATURA = [0x89, 0x50, 0x4e, 0x47];

/** O arquivo da etiqueta: PRN (texto ZPL) ou PNG (endereço da imagem). Guardado na memória deste aparelho. */
export function arquivoEtiqueta(id) {
  if (arquivos.has(id)) return arquivos.get(id);
  const p = (async () => {
    let r;
    try { r = await fetch(`/api/etiquetas-imagem/${id}/imagem`, { headers: { authorization: 'Bearer ' + token() } }); }
    catch { throw new Error('Sem internet para baixar a etiqueta deste produto. Quando a conexão voltar, toque em "Reimprimir".'); }
    if (!r.ok) throw new Error(r.status === 404 ? 'Esta etiqueta foi excluída. Toque em "Configurar" para atualizar a lista.' : `Não foi possível baixar a etiqueta (erro ${r.status}).`);
    const bytes = new Uint8Array(await r.arrayBuffer());
    if (PNG_ASSINATURA.every((b, i) => bytes[i] === b)) return { formato: 'PNG', url: URL.createObjectURL(new Blob([bytes], { type: 'image/png' })) };
    return { formato: 'PRN', texto: textoDoPrn(bytes) };
  })();
  arquivos.set(id, p);
  p.catch(() => arquivos.delete(id)); // erro: tenta baixar de novo na próxima vez
  return p;
}

const desenhos = new Map(); // id → Promise<[{ url, largura, altura (mm) }]>
/** As etiquetas de um .prn desenhadas ponto a ponto (uma imagem por etiqueta do arquivo), no tamanho que o próprio arquivo diz */
function desenhoDoPrn(id, texto, dpi) {
  const chave = id + '@' + dpi;
  if (desenhos.has(chave)) return desenhos.get(chave);
  const p = (async () => {
    const dpmm = dpmmDe(dpi);
    const cfg = configEtiqueta();
    const t = tamanhoDoPrn(texto);
    const largura = (t.largura || Math.round(cfg.largura * dpmm)) / dpmm;
    const altura = (t.altura || Math.round(cfg.altura * dpmm)) / dpmm;
    const blocos = etiquetasDoZpl(texto);
    if (!blocos.length) throw new Error('O arquivo .prn não tem nenhuma etiqueta.');
    const lista = [];
    for (const b of blocos) {
      const png = await desenharZpl(b, largura, altura, dpmm);
      const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
      lista.push({ url: URL.createObjectURL(new Blob([bytes], { type: 'image/png' })), largura, altura });
    }
    return lista;
  })();
  desenhos.set(chave, p);
  p.catch(() => desenhos.delete(chave));
  return p;
}

/** Imagem para mostrar na tela: { url, invertida (a prévia gira 180° para ficar de pé) } */
export async function previaEtiqueta(id) {
  const a = await arquivoEtiqueta(id);
  if (a.formato === 'PNG') return { url: a.url, invertida: false };
  const [primeira] = await desenhoDoPrn(id, a.texto, configEtiqueta().dpi);
  return { url: primeira.url, invertida: previaInvertida(a.texto) };
}

/** No computador da impressora: deixa os arquivos baixados (e desenhados, na impressão pelo navegador) antes das bipagens */
let preparando = false;
async function deixarProntas() {
  if (preparando || !indice) return;
  preparando = true;
  const cfg = configEtiqueta();
  try {
    for (const lista of indice.values()) for (const { id } of lista) {
      const a = await arquivoEtiqueta(id);
      if (a.formato === 'PRN' && cfg.modo === 'navegador') await desenhoDoPrn(id, a.texto, cfg.dpi);
    }
  } catch { /* sem internet ou etiqueta excluída: tenta de novo na próxima atualização */ }
  preparando = false;
}

// ---------------------------------------------------------------- impressão pelo navegador (driver do Windows)
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/**
 * Página de impressão: uma etiqueta por página, no tamanho exato, sem margem. Imagem no tamanho real (cada pixel = um ponto
 * da térmica, sem suavizar) e centralizada; só reduz se for maior que a página.
 */
export function documentoDeImpressao(paginas, pagina, titulo = 'Etiqueta') {
  const L = pagina.largura, A = pagina.altura;
  const estilo = (mm) => {
    if (!mm) return 'width:100%;height:100%;object-fit:contain';
    let k = Math.min(1, L / mm[0], A / mm[1]);
    if (k > 0.99) k = 1; // diferença de arredondamento (fração de mm): melhor cortar a borda branca do que reduzir
    return `width:${(mm[0] * k).toFixed(3)}mm;height:${(mm[1] * k).toFixed(3)}mm${k === 1 ? ';image-rendering:pixelated' : ''}`;
  };
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${esc(titulo)}</title><style>
@page { size: ${L}mm ${A}mm; margin: 0; }
html, body { margin: 0; padding: 0; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.e { width: ${L}mm; height: ${A}mm; overflow: hidden; break-after: page; page-break-after: always; display: flex; align-items: center; justify-content: center; }
.e:last-child { break-after: auto; page-break-after: auto; }
.e img { display: block; flex: none; }
</style></head><body>${paginas.map((p) => `<div class="e"><img src="${esc(p.url)}" alt="" style="${estilo(p.mm)}"></div>`).join('')}</body></html>`;
}

function imprimirPeloNavegador(paginas, pagina, titulo) {
  const html = documentoDeImpressao(paginas, pagina, titulo);
  return new Promise((resolve, reject) => {
    const quadro = document.createElement('iframe');
    quadro.setAttribute('aria-hidden', 'true'); quadro.tabIndex = -1; quadro.title = 'Impressão de etiqueta';
    quadro.style.cssText = 'position:fixed;left:-10000px;top:0;width:10px;height:10px;border:0;opacity:0;pointer-events:none';
    let acabou = false;
    const fim = (erro) => {
      if (acabou) return; acabou = true;
      setTimeout(() => quadro.remove(), 1000);
      erro ? reject(erro) : resolve();
    };
    quadro.onload = () => {
      const w = quadro.contentWindow;
      if (!w) return fim(new Error('Não foi possível preparar a impressão.'));
      w.addEventListener('afterprint', () => fim());
      // Com --kiosk-printing o print() volta em instantes. Sem ele, o navegador abre a janela de impressão.
      try { w.print(); } catch (e) { return fim(new Error('O navegador não deixou imprimir: ' + e.message)); }
      setTimeout(() => fim(), 1500); // garantia, caso o navegador não avise que terminou
    };
    quadro.srcdoc = html;
    document.body.appendChild(quadro);
  });
}

// ---------------------------------------------------------------- fila de impressão
let fila = Promise.resolve();
let ultima = null; // { em, etiquetas, erro } da última impressão, para a tela mostrar
export const ultimaImpressao = () => ultima;
let ultimoPedido = null; // última etiqueta pedida ao bipar: "Reimprimir" (papel enroscou, sem internet na hora) sem bipar de novo
export const podeReimprimir = () => !!ultimoPedido;
export const reimprimirUltima = () => (ultimoPedido ? imprimirDoProduto(ultimoPedido) : { ok: false, motivo: 'NADA' });

/** Põe um trabalho na fila (uma impressão por vez, na ordem) e registra o resultado para a faixa do Carregamento */
function naFila(etiquetas, trabalho) {
  const t = fila.then(trabalho);
  fila = t.catch(() => {});
  return t.then(
    (r) => { ultima = { em: Date.now(), etiquetas, erro: null }; avisar(); return r; },
    (e) => { ultima = { em: Date.now(), etiquetas: 0, erro: e.message }; avisar(); throw e; },
  );
}

/** Imprime uma etiqueta ({ id, mm, formato }) `copias` vezes, do jeito escolhido neste computador */
async function imprimirAgora(et, copias, codigo, cfg) {
  const a = await arquivoEtiqueta(et.id);
  const titulo = 'Etiqueta ' + (codigo || et.nome || '') + (copias > 1 ? ` (${copias})` : '');
  // imagem maior que o rolo configurado (ex.: etiqueta da EMMA, 100 x 70 mm, com o rolo em 100 x 50): sai no tamanho dela, sem encolher
  const largura = Math.max(cfg.largura, et.mm?.[0] || 0), altura = Math.max(cfg.altura, et.mm?.[1] || 0);
  if (cfg.modo === 'direto') {
    if (a.formato === 'PRN') return enviarZebra(cfg.impressora, prepararPrn(a.texto, copias));
    const dpmm = dpmmDe(cfg.dpi);
    return enviarZebra(cfg.impressora, await imagemParaZpl(a.url, Math.round(largura * dpmm), Math.round(altura * dpmm), copias));
  }
  if (a.formato === 'PRN') {
    const desenho = await desenhoDoPrn(et.id, a.texto, cfg.dpi);
    const paginas = [];
    for (let k = 0; k < copias; k++) for (const d of desenho) paginas.push({ url: d.url, mm: [d.largura, d.altura] });
    return imprimirPeloNavegador(paginas, { largura: desenho[0].largura, altura: desenho[0].altura }, titulo);
  }
  return imprimirPeloNavegador(Array.from({ length: copias }, () => ({ url: a.url, mm: et.mm })), { largura, altura }, titulo);
}

/** Imprime etiquetas ({ id, mm, formato } ou só o id) `copias` vezes cada uma, na ordem */
export function imprimirEtiquetas(etiquetas, copias = 1, codigo = '') {
  const lista = etiquetas.map((x) => (typeof x === 'object' ? x : { id: x, mm: null, formato: null }));
  const n = Math.max(1, Math.min(MAX_POR_VEZ, Math.round(Number(copias)) || 1));
  const cfg = configEtiqueta();
  return naFila(n * lista.length, async () => { for (const et of lista) await imprimirAgora(et, n, codigo, cfg); });
}

/**
 * Imprime a etiqueta de um produto (ao bipar no Carregamento): todas as etiquetas dele (ex.: VOLUME 1 e VOLUME 2) para cada peça.
 * Devolve { ok: true, etiquetas, impressao } ou { ok: false, motivo: 'SEM_ETIQUETA' } quando o produto não tem etiqueta.
 */
export function imprimirDoProduto({ codigo, descricao, cliente_id, quantidade = 1 }) {
  const n = Math.max(1, Math.min(MAX_POR_VEZ, Math.round(Number(quantidade)) || 1));
  const ets = etiquetasDoProduto(codigo, cliente_id);
  if (!ets?.length) return { ok: false, motivo: 'SEM_ETIQUETA' };
  ultimoPedido = { codigo, descricao, cliente_id, quantidade: n };
  const impressao = imprimirEtiquetas(ets, n, codigo);
  impressao.catch(() => {}); // o erro aparece na faixa pela "última impressão"
  return { ok: true, etiquetas: n * ets.length, impressao };
}

/**
 * Imprime as etiquetas de um produto para `quantidade` peças (lista de um caminhão inteiro pode passar de 50: vai em lotes de 50).
 * Devolve quantas saíram. Se a impressora parar no meio, o erro diz quantas já tinham saído (erro.impressas).
 */
export async function imprimirQuantidade({ codigo, descricao, cliente_id }, quantidade) {
  const ets = etiquetasDoProduto(codigo, cliente_id);
  if (!ets?.length) { const e = new Error('Produto sem etiqueta enviada.'); e.semEtiqueta = true; e.impressas = 0; throw e; }
  let feitas = 0;
  for (let resta = Math.max(0, Math.trunc(Number(quantidade)) || 0); resta > 0;) {
    const n = Math.min(MAX_POR_VEZ, resta);
    try { await imprimirEtiquetas(ets, n, codigo); } catch (e) { e.impressas = feitas; throw e; }
    feitas += n; resta -= n;
    ultimoPedido = { codigo, descricao, cliente_id, quantidade: n };
  }
  return feitas;
}

/**
 * Imprime etiquetas de um caminhão sem nunca imprimir a mesma peça duas vezes: reserva no servidor o que vai imprimir (outra
 * estação ou outro clique não pega as mesmas peças), imprime aqui e devolve para a lista o que não saiu.
 * itens: [{ produto_id, quantidade }] (sem `itens`: tudo o que falta do caminhão). aoProduto(item) é chamado a cada mudança, para a
 * tela mostrar: item = { produto_id, codigo, descricao, quantidade, estado: 'imprimindo' | 'ok' | 'erro', erro }.
 */
export async function imprimirReservando(carregamentoId, { itens, aoProduto } = {}) {
  const r = await post('/estacao-etiquetas/reservar', { carregamento_id: carregamentoId, ...(itens ? { itens } : {}) });
  const resultado = { carregamento_id: carregamentoId, cliente_id: r.cliente_id, impressas: 0, itens: [] };
  for (const it of r.itens) {
    const item = { ...it, chave: `${carregamentoId}:${it.produto_id}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`, cliente_id: r.cliente_id, estado: 'imprimindo', erro: null };
    resultado.itens.push(item);
    aoProduto?.({ ...item });
    try {
      resultado.impressas += await imprimirQuantidade({ codigo: it.codigo, descricao: it.descricao, cliente_id: r.cliente_id }, it.quantidade);
      item.estado = 'ok';
    } catch (e) {
      const sairam = e.impressas || 0;
      resultado.impressas += sairam;
      item.estado = 'erro'; item.erro = e.message; item.impressas = sairam;
      // as que não saíram voltam para a lista (o "Imprimir" seguinte imprime de novo)
      if (it.quantidade - sairam > 0) await post('/estacao-etiquetas/devolver', { carregamento_id: carregamentoId, produto_id: it.produto_id, quantidade: it.quantidade - sairam }).catch(() => {});
    }
    aoProduto?.({ ...item });
  }
  return resultado;
}

/** Etiqueta de teste (moldura e texto) no tamanho do rolo configurado: confere tamanho, posição e se a impressora responde */
export function imprimirTeste(cfg = configEtiqueta()) {
  const dpmm = dpmmDe(cfg.dpi);
  const W = Math.round(cfg.largura * dpmm), H = Math.round(cfg.altura * dpmm);
  const zpl = zplDeTeste(W, H, `${cfg.largura} x ${cfg.altura} mm - VJOY Estoque`);
  return naFila(1, async () => {
    if (cfg.modo === 'direto') return enviarZebra(cfg.impressora, zpl);
    const png = await desenharZpl(zpl, W / dpmm, H / dpmm, dpmm);
    const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], { type: 'image/png' }));
    return imprimirPeloNavegador([{ url, mm: [W / dpmm, H / dpmm] }], { largura: W / dpmm, altura: H / dpmm }, 'Etiqueta de teste');
  });
}

// ---------------------------------------------------------------- estação de etiquetas (25/11/2026: "estamos bipando no celular")
// O celular bipa e a etiqueta sai no computador da impressora, que deixa a tela "Estação de etiquetas" aberta. A lista do que falta
// imprimir fica no servidor (por caminhão). Enquanto a estação está aberta neste computador, o Carregamento daqui não imprime por
// conta própria: quem imprime é a estação, do jeito escolhido nela (tudo de uma vez ou na hora).
const K_ESTACAO = 'vjoy_estacao', K_VIVA = 'vjoy_estacao_viva';
/**
 * { id, nome, ligada, modo }: o id identifica este computador para o servidor avisar quando há duas estações ligadas.
 * modo: 'lista' = vai juntando e imprime tudo de uma vez quando pedirem (aqui ou no celular); 'hora' = cada peça sai assim que é bipada.
 */
export function dadosDaEstacao() {
  const d = ler(K_ESTACAO, null) || {};
  if (!d.id) { d.id = 'est-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36); gravar(K_ESTACAO, d); }
  return { ...d, modo: d.modo === 'hora' ? 'hora' : 'lista' };
}
export function salvarEstacao(mudanca) { const d = { ...dadosDaEstacao(), ...mudanca }; gravar(K_ESTACAO, d); return d; }
export const marcarEstacaoAberta = () => { try { localStorage.setItem(K_VIVA, String(Date.now())); } catch { /* sem armazenamento */ } };
export const desmarcarEstacaoAberta = () => { try { localStorage.removeItem(K_VIVA); } catch { /* sem armazenamento */ } };
/** A tela da estação está aberta (e ligada) neste computador, em qualquer aba? */
export const estacaoAbertaAqui = () => { try { return Date.now() - Number(localStorage.getItem(K_VIVA) || 0) < 6000; } catch { return false; } };
/** Aviso de "estação desligada" para os celulares, inclusive quando a página fecha (keepalive) */
export const avisarEstacaoDesligada = (id) => api('/estacao-etiquetas/desligar', { method: 'POST', body: { estacao: id }, keepalive: true }).catch(() => {});
