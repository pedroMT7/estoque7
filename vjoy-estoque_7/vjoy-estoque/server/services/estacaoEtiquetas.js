// Etiquetas dos caminhões (pedidos de 25/11/2026: "lembrando que estamos bipando no celular" e "quando for bipando vai
// formando uma lista e imprime tudo de uma vez").
// O celular bipa e a etiqueta sai no computador onde está a impressora (TLP 2844 no USB), na tela "Estação de etiquetas".
// A lista do que falta imprimir é por caminhão: peças carregadas − etiquetas que já saíram (tabela carregamento_etiquetas).
// Quem imprime primeiro reserva (ninguém mais imprime as mesmas peças), imprime no computador e devolve o que não saiu.
// Imprimir tudo de uma vez é no computador da impressora (botão "Imprimir tudo" da estação; 26/11/2026: escolha da usuária);
// o celular só mostra quantas faltam e onde elas saem.
import { q, tx } from '../db.js';
import { falha } from '../erros.js';
import { log } from '../auth.js';

// computadores ligados como estação (só na memória do servidor: se ele reiniciar, a estação se anota de novo na próxima consulta)
const estacoes = new Map(); // id → { nome, modo, visto }
const LIGADA_MS = 20000;
const DIAS_FECHADO = 3; // caminhão fechado continua na lista por 3 dias (dá para imprimir as que faltaram depois de fechar)

function anotar(id, nome, modo) {
  const agora = Date.now();
  if (id) estacoes.set(id, { nome: nome || 'Computador da impressora', modo: modo === 'hora' ? 'hora' : 'lista', visto: agora });
  for (const [k, v] of estacoes) if (agora - v.visto > 10 * 60000) estacoes.delete(k);
}
const idDe = (estacao) => String(estacao || '').trim().slice(0, 60) || null;
const nomeDe = (nome) => String(nome || '').trim().slice(0, 60);
const ligadas = () => [...estacoes.values()].filter((v) => Date.now() - v.visto < LIGADA_MS).map((v) => v.nome);
const ligadasExceto = (id) => [...estacoes.entries()].filter(([k, v]) => k !== id && Date.now() - v.visto < LIGADA_MS).map(([, v]) => v.nome);
const inteiro = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

/**
 * Etiquetas para imprimir, por caminhão: as peças carregadas que ainda não tiveram etiqueta. Sem `carregamento_id`: os caminhões
 * abertos e os fechados nos últimos 3 dias. tem_etiqueta = o produto tem etiqueta enviada (geral ou só daquele cliente).
 * A Estação, quando ligada, manda o id e o nome dela: é assim que o celular sabe que ela está ligada.
 */
export async function pendentes({ carregamento_id, estacao, nome, modo } = {}) {
  const est = idDe(estacao);
  if (est) anotar(est, nomeDe(nome), modo);
  const id = inteiro(carregamento_id);
  const { rows } = await q(`SELECT c.id carregamento_id, c.status, c.placa, c.criado_em, c.finalizado_em, c.cliente_id, cl.nome cliente,
      ci.produto_id, p.codigo, p.descricao, ci.quantidade::int no_caminhao, COALESCE(e.impressas, 0)::int impressas,
      (ci.quantidade - COALESCE(e.impressas, 0))::int pendentes,
      EXISTS (SELECT 1 FROM etiquetas_imagem ei WHERE ei.produto_id = ci.produto_id AND (ei.cliente_id IS NULL OR ei.cliente_id = c.cliente_id)) tem_etiqueta
    FROM carregamentos c JOIN carregamento_itens ci ON ci.carregamento_id = c.id JOIN produtos p ON p.id = ci.produto_id
    JOIN clientes cl ON cl.id = c.cliente_id
    LEFT JOIN carregamento_etiquetas e ON e.carregamento_id = c.id AND e.produto_id = ci.produto_id
    WHERE ci.quantidade > COALESCE(e.impressas, 0) AND c.status <> 'CANCELADO'
      AND ${id ? 'c.id = $1' : `(c.status = 'ABERTO' OR c.finalizado_em > now() - interval '${DIAS_FECHADO} days')`}
    ORDER BY c.id, p.codigo`, id ? [id] : []);
  const porCaminhao = new Map();
  for (const r of rows) {
    if (!porCaminhao.has(r.carregamento_id)) {
      porCaminhao.set(r.carregamento_id, { id: r.carregamento_id, status: r.status, placa: r.placa, criado_em: r.criado_em, finalizado_em: r.finalizado_em,
        cliente_id: r.cliente_id, cliente: r.cliente, para_imprimir: 0, sem_etiqueta: 0, itens: [] });
    }
    const c = porCaminhao.get(r.carregamento_id);
    c.itens.push({ produto_id: r.produto_id, codigo: r.codigo, descricao: r.descricao, no_caminhao: r.no_caminhao, impressas: r.impressas, pendentes: r.pendentes, tem_etiqueta: r.tem_etiqueta });
    if (r.tem_etiqueta) c.para_imprimir += r.pendentes; else c.sem_etiqueta += r.pendentes;
  }
  const caminhoes = [...porCaminhao.values()];
  return {
    caminhoes,
    para_imprimir: caminhoes.reduce((s, c) => s + c.para_imprimir, 0),
    sem_etiqueta: caminhoes.reduce((s, c) => s + c.sem_etiqueta, 0),
    outras_estacoes: est ? ligadasExceto(est) : ligadas(),
  };
}

/**
 * Reserva etiquetas para imprimir agora: de cada produto pedido (ou de todos os do caminhão, sem `itens`), no máximo o que falta.
 * Devolve o que foi concedido — só isso deve ser impresso. Duas estações (ou dois cliques) ao mesmo tempo não pegam as mesmas peças:
 * o caminhão fica travado durante a reserva. dispensar = não vai imprimir (o cliente não usa etiqueta, já foi impressa por fora…).
 */
export async function reservar({ carregamento_id, itens, dispensar } = {}, usuario) {
  const id = inteiro(carregamento_id);
  if (!id) falha('Informe o carregamento.', { status: 400 });
  if (itens != null && !Array.isArray(itens)) falha('Lista de produtos inválida.', { status: 400 });
  return tx(async (c) => {
    const ca = (await c.query('SELECT id, status, cliente_id FROM carregamentos WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!ca) falha('Carregamento não encontrado', { status: 404 });
    if (ca.status === 'CANCELADO') falha('Este carregamento foi cancelado.');
    const { rows } = await c.query(`SELECT ci.produto_id, p.codigo, p.descricao, (ci.quantidade - COALESCE(e.impressas, 0))::int pendentes
      FROM carregamento_itens ci JOIN produtos p ON p.id = ci.produto_id
      LEFT JOIN carregamento_etiquetas e ON e.carregamento_id = ci.carregamento_id AND e.produto_id = ci.produto_id
      WHERE ci.carregamento_id = $1 AND ci.quantidade > COALESCE(e.impressas, 0) ORDER BY p.codigo`, [id]);
    // cada item pelo produto_id ou pelo código do produto (leitura feita sem internet no computador da impressora só conhece o código)
    const pedido = itens ? new Map(itens.filter((x) => x?.produto_id != null).map((x) => [Number(x.produto_id), Math.trunc(Number(x.quantidade))])) : null;
    const pedidoCod = itens ? new Map(itens.filter((x) => x?.produto_id == null && x?.codigo).map((x) => [String(x.codigo).trim().toUpperCase(), Math.trunc(Number(x.quantidade))])) : null;
    const concedidos = [];
    for (const r of rows) {
      const quer = pedido ? pedido.get(r.produto_id) || pedidoCod.get(r.codigo) || 0 : r.pendentes;
      const n = Math.max(0, Math.min(quer, r.pendentes));
      if (!n) continue;
      await c.query(`INSERT INTO carregamento_etiquetas(carregamento_id, produto_id, impressas) VALUES ($1,$2,$3)
        ON CONFLICT (carregamento_id, produto_id) DO UPDATE SET impressas = carregamento_etiquetas.impressas + EXCLUDED.impressas, atualizado_em = now()`, [id, r.produto_id, n]);
      concedidos.push({ produto_id: r.produto_id, codigo: r.codigo, descricao: r.descricao, quantidade: n });
    }
    if (dispensar && concedidos.length) {
      await log(usuario.id, 'ETIQUETAS_DISPENSADAS', 'carregamentos', id, { itens: concedidos.map((x) => [x.codigo, x.quantidade]) }, c);
    }
    return { carregamento_id: id, cliente_id: ca.cliente_id, itens: concedidos };
  });
}

/** A impressão não saiu (impressora sem responder, sem etiqueta no rolo…): as peças voltam para a lista */
export async function devolver({ carregamento_id, produto_id, quantidade } = {}) {
  const id = inteiro(carregamento_id), prod = inteiro(produto_id), n = inteiro(quantidade);
  if (!id || !prod || !n) falha('Informe carregamento, produto e quantidade.', { status: 400 });
  await q(`UPDATE carregamento_etiquetas SET impressas = GREATEST(0, impressas - $3), atualizado_em = now()
    WHERE carregamento_id = $1 AND produto_id = $2`, [id, prod, n]);
  return { ok: true };
}

/** Estação ligada (ou a tela abriu já ligada): os celulares ficam sabendo na hora (aviso em tempo real do POST) */
export function ligar({ estacao, nome, modo } = {}) {
  anotar(idDe(estacao), nomeDe(nome), modo);
  return estado();
}
/** Estação desligada ou tela fechada: some da lista na hora, sem esperar os 20 segundos */
export function desligar({ estacao } = {}) {
  const id = idDe(estacao);
  if (id) estacoes.delete(id);
  return estado();
}

/**
 * Para o Carregamento nos celulares: tem estação ligada, e como ela imprime (modo 'lista' = tudo de uma vez quando tocarem em
 * Imprimir tudo no computador; 'hora' = cada peça assim que é bipada)? E se a empresa usa etiquetas, para não mostrar aviso à toa.
 */
export async function estado() {
  const etiquetas = (await q('SELECT COUNT(*)::int n FROM etiquetas_imagem')).rows[0].n;
  const agora = Date.now();
  const lista = [...estacoes.values()].filter((v) => agora - v.visto < LIGADA_MS).map((v) => ({ nome: v.nome, modo: v.modo, ha_s: Math.round((agora - v.visto) / 1000) }));
  return { ligadas: lista, etiquetas };
}
