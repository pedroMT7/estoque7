// Preparo do arquivo de uma etiqueta antes de enviar (tela Etiquetas → Térmica e aviso do Carregamento).
// O tipo é descoberto pelo conteúdo, não pelo nome: o arquivo salvo pela impressora "TLP 2844 - Arquivo" pode ter qualquer nome
// (1.prn, 2, etiqueta…).
// - .prn (ZPL): vai como está — são os comandos que o ZebraDesigner manda para a impressora, então a etiqueta sai idêntica.
// - PDF/PNG/JPG: vira imagem preto e branco na resolução da impressora, no tamanho real.
import { dpmmDe, textoDoPrn } from './zebra.js';

const base64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); };

/** 'pdf' | 'imagem' | 'prn' pelos primeiros bytes do arquivo */
async function tipoDoArquivo(arq) {
  const c = new Uint8Array(await arq.slice(0, 8).arrayBuffer());
  if (c[0] === 0x25 && c[1] === 0x50 && c[2] === 0x44 && c[3] === 0x46) return 'pdf'; // %PDF
  if ((c[0] === 0x89 && c[1] === 0x50 && c[2] === 0x4e && c[3] === 0x47) || (c[0] === 0xff && c[1] === 0xd8)) return 'imagem'; // PNG, JPEG
  return 'prn';
}

/** .prn: vai como está (os bytes do arquivo). Só confere se é mesmo uma etiqueta em ZPL. */
async function prepararPrn(arq, cfg) {
  const bytes = new Uint8Array(await arq.arrayBuffer());
  const texto = textoDoPrn(bytes);
  if (!/\^XA/i.test(texto) || !/\^XZ/i.test(texto)) {
    throw new Error('não é um arquivo de etiqueta da Zebra (ZPL). Gere o arquivo mandando imprimir na impressora "TLP 2844 - Arquivo" (veja "Como funciona")');
  }
  return { formato: 'PRN', imagem: base64(bytes), dpi: cfg.dpi };
}

/**
 * PDF (1ª página) ou imagem → PNG preto e branco na resolução da impressora (8 pontos por mm na TLP 2844): cada pixel vira
 * um ponto da térmica, então nada é esticado na hora de imprimir e as barras do código de barras saem nítidas.
 * - PDF: fica no tamanho real. Folha grande (A4 com a etiqueta num canto) é recortada no desenho.
 * - Imagem (PNG/JPG não tem medida): é ajustada ao tamanho do rolo configurado.
 */
async function paraPng(arq, cfg, tipo) {
  const dpmm = dpmmDe(cfg.dpi);
  let canvas, folha = false;
  if (tipo === 'pdf') {
    const pdfjs = await import('pdfjs-dist');
    pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
    const tarefa = pdfjs.getDocument({ data: new Uint8Array(await arq.arrayBuffer()) });
    try {
      const doc = await tarefa.promise;
      const pag = await doc.getPage(1);
      const v1 = pag.getViewport({ scale: 1 }); // em pontos (1/72 de polegada)
      folha = Math.max(v1.width, v1.height) / 72 * 25.4 > 160;
      const vp = pag.getViewport({ scale: dpmm * 25.4 / 72 });
      canvas = document.createElement('canvas');
      // para baixo: a imagem nunca passa da medida da etiqueta por arredondamento
      canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
      await pag.render({ canvas, viewport: vp, background: '#ffffff' }).promise; // fundo branco: a térmica não imprime transparência
    } finally { tarefa.destroy(); } // libera o leitor de PDF (o objeto do documento não tem destroy desde a versão 6)
  } else {
    const img = await createImageBitmap(arq);
    const W = Math.floor(cfg.largura * dpmm), H = Math.floor(cfg.altura * dpmm);
    const k = Math.min(W / img.width, H / img.height);
    canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(img.width * k)); canvas.height = Math.max(1, Math.floor(img.height * k));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    img.close?.();
  }
  pretoEBranco(canvas);
  if (folha) canvas = recortarDesenho(canvas, dpmm);
  return { formato: 'PNG', imagem: canvas.toDataURL('image/png'), largura_px: canvas.width, altura_px: canvas.height, dpi: cfg.dpi };
}
/** A térmica só imprime ponto preto ou branco: o cinza (borda de letra, logo colorido) é decidido aqui, e não pontilhado pelo driver */
function pretoEBranco(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const im = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = im.data;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3] / 255;
    const luz = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) * a + 255 * (1 - a);
    d[i] = d[i + 1] = d[i + 2] = luz < 128 ? 0 : 255;
    d[i + 3] = 255;
  }
  ctx.putImageData(im, 0, 0);
}
function recortarDesenho(canvas, dpmm) {
  const W = canvas.width, H = canvas.height;
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (d[(y * W + x) * 4] < 128) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
  }
  if (x1 < 0) throw new Error('a página está em branco');
  const m = dpmm; // ~1 mm de folga em volta
  x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m); x1 = Math.min(W - 1, x1 + m); y1 = Math.min(H - 1, y1 + m);
  const c = document.createElement('canvas');
  c.width = x1 - x0 + 1; c.height = y1 - y0 + 1;
  c.getContext('2d').drawImage(canvas, x0, y0, c.width, c.height, 0, 0, c.width, c.height);
  return c;
}

/** Dados para POST /etiquetas-imagem a partir do arquivo escolhido (qualquer nome) */
export async function prepararArquivoEtiqueta(arq, cfg) {
  const tipo = await tipoDoArquivo(arq);
  return tipo === 'prn' ? prepararPrn(arq, cfg) : paraPng(arq, cfg, tipo);
}

/** Como gerar o arquivo de uma etiqueta sem a opção "imprimir para arquivo" do ZebraDesigner */
export const PASSOS_ARQUIVO = [
  'Uma vez só, no Windows do computador da impressora: Impressoras e scanners → Adicionar impressora → "A impressora que eu quero não está na lista" → "Adicionar uma impressora local ou de rede com configurações manuais" → Usar uma porta existente: "FILE: (Imprimir em arquivo)" → escolha o mesmo driver da TLP 2844 (ZDesigner, "usar o driver já instalado") → nome: TLP 2844 - Arquivo. A impressora de verdade continua igual.',
  'Para cada etiqueta: no ZebraDesigner, abra a etiqueta e mande imprimir 1 cópia escolhendo a impressora "TLP 2844 - Arquivo". O Windows pede o nome do arquivo: digite qualquer um terminando em .prn (ex.: C:\\Etiquetas\\1.prn) e confirme.',
];
