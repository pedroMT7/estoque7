// Pedidos mensais por cliente + carregamento de caminhão (bipagem) + romaneio em PDF
import PDFDocument from 'pdfkit';
import bcrypt from 'bcryptjs';
import { q, tx } from '../db.js';
import { falha } from '../erros.js';
import { acharProduto, clientePorId, obterOuCriarCliente, criarMov, registrarLeitura, travarProduto, comLeitura, erroLeitura, saldosBuckets } from './estoque.js';
const TZ = process.env.TZ_EMPRESA || 'America/Sao_Paulo';
/** 'YYYY-MM' → 'YYYY-MM-01'. Sem valor = mês atual no fuso da empresa. */
export function normalizarMes(m) {
  if (m && /^\d{4}-\d{2}(-\d{2})?$/.test(m)) return m.slice(0, 7) + '-01';
  const hoje = new Date().toLocaleDateString('sv-SE', { timeZone: TZ });
  return hoje.slice(0, 7) + '-01';
}

// ---------------------------------------------------------------- PEDIDOS MENSAIS
async function progressoPedidoMensal(c, pm) {
  const { rows } = await c.query(`
    SELECT pmi.produto_id, pr.codigo, pr.descricao, pr.unidade, pmi.quantidade pedido,
      COALESCE((SELECT SUM(ci.quantidade) FROM carregamento_itens ci JOIN carregamentos ca ON ca.id=ci.carregamento_id
                WHERE ca.pedido_mensal_id=pmi.pedido_mensal_id AND ca.status='FINALIZADO' AND ci.produto_id=pmi.produto_id),0)::int carregado,
      COALESCE((SELECT SUM(ci.quantidade) FROM carregamento_itens ci JOIN carregamentos ca ON ca.id=ci.carregamento_id
                WHERE ca.pedido_mensal_id=pmi.pedido_mensal_id AND ca.status='ABERTO' AND ci.produto_id=pmi.produto_id),0)::int em_carregamento,
      COALESCE((SELECT SUM(delta) FROM movimentacao_itens m WHERE m.produto_id=pmi.produto_id AND m.cliente_id=$2 AND m.status='ESTOQUE'),0)::int em_estoque
    FROM pedido_mensal_itens pmi JOIN produtos pr ON pr.id=pmi.produto_id
    WHERE pmi.pedido_mensal_id=$1 ORDER BY pr.codigo`, [pm.id, pm.cliente_id]);
  // produtos carregados que não estavam no pedido mensal
  const extras = (await c.query(`
    SELECT ci.produto_id, pr.codigo, pr.descricao, pr.unidade, 0 pedido, SUM(ci.quantidade) FILTER (WHERE ca.status='FINALIZADO')::int carregado,
      COALESCE(SUM(ci.quantidade) FILTER (WHERE ca.status='ABERTO'),0)::int em_carregamento, 0 em_estoque
    FROM carregamento_itens ci JOIN carregamentos ca ON ca.id=ci.carregamento_id JOIN produtos pr ON pr.id=ci.produto_id
    WHERE ca.pedido_mensal_id=$1 AND ca.status IN ('FINALIZADO','ABERTO') AND ci.quantidade > 0
      AND ci.produto_id NOT IN (SELECT produto_id FROM pedido_mensal_itens WHERE pedido_mensal_id=$1)
    GROUP BY ci.produto_id, pr.codigo, pr.descricao, pr.unidade`, [pm.id])).rows.map((r) => ({ ...r, carregado: r.carregado || 0, fora_do_pedido: true }));
  const itens = [...rows, ...extras].map((i) => ({ ...i, falta: Math.max(0, i.pedido - i.carregado) }));
  const tot = (k) => itens.reduce((s, i) => s + (i[k] || 0), 0);
  return { ...pm, itens, total_pedido: tot('pedido'), total_carregado: tot('carregado'), total_em_carregamento: tot('em_carregamento'), total_falta: tot('falta') };
}

export async function pedidoMensal(cliente_id, mesStr) {
  const mes = normalizarMes(mesStr);
  const cli = await clientePorId({ query: q }, cliente_id);
  if (!cli) falha('Cliente não encontrado', { status: 404 });
  const pm = (await q('SELECT * FROM pedidos_mensais WHERE cliente_id=$1 AND mes=$2', [cliente_id, mes])).rows[0];
  const carregamentos = (await q(`SELECT ca.id, ca.status, ca.placa, ca.motorista, ca.criado_em, ca.finalizado_em, u.nome usuario,
      COALESCE((SELECT SUM(quantidade) FROM carregamento_itens WHERE carregamento_id=ca.id),0)::int pecas
    FROM carregamentos ca JOIN usuarios u ON u.id=ca.usuario_id
    WHERE ca.cliente_id=$1 AND ca.status<>'CANCELADO' AND (ca.pedido_mensal_id = $2 OR (ca.pedido_mensal_id IS NULL AND date_trunc('month', ca.criado_em AT TIME ZONE '${TZ}')::date = $3::date))
    ORDER BY ca.id DESC`, [cliente_id, pm?.id || 0, mes])).rows;
  return { cliente: cli, mes, pedido: pm ? await progressoPedidoMensal({ query: q }, pm) : null, carregamentos };
}

export async function resumoMensal(mesStr) {
  const mes = normalizarMes(mesStr);
  // Mesmas contas de progressoPedidoMensal, mas somadas no próprio banco: antes vinham todos os itens de todos os pedidos
  // só para somar (muito tráfego a cada atualização da tela inicial).
  const { rows } = await q(`
    WITH pms AS (
      SELECT pm.id, pm.cliente_id, cl.nome cliente FROM pedidos_mensais pm JOIN clientes cl ON cl.id=pm.cliente_id WHERE pm.mes=$1
    ), itens AS (
      SELECT pmi.pedido_mensal_id pm_id, pmi.quantidade pedido,
        COALESCE((SELECT SUM(ci.quantidade) FROM carregamento_itens ci JOIN carregamentos ca ON ca.id=ci.carregamento_id
                  WHERE ca.pedido_mensal_id=pmi.pedido_mensal_id AND ca.status='FINALIZADO' AND ci.produto_id=pmi.produto_id),0)::int carregado,
        COALESCE((SELECT SUM(ci.quantidade) FROM carregamento_itens ci JOIN carregamentos ca ON ca.id=ci.carregamento_id
                  WHERE ca.pedido_mensal_id=pmi.pedido_mensal_id AND ca.status='ABERTO' AND ci.produto_id=pmi.produto_id),0)::int em_carregamento
      FROM pedido_mensal_itens pmi JOIN produtos pr ON pr.id=pmi.produto_id
      WHERE pmi.pedido_mensal_id IN (SELECT id FROM pms)
    ), extras AS (
      SELECT ca.pedido_mensal_id pm_id,
        COALESCE(SUM(ci.quantidade) FILTER (WHERE ca.status='FINALIZADO'),0) carregado,
        COALESCE(SUM(ci.quantidade) FILTER (WHERE ca.status='ABERTO'),0) em_carregamento
      FROM carregamento_itens ci JOIN carregamentos ca ON ca.id=ci.carregamento_id JOIN produtos pr ON pr.id=ci.produto_id
      WHERE ca.pedido_mensal_id IN (SELECT id FROM pms) AND ca.status IN ('FINALIZADO','ABERTO') AND ci.quantidade > 0
        AND ci.produto_id NOT IN (SELECT produto_id FROM pedido_mensal_itens WHERE pedido_mensal_id=ca.pedido_mensal_id)
      GROUP BY ca.pedido_mensal_id
    ), tot AS (
      SELECT pm_id, COUNT(*) produtos, SUM(pedido) pedido, SUM(carregado) carregado, SUM(em_carregamento) em_carregamento,
        SUM(GREATEST(0, pedido - carregado)) falta
      FROM itens GROUP BY pm_id
    )
    SELECT pms.id, pms.cliente_id, pms.cliente,
      COALESCE(t.produtos,0)::int produtos, COALESCE(t.pedido,0)::int total_pedido,
      (COALESCE(t.carregado,0) + COALESCE(x.carregado,0))::int total_carregado,
      (COALESCE(t.em_carregamento,0) + COALESCE(x.em_carregamento,0))::int total_em_carregamento,
      COALESCE(t.falta,0)::int total_falta
    FROM pms LEFT JOIN tot t ON t.pm_id=pms.id LEFT JOIN extras x ON x.pm_id=pms.id
    ORDER BY pms.cliente, pms.id`, [mes]);
  return { mes, pedidos: rows.map((r) => ({ id: r.id, cliente_id: r.cliente_id, cliente: r.cliente, mes, produtos: r.produtos,
    total_pedido: r.total_pedido, total_carregado: r.total_carregado, total_em_carregamento: r.total_em_carregamento, total_falta: r.total_falta })) };
}

/** Lê planilha/CSV com Código + Quantidade (cabeçalhos repetidos e linhas de relatório são ignorados) */
export async function lerListaMensal(buf, nome) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const linhas = await lerLinhasCruas(u8, nome);
  const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
  let iCod = 0, iQtd = -1;
  const cab = linhas.find((l) => l.some((v) => ['CODIGO', 'COD', 'PRODUTO', 'REFERENCIA'].includes(norm(v))) && l.some((v) => /^(QTD|QTDE|QUANT|QUANTIDADE|PECAS)/.test(norm(v))));
  if (cab) {
    iCod = cab.findIndex((v) => ['CODIGO', 'COD', 'PRODUTO', 'REFERENCIA'].includes(norm(v)));
    iQtd = cab.findIndex((v) => /^(QTD|QTDE|QUANT|QUANTIDADE|PECAS)/.test(norm(v)));
  }
  const itens = new Map();
  let ignoradas = 0;
  for (const l of linhas) {
    if (l === cab) continue;
    const cod = String(l[iCod] ?? '').trim().toUpperCase();
    let qtdBruta = iQtd >= 0 ? l[iQtd] : l.slice(1).find((v) => /^\s*\d+([.,]\d+)?\s*$/.test(String(v ?? '')));
    const qtd = Math.round(Number(String(qtdBruta ?? '').replace(/\./g, '').replace(',', '.')));
    if (!cod || !(qtd > 0) || ['CODIGO', 'COD'].includes(norm(cod))) { ignoradas++; continue; }
    itens.set(cod, (itens.get(cod) || 0) + qtd);
  }
  const lista = [];
  for (const [codigo, quantidade] of itens) {
    const p = await acharProduto({ query: q }, codigo);
    lista.push({ codigo: p?.codigo || codigo, lido: codigo, quantidade, descricao: p?.descricao || null, existe: !!p });
  }
  return { itens: lista, ignoradas, total: lista.reduce((s, i) => s + i.quantidade, 0) };
}

async function lerLinhasCruas(u8, nome) {
  const ehXlsx = u8[0] === 0x50 && u8[1] === 0x4b;
  if (ehXlsx) {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(u8); } catch (e) { falha('Não foi possível ler a planilha: ' + e.message); }
    const linhas = [];
    for (const ws of wb.worksheets) ws.eachRow({ includeEmpty: false }, (row) => linhas.push(row.values.slice(1).map((c) => (c && typeof c === 'object' ? (c.text ?? c.result ?? '') : c))));
    return linhas;
  }
  const { parse } = await import('csv-parse/sync');
  let texto;
  try { texto = new TextDecoder('utf-8', { fatal: true }).decode(u8); } catch { texto = new TextDecoder('windows-1252').decode(u8); }
  const primeira = texto.split(/\r?\n/)[0] || '';
  const delimiter = (primeira.match(/;/g) || []).length >= (primeira.match(/,/g) || []).length ? ';' : (primeira.includes('\t') ? '\t' : ',');
  if (!texto.trim()) falha(`O arquivo ${nome} está vazio.`);
  return parse(texto, { delimiter, relax_column_count: true, skip_empty_lines: true, bom: true });
}

/** Grava (substitui) a lista do mês. itens: [{codigo, quantidade}] — códigos fora da base viram produto novo. */
export async function salvarPedidoMensal({ cliente_id, mes: mesStr, itens, observacao }, usuario) {
  const mes = normalizarMes(mesStr);
  if (!Array.isArray(itens) || !itens.length) falha('A lista está vazia.');
  return tx(async (c) => {
    const cli = await clientePorId(c, cliente_id);
    if (!cli) falha('Cliente não encontrado.');
    let pm = (await c.query('SELECT * FROM pedidos_mensais WHERE cliente_id=$1 AND mes=$2 FOR UPDATE', [cliente_id, mes])).rows[0];
    if (!pm) pm = (await c.query('INSERT INTO pedidos_mensais(cliente_id,mes,observacao,criado_por) VALUES ($1,$2,$3,$4) RETURNING *', [cliente_id, mes, observacao || null, usuario.id])).rows[0];
    else await c.query('UPDATE pedidos_mensais SET atualizado_em=now(), observacao=COALESCE($2,observacao) WHERE id=$1', [pm.id, observacao || null]);
    await c.query('DELETE FROM pedido_mensal_itens WHERE pedido_mensal_id=$1', [pm.id]);
    const somados = new Map();
    let criados = 0;
    for (const it of itens) {
      const cod = String(it.codigo || '').trim().toUpperCase();
      const qtd = Math.trunc(Number(it.quantidade));
      if (!cod || !(qtd > 0)) continue;
      let p = await acharProduto(c, cod);
      if (!p) {
        p = (await c.query(`INSERT INTO produtos(codigo,codigo_barras,descricao,unidade) VALUES ($1,$1,'SEM DESCRIÇÃO (lista mensal)','PC') RETURNING *`, [cod])).rows[0];
        criados++;
      }
      somados.set(p.id, (somados.get(p.id) || 0) + qtd);
    }
    for (const [produto_id, quantidade] of somados) await c.query('INSERT INTO pedido_mensal_itens(pedido_mensal_id,produto_id,quantidade) VALUES ($1,$2,$3)', [pm.id, produto_id, quantidade]);
    await c.query('INSERT INTO logs(usuario_id,acao,entidade,entidade_id,detalhes) VALUES ($1,$2,$3,$4,$5)', [usuario.id, 'PEDIDO_MENSAL_SALVO', 'pedidos_mensais', pm.id, JSON.stringify({ cliente_id, mes, produtos: somados.size, criados })]);
    return { ok: true, id: pm.id, produtos: somados.size, total: [...somados.values()].reduce((s, n) => s + n, 0), produtos_criados: criados };
  });
}

// ---------------------------------------------------------------- PEDIDOS NO CARREGAMENTO (04/12/2026)
// A expedição escolhe um ou mais pedidos do cliente (opcional). Cada peça bipada conta para o pedido mais antigo que ainda precisa
// dela (carregamento_pedido_itens). Produto fora dos pedidos, ou acima do que eles pedem, só entra com a senha de liberação.
const ORDEM_PEDIDOS = 'p.emissao NULLS LAST, p.numero';

async function pedidosDoCaminhao(c, carregamento_id) {
  return (await c.query(`SELECT p.id, p.numero, p.emissao FROM carregamento_pedidos cp JOIN pedidos p ON p.id=cp.pedido_id
    WHERE cp.carregamento_id=$1 ORDER BY ${ORDEM_PEDIDOS}`, [carregamento_id])).rows;
}

/** Em cada pedido do caminhão: quanto ele pede deste produto (para o cliente do caminhão) e quanto já conta em caminhões não cancelados */
async function saldoNosPedidos(c, ca, produto_id) {
  return (await c.query(`SELECT p.id, p.numero,
      (SELECT COALESCE(SUM(pi.qtd_pedida),0) FROM pedido_itens pi WHERE pi.pedido_id=p.id AND pi.produto_id=$2 AND pi.cliente_id=$3)::int pedida,
      (SELECT COALESCE(SUM(a.quantidade),0) FROM carregamento_pedido_itens a JOIN carregamentos x ON x.id=a.carregamento_id
        WHERE a.pedido_id=p.id AND a.produto_id=$2 AND x.status<>'CANCELADO')::int contado
    FROM carregamento_pedidos cp JOIN pedidos p ON p.id=cp.pedido_id WHERE cp.carregamento_id=$1 ORDER BY ${ORDEM_PEDIDOS}`,
  [ca.id, produto_id, ca.cliente_id])).rows.map((r) => ({ ...r, resta: Math.max(0, r.pedida - r.contado) }));
}

/** Conta `qtd` peças deste caminhão nos pedidos, do mais antigo para o mais novo, até onde cada um precisa. Devolve quantas couberam. */
async function contarNosPedidos(c, ca, produto_id, qtd) {
  let falta = qtd;
  for (const s of await saldoNosPedidos(c, ca, produto_id)) {
    if (falta <= 0) break;
    const n = Math.min(falta, s.resta);
    if (n <= 0) continue;
    await c.query(`INSERT INTO carregamento_pedido_itens(carregamento_id,pedido_id,produto_id,quantidade) VALUES ($1,$2,$3,$4)
      ON CONFLICT (carregamento_id,pedido_id,produto_id) DO UPDATE SET quantidade = carregamento_pedido_itens.quantidade + EXCLUDED.quantidade`, [ca.id, s.id, produto_id, n]);
    falta -= n;
  }
  return qtd - falta;
}

/** Depois de tirar peças do caminhão: o que conta nos pedidos não passa do que ficou nele (sai primeiro o que passou do pedido, depois o pedido mais novo) */
async function ajustarContagem(c, ca, produto_id) {
  const noCaminhao = (await c.query('SELECT COALESCE(SUM(quantidade),0)::int n FROM carregamento_itens WHERE carregamento_id=$1 AND produto_id=$2', [ca.id, produto_id])).rows[0].n;
  const contados = (await c.query(`SELECT a.pedido_id, a.quantidade FROM carregamento_pedido_itens a JOIN pedidos p ON p.id=a.pedido_id
    WHERE a.carregamento_id=$1 AND a.produto_id=$2 ORDER BY p.emissao DESC NULLS FIRST, p.numero DESC`, [ca.id, produto_id])).rows;
  let sobra = contados.reduce((s, r) => s + r.quantidade, 0) - noCaminhao;
  for (const r of contados) {
    if (sobra <= 0) break;
    const n = Math.min(sobra, r.quantidade);
    if (n === r.quantidade) await c.query('DELETE FROM carregamento_pedido_itens WHERE carregamento_id=$1 AND pedido_id=$2 AND produto_id=$3', [ca.id, r.pedido_id, produto_id]);
    else await c.query('UPDATE carregamento_pedido_itens SET quantidade = quantidade - $4 WHERE carregamento_id=$1 AND pedido_id=$2 AND produto_id=$3', [ca.id, r.pedido_id, produto_id, n]);
    sobra -= n;
  }
}

/** Refaz a conta do caminhão inteiro nos pedidos dele (depois de trocar os pedidos) */
async function recontarCaminhao(c, ca) {
  await c.query('DELETE FROM carregamento_pedido_itens WHERE carregamento_id=$1', [ca.id]);
  const itens = (await c.query('SELECT produto_id, quantidade FROM carregamento_itens WHERE carregamento_id=$1 AND quantidade>0 ORDER BY produto_id', [ca.id])).rows;
  for (const it of itens) {
    await travarProduto(c, it.produto_id); // a mesma trava da bipagem: dois caminhões no mesmo pedido não contam a mesma peça
    await contarNosPedidos(c, ca, it.produto_id, it.quantidade);
  }
}

async function validarPedidos(c, pedidoIds, cliente_id) {
  const ids = [...new Set([].concat(pedidoIds || []).map((n) => parseInt(n, 10)).filter((n) => n > 0))];
  if (!ids.length) return [];
  const { rows } = await c.query(`SELECT p.id, p.numero, p.cancelado, EXISTS (SELECT 1 FROM pedido_itens pi WHERE pi.pedido_id=p.id AND pi.cliente_id=$1) do_cliente
    FROM pedidos p WHERE p.id IN (${ids.map((_, i) => '$' + (i + 2)).join(',')})`, [cliente_id, ...ids]);
  for (const pid of ids) {
    const p = rows.find((x) => x.id === pid);
    if (!p) falha('Pedido não encontrado.', { status: 404 });
    if (p.cancelado) falha(`O pedido ${p.numero} está cancelado.`);
    if (!p.do_cliente) falha(`O pedido ${p.numero} não tem produtos deste cliente.`);
  }
  return ids;
}

/** Pedidos do cliente para escolher no carregamento: quanto pedem dele, quanto já subiu em caminhões e quanto falta */
export async function pedidosDoCliente(cliente_id, { incluir = [] } = {}) {
  const { rows } = await q(`
    WITH itens AS (
      SELECT pi.pedido_id, pi.produto_id, SUM(pi.qtd_pedida)::int pedida FROM pedido_itens pi JOIN pedidos p ON p.id=pi.pedido_id
      WHERE pi.cliente_id=$1 AND NOT p.cancelado GROUP BY pi.pedido_id, pi.produto_id
    ), contado AS (
      SELECT a.pedido_id, a.produto_id, SUM(a.quantidade)::int n FROM carregamento_pedido_itens a JOIN carregamentos x ON x.id=a.carregamento_id
      WHERE x.status<>'CANCELADO' AND x.cliente_id=$1 GROUP BY a.pedido_id, a.produto_id
    )
    SELECT p.id, p.numero, p.emissao, COUNT(*)::int produtos, SUM(i.pedida)::int pedida,
      SUM(LEAST(COALESCE(ct.n,0), i.pedida))::int carregado, SUM(GREATEST(i.pedida - COALESCE(ct.n,0), 0))::int falta
    FROM itens i JOIN pedidos p ON p.id=i.pedido_id LEFT JOIN contado ct ON ct.pedido_id=i.pedido_id AND ct.produto_id=i.produto_id
    GROUP BY p.id, p.numero, p.emissao ORDER BY ${ORDEM_PEDIDOS}`, [cliente_id]);
  const extra = new Set([].concat(incluir).map(Number));
  return rows.filter((r) => r.falta > 0 || extra.has(r.id));
}

/** Pedido digitado pelo número (como no sistema da fábrica, com ou sem os zeros da frente): o pedido e os clientes dele */
export async function pedidoParaCarregar(numero) {
  const n = String(numero || '').trim().toUpperCase();
  if (!n) falha('Digite o número do pedido.');
  const p = (await q(`SELECT id, numero, cancelado FROM pedidos
    WHERE upper(numero)=$1 OR ltrim(upper(numero),'0')=ltrim($1,'0') OR id IN (SELECT pedido_id FROM pedido_itens WHERE upper(numero_origem)=$1)
    ORDER BY (upper(numero)=$1) DESC, id DESC LIMIT 1`, [n])).rows[0];
  if (!p) falha(`Pedido ${n} não encontrado. Ele já foi importado em "Importar pedidos"?`, { status: 404, codigo: 'PEDIDO_INEXISTENTE' });
  if (p.cancelado) falha(`O pedido ${p.numero} está cancelado.`);
  const clientes = (await q(`SELECT cl.id, cl.nome, cl.codigo, cl.status, SUM(pi.qtd_pedida)::int pedida FROM pedido_itens pi JOIN clientes cl ON cl.id=pi.cliente_id
    WHERE pi.pedido_id=$1 GROUP BY cl.id, cl.nome, cl.codigo, cl.status ORDER BY cl.nome`, [p.id])).rows;
  return { pedido: { id: p.id, numero: p.numero }, clientes };
}

/** Troca os pedidos de um caminhão aberto e refaz a conta do que já subiu */
export async function definirPedidos(id, pedidoIds, usuario) {
  return tx(async (c) => {
    const ca = (await c.query('SELECT * FROM carregamentos WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!ca) falha('Carregamento não encontrado', { status: 404 });
    if (ca.status !== 'ABERTO') falha('Este carregamento já foi encerrado.');
    const ids = await validarPedidos(c, pedidoIds, ca.cliente_id);
    await c.query('DELETE FROM carregamento_pedidos WHERE carregamento_id=$1', [id]);
    for (const pid of ids) await c.query('INSERT INTO carregamento_pedidos(carregamento_id,pedido_id) VALUES ($1,$2)', [id, pid]);
    await recontarCaminhao(c, ca);
    const numeros = (await pedidosDoCaminhao(c, id)).map((p) => p.numero);
    await c.query('INSERT INTO logs(usuario_id,acao,entidade,entidade_id,detalhes) VALUES ($1,$2,$3,$4,$5)', [usuario.id, 'CARREGAMENTO_PEDIDOS', 'carregamentos', id, JSON.stringify({ pedidos: numeros })]);
    return { ok: true, pedidos: numeros };
  });
}

// Senha de liberação: carregar produto fora do pedido ou acima dele. Começa com 9446 (pedido de 04/12/2026); a gestão pode trocar
// (guardada com bcrypt em sistema_config). Errar 5 vezes em 5 minutos bloqueia aquele usuário por 5 minutos.
const SENHA_PADRAO = '9446';
const CHAVE_SENHA = 'senha_liberacao_carregamento';
const TENTATIVAS = 5, JANELA_MS = 5 * 60e3;
const tentativasSenha = new Map(); // usuario_id → { n, desde }

async function senhaConfere(c, senha) {
  const s = String(senha ?? '').trim();
  if (!s) return false;
  const r = (await c.query('SELECT valor FROM sistema_config WHERE chave=$1', [CHAVE_SENHA])).rows[0];
  return r ? bcrypt.compare(s, r.valor) : s === SENHA_PADRAO;
}

async function conferirSenha(c, senha, usuario, opts) {
  const t = tentativasSenha.get(usuario.id);
  const recente = t && Date.now() - t.desde < JANELA_MS;
  if (recente && t.n >= TENTATIVAS) erroLeitura('Muitas tentativas com a senha errada. Espere 5 minutos ou chame a gestão.', { ...opts, codigo: 'MUITAS_TENTATIVAS', status: 429 });
  if (await senhaConfere(c, senha)) { tentativasSenha.delete(usuario.id); return; }
  const digitou = !!String(senha ?? '').trim();
  if (digitou) tentativasSenha.set(usuario.id, recente ? { n: t.n + 1, desde: t.desde } : { n: 1, desde: Date.now() });
  erroLeitura(digitou ? 'Senha errada.' : 'Digite a senha para carregar mesmo assim.', { ...opts, codigo: 'SENHA_ERRADA', status: 409 });
}

export async function infoSenhaLiberacao() {
  const r = (await q('SELECT atualizado_em FROM sistema_config WHERE chave=$1', [CHAVE_SENHA])).rows[0];
  return { padrao: !r, atualizado_em: r?.atualizado_em || null };
}

export async function definirSenhaLiberacao(nova, usuario) {
  const s = String(nova ?? '').trim();
  if (!/^\d{4,8}$/.test(s)) falha('A senha deve ter de 4 a 8 números.');
  await q(`INSERT INTO sistema_config(chave, valor, atualizado_em) VALUES ($1,$2,now())
    ON CONFLICT (chave) DO UPDATE SET valor=EXCLUDED.valor, atualizado_em=now()`, [CHAVE_SENHA, await bcrypt.hash(s, 10)]);
  await q('INSERT INTO logs(usuario_id,acao,entidade,entidade_id,detalhes) VALUES ($1,$2,$3,$4,$5)', [usuario.id, 'SENHA_LIBERACAO_TROCADA', 'sistema_config', null, null]);
  tentativasSenha.clear();
  return { ok: true };
}

// ---------------------------------------------------------------- CARREGAMENTO
export async function abrirCarregamento(body, usuario) {
  return tx(async (c) => {
    let cli = body.cliente_id ? await clientePorId(c, body.cliente_id) : body.cliente_nome ? await obterOuCriarCliente(c, body.cliente_nome, usuario) : null;
    if (!cli) falha('Escolha o cliente.');
    const mes = normalizarMes(body.mes);
    const pm = (await c.query('SELECT id FROM pedidos_mensais WHERE cliente_id=$1 AND mes=$2', [cli.id, mes])).rows[0];
    const pedidos = await validarPedidos(c, body.pedido_ids, cli.id);
    const { rows } = await c.query(`INSERT INTO carregamentos(cliente_id,pedido_mensal_id,placa,motorista,observacao,usuario_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [cli.id, pm?.id || null, (body.placa || '').trim().toUpperCase() || null, (body.motorista || '').trim() || null, (body.observacao || '').trim() || null, usuario.id]);
    for (const pid of pedidos) await c.query('INSERT INTO carregamento_pedidos(carregamento_id,pedido_id) VALUES ($1,$2)', [rows[0].id, pid]);
    return { ...rows[0], pedido_ids: pedidos };
  });
}

async function estoqueCliente(c, produto_id, cliente_id) {
  return (await c.query(`SELECT COALESCE(SUM(delta),0)::int n FROM movimentacao_itens WHERE produto_id=$1 AND cliente_id=$2 AND status='ESTOQUE'`, [produto_id, cliente_id])).rows[0].n;
}

export async function detalheCarregamento(id) {
  const ca = (await q(`SELECT ca.*, cl.nome cliente, cl.codigo cliente_codigo, u.nome usuario, f.nome finalizado_por_nome, pm.mes
    FROM carregamentos ca JOIN clientes cl ON cl.id=ca.cliente_id JOIN usuarios u ON u.id=ca.usuario_id
    LEFT JOIN usuarios f ON f.id=ca.finalizado_por LEFT JOIN pedidos_mensais pm ON pm.id=ca.pedido_mensal_id WHERE ca.id=$1`, [id])).rows[0];
  if (!ca) falha('Carregamento não encontrado', { status: 404 });
  const itens = (await q(`SELECT ci.produto_id, ci.quantidade, pr.codigo, pr.descricao, pr.unidade,
      COALESCE((SELECT quantidade FROM pedido_mensal_itens WHERE pedido_mensal_id=$2 AND produto_id=ci.produto_id),0)::int pedido_mes,
      COALESCE((SELECT SUM(x.quantidade) FROM carregamento_itens x JOIN carregamentos y ON y.id=x.carregamento_id
                WHERE y.pedido_mensal_id=$2 AND y.status='FINALIZADO' AND y.id<>$1 AND x.produto_id=ci.produto_id),0)::int carregado_antes,
      COALESCE((SELECT SUM(delta) FROM movimentacao_itens m WHERE m.produto_id=ci.produto_id AND m.cliente_id=$3 AND m.status='ESTOQUE'),0)::int em_estoque,
      COALESCE((SELECT e.impressas FROM carregamento_etiquetas e WHERE e.carregamento_id=ci.carregamento_id AND e.produto_id=ci.produto_id),0)::int etiquetas_impressas,
      EXISTS (SELECT 1 FROM etiquetas_imagem ei WHERE ei.produto_id=ci.produto_id AND (ei.cliente_id IS NULL OR ei.cliente_id=$3)) tem_etiqueta,
      COALESCE((SELECT SUM(a.quantidade) FROM carregamento_pedido_itens a WHERE a.carregamento_id=ci.carregamento_id AND a.produto_id=ci.produto_id),0)::int no_pedido
    FROM carregamento_itens ci JOIN produtos pr ON pr.id=ci.produto_id WHERE ci.carregamento_id=$1 AND ci.quantidade>0 ORDER BY pr.codigo`, [id, ca.pedido_mensal_id || 0, ca.cliente_id])).rows;
  const pendentes = ca.pedido_mensal_id ? (await progressoPedidoMensal({ query: q }, { id: ca.pedido_mensal_id, cliente_id: ca.cliente_id })) : null;
  const leituras = (await q(`SELECT l.id, l.criado_em, l.nivel, l.resultado, l.mensagem, l.codigo_lido FROM leituras l WHERE l.carregamento_id=$1 ORDER BY l.id DESC LIMIT 40`, [id])).rows;
  const pedidos = await pedidosDoCaminhao({ query: q }, id);
  // produtos dos pedidos do caminhão (para o cliente dele): pedido, o que conta neste caminhão, em outros e o que falta.
  // O celular guarda esta lista para conferir pedido mesmo sem internet.
  const pedido_itens = !pedidos.length ? [] : (await q(`
    WITH itens AS (
      SELECT pi.produto_id, SUM(pi.qtd_pedida)::int pedida FROM pedido_itens pi
      WHERE pi.pedido_id IN (SELECT pedido_id FROM carregamento_pedidos WHERE carregamento_id=$1) AND pi.cliente_id=$2 GROUP BY pi.produto_id
    ), contado AS (
      SELECT a.produto_id, SUM(CASE WHEN a.carregamento_id=$1 THEN a.quantidade ELSE 0 END)::int neste,
        SUM(CASE WHEN a.carregamento_id<>$1 THEN a.quantidade ELSE 0 END)::int outros
      FROM carregamento_pedido_itens a JOIN carregamentos x ON x.id=a.carregamento_id
      WHERE x.status<>'CANCELADO' AND a.pedido_id IN (SELECT pedido_id FROM carregamento_pedidos WHERE carregamento_id=$1) GROUP BY a.produto_id
    )
    SELECT i.produto_id, pr.codigo, pr.descricao, pr.unidade, i.pedida, COALESCE(ct.neste,0)::int neste, COALESCE(ct.outros,0)::int outros,
      GREATEST(i.pedida - COALESCE(ct.neste,0) - COALESCE(ct.outros,0), 0)::int falta
    FROM itens i JOIN produtos pr ON pr.id=i.produto_id LEFT JOIN contado ct ON ct.produto_id=i.produto_id ORDER BY pr.codigo`, [id, ca.cliente_id])).rows;
  return { ...ca, itens, total: itens.reduce((s, i) => s + i.quantidade, 0), pedido_mensal: pendentes, pedidos, pedido_itens, leituras };
}

/** Bipagem no caminhão. confirmar: lista de alertas já aceitos pelo operador ('SEM_ESTOQUE', 'ACIMA_PEDIDO') */
export async function biparCarregamento(id, body, usuario) {
  const qtd = Math.trunc(Number(body.quantidade ?? 1));
  const confirmados = new Set([].concat(body.confirmar || []));
  const base = { operacao: 'CARREGAMENTO', codigo_lido: body.codigo, usuario_id: usuario.id, carregamento_id: id };
  return comLeitura(base, async (c) => {
    const ca = (await c.query('SELECT * FROM carregamentos WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!ca) falha('Carregamento não encontrado', { status: 404 });
    // leitura reenviada pelo aparelho (feita sem internet): se já foi gravada, devolve o mesmo resultado
    const chave = body.chave ? String(body.chave).slice(0, 80) : null;
    if (chave) {
      const ja = (await c.query('SELECT resposta FROM envios_aparelho WHERE chave=$1', [chave])).rows[0];
      if (ja) return { ...ja.resposta, repetido: true };
    }
    if (ca.status !== 'ABERTO') falha('Este carregamento já foi encerrado.');
    base.cliente_id = ca.cliente_id;
    if (!(qtd >= 1 && qtd <= 1000)) erroLeitura('Quantidade inválida.', { codigo: 'QUANTIDADE_INVALIDA' });
    const lidoNorm = String(body.codigo ?? '').trim().toUpperCase();
    let prod, vinculou = null;
    if (body.produto_codigo) {
      // o código de barras não estava na base: o operador digitou o código do produto
      const digitado = String(body.produto_codigo).trim().toUpperCase();
      prod = (await c.query('SELECT * FROM produtos WHERE codigo=$1', [digitado])).rows[0] || await acharProduto(c, digitado);
      if (!prod) erroLeitura(`O produto "${digitado}" não existe na base. Confira o código digitado.`, { codigo: 'PRODUTO_DIGITADO_INEXISTENTE' });
      // lembra: daqui em diante este código de barras já é reconhecido como este produto
      if (body.vincular !== false && lidoNorm && lidoNorm !== prod.codigo && lidoNorm.length <= 120 && !(await acharProduto(c, lidoNorm))) {
        await c.query(`INSERT INTO produto_codigos(produto_id,codigo,origem,usuario_id) VALUES ($1,$2,'BIPAGEM',$3) ON CONFLICT (codigo) DO NOTHING`, [prod.id, lidoNorm, usuario.id]);
        vinculou = lidoNorm;
      }
    } else {
      prod = await acharProduto(c, body.codigo);
      if (!prod) erroLeitura(`Código fora da base: "${lidoNorm}"`, { codigo: 'CODIGO_INEXISTENTE', dados: { lido: lidoNorm } });
    }
    await travarProduto(c, prod.id);
    const lk = { produto_id: prod.id };
    const ja = (await c.query('SELECT quantidade FROM carregamento_itens WHERE carregamento_id=$1 AND produto_id=$2', [id, prod.id])).rows[0]?.quantidade || 0;
    // pedidos escolhidos para o caminhão: o produto tem que estar neles e ainda faltar. Senão, só com a senha de liberação.
    const pedidosCa = await pedidosDoCaminhao(c, id);
    let liberado = null, noPedido = null;
    if (pedidosCa.length) {
      const saldo = await saldoNosPedidos(c, ca, prod.id);
      const pedida = saldo.reduce((s, x) => s + x.pedida, 0), resta = saldo.reduce((s, x) => s + x.resta, 0);
      noPedido = { pedida, carregado: pedida - resta, resta, pedidos: saldo.filter((x) => x.pedida > 0).map((x) => x.numero) };
      if (resta < qtd) {
        const tipo = pedida ? 'ACIMA_DO_PEDIDO' : 'FORA_DO_PEDIDO';
        const ja2 = pedida - resta;
        const pergunta = pedida
          ? `${prod.codigo}: o pedido ${noPedido.pedidos.join(', ')} é de ${pedida} e ${ja2 === 1 ? 'já foi carregada 1' : `já foram carregadas ${ja2}`}. Deseja carregar mesmo assim?`
          : `${prod.codigo}: produto não está no pedido. Deseja carregar mesmo assim?`;
        const opts = { nivel: 'ERRO', status: 409, leitura: lk, dados: { tipo, precisaSenha: true, ...noPedido, pedidos_caminhao: pedidosCa.map((p) => p.numero),
          produto: { id: prod.id, codigo: prod.codigo, descricao: prod.descricao }, quantidade: qtd } };
        if (!confirmados.has(tipo)) erroLeitura(pergunta, { ...opts, codigo: 'LIBERAR' });
        await conferirSenha(c, body.senha_liberacao, usuario, opts);
        liberado = { tipo, texto: pedida ? `Acima do pedido (${ja2 + qtd} de ${pedida}) — liberado com senha` : 'Fora do pedido — liberado com senha' };
      }
    }
    // pedido mensal (só quando o caminhão não tem pedidos escolhidos)
    let acima = null;
    if (ca.pedido_mensal_id && !pedidosCa.length) {
      const meta = (await c.query('SELECT quantidade FROM pedido_mensal_itens WHERE pedido_mensal_id=$1 AND produto_id=$2', [ca.pedido_mensal_id, prod.id])).rows[0]?.quantidade || 0;
      const antes = (await c.query(`SELECT COALESCE(SUM(x.quantidade),0)::int n FROM carregamento_itens x JOIN carregamentos y ON y.id=x.carregamento_id
        WHERE y.pedido_mensal_id=$1 AND y.status='FINALIZADO' AND x.produto_id=$2`, [ca.pedido_mensal_id, prod.id])).rows[0].n;
      if (antes + ja + qtd > meta) acima = meta ? `Acima do pedido do mês (${antes + ja + qtd} de ${meta})` : 'Fora do pedido mensal do cliente';
      if (antes + ja + qtd > meta && !confirmados.has('ACIMA_PEDIDO')) {
        erroLeitura(meta ? `${prod.codigo}: o pedido do mês é ${meta} e já foram ${antes + ja} (${antes} em caminhões anteriores + ${ja} neste). Carregar acima do pedido?`
          : `${prod.codigo} não está no pedido mensal deste cliente. Carregar mesmo assim?`,
          { codigo: 'CONFIRMAR', nivel: 'ALERTA', status: 409, leitura: lk, dados: { tipo: 'ACIMA_PEDIDO', meta, carregado: antes + ja } });
      }
    }
    // estoque do cliente
    const estoque = await estoqueCliente(c, prod.id, ca.cliente_id);
    const falta = ja + qtd - estoque;
    let observacao = null;
    if (falta > 0) {
      if (!confirmados.has('SEM_ESTOQUE')) {
        erroLeitura(`${prod.codigo}: no estoque deste cliente há ${Math.max(0, estoque - ja)} disponível. Se a peça está aqui, o sistema registra a entrada que faltou e carrega.`,
          { codigo: 'CONFIRMAR', nivel: 'ALERTA', status: 409, leitura: lk, dados: { tipo: 'SEM_ESTOQUE', disponivel: Math.max(0, estoque - ja) } });
      }
      // a peça existe fisicamente mas não tinha entrada: registra a entrada (rastreável)
      await criarMov(c, { tipo: 'ENTRADA', usuario_id: usuario.id, carregamento_id: id, observacao: 'Entrada registrada no carregamento (peça sem entrada anterior)' },
        [{ produto_id: prod.id, cliente_id: ca.cliente_id, localizacao_id: null, pedido_item_id: null, status: 'ESTOQUE', delta: falta }]);
      observacao = `Entrada automática de ${falta} un. (não havia entrada)`;
    }
    const notas = [acima, observacao, vinculou && `Código de barras ${vinculou} ligado ao produto ${prod.codigo}`].filter(Boolean);
    observacao = [liberado?.texto, ...notas].filter(Boolean).join(' · ') || null;
    // com pedidos, a cor é a do pedido: verde se está no pedido (entrada automática e afins viram uma linha de aviso), amarelo se foi liberado com senha
    const alerta = pedidosCa.length ? !!liberado : !!observacao;
    await c.query(`INSERT INTO carregamento_itens(carregamento_id,produto_id,quantidade) VALUES ($1,$2,$3)
      ON CONFLICT (carregamento_id,produto_id) DO UPDATE SET quantidade = carregamento_itens.quantidade + EXCLUDED.quantidade`, [id, prod.id, qtd]);
    if (pedidosCa.length) {
      const contou = await contarNosPedidos(c, ca, prod.id, qtd);
      noPedido = { ...noPedido, carregado: noPedido.carregado + contou, resta: noPedido.resta - contou };
    }
    if (liberado) {
      await c.query('INSERT INTO logs(usuario_id,acao,entidade,entidade_id,detalhes) VALUES ($1,$2,$3,$4,$5)', [usuario.id, 'CARREGADO_COM_SENHA', 'carregamentos', id,
        JSON.stringify({ tipo: liberado.tipo, produto: prod.codigo, quantidade: qtd, pedidos: pedidosCa.map((p) => p.numero) })]);
    }
    const total = (await c.query('SELECT COALESCE(SUM(quantidade),0)::int n FROM carregamento_itens WHERE carregamento_id=$1', [id])).rows[0].n;
    const lidoEm = body.lido_em && !Number.isNaN(Date.parse(body.lido_em)) ? new Date(body.lido_em) : null;
    const offline = lidoEm ? ` · lido sem internet em ${lidoEm.toLocaleString('pt-BR', { timeZone: process.env.TZ_EMPRESA || 'America/Sao_Paulo' })}` : '';
    await registrarLeitura(c, { ...base, ...lk, quantidade: qtd, resultado: alerta ? 'CARREGADO_COM_ALERTA' : 'OK', nivel: alerta ? 'ALERTA' : 'SUCESSO', mensagem: (observacao || `+${qtd} (${ja + qtd} no caminhão)`) + offline });
    const resposta = { nivel: alerta ? 'ALERTA' : 'SUCESSO', mensagem: pedidosCa.length ? (liberado?.texto || 'CARREGADO') : (observacao || 'CARREGADO'),
      aviso: pedidosCa.length && notas.length ? notas.join(' · ') : null,
      produto: { id: prod.id, codigo: prod.codigo, descricao: prod.descricao }, quantidade: qtd, no_caminhao: ja + qtd, total, pedido: noPedido, liberado: liberado?.tipo || null };
    if (chave) await c.query('INSERT INTO envios_aparelho(chave,carregamento_id,usuario_id,resposta,lido_em) VALUES ($1,$2,$3,$4,$5)', [chave, id, usuario.id, resposta, lidoEm]);
    return resposta;
  });
}

export async function retirarDoCarregamento(id, produto_id, quantidade, usuario) {
  const n = Math.max(1, Math.trunc(Number(quantidade || 1)));
  return tx(async (c) => {
    const ca = (await c.query('SELECT * FROM carregamentos WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!ca || ca.status !== 'ABERTO') falha('Carregamento não está aberto.');
    const it = (await c.query('SELECT * FROM carregamento_itens WHERE carregamento_id=$1 AND produto_id=$2', [id, produto_id])).rows[0];
    if (!it || it.quantidade < n) falha('Não há essa quantidade no caminhão.');
    await travarProduto(c, produto_id);
    await c.query('UPDATE carregamento_itens SET quantidade=quantidade-$3 WHERE carregamento_id=$1 AND produto_id=$2', [id, produto_id, n]);
    await ajustarContagem(c, ca, produto_id);
    // Se a peça tinha entrado sozinha no estoque ao ser bipada (não havia entrada) e agora saiu do caminhão,
    // a entrada automática que sobrou é desfeita — senão o estoque ficaria com uma peça que não existe.
    const auto = (await c.query(`SELECT COALESCE(SUM(mi.delta),0)::int n FROM movimentacoes m JOIN movimentacao_itens mi ON mi.movimentacao_id=m.id
      WHERE m.carregamento_id=$1 AND m.tipo IN ('ENTRADA','AJUSTE') AND mi.produto_id=$2 AND mi.cliente_id=$3 AND mi.status='ESTOQUE'
        AND mi.localizacao_id IS NULL AND mi.pedido_item_id IS NULL`, [id, produto_id, ca.cliente_id])).rows[0].n;
    let estorno = 0;
    if (auto > 0) {
      const restante = it.quantidade - n;                                  // peças que continuam no caminhão
      const real = (await estoqueCliente(c, produto_id, ca.cliente_id)) - auto; // estoque que não veio de entrada automática
      const bucket = (await c.query(`SELECT COALESCE(SUM(delta),0)::int n FROM movimentacao_itens WHERE produto_id=$1 AND cliente_id=$2
        AND status='ESTOQUE' AND localizacao_id IS NULL AND pedido_item_id IS NULL`, [produto_id, ca.cliente_id])).rows[0].n;
      estorno = Math.min(auto - Math.max(0, restante - real), bucket);
      if (estorno > 0) {
        const motivo = `Estorno da entrada automática: ${estorno} un. retirada(s) do caminhão Nº ${String(id).padStart(5, '0')}`;
        const movId = await criarMov(c, { tipo: 'AJUSTE', usuario_id: usuario.id, carregamento_id: id, observacao: motivo },
          [{ produto_id, cliente_id: ca.cliente_id, localizacao_id: null, pedido_item_id: null, status: 'ESTOQUE', delta: -estorno }]);
        await c.query(`INSERT INTO ajustes(movimentacao_id,produto_id,cliente_id,pedido_item_id,quantidade_anterior,ajuste,quantidade_final,motivo,usuario_id)
          VALUES ($1,$2,$3,NULL,$4,$5,$6,$7,$8)`, [movId, produto_id, ca.cliente_id, bucket, -estorno, bucket - estorno, motivo, usuario.id]);
      } else estorno = 0;
    }
    await registrarLeitura(c, { operacao: 'CARREGAMENTO', codigo_lido: '-', resultado: 'RETIRADO', nivel: 'ALERTA',
      mensagem: `Retirado ${n} un. do caminhão` + (estorno ? ` · entrada automática de ${estorno} un. desfeita` : ''), usuario_id: usuario.id, produto_id, cliente_id: ca.cliente_id, carregamento_id: id });
    return { ok: true, estorno_entrada: estorno };
  });
}

/** Fecha o caminhão: baixa o estoque do cliente (saída) e libera o romaneio em PDF */
export async function finalizarCarregamento(id, usuario) {
  return tx(async (c) => {
    const ca = (await c.query('SELECT * FROM carregamentos WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!ca || ca.status !== 'ABERTO') falha('Carregamento não está aberto.');
    const itens = (await c.query('SELECT ci.*, pr.codigo FROM carregamento_itens ci JOIN produtos pr ON pr.id=ci.produto_id WHERE carregamento_id=$1 AND quantidade>0', [id])).rows;
    if (!itens.length) falha('Nenhum produto foi carregado.');
    const linhas = [];
    for (const it of itens) {
      await travarProduto(c, it.produto_id);
      let resta = it.quantidade;
      // 1º estoque sem pedido, depois o ligado a pedidos (mais antigos primeiro)
      const buckets = await saldosBuckets(c, `produto_id=$1 AND cliente_id=$2 AND status='ESTOQUE'`, [it.produto_id, ca.cliente_id]);
      buckets.sort((a, b) => (a.pedido_item_id ? 1 : 0) - (b.pedido_item_id ? 1 : 0));
      for (const b of buckets) {
        if (!resta) break;
        const n = Math.min(resta, b.qtd);
        linhas.push({ ...b, status: 'ESTOQUE', delta: -n }, { ...b, status: 'EXPEDIDO', delta: n });
        resta -= n;
      }
      if (resta) falha(`${it.codigo}: faltam ${resta} un. no estoque do cliente (outro carregamento pode ter usado). Retire do caminhão ou bipe de novo.`);
    }
    await criarMov(c, { tipo: 'EXPEDICAO', usuario_id: usuario.id, carregamento_id: id, observacao: `Carregamento nº ${id}${ca.placa ? ' · placa ' + ca.placa : ''}` }, linhas);
    await c.query(`UPDATE carregamentos SET status='FINALIZADO', finalizado_em=now(), finalizado_por=$2 WHERE id=$1`, [id, usuario.id]);
    await c.query('DELETE FROM carregamento_itens WHERE carregamento_id=$1 AND quantidade=0', [id]);
    return { ok: true, id, pecas: itens.reduce((s, i) => s + i.quantidade, 0), produtos: itens.length };
  });
}

export async function cancelarCarregamento(id, usuario) {
  const r = await q(`UPDATE carregamentos SET status='CANCELADO', finalizado_em=now(), finalizado_por=$2 WHERE id=$1 AND status='ABERTO' RETURNING id`, [id, usuario.id]);
  if (!r.rowCount) falha('Carregamento não está aberto.');
  return { ok: true };
}

export async function listarCarregamentos({ status, cliente_id, de, ate, hoje } = {}) {
  const w = [`ca.status <> 'CANCELADO'`], p = [];
  // hoje=1 (tela inicial): só os caminhões em andamento e os finalizados hoje, sem baixar o histórico a cada atualização
  if (hoje) w.push(`(ca.status='ABERTO' OR (ca.finalizado_em AT TIME ZONE '${TZ}')::date = (now() AT TIME ZONE '${TZ}')::date)`);
  if (status) { p.push(status); w.push(`ca.status=$${p.length}`); }
  if (cliente_id) { p.push(+cliente_id); w.push(`ca.cliente_id=$${p.length}`); }
  if (de && /^\d{4}-\d{2}-\d{2}$/.test(de)) { p.push(de); w.push(`(ca.criado_em AT TIME ZONE '${TZ}')::date >= $${p.length}::date`); }
  if (ate && /^\d{4}-\d{2}-\d{2}$/.test(ate)) { p.push(ate); w.push(`(ca.criado_em AT TIME ZONE '${TZ}')::date <= $${p.length}::date`); }
  return (await q(`SELECT ca.id, ca.status, ca.placa, ca.motorista, ca.criado_em, ca.finalizado_em, cl.nome cliente, ca.cliente_id, u.nome usuario,
      COALESCE((SELECT SUM(quantidade) FROM carregamento_itens WHERE carregamento_id=ca.id),0)::int pecas,
      (SELECT COUNT(*) FROM carregamento_itens WHERE carregamento_id=ca.id AND quantidade>0)::int produtos,
      (SELECT string_agg(p.numero, ', ' ORDER BY p.numero) FROM carregamento_pedidos cp JOIN pedidos p ON p.id=cp.pedido_id WHERE cp.carregamento_id=ca.id) pedidos
    FROM carregamentos ca JOIN clientes cl ON cl.id=ca.cliente_id JOIN usuarios u ON u.id=ca.usuario_id
    WHERE ${w.join(' AND ')} ORDER BY (ca.status='ABERTO') DESC, ca.id DESC LIMIT 200`, p)).rows;
}

// ---------------------------------------------------------------- ROMANEIO (PDF)
const fmt = (d) => (d ? new Date(d).toLocaleString('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
const mesNome = (m) => (m ? new Date(m + 'T12:00:00Z').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : '');

export async function romaneioPdf(id) {
  const ca = await detalheCarregamento(id);
  if (ca.status === 'CANCELADO') falha('Carregamento cancelado.');
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Romaneio de carregamento ${id}`, Author: 'VJOY Estoque' } });
  const partes = [];
  doc.on('data', (b) => partes.push(b));
  const fim = new Promise((ok) => doc.on('end', ok));
  const W = doc.page.width - 80;
  const cor = '#0f4c81';

  doc.rect(40, 40, W, 56).fill(cor);
  doc.fillColor('#fff').font('Helvetica-Bold').fontSize(18).text('ROMANEIO DE CARREGAMENTO', 54, 52);
  doc.font('Helvetica').fontSize(10).text(ca.status === 'FINALIZADO' ? 'Documento para faturamento' : 'PRÉVIA — carregamento ainda aberto', 54, 76);
  doc.font('Helvetica-Bold').fontSize(22).text(`Nº ${String(id).padStart(5, '0')}`, 40, 56, { width: W - 14, align: 'right' });

  doc.fillColor('#111').font('Helvetica').fontSize(10);
  let y = 112;
  const campo = (rot, val, x, w) => {
    doc.fillColor('#666').fontSize(8).text(rot.toUpperCase(), x, y, { width: w });
    doc.fillColor('#111').fontSize(11).font('Helvetica-Bold').text(val || '—', x, y + 11, { width: w });
    doc.font('Helvetica');
  };
  campo('Cliente', ca.cliente, 40, W * 0.55); campo('Data do carregamento', fmt(ca.finalizado_em || ca.criado_em), 40 + W * 0.58, W * 0.42);
  y += 36;
  campo('Placa', ca.placa, 40, W * 0.25); campo('Motorista', ca.motorista, 40 + W * 0.27, W * 0.3);
  if (ca.pedidos.length) campo(ca.pedidos.length === 1 ? 'Pedido' : 'Pedidos', ca.pedidos.map((p) => p.numero).join(', '), 40 + W * 0.58, W * 0.42);
  else campo('Pedido do mês', mesNome(ca.mes) || 'sem pedido mensal', 40 + W * 0.58, W * 0.42);
  y += 36;
  campo('Responsável', ca.finalizado_por_nome || ca.usuario, 40, W * 0.55); campo('Observação', ca.observacao, 40 + W * 0.58, W * 0.42);
  y += 44;

  // tabela
  const col = [{ t: 'Código', w: 0.2 }, { t: 'Descrição', w: 0.58 }, { t: 'Unid.', w: 0.08 }, { t: 'Quantidade', w: 0.14, dir: true }];
  const linhaCab = () => {
    doc.rect(40, y, W, 20).fill('#e8eef5');
    let x = 40;
    doc.fillColor('#333').font('Helvetica-Bold').fontSize(9);
    for (const c of col) { doc.text(c.t.toUpperCase(), x + 6, y + 6, { width: W * c.w - 12, align: c.dir ? 'right' : 'left' }); x += W * c.w; }
    y += 20; doc.font('Helvetica');
  };
  linhaCab();
  ca.itens.forEach((it, i) => {
    const h = Math.max(20, doc.heightOfString(it.descricao, { width: W * 0.58 - 12, fontSize: 9 }) + 10);
    if (y + h > doc.page.height - 120) { doc.addPage(); y = 40; linhaCab(); }
    if (i % 2) doc.rect(40, y, W, h).fill('#f7f9fc');
    let x = 40;
    doc.fillColor('#111').fontSize(9);
    const vals = [it.codigo, it.descricao, it.unidade || 'PC', String(it.quantidade)];
    vals.forEach((v, k) => { doc.font(k === 0 || k === 3 ? 'Helvetica-Bold' : 'Helvetica').text(v, x + 6, y + 5, { width: W * col[k].w - 12, align: col[k].dir ? 'right' : 'left' }); x += W * col[k].w; });
    y += h;
  });
  doc.moveTo(40, y).lineTo(40 + W, y).strokeColor('#0f4c81').lineWidth(1.5).stroke();
  y += 8;
  doc.font('Helvetica-Bold').fontSize(12).fillColor('#111').text(`TOTAL: ${ca.total} peças · ${ca.itens.length} produto(s)`, 40, y, { width: W, align: 'right' });
  y += 24;
  const fora = ca.pedidos.length ? ca.itens.filter((it) => it.quantidade > it.no_pedido) : [];
  if (fora.length) {
    const txt = 'Fora do pedido ou acima dele (liberado com senha): ' + fora.map((it) => `${it.codigo} × ${it.quantidade - it.no_pedido}`).join(' · ');
    doc.font('Helvetica').fontSize(9).fillColor('#a94400').text(txt, 40, y, { width: W });
    y += doc.heightOfString(txt, { width: W }) + 6;
  }
  y += 26;
  if (y > doc.page.height - 110) { doc.addPage(); y = 80; }
  const ass = (rot, x) => { doc.moveTo(x, y).lineTo(x + W * 0.42, y).strokeColor('#999').lineWidth(0.8).stroke(); doc.font('Helvetica').fontSize(9).fillColor('#555').text(rot, x, y + 4, { width: W * 0.42, align: 'center' }); };
  ass('Conferente / Expedição', 40); ass('Motorista', 40 + W * 0.58);
  doc.fontSize(7.5).fillColor('#888').text(`Gerado pelo VJOY Estoque em ${fmt(new Date())}`, 40, doc.page.height - 50, { width: W, align: 'center' });
  doc.end();
  await fim;
  // junta os pedaços sem depender de Buffer (o mesmo código roda na versão de teste no navegador)
  const out = new Uint8Array(partes.reduce((n, b) => n + b.length, 0));
  let pos = 0; for (const b of partes) { out.set(b, pos); pos += b.length; }
  return typeof Buffer !== 'undefined' ? Buffer.from(out.buffer) : out;
}
