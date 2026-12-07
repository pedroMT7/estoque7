import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

pg.types.setTypeParser(1082, (v) => v); // DATE como texto 'YYYY-MM-DD'
pg.types.setTypeParser(20, (v) => parseInt(v, 10)); // bigint -> number (COUNT)
pg.types.setTypeParser(1700, (v) => parseFloat(v)); // numeric -> number

/**
 * Monta a conexão a partir do endereço do banco, escolhendo a criptografia (SSL) sozinho:
 * - banco local ou rede interna (localhost, *.railway.internal): sem SSL;
 * - Neon (*.neon.tech): SSL com certificado verificado;
 * - outros servidores na internet (Supabase, endereço público da Railway): SSL sem verificar o certificado.
 * DATABASE_SSL=true|false força ligar/desligar. Parâmetros que o driver não precisa (sslmode, channel_binding…) são retirados.
 */
export function configConexao(url, extra = {}) {
  let u;
  try { u = new URL(url); } catch { return { connectionString: url, ...extra }; }
  const host = u.hostname;
  const modo = (u.searchParams.get('sslmode') || '').toLowerCase();
  for (const k of ['sslmode', 'channel_binding', 'sslrootcert', 'sslcert', 'sslkey', 'uselibpqcompat']) u.searchParams.delete(k);
  const local = ['localhost', '127.0.0.1', '::1', ''].includes(host) || host.endsWith('.railway.internal') || !host.includes('.');
  const forcar = process.env.DATABASE_SSL;
  let ssl;
  if (forcar === 'false' || modo === 'disable') ssl = false;
  else if (forcar === 'true') ssl = { rejectUnauthorized: false };
  else if (local) ssl = false;
  else ssl = host.endsWith('.neon.tech') ? { rejectUnauthorized: true } : { rejectUnauthorized: false };
  return { connectionString: u.toString(), ssl, ...extra };
}

/**
 * Endereço do banco principal. DATABASE_PASSWORD, quando existe, é a senha usada: o endereço que o Supabase mostra vem com
 * [YOUR-PASSWORD] no lugar da senha, e assim a senha fica numa variável separada (com @, #, / ou : sem precisar de código %).
 */
export function enderecoPrincipal(env = process.env) {
  const url = env.DATABASE_URL || 'postgres://app:app@localhost:5432/vjoyestoque';
  let u;
  try { u = new URL(url); } catch { return { url, faltaSenha: /YOUR-PASSWORD/i.test(url) }; }
  if (env.DATABASE_PASSWORD) u.password = encodeURIComponent(env.DATABASE_PASSWORD);
  let senha = u.password;
  try { senha = decodeURIComponent(u.password); } catch { /* fica como veio */ }
  return { url: u.toString(), faltaSenha: /YOUR-PASSWORD/i.test(senha) };
}

/** Quantas conexões abrir. O "Session pooler" do Supabase grátis aceita só 15 por vez (somando um deploy novo e o antigo). */
export function tamanhoDoPool(url, env = process.env) {
  const n = parseInt(env.DATABASE_POOL_MAX, 10);
  if (n > 0) return n;
  try { if (new URL(url).hostname.endsWith('.pooler.supabase.com')) return 8; } catch { /* endereço sem formato de URL */ }
  return 15;
}

/** Avisos sobre o endereço do banco, mostrados ao ligar o servidor. */
export function avisosDoEndereco(url) {
  try {
    if (/^db\.[a-z0-9]+\.supabase\.co$/i.test(new URL(url).hostname)) {
      return ['O endereço é a conexão direta do Supabase (db.….supabase.co), que só funciona em IPv6, e o Render não tem IPv6. ' +
        'Use o "Session pooler": no Supabase, botão Connect → Connection string → Session pooler.'];
    }
  } catch { /* endereço sem formato de URL */ }
  return [];
}

export const banco = enderecoPrincipal();
export const pool = new pg.Pool(configConexao(banco.url, { max: tamanhoDoPool(banco.url) }));
// conexão parada que o servidor do banco fechou (pooler reiniciado, banco pausado…): avisa e segue; a próxima consulta abre outra
pool.on('error', (e) => console.error('Uma conexão com o banco caiu (outra será aberta na próxima consulta):', e.message));

export const q = (text, params) => pool.query(text, params);

/** Executa fn dentro de uma transação. fn recebe o client. */
export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await fn(client);
    await client.query('COMMIT');
    return r;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

const ident = (n) => '"' + String(n).replace(/"/g, '""') + '"';

/**
 * Supabase: a "Data API" do Supabase abre as tabelas do schema public para quem tiver a chave anon do projeto. O sistema não usa
 * esse caminho (fala direto com o banco), então fecha: RLS ligado em todas as tabelas do sistema (sem políticas, a API não vê
 * nenhuma linha; o dono das tabelas, que é o usuário do próprio sistema, continua vendo tudo) e nenhuma permissão para os papéis
 * anon e authenticated. Roda a cada início, pegando as tabelas das próximas atualizações. Fora do Supabase não faz nada.
 */
export async function protegerSupabase() {
  const papeis = (await q(`SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') ORDER BY rolname`)).rows.map((r) => r.rolname);
  if (!papeis.length) return null;
  const { rows } = await q(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity AND c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)`);
  for (const r of rows) await q(`ALTER TABLE public.${ident(r.relname)} ENABLE ROW LEVEL SECURITY`);
  const lista = papeis.map(ident).join(', ');
  const falhas = [];
  for (const s of [
    `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${lista}`,
    `REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ${lista}`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM ${lista}`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM ${lista}`,
  ]) {
    try { await q(s); } catch (e) { falhas.push(e.message); }
  }
  return { rls: rows.length, papeis, falhas };
}

/** Explica em português os erros mais comuns ao ligar no banco (Supabase, Neon, Railway). */
export function explicarErroDeBanco(e, info = banco) {
  const m = String(e?.message || e);
  const host = (() => { try { return new URL(info.url).hostname; } catch { return ''; } })();
  if (info.faltaSenha) return 'O endereço do banco ainda tem [YOUR-PASSWORD]. Defina a variável DATABASE_PASSWORD com a senha do banco (a escolhida ao criar o projeto no Supabase).';
  if (/tenant or user not found/i.test(m)) return 'O Supabase não achou o projeto. Ou ele está pausado (projetos grátis pausam depois de 7 dias sem uso: entre no Supabase e clique em "Restore project"), ou o usuário do endereço está errado (no pooler é postgres.<id do projeto>, como aparece no Connect).';
  if (/password authentication failed/i.test(m)) return 'Senha do banco errada. Confira DATABASE_PASSWORD (no Supabase dá para trocar em Database → Settings → Reset database password).';
  if (/ENOTFOUND|ENETUNREACH|EAI_AGAIN|EHOSTUNREACH/i.test(m) && host.endsWith('.supabase.co')) return avisosDoEndereco(info.url)[0] || 'O endereço do Supabase não foi encontrado. Copie de novo em Connect → Session pooler.';
  if (/max clients reached|EMAXCONN/i.test(m)) return 'O pooler do Supabase chegou ao limite de conexões. Diminua DATABASE_POOL_MAX (ex.: 5) ou aumente o "Pool size" no Supabase (Database → Settings).';
  return null;
}

export async function migrar() {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
  await q(`CREATE TABLE IF NOT EXISTS _migracoes (nome TEXT PRIMARY KEY, aplicado_em TIMESTAMPTZ DEFAULT now())`);
  const feitas = new Set((await q('SELECT nome FROM _migracoes')).rows.map((r) => r.nome));
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (feitas.has(f)) continue;
    await tx(async (c) => {
      await c.query(fs.readFileSync(path.join(dir, f), 'utf8'));
      await c.query('INSERT INTO _migracoes(nome) VALUES ($1)', [f]);
    });
    console.log('Migração aplicada:', f);
  }
}
