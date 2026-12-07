// Etiquetas da impressora térmica, exatamente como foram desenhadas no ZebraDesigner/NiceLabel (pedido de 16/11/2026:
// "o modelo da etiqueta tem que sair exatamente como mandei"). Dois formatos:
// - PRN: o arquivo de impressão (.prn, em ZPL) que o próprio ZebraDesigner gera ao "imprimir em arquivo". São os mesmos
//   comandos que ele manda para a impressora, então a etiqueta sai idêntica. Guardado como veio.
// - PNG: etiqueta salva em PDF ou imagem; o navegador converte para PNG preto e branco na resolução da impressora antes
//   de enviar (ver web/src/pages/EtiquetasTermica.jsx).
import { q } from '../db.js';
import { falha } from '../erros.js';
import { log } from '../auth.js';
import { preparar, semelhanca } from './semelhanca.js';

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const LIMITE_BYTES = 5 * 1024 * 1024;
// pontos por milímetro das térmicas: "203 dpi" são 8 pontos/mm e "300 dpi" são 12 (é a conta que a própria Zebra usa)
const DPMM_SQL = `(CASE WHEN e.dpi >= 290 THEN 12 ELSE 8 END)`;
const normCodigo = (s) => String(s ?? '').trim().toUpperCase();

/** base64 → bytes sem depender de Buffer (o mesmo código roda na versão de teste, no navegador) */
function deBase64(texto) {
  let bin;
  try { bin = atob(texto); } catch { return null; }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return typeof Buffer !== 'undefined' ? Buffer.from(out.buffer) : out;
}

const semExtensao = (nome) => String(nome || '').replace(/\.(pdf|png|jpe?g|prn|zpl|txt)$/i, ''); // "BBK079PKLF.prn" também liga pelo nome

/**
 * Lista sem as imagens (cada imagem é baixada à parte e fica no cache do aparelho).
 * Com `para` (código do produto bipado no Carregamento): as de nome mais parecido com a descrição do produto vêm primeiro.
 */
export async function listar({ para } = {}) {
  const rows = (await q(`SELECT e.id, e.nome, e.produto_id, p.codigo produto_codigo, p.descricao produto_descricao,
      e.cliente_id, cl.nome cliente, e.formato, e.largura_px, e.altura_px, e.dpi, octet_length(e.imagem)::int bytes, e.criado_em,
      e.substituida_em, sp.codigo substituida_produto_codigo, e.substituida_por
    FROM etiquetas_imagem e LEFT JOIN produtos p ON p.id=e.produto_id LEFT JOIN clientes cl ON cl.id=e.cliente_id
      LEFT JOIN produtos sp ON sp.id=e.substituida_produto_id
    ORDER BY (e.produto_id IS NULL AND e.substituida_em IS NULL) DESC, (e.substituida_em IS NOT NULL), e.nome, e.id`)).rows;
  if (!para) return rows;
  const prod = (await q('SELECT descricao FROM produtos WHERE codigo=$1', [normCodigo(para)])).rows[0];
  if (!prod?.descricao) return rows;
  const alvo = preparar(prod.descricao);
  for (const e of rows) e.semelhanca = Math.round(semelhanca(alvo, preparar(semExtensao(e.nome))) * 100) / 100;
  return rows.sort((a, b) => b.semelhanca - a.semelhanca || (a.produto_id ? 1 : 0) - (b.produto_id ? 1 : 0));
}

// catálogo preparado para as sugestões (guardado por 10 minutos)
let catalogo = null;
async function catalogoPreparado() {
  if (catalogo && Date.now() - catalogo.em < 10 * 60e3) return catalogo.itens;
  const { rows } = await q(`SELECT codigo, descricao FROM produtos WHERE descricao IS NOT NULL AND ativo IS NOT FALSE`);
  catalogo = { em: Date.now(), itens: rows.map((r) => ({ codigo: r.codigo, descricao: r.descricao, f: preparar(r.descricao) })) };
  return catalogo.itens;
}

/** Até 3 produtos com a descrição parecida com o nome da etiqueta (para ligar com um toque, conferindo). */
export async function sugestoes(id) {
  const e = (await q('SELECT nome FROM etiquetas_imagem WHERE id=$1', [id])).rows[0];
  if (!e) falha('Etiqueta não encontrada', { status: 404 });
  const alvo = preparar(semExtensao(e.nome));
  const lista = [];
  for (const p of await catalogoPreparado()) {
    const s = semelhanca(alvo, p.f);
    if (s >= 0.6) lista.push({ codigo: p.codigo, descricao: p.descricao, s });
  }
  return lista.sort((a, b) => b.s - a.s).slice(0, 3).map(({ codigo, descricao }) => ({ codigo, descricao }));
}

/** O arquivo da etiqueta como foi guardado: { formato: 'PNG' | 'PRN', bytes } */
export async function imagem(id) {
  const r = (await q('SELECT formato, imagem FROM etiquetas_imagem WHERE id=$1', [id])).rows[0];
  if (!r) falha('Etiqueta não encontrada', { status: 404 });
  return { formato: r.formato, bytes: r.imagem };
}

/** Para a cópia no computador da impressora: [código do produto, cliente (0 = todos), id, nome, largura mm, altura mm, formato] */
export async function paraOffline() {
  const { rows } = await q(`SELECT p.codigo, COALESCE(e.cliente_id, 0) c, e.id, e.nome, e.formato,
      round(e.largura_px::numeric / ${DPMM_SQL}, 3)::float8 mm_l, round(e.altura_px::numeric / ${DPMM_SQL}, 3)::float8 mm_a
    FROM etiquetas_imagem e JOIN produtos p ON p.id=e.produto_id
    ORDER BY p.codigo, 2, e.nome, e.id`);
  return rows.map((r) => [r.codigo, r.c, r.id, r.nome, Number(r.mm_l), Number(r.mm_a), r.formato]);
}

/** Confere um .prn do ZebraDesigner e lê o tamanho da etiqueta (^PW largura e ^LL comprimento, em pontos) */
export function lerPrn(bytes) {
  const texto = new TextDecoder('latin1').decode(bytes);
  if (!/\^XA/i.test(texto) || !/\^XZ/i.test(texto)) {
    falha('Este arquivo não é uma etiqueta em ZPL. Use o .prn que o ZebraDesigner gera ao imprimir em arquivo com a impressora Zebra (como o da EMMA 193).',
      { codigo: 'PRN_INVALIDO' });
  }
  const ultimo = (re) => { let m, v = null; const g = new RegExp(re, 'gi'); while ((m = g.exec(texto))) v = Number(m[1]); return v; };
  return { largura: ultimo('\\^PW(\\d+)'), altura: ultimo('\\^LL(\\d+)') };
}

/**
 * Produto pelo nome do arquivo: o nome inteiro, ou uma parte com cara de código (letras e números, ex.: BAD088LM) ou de código
 * de barras (8 a 14 números), igual ao código do produto ou a um código de barras ligado. Palavra comum ("TESTE", "VOLUME")
 * não liga sozinha, mesmo que exista um produto com esse código.
 */
async function produtoPeloNome(nome) {
  const base = normCodigo(semExtensao(nome)).trim();
  const codigos = base.split(/[\s_\-–—]+/).filter((x) => x.length >= 4 && ((/[A-Z]/.test(x) && /\d/.test(x)) || /^\d{8,14}$/.test(x)));
  const partes = [...new Set([base, ...codigos])].filter(Boolean);
  if (!partes.length) return null;
  const { rows } = await q(`SELECT p.id, p.codigo FROM produtos p WHERE p.codigo = ANY($1) OR p.codigo_barras = ANY($1)
    UNION SELECT p.id, p.codigo FROM produto_codigos pc JOIN produtos p ON p.id=pc.produto_id WHERE pc.codigo = ANY($1)
    UNION SELECT p.id, p.codigo FROM produto_etiquetas pe JOIN produtos p ON p.codigo=pe.codigo WHERE pe.gtin = ANY($1)`, [partes]);
  if (rows.length !== 1) return null; // nenhum ou mais de um: melhor deixar para a pessoa escolher
  return rows[0];
}

/**
 * Números dos códigos de barras desenhados no .prn (o texto da etiqueta vem como imagem, mas o código de barras vem em ZPL:
 * ^BE…^FD4251822538943^FS). Serve para ligar a etiqueta ao produto sem depender do nome do arquivo (pedido de 25/11/2026:
 * "vai dar muito trabalho salvar um por um").
 */
export function codigosDoPrn(texto) {
  const codigos = new Set();
  for (const campo of String(texto || '').split(/\^FS/i)) {
    if (!/\^B(?!Y)[0-9A-Z]/i.test(campo)) continue; // só campos de código de barras (^BY é só a largura das barras)
    const m = campo.match(/\^FD([\s\S]*)$/i);
    if (!m) continue;
    let v = m[1].replace(/^[A-Z]{1,2}[AM],/i, ''); // QR code: "QA," / "MA,"
    v = v.replace(/>[0-9:;<=]/g, '').replace(/[^0-9A-Za-z]/g, '').toUpperCase(); // subconjuntos do Code 128 (>;, >:) e separadores
    if (v.length >= 4 && v.length <= 40) codigos.add(v);
  }
  return [...codigos];
}
/** Dígito verificador do EAN-13 para os 12 primeiros números */
export function digitoEan13(doze) {
  let s = 0;
  for (let i = 0; i < 12; i++) s += Number(doze[i]) * (i % 2 ? 3 : 1);
  return String((10 - (s % 10)) % 10);
}
/**
 * Jeitos de escrever o mesmo código de barras: com ou sem o zero da frente (GTIN-14 / EAN-13) e o EAN-13 com ou sem o dígito
 * verificador (o catálogo da fábrica guarda alguns produtos com os 12 primeiros números, ex.: 425182253894 = EAN 4251822538943).
 */
export function variantesDoCodigo(c) {
  if (!/^\d+$/.test(c)) return [c];
  const v = [c, c.replace(/^0+/, ''), '0' + c];
  const treze = c.length === 14 && c[0] === '0' ? c.slice(1) : c;
  if (treze.length === 13 && digitoEan13(treze) === treze[12]) v.push(treze.slice(0, 12));
  if (c.length === 12) v.push(c + digitoEan13(c));
  return v;
}
/** Produto pelo código de barras da própria etiqueta (EAN/GTIN em qualquer desses jeitos); só quando é um produto só */
async function produtoPelaEtiqueta(bytes) {
  const lidos = codigosDoPrn(new TextDecoder('latin1').decode(bytes));
  const variantes = [...new Set(lidos.flatMap(variantesDoCodigo).filter(Boolean))];
  if (!variantes.length) return null;
  const { rows } = await q(`SELECT p.id, p.codigo FROM produtos p WHERE p.codigo = ANY($1) OR p.codigo_barras = ANY($1)
    UNION SELECT p.id, p.codigo FROM produto_codigos pc JOIN produtos p ON p.id=pc.produto_id WHERE pc.codigo = ANY($1)
    UNION SELECT p.id, p.codigo FROM produto_etiquetas pe JOIN produtos p ON p.codigo=pe.codigo WHERE pe.gtin = ANY($1)`, [variantes]);
  return rows.length === 1 ? rows[0] : null;
}

/**
 * Produtos que saíram nos carregamentos dos últimos `dias` e ainda não têm etiqueta: os que mais saem primeiro. É a lista do que
 * vale a pena preparar antes (não precisa fazer todas as etiquetas, só as dos produtos que saem).
 */
export async function faltando({ dias } = {}) {
  const d = Math.min(Math.max(Math.trunc(Number(dias)) || 60, 1), 365);
  const { rows } = await q(`SELECT p.codigo, p.descricao, SUM(ci.quantidade)::int quantidade, COUNT(DISTINCT c.id)::int carregamentos, MAX(c.criado_em) ultimo
    FROM carregamento_itens ci JOIN carregamentos c ON c.id=ci.carregamento_id JOIN produtos p ON p.id=ci.produto_id
    WHERE c.status <> 'CANCELADO' AND ci.quantidade > 0 AND c.criado_em >= now() - make_interval(days => $1::int)
      AND NOT EXISTS (SELECT 1 FROM etiquetas_imagem e WHERE e.produto_id=p.id)
    GROUP BY p.codigo, p.descricao ORDER BY quantidade DESC, ultimo DESC LIMIT 200`, [d]);
  return { dias: d, produtos: rows };
}

async function produtoPorCodigo(codigo) {
  const cod = normCodigo(codigo);
  if (!cod) return null;
  const p = (await q(`SELECT id, codigo FROM produtos WHERE codigo=$1 OR codigo_barras=$1
    UNION SELECT p.id, p.codigo FROM produto_codigos pc JOIN produtos p ON p.id=pc.produto_id WHERE pc.codigo=$1 LIMIT 1`, [cod])).rows[0];
  if (!p) falha(`O produto "${cod}" não existe na base. Confira o código.`, { status: 400, codigo: 'PRODUTO_INEXISTENTE' });
  return p;
}

async function clienteValido(cliente_id) {
  if (cliente_id == null || cliente_id === '') return null;
  const id = Number(cliente_id);
  if (!Number.isInteger(id) || !(await q('SELECT 1 FROM clientes WHERE id=$1', [id])).rowCount) falha('Cliente não encontrado', { status: 400 });
  return id;
}

export async function enviar({ nome, formato = 'PNG', imagem: base64, largura_px, altura_px, dpi = 203, produto_codigo, cliente_id, manter }, usuario) {
  const nomeLimpo = String(nome || '').trim().slice(0, 200);
  if (!nomeLimpo) falha('Informe o nome da etiqueta.');
  if (!['PNG', 'PRN'].includes(formato)) falha('Formato de etiqueta inválido.');
  const buf = deBase64(String(base64 || '').replace(/^data:[^,]*;base64,/, ''));
  if (formato === 'PRN') {
    if (!buf || buf.length < 10) falha('O arquivo da etiqueta está vazio.');
    if (buf.length > 2 * 1024 * 1024) falha('Arquivo de etiqueta muito grande (limite de 2 MB).');
    const t = lerPrn(buf);
    largura_px = t.largura ?? largura_px;
    altura_px = t.altura ?? altura_px;
  } else {
    if (!buf || buf.length < 100 || PNG.some((b, i) => buf[i] !== b)) falha('A imagem da etiqueta precisa ser PNG.');
    if (buf.length > LIMITE_BYTES) falha('Imagem muito grande (limite de 5 MB por etiqueta).');
  }
  const L = Math.trunc(Number(largura_px)), A = Math.trunc(Number(altura_px));
  if (!(L >= 50 && L <= 6000 && A >= 30 && A <= 6000)) falha('Tamanho da imagem inválido.');
  const D = Math.trunc(Number(dpi));
  if (!(D >= 100 && D <= 600)) falha('Resolução da imagem inválida.');
  // de qual produto é: o escolhido na tela (aviso do Carregamento, lista do que falta), o nome do arquivo ou o código de barras
  // desenhado na etiqueta — assim o arquivo pode ter qualquer nome (1.prn, 2.prn…)
  let prod = null, ligada_por = null;
  if (produto_codigo) { prod = await produtoPorCodigo(produto_codigo); ligada_por = 'produto'; }
  else if ((prod = await produtoPeloNome(nomeLimpo))) ligada_por = 'nome';
  else if (formato === 'PRN' && (prod = await produtoPelaEtiqueta(buf))) ligada_por = 'codigo_de_barras';
  const cli = await clienteValido(cliente_id);
  const r = (await q(`INSERT INTO etiquetas_imagem(nome, produto_id, cliente_id, formato, largura_px, altura_px, dpi, imagem, usuario_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [nomeLimpo, prod?.id || null, cli, formato, L, A, D, buf, usuario.id])).rows[0];
  await log(usuario.id, 'ETIQUETA_IMAGEM_ENVIADA', 'etiquetas_imagem', r.id, { nome: nomeLimpo, formato, produto: prod?.codigo || null, ligada_por });
  const substituidas = prod && !manter ? await substituirAnteriores(r.id, prod.id, cli, usuario) : [];
  return { ...(await listar()).find((e) => e.id === r.id), ligada_por, substituidas };
}

/**
 * Etiqueta nova de um produto troca a anterior (26/11/2026: "faça isso pra mim" — refazer a etiqueta no ZebraDesigner e mandar de
 * novo não pode deixar as duas saindo a cada peça). Só as do mesmo cliente (a etiqueta só daquele cliente e a geral convivem).
 * A anterior fica guardada, sem produto, marcada como substituída (quando, de qual produto e por qual): na tela dá para usar as duas
 * (volume 1 e volume 2 em arquivos separados) ou voltar a usar a antiga. manter = ficam as duas (não troca nada).
 */
async function substituirAnteriores(novaId, produtoId, clienteId, usuario) {
  const { rows } = await q(`UPDATE etiquetas_imagem SET produto_id = NULL, substituida_em = now(), substituida_produto_id = $1, substituida_por = $3,
      atualizado_em = now()
    WHERE produto_id = $1 AND cliente_id IS NOT DISTINCT FROM $2 AND id <> $3 RETURNING id, nome`, [produtoId, clienteId, novaId]);
  if (rows.length) await log(usuario.id, 'ETIQUETA_SUBSTITUIDA', 'etiquetas_imagem', novaId, { produto_id: produtoId, anteriores: rows.map((x) => x.id) });
  return rows.map((x) => ({ id: x.id, nome: x.nome }));
}

/**
 * Liga (ou desliga) a etiqueta a um produto e, opcionalmente, a um cliente.
 * copiar=true com a etiqueta já ligada a outro produto: a mesma etiqueta passa a valer também para este (cria uma cópia),
 * para quando um desenho serve a vários produtos.
 */
export async function ligar(id, { produto_codigo, cliente_id, copiar, manter }, usuario) {
  const atual = (await q('SELECT id, nome, produto_id, cliente_id FROM etiquetas_imagem WHERE id=$1', [id])).rows[0];
  if (!atual) falha('Etiqueta não encontrada', { status: 404 });
  if (copiar && produto_codigo && atual.produto_id) {
    const prod = await produtoPorCodigo(produto_codigo);
    if (prod.id !== atual.produto_id) {
      const r = (await q(`INSERT INTO etiquetas_imagem(nome, produto_id, cliente_id, formato, largura_px, altura_px, dpi, imagem, usuario_id)
        SELECT nome, $1, cliente_id, formato, largura_px, altura_px, dpi, imagem, $2 FROM etiquetas_imagem WHERE id=$3 RETURNING id`, [prod.id, usuario.id, id])).rows[0];
      await log(usuario.id, 'ETIQUETA_IMAGEM_COPIADA', 'etiquetas_imagem', r.id, { nome: atual.nome, de: id, produto: prod.codigo });
      const substituidas = manter ? [] : await substituirAnteriores(r.id, prod.id, atual.cliente_id, usuario);
      return { ...(await listar()).find((e) => e.id === r.id), substituidas };
    }
  }
  const sets = [], params = [];
  if (produto_codigo !== undefined) {
    const prod = produto_codigo ? await produtoPorCodigo(produto_codigo) : null;
    params.push(prod?.id || null); sets.push(`produto_id=$${params.length}`);
    // ligada de novo a um produto: deixa de ser "substituída"
    if (prod) sets.push('substituida_em=NULL, substituida_produto_id=NULL, substituida_por=NULL');
  }
  if (cliente_id !== undefined) { params.push(await clienteValido(cliente_id)); sets.push(`cliente_id=$${params.length}`); }
  if (!sets.length) falha('Nada para alterar.');
  params.push(id);
  const depois = (await q(`UPDATE etiquetas_imagem SET ${sets.join(', ')}, atualizado_em=now() WHERE id=$${params.length} RETURNING produto_id, cliente_id`, params)).rows[0];
  // ligada a um produto (ou mudou para outro cliente): troca a que já valia ali, a não ser que peçam para manter as duas
  const substituidas = depois.produto_id && !manter ? await substituirAnteriores(id, depois.produto_id, depois.cliente_id, usuario) : [];
  const nova = (await listar()).find((e) => e.id === id);
  await log(usuario.id, 'ETIQUETA_IMAGEM_LIGADA', 'etiquetas_imagem', id, { nome: atual.nome, produto: nova.produto_codigo, cliente: nova.cliente, manter: !!manter });
  return { ...nova, substituidas };
}

export async function excluir(id, usuario) {
  const r = (await q('DELETE FROM etiquetas_imagem WHERE id=$1 RETURNING nome, produto_id', [id])).rows[0];
  if (!r) falha('Etiqueta não encontrada', { status: 404 });
  // excluiu a etiqueta nova (veio errada, por exemplo): a que ela tinha substituído volta a valer, se o produto ficou sem nenhuma
  const voltaram = (await q(`UPDATE etiquetas_imagem e SET produto_id = e.substituida_produto_id, substituida_em = NULL, substituida_produto_id = NULL,
      substituida_por = NULL, atualizado_em = now()
    WHERE e.substituida_por IS NULL AND e.substituida_produto_id = $1 AND e.substituida_em IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM etiquetas_imagem x WHERE x.produto_id = e.substituida_produto_id AND x.cliente_id IS NOT DISTINCT FROM e.cliente_id)
    RETURNING e.id`, [r.produto_id])).rows.map((x) => x.id);
  await log(usuario.id, 'ETIQUETA_IMAGEM_EXCLUIDA', 'etiquetas_imagem', id, { nome: r.nome, voltaram });
  return { ok: true, voltaram };
}
