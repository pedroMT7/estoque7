// Etiqueta do produto para a impressora térmica (ex.: Zebra TLP 2844).
// O sistema guarda, para cada produto, o que precisa para desenhar a etiqueta: GTIN (código de barras EAN-13),
// o texto da descrição e o volume. A tela do Carregamento imprime a etiqueta sozinha ao bipar (web/src/etiqueta.js).
// Um produto pode ter uma etiqueta diferente para um cliente específico (cliente_id preenchido).
import { q, tx } from '../db.js';
import { falha } from '../erros.js';
import { log } from '../auth.js';
import { paraOffline as imagensParaOffline } from './etiquetasImagem.js';

// ---------------------------------------------------------------- GTIN
/** Dígito verificador do EAN-13 a partir dos 12 primeiros dígitos */
export const digitoGtin = (doze) => { let s = 0; for (let i = 0; i < 12; i++) s += (+doze[i]) * (i % 2 ? 3 : 1); return (10 - (s % 10)) % 10; };
export const gtinValido = (g) => /^\d{13}$/.test(g) && digitoGtin(g) === +g[12];

/** Aceita o GTIN como veio da planilha ou do teclado: número, texto com espaços, 12 dígitos (UPC) ou 14 começando com 0. */
export function normalizarGtin(valor) {
  let t = typeof valor === 'number' ? (Number.isFinite(valor) ? String(Math.round(valor)) : '') : String(valor ?? '').trim();
  if (/e\+?\d+$/i.test(t)) return { gtin: null, erro: `O GTIN "${t}" veio em notação científica (a planilha cortou os dígitos). Formate a coluna como texto e exporte de novo.` };
  if (/^\d+[.,]0+$/.test(t)) t = t.replace(/[.,]0+$/, ''); // "7908444814609,0"
  t = t.replace(/[\s.\-]/g, '');
  if (!t) return { gtin: null, erro: 'Informe o GTIN (os 13 números do código de barras).' };
  if (!/^\d+$/.test(t)) return { gtin: null, erro: `O GTIN "${t}" tem letras ou símbolos. Ele tem só números (13 dígitos).` };
  if (t.length === 12) t = '0' + t;                       // UPC-A
  if (t.length === 14 && t[0] === '0') t = t.slice(1);    // GTIN-14 com zero na frente
  if (t.length !== 13) return { gtin: null, erro: `O GTIN "${t}" tem ${t.length} dígitos. O código de barras da etiqueta (EAN-13) tem 13.` };
  if (!gtinValido(t)) return { gtin: null, erro: `O GTIN ${t} está com algum número errado: o último dígito deveria ser ${digitoGtin(t)}. Confira com a etiqueta.` };
  return { gtin: t, erro: null };
}

const limparTexto = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// ---------------------------------------------------------------- consultas
export async function listarEtiquetas({ busca } = {}) {
  const p = [];
  let onde = '';
  if (busca && String(busca).trim()) {
    p.push(`%${String(busca).trim()}%`);
    onde = 'WHERE e.codigo ILIKE $1 OR e.gtin ILIKE $1 OR e.descricao ILIKE $1 OR pr.descricao ILIKE $1 OR cl.nome ILIKE $1';
  }
  const { rows } = await q(`SELECT e.id, e.codigo, e.cliente_id, cl.nome cliente, e.gtin, e.descricao, e.volume, e.origem, e.atualizado_em,
      pr.id produto_id, pr.descricao descricao_catalogo
    FROM produto_etiquetas e LEFT JOIN produtos pr ON pr.codigo = e.codigo LEFT JOIN clientes cl ON cl.id = e.cliente_id
    ${onde} ORDER BY e.codigo, (e.cliente_id IS NOT NULL), cl.nome LIMIT 500`, p);
  const total = (await q('SELECT count(*)::int n FROM produto_etiquetas')).rows[0].n;
  return { total, etiquetas: rows };
}

/**
 * Cópia compacta para o computador da impressora.
 * itens: [código, cliente (0 = todos), GTIN, texto, volume] (modelo V-JOY desenhado pelo sistema)
 * imagens: [código, cliente (0 = todos), id, nome] (etiquetas com desenho próprio; têm prioridade)
 */
export async function etiquetasOffline() {
  // itens vazio: o modelo V-JOY desenhado pelo sistema não é mais impresso (16/11/2026: a etiqueta tem que sair exatamente
  // como foi desenhada no ZebraDesigner). Vazio também faz um aparelho com a versão anterior parar de imprimir esse modelo.
  return { gerado_em: new Date().toISOString(), itens: [], imagens: await imagensParaOffline() };
}

/** Produtos que subiram em caminhão nos últimos 90 dias e ainda não têm etiqueta cadastrada (para o escritório saber o que falta). */
export async function etiquetasPendentes() {
  const { rows } = await q(`
    SELECT pr.id produto_id, pr.codigo, pr.descricao, SUM(ci.quantidade)::int pecas, MAX(ca.criado_em) ultima,
      (SELECT string_agg(DISTINCT x.b, ',') FROM (
         SELECT pr.codigo_barras b UNION ALL SELECT pc.codigo FROM produto_codigos pc WHERE pc.produto_id = pr.id) x
       WHERE x.b ~ '^[0-9]{13}$') barras
    FROM carregamento_itens ci JOIN carregamentos ca ON ca.id = ci.carregamento_id JOIN produtos pr ON pr.id = ci.produto_id
    WHERE ca.status <> 'CANCELADO' AND ci.quantidade > 0 AND ca.criado_em > now() - interval '90 days'
      AND NOT EXISTS (SELECT 1 FROM produto_etiquetas e WHERE e.codigo = pr.codigo)
      AND NOT EXISTS (SELECT 1 FROM etiquetas_imagem ei WHERE ei.produto_id = pr.id)
    GROUP BY pr.id, pr.codigo, pr.descricao, pr.codigo_barras ORDER BY MAX(ca.criado_em) DESC LIMIT 200`);
  // códigos de barras que os operadores já ligaram ao produto e que são um EAN-13 válido: viram sugestão de GTIN (a pessoa confirma)
  return rows.map(({ barras, ...r }) => ({ ...r, sugestoes: (barras || '').split(',').filter(gtinValido) }));
}

// ---------------------------------------------------------------- cadastro
export async function salvarEtiqueta(b, usuario) {
  const codigo = limparTexto(b.codigo, 60).toUpperCase();
  if (!codigo) falha('Informe o código do produto.');
  const prod = (await q('SELECT id, codigo, descricao FROM produtos WHERE codigo=$1', [codigo])).rows[0];
  if (!prod) falha(`O produto ${codigo} não está no catálogo. Confira o código.`, { status: 404, codigo: 'PRODUTO_INEXISTENTE' });
  const { gtin, erro } = normalizarGtin(b.gtin);
  if (erro) falha(erro, { codigo: 'GTIN_INVALIDO' });
  const cliente_id = b.cliente_id ? parseInt(b.cliente_id, 10) || null : null;
  if (cliente_id && !(await q('SELECT 1 FROM clientes WHERE id=$1', [cliente_id])).rows[0]) falha('Cliente não encontrado.');
  let descricao = limparTexto(b.descricao, 120) || null;
  if (descricao && descricao === prod.descricao) descricao = null; // igual ao catálogo: acompanha o catálogo
  const volume = limparTexto(b.volume, 12) || '1/1';
  const { rows } = await q(`INSERT INTO produto_etiquetas (codigo, cliente_id, gtin, descricao, volume, origem, atualizado_por)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    ON CONFLICT (codigo, COALESCE(cliente_id, 0)) DO UPDATE SET gtin = EXCLUDED.gtin, descricao = EXCLUDED.descricao, volume = EXCLUDED.volume,
      origem = EXCLUDED.origem, atualizado_por = EXCLUDED.atualizado_por, atualizado_em = now()
    RETURNING id, codigo, cliente_id, gtin, descricao, volume`, [codigo, cliente_id, gtin, descricao, volume, limparTexto(b.origem, 60) || 'Cadastro na tela', usuario.id]);
  await log(usuario.id, 'ETIQUETA_SALVA', 'produto_etiquetas', rows[0].id, { codigo, gtin, cliente_id, volume });
  // o mesmo GTIN em outro produto costuma ser engano: avisa (não impede)
  const outros = (await q('SELECT DISTINCT codigo FROM produto_etiquetas WHERE gtin=$1 AND codigo<>$2 ORDER BY codigo LIMIT 10', [gtin, codigo])).rows.map((r) => r.codigo);
  return { ...rows[0], descricao_catalogo: prod.descricao, mesmo_gtin_em: outros };
}

export async function excluirEtiqueta(id, usuario) {
  const { rows } = await q('DELETE FROM produto_etiquetas WHERE id=$1 RETURNING codigo, gtin, cliente_id', [id]);
  if (!rows[0]) falha('Etiqueta não encontrada.', { status: 404 });
  await log(usuario.id, 'ETIQUETA_EXCLUIDA', 'produto_etiquetas', id, rows[0]);
  return { ok: true };
}

// ---------------------------------------------------------------- importação de planilha (Código + GTIN)
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// nomes aceitos no cabeçalho, em ordem de preferência (se a planilha tiver mais de uma coluna parecida, vale a primeira desta lista)
const NOMES_CODIGO = ['CODIGO', 'COD', 'CODIGODOPRODUTO', 'CODIGOPRODUTO', 'CODPRODUTO', 'REFERENCIA', 'SKU', 'PRODUTO'];
const NOMES_GTIN = ['GTIN', 'GTIN13', 'EAN', 'EAN13', 'GTINEAN', 'CEAN', 'CODIGODEBARRAS', 'CODDEBARRAS', 'CODBARRAS', 'CODIGOBARRAS', 'BARRAS'];
const COL_CODIGO = new Set(NOMES_CODIGO), COL_GTIN = new Set(NOMES_GTIN);
const acharColuna = (cab, nomes) => { for (const n of nomes) { const i = cab.indexOf(n); if (i >= 0) return i; } return -1; };

async function lerAbas(u8, nome) {
  const ehXlsx = u8[0] === 0x50 && u8[1] === 0x4b; // arquivo zip (xlsx)
  if (ehXlsx) {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(u8); } catch (e) { falha('Não foi possível ler a planilha: ' + e.message); }
    return wb.worksheets.map((ws) => {
      const linhas = [];
      ws.eachRow({ includeEmpty: false }, (row) => linhas.push(row.values.slice(1).map((c) => (c && typeof c === 'object' ? (c.text ?? c.result ?? c.richText?.map((t) => t.text).join('') ?? '') : c))));
      return { nome: ws.name, linhas };
    });
  }
  const { parse } = await import('csv-parse/sync');
  let texto;
  try { texto = new TextDecoder('utf-8', { fatal: true }).decode(u8); } catch { texto = new TextDecoder('windows-1252').decode(u8); }
  if (!texto.trim()) falha(`O arquivo ${nome} está vazio.`);
  const primeira = texto.split(/\r?\n/)[0] || '';
  const conta = (ch) => primeira.split(ch).length - 1;
  const delimiter = [';', '\t', ','].sort((x, y) => conta(y) - conta(x))[0]; // o separador que mais aparece na primeira linha (empate: ponto e vírgula)
  return [{ nome: nome || 'arquivo', linhas: parse(texto, { delimiter, relax_column_count: true, skip_empty_lines: true, bom: true }) }];
}

/** Lê uma planilha (.xlsx ou .csv) com as colunas Código e GTIN (Descrição e Volume são opcionais). Abas sem essas colunas são ignoradas. */
export async function lerPlanilhaGtin(buf, nome = '') {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const abas = await lerAbas(u8, nome);
  const itens = new Map(), invalidas = [], abasLidas = [], abasIgnoradas = [];
  let repetidos = 0;
  for (const aba of abas) {
    const iCab = aba.linhas.findIndex((l) => l.some((v) => COL_CODIGO.has(norm(v))) && l.some((v) => COL_GTIN.has(norm(v))));
    if (iCab < 0) { if (aba.linhas.length) abasIgnoradas.push(aba.nome); continue; }
    const cab = aba.linhas[iCab].map(norm);
    const iCod = acharColuna(cab, NOMES_CODIGO), iGtin = acharColuna(cab, NOMES_GTIN);
    const descs = cab.map((v, i) => (v.startsWith('DESCRI') ? i : -1)).filter((i) => i >= 0);
    const iDesc = descs.find((i) => cab[i].includes('ETIQUETA')) ?? descs[0] ?? -1;
    const iVol = cab.findIndex((v) => v === 'VOLUME' || v === 'VOLUMES');
    abasLidas.push(aba.nome);
    for (const l of aba.linhas.slice(iCab + 1)) {
      const codigo = limparTexto(l[iCod], 60).toUpperCase();
      const bruto = l[iGtin];
      if (!codigo || COL_CODIGO.has(norm(codigo))) continue;
      if (bruto == null || String(bruto).trim() === '') continue; // produto sem GTIN na planilha: nada a gravar
      const { gtin, erro } = normalizarGtin(bruto);
      if (erro) { if (invalidas.length < 200) invalidas.push({ codigo, valor: String(bruto).trim().slice(0, 30), motivo: erro }); continue; }
      if (itens.has(codigo) && itens.get(codigo).gtin !== gtin) repetidos++;
      itens.set(codigo, { codigo, gtin, descricao: iDesc >= 0 ? limparTexto(l[iDesc], 120) || null : null, volume: iVol >= 0 ? limparTexto(l[iVol], 12) || null : null });
    }
  }
  if (!abasLidas.length) falha('Não achei as colunas Código e GTIN na planilha. A primeira linha da tabela precisa ter esses dois nomes (GTIN também pode se chamar EAN ou Código de barras).', { codigo: 'PLANILHA_SEM_COLUNAS' });
  return { itens: [...itens.values()], invalidas, repetidos, abas_lidas: abasLidas, abas_ignoradas: abasIgnoradas };
}

/** Grava as etiquetas da planilha (valem para todos os clientes). Atualiza o GTIN de quem já existe; nunca apaga nada. */
export async function importarEtiquetas({ itens, invalidas = [], repetidos = 0, abas_lidas = [], abas_ignoradas = [] }, usuario, arquivo) {
  const origem = ('Planilha ' + (arquivo || '')).trim().slice(0, 60);
  const r = await tx(async (c) => {
    const catalogo = new Map((await c.query('SELECT codigo, descricao FROM produtos')).rows.map((x) => [x.codigo, x.descricao]));
    const atuais = new Map((await c.query('SELECT codigo, gtin, descricao, volume FROM produto_etiquetas WHERE cliente_id IS NULL')).rows.map((x) => [x.codigo, x]));
    let novas = 0, atualizadas = 0, iguais = 0;
    const fora = [];
    for (const it of itens) {
      const cat = catalogo.get(it.codigo);
      if (cat === undefined && fora.length < 300) fora.push(it.codigo);
      const ex = atuais.get(it.codigo);
      // texto da etiqueta: só troca se a planilha trouxe uma descrição diferente da do catálogo; senão mantém o que já estava
      const desc = it.descricao && it.descricao !== cat ? it.descricao : (ex ? ex.descricao : null);
      const vol = it.volume || (ex ? ex.volume : '1/1');
      if (ex && ex.gtin === it.gtin && (ex.descricao || null) === (desc || null) && ex.volume === vol) { iguais++; continue; }
      await c.query(`INSERT INTO produto_etiquetas (codigo, gtin, descricao, volume, origem, atualizado_por) VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (codigo, COALESCE(cliente_id, 0)) DO UPDATE SET gtin = EXCLUDED.gtin, descricao = EXCLUDED.descricao, volume = EXCLUDED.volume,
          origem = EXCLUDED.origem, atualizado_por = EXCLUDED.atualizado_por, atualizado_em = now()`, [it.codigo, it.gtin, desc, vol, origem, usuario.id]);
      ex ? atualizadas++ : novas++;
    }
    return { novas, atualizadas, iguais, fora_do_catalogo: fora };
  });
  await log(usuario.id, 'ETIQUETAS_IMPORTADAS', 'produto_etiquetas', null, { arquivo, novas: r.novas, atualizadas: r.atualizadas, iguais: r.iguais, invalidas: invalidas.length, fora_do_catalogo: r.fora_do_catalogo.length });
  return { ...r, lidas: itens.length, invalidas, repetidos, abas_lidas, abas_ignoradas };
}
