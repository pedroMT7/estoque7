// Cópia COMPLETA de um banco antigo (ex.: Railway) para o banco atual (ex.: Neon), sem precisar de nenhum programa.
// Uso automático: defina a variável MIGRAR_DE e reinicie o servidor. Dois jeitos:
// - MIGRAR_DE = endereço do BANCO antigo (postgresql://…): lê direto do banco;
// - MIGRAR_DE = endereço do SISTEMA antigo (https://…, o mesmo que se abre no navegador), com MIGRAR_LOGIN e MIGRAR_SENHA
//   de um administrador de lá: o sistema antigo entrega a cópia completa pela internet (GET /api/migracao/exportar).
//   Serve quando o banco antigo não pode ter acesso público (ex.: plano grátis da Railway). O sistema antigo precisa
//   estar nesta versão (que tem a rota de exportação).
// - Copia todas as tabelas, mantendo os mesmos números (IDs): carregamento Nº 00012 continua 00012, etc.
// - Lê os valores como texto puro e grava do mesmo jeito (datas, horários, JSON e listas não mudam).
// - Tudo numa única transação: ou copia tudo, ou não copia nada.
// - Segurança: só roda se o banco novo ainda não tiver uso (sem clientes, entradas, carregamentos…),
//   e só uma vez (fica uma marca em sistema_config). MIGRAR_FORCAR=sim ignora a verificação de banco vazio.
//   Com a marca, nem tenta falar com o sistema antigo (o servidor liga mesmo que o antigo já tenha sido apagado).
import pg from 'pg';
import { configConexao } from '../db.js';
import { FORMATO, IGNORAR, id, tabelas, colunas } from './exportacao.js';

const MARCA = 'migracao_concluida';
const TEXTO = { getTypeParser: () => (v) => v }; // valores como texto puro, exatamente como estão no banco
// tabelas que mostram se o banco novo já começou a ser usado de verdade
const USO = ['clientes', 'movimentacoes', 'carregamentos', 'leituras', 'pedidos', 'pedidos_mensais'];

export const ehEnderecoDeBanco = (u) => /^postgres(ql)?:\/\//i.test(String(u || '').trim());

/** Abre a conexão com o banco antigo: tenta com SSL e, se o servidor não aceitar, sem SSL. */
async function conectarOrigem(url) {
  const base = configConexao(url);
  const tentativas = base.ssl === false ? [false] : [base.ssl, false];
  let ultimoErro;
  for (const ssl of tentativas) {
    // todos os tipos chegam como texto: a cópia fica idêntica (nada de conversão de data/fuso/número)
    const cli = new pg.Client({ ...base, ssl, types: { getTypeParser: () => (v) => v }, connectionTimeoutMillis: 20000 });
    try { await cli.connect(); return cli; } catch (e) { ultimoErro = e; await cli.end().catch(() => {}); }
  }
  throw ultimoErro;
}

const espera = (ms) => new Promise((r) => setTimeout(r, ms));

/** Pede a cópia completa ao sistema antigo pelo endereço dele (o mesmo do navegador), entrando como administrador. */
async function baixarDoSistemaAntigo(endereco, { login, senha }) {
  let raiz = String(endereco).trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(raiz)) raiz = 'https://' + raiz;
  raiz = raiz.replace(/\/api$/i, '');
  if (!login || !senha) throw new Error('Para copiar pelo endereço do sistema antigo, defina também MIGRAR_LOGIN e MIGRAR_SENHA (o login e a senha de um administrador de lá).');
  // o sistema antigo pode estar "dormindo": tenta algumas vezes antes de desistir
  const pedir = async (caminho, init = {}) => {
    let ultimo;
    for (let i = 0; i < 4; i++) {
      try { return await fetch(raiz + caminho, { ...init, signal: AbortSignal.timeout(180000) }); } catch (e) { ultimo = e; await espera(5000); }
    }
    throw new Error(`Não foi possível falar com ${raiz}: ${ultimo?.cause?.code || ultimo?.message || ultimo}`);
  };
  const rl = await pedir('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login, senha }) });
  const jl = await rl.json().catch(() => ({}));
  if (!rl.ok || !jl.token) throw new Error(`O sistema antigo recusou o login (${rl.status}${jl.erro ? ': ' + jl.erro : ''}). Confira MIGRAR_LOGIN e MIGRAR_SENHA.`);
  if (jl.usuario?.perfil && jl.usuario.perfil !== 'ADMIN') throw new Error(`O usuário "${login}" não é administrador no sistema antigo. Use o login de um administrador.`);
  const re = await pedir('/api/migracao/exportar', { headers: { authorization: 'Bearer ' + jl.token } });
  if (re.status === 404) throw new Error('O sistema antigo ainda está na versão sem a cópia pela internet. Suba o zip novo no GitHub, espere a Railway terminar o deploy e tente de novo.');
  const dump = await re.json().catch(() => null);
  if (!re.ok || !dump?.tabelas) throw new Error(`O sistema antigo não entregou os dados (${re.status}${dump?.erro ? ': ' + dump.erro : ''}).`);
  if (dump.formato !== FORMATO) throw new Error(`Formato de cópia desconhecido: ${dump.formato}`);
  return dump;
}

/** De onde vêm os dados: { tabelas:Set, colunas(t):Promise<Set>, linhas(t, cols):Promise<obj[]>, migracoes:[], descricao, fechar() } */
async function abrirFonte(origem, { login, senha } = {}) {
  if (ehEnderecoDeBanco(origem)) {
    const cli = await conectarOrigem(origem);
    const migracoes = await cli.query('SELECT nome FROM _migracoes ORDER BY nome').then((r) => r.rows.map((x) => x.nome)).catch(() => []);
    return {
      descricao: 'Banco antigo',
      tabelas: new Set(await tabelas(cli)),
      colunas: async (t) => new Set(await colunas(cli, t, false)),
      linhas: async (t, cols) => (await cli.query(`SELECT ${cols.map(id).join(', ')} FROM ${id(t)}${cols.includes('id') ? ' ORDER BY id' : ''}`)).rows,
      migracoes,
      fechar: () => cli.end().catch(() => {}),
    };
  }
  const dump = await baixarDoSistemaAntigo(origem, { login, senha });
  const T = dump.tabelas;
  return {
    descricao: `Sistema antigo (retrato de ${dump.gerado_em})`,
    tabelas: new Set(Object.keys(T).filter((t) => !IGNORAR.has(t))),
    colunas: async (t) => new Set(T[t].colunas),
    linhas: async (t, cols) => {
      const pos = cols.map((c) => T[t].colunas.indexOf(c));
      return T[t].linhas.map((l) => Object.fromEntries(cols.map((c, i) => [c, l[pos[i]]])));
    },
    migracoes: dump.migracoes || [],
    fechar: async () => {},
  };
}

/** Ordem de cópia: primeiro as tabelas "pai" (ex.: clientes antes de pedidos), para as ligações (FK) sempre existirem. */
async function ordemDeCopia(c, lista) {
  const { rows } = await c.query(`SELECT conrelid::regclass::text filha, confrelid::regclass::text pai FROM pg_constraint WHERE contype='f'`);
  const limpa = (t) => t.replace(/^public\./, '').replace(/"/g, '');
  const deps = new Map(lista.map((t) => [t, new Set()]));
  for (const r of rows) { const f = limpa(r.filha), p = limpa(r.pai); if (deps.has(f) && deps.has(p) && f !== p) deps.get(f).add(p); }
  const ordem = [], feito = new Set();
  while (ordem.length < lista.length) {
    const prontas = lista.filter((t) => !feito.has(t) && [...deps.get(t)].every((p) => feito.has(p)));
    if (!prontas.length) { ordem.push(...lista.filter((t) => !feito.has(t))); break; } // ciclo: vai como está
    for (const t of prontas.sort()) { ordem.push(t); feito.add(t); }
  }
  return ordem;
}

/** O banco atual já tem uso? (nesse caso não copiamos por cima, a menos que MIGRAR_FORCAR=sim) */
export async function bancoTemUso(c) {
  const existentes = new Set(await tabelas(c));
  const contagem = {};
  for (const t of USO) if (existentes.has(t)) contagem[t] = (await c.query(`SELECT count(*)::int n FROM ${id(t)}`)).rows[0].n;
  return { usado: Object.values(contagem).some((n) => n > 0), contagem };
}

export async function migracaoJaFeita(c) {
  try { return (await c.query('SELECT valor FROM sistema_config WHERE chave=$1', [MARCA])).rows[0]?.valor || null; } catch { return null; }
}

/**
 * Copia tudo de `origem` (endereço do banco antigo ou do sistema antigo) para o banco de destino (pool).
 * Retorna um resumo com a quantidade de linhas por tabela. log(msg) recebe o andamento.
 */
export async function copiarBanco(origem, destinoPool, { log = console.log, forcar = false, login, senha } = {}) {
  const destino = await destinoPool.connect();
  let fonte = null;
  try {
    // primeiro o banco novo: se a cópia já foi feita, nem fala com o antigo
    const feita = await migracaoJaFeita(destino);
    if (feita) return { pulou: true, motivo: 'já copiado antes', detalhe: feita };
    const uso = await bancoTemUso(destino);
    if (uso.usado && !forcar) {
      const e = new Error(`O banco novo já tem dados (${Object.entries(uso.contagem).filter(([, n]) => n).map(([t, n]) => `${t}: ${n}`).join(', ')}). ` +
        'Para não misturar nem apagar nada, a cópia não foi feita. Use um banco novo e vazio, ou defina MIGRAR_FORCAR=sim para apagar o banco novo e copiar por cima.');
      e.codigo = 'DESTINO_COM_DADOS';
      throw e;
    }
    fonte = await abrirFonte(origem, { login, senha });
    const tabsOrigem = fonte.tabelas;
    const tabsDestino = await tabelas(destino);
    const ordem = await ordemDeCopia(destino, tabsDestino);
    const migOrigem = fonte.migracoes;
    log(`${fonte.descricao}: ${tabsOrigem.size} tabelas, última atualização ${migOrigem[migOrigem.length - 1] || '(desconhecida)'}.`);

    await destino.query('BEGIN');
    // Tabelas que o banco antigo ainda não tem (ele está numa versão anterior): o banco novo já traz dados nelas, gravados
    // pelas atualizações (ex.: os GTINs das etiquetas). Guarda esses dados agora, porque a limpeza abaixo apaga tudo, e devolve depois.
    const soNoNovo = new Map();
    for (const t of ordem) {
      if (tabsOrigem.has(t)) continue;
      const cols = await colunas(destino, t, true);
      const { rows } = await destino.query({ text: `SELECT ${cols.map(id).join(', ')} FROM ${id(t)}${cols.includes('id') ? ' ORDER BY id' : ''}`, types: TEXTO });
      soNoNovo.set(t, { cols, rows });
    }
    // limpa o banco novo (só tem o catálogo inicial) — TRUNCATE não passa pelas travas de "histórico imutável"
    await destino.query(`TRUNCATE ${ordem.map(id).join(', ')} RESTART IDENTITY CASCADE`);
    const inserir = async (t, cols, rows) => {
      const porLote = Math.max(1, Math.min(1000, Math.floor(60000 / cols.length)));
      for (let i = 0; i < rows.length; i += porLote) {
        const lote = rows.slice(i, i + porLote);
        const params = [], valores = lote.map((linha) => '(' + cols.map((c) => { params.push(linha[c]); return '$' + params.length; }).join(',') + ')');
        await destino.query(`INSERT INTO ${id(t)} (${cols.map(id).join(', ')}) OVERRIDING SYSTEM VALUE VALUES ${valores.join(',')}`, params);
      }
    };
    const resumo = {};
    for (const t of ordem) {
      if (!tabsOrigem.has(t)) {
        const { cols, rows } = soNoNovo.get(t);
        resumo[t] = 'não existe no banco antigo';
        if (rows.length && cols.length) {
          await destino.query('SAVEPOINT so_no_novo');
          try {
            await inserir(t, cols, rows);
            await destino.query('RELEASE SAVEPOINT so_no_novo');
            resumo[t] += ` (mantidos os ${rows.length} registros que já vinham no banco novo)`;
            log(`  ${t}: não existe no banco antigo; mantidos os ${rows.length} registro(s) do banco novo`);
          } catch (e) {
            await destino.query('ROLLBACK TO SAVEPOINT so_no_novo');
            resumo[t] += ` (os ${rows.length} registros do banco novo não puderam ser mantidos: ${e.message})`;
          }
        }
        continue;
      }
      const colsDestino = await colunas(destino, t, true);
      const colsOrigem = await fonte.colunas(t);
      const cols = colsDestino.filter((c) => colsOrigem.has(c));
      if (!cols.length) { resumo[t] = 0; continue; }
      const rows = await fonte.linhas(t, cols);
      await inserir(t, cols, rows);
      resumo[t] = rows.length;
      if (rows.length) log(`  ${t}: ${rows.length} linha(s)`);
    }
    // contadores (sequências) continuam do maior número copiado: o próximo carregamento é o seguinte ao último da Railway
    const seqs = (await destino.query(`SELECT table_name, column_name, pg_get_serial_sequence(quote_ident(table_name), column_name) seq
      FROM information_schema.columns WHERE table_schema='public' AND column_default LIKE 'nextval(%'`)).rows.filter((r) => r.seq);
    for (const s of seqs) {
      await destino.query(`SELECT setval($1, COALESCE((SELECT MAX(${id(s.column_name)}) FROM ${id(s.table_name)}), 0) + 1, false)`, [s.seq]);
    }
    const total = Object.values(resumo).filter((n) => typeof n === 'number').reduce((a, b) => a + b, 0);
    const marca = { em: new Date().toISOString(), total, tabelas: resumo, ultima_migracao_origem: migOrigem[migOrigem.length - 1] || null };
    await destino.query(`INSERT INTO sistema_config(chave, valor, atualizado_em) VALUES ('base_versao', md5(random()::text), now()) ON CONFLICT (chave) DO NOTHING`);
    await destino.query(`INSERT INTO sistema_config(chave, valor, atualizado_em) VALUES ($1, $2, now())
      ON CONFLICT (chave) DO UPDATE SET valor=EXCLUDED.valor, atualizado_em=now()`, [MARCA, JSON.stringify(marca)]);
    await destino.query('COMMIT');
    // aviso: no banco antigo a limpeza dos dados de teste (009) não rodou, ou rodou mas foi pulada por já haver uso real
    let limpezaPulada = false;
    if (tabsOrigem.has('logs') && (await fonte.colunas('logs')).has('acao')) {
      limpezaPulada = (await fonte.linhas('logs', ['acao'])).some((r) => r.acao === 'ZERAR_TESTES_PULADO');
    }
    return { pulou: false, total, tabelas: resumo, avisoTestes: limpezaPulada || (migOrigem.length > 0 && !migOrigem.includes('009_zerar_dados_de_teste.sql')) };
  } catch (e) {
    await destino.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    destino.release();
    await fonte?.fechar();
  }
}
