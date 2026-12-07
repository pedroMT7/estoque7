import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import multipart from '@fastify/multipart';
import fstatic from '@fastify/static';
import { Server } from 'socket.io';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { migrar, pool, banco, avisosDoEndereco, protegerSupabase, explicarErroDeBanco } from './db.js';
import { garantirAdmin } from './auth.js';
import { ErroNegocio } from './erros.js';
import api from './routes/api.js';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const segredo = process.env.JWT_SECRET || (() => {
  console.warn('ATENÇÃO: JWT_SECRET não definido — usando segredo temporário (sessões caem a cada reinício).');
  return crypto.randomBytes(32).toString('hex');
})();

const app = Fastify({ logger: { level: process.env.LOG_LEVEL || 'warn' }, trustProxy: true, bodyLimit: 5 * 1024 * 1024 });
await app.register(jwt, { secret: segredo });
// aceita POST com JSON vazio (botões de ação sem corpo)
app.removeContentTypeParser('application/json');
app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
  try { done(null, body ? JSON.parse(body) : {}); } catch (e) { e.statusCode = 400; done(e); }
});
await app.register(multipart, { limits: { fileSize: 30 * 1024 * 1024, files: 1 } });

app.setErrorHandler((err, req, reply) => {
  if (err instanceof ErroNegocio) {
    reply.code(err.status).send({ erro: err.message, codigo: err.codigo, nivel: err.nivel || (err.status === 409 ? 'ALERTA' : 'ERRO'), dados: err.dados });
    return;
  }
  if (err.validation || err.statusCode === 400) { reply.code(400).send({ erro: err.message }); return; }
  if (err.code === '23505') { reply.code(409).send({ erro: 'Registro duplicado: ' + (err.detail || '') }); return; }
  req.log.error(err);
  console.error(err);
  reply.code(500).send({ erro: 'Erro interno no servidor. Tente novamente.' });
});

// Tempo real: toda operação que altera dados avisa todos os aparelhos conectados.
// Menos as que não mudam o que as telas mostram ou chegam toda hora: posição dos caminhões (a cada minuto, de cada caminhão;
// o mapa da frota se atualiza sozinho), cálculo de rota e consultas de mapa. Avisar nelas faria todas as telas recarregarem.
let io;
const SEM_AVISO = ['/api/login', '/api/rastreamento/posicoes', '/api/rastreamento/entrada/', '/api/rotas/calcular', '/api/geo/'];
app.addHook('onResponse', async (req, reply) => {
  if (io && req.method !== 'GET' && reply.statusCode < 400 && req.url.startsWith('/api/') && !SEM_AVISO.some((p) => req.url.startsWith(p))) {
    io.emit('mudou', { url: req.url.replace(/\?.*$/, ''), por: req.user?.nome, em: Date.now() });
  }
});

// Respostas compactadas (gzip): as listas em JSON encolhem ~10 vezes. Importante no plano grátis da Render (5 GB de tráfego por mês).
const gzip = promisify(zlib.gzip);
app.addHook('onSend', async (req, reply, payload) => {
  if (payload == null || (typeof payload !== 'string' && !Buffer.isBuffer(payload))) return payload; // arquivos (stream) seguem como estão
  if (reply.getHeader('content-encoding') || !/\bgzip\b/.test(req.headers['accept-encoding'] || '')) return payload;
  if (!/json|text|javascript|svg|xml/.test(String(reply.getHeader('content-type') || ''))) return payload;
  if (Buffer.byteLength(payload) < 1400) return payload;
  const vary = reply.getHeader('vary');
  reply.header('content-encoding', 'gzip').header('vary', vary ? `${vary}, Accept-Encoding` : 'Accept-Encoding');
  reply.removeHeader('content-length');
  return gzip(payload);
});

await app.register(api, { prefix: '/api' });
// saúde do servidor (usado pelo Render/Railway e por monitores que mantêm o servidor acordado) — não consulta o banco
let infoMigracao = null;
// /api/saude?banco=1 também consulta o banco (monitor a cada 5 min: mantém o servidor e o banco grátis acordados)
app.get('/api/saude', async (req, reply) => {
  const r = { ok: true, ...(infoMigracao ? { migracao: infoMigracao } : {}) };
  if (!('banco' in (req.query || {}))) return r;
  try { await pool.query('SELECT 1'); return { ...r, banco: 'ok' }; } catch (e) { reply.code(503); return { ok: false, banco: explicarErroDeBanco(e) || e.message }; }
});

const dist = path.join(raiz, 'web', 'dist');
if (fs.existsSync(dist)) {
  await app.register(fstatic, { root: dist, wildcard: false,
    setHeaders: (res, p) => { if (p.endsWith('sw.js') || p.endsWith('.html') || p.endsWith('manifest.webmanifest')) (res.header ? res.header('Cache-Control', 'no-cache') : res.setHeader('Cache-Control', 'no-cache')); } });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) return reply.code(404).send({ erro: 'Rota não encontrada' });
    return reply.type('text/html').header('Cache-Control', 'no-cache').send(fs.readFileSync(path.join(dist, 'index.html')));
  });
}

for (const a of avisosDoEndereco(banco.url)) console.warn('⚠️  ' + a);
try {
  await migrar();
} catch (e) {
  console.error('\n❌ Não foi possível conectar ao banco de dados.');
  const explicacao = explicarErroDeBanco(e);
  if (explicacao) console.error('   ' + explicacao);
  else console.error(process.env.DATABASE_URL ? '   Confira se o banco está ligado e se DATABASE_URL está correta (Supabase: Connect → Session pooler; Neon: a "connection string").' : '   A variável DATABASE_URL não foi definida.');
  console.error('   Detalhe:', e.message, '\n');
  process.exit(1);
}
// no Supabase: fecha a Data API (ninguém lê as tabelas pela chave anon do projeto); fora do Supabase não faz nada
try {
  const p = await protegerSupabase();
  if (p?.rls) console.log(`🔒 Supabase: RLS ligado em ${p.rls} tabela(s); a Data API do Supabase não lê os dados do sistema.`);
  if (p?.falhas?.length) console.warn('⚠️  Supabase: não deu para tirar todas as permissões de anon/authenticated:', p.falhas.join(' | '));
} catch (e) {
  console.warn('⚠️  Não deu para conferir a proteção do Supabase:', e.message);
}

// Mudança de servidor: copia tudo do banco antigo (ex.: Railway) quando MIGRAR_DE estiver definida.
if (process.env.MIGRAR_DE) {
  const { copiarBanco, ehEnderecoDeBanco } = await import('./services/copiaBanco.js');
  const peloSistema = !ehEnderecoDeBanco(process.env.MIGRAR_DE);
  const apagar = peloSistema ? 'as variáveis MIGRAR_DE, MIGRAR_LOGIN e MIGRAR_SENHA' : 'a variável MIGRAR_DE';
  console.log(`\n📦 MIGRAR_DE definida: copiando os dados do ${peloSistema ? 'sistema' : 'banco'} antigo para este banco…`);
  try {
    const r = await copiarBanco(process.env.MIGRAR_DE, pool, {
      forcar: /^(sim|true|1)$/i.test(process.env.MIGRAR_FORCAR || ''), login: process.env.MIGRAR_LOGIN, senha: process.env.MIGRAR_SENHA,
    });
    if (r.pulou) {
      infoMigracao = { status: 'já feita antes', detalhe: r.detalhe ? JSON.parse(r.detalhe) : null, aviso: `Pode apagar ${apagar}.` };
      console.log(`✅ A cópia já tinha sido feita antes. Pode apagar ${apagar}.\n`);
    } else {
      infoMigracao = { status: 'concluída agora', total: r.total, tabelas: r.tabelas, aviso: `Confira os dados e depois apague ${apagar}.` };
      console.log(`✅ Cópia concluída: ${r.total} registro(s). Confira os dados e depois apague ${apagar}.`);
      if (r.avisoTestes) console.log('⚠️  O banco antigo não tinha a limpeza dos dados de teste (migração 009). Os dados vieram exatamente como estavam lá.');
      console.log('');
    }
  } catch (e) {
    console.error('\n❌ A cópia dos dados NÃO foi feita (nada foi gravado no banco novo).');
    if (e.codigo === 'DESTINO_COM_DADOS') console.error('   ' + e.message);
    else if (peloSistema) {
      console.error('   Não foi possível pegar os dados do sistema antigo. Confira MIGRAR_DE (o endereço do sistema antigo, o mesmo do navegador),');
      console.error('   MIGRAR_LOGIN e MIGRAR_SENHA (um administrador de lá), e se o sistema antigo está no ar e já na versão nova.');
      console.error('   Detalhe:', e.message);
    } else {
      console.error('   Não foi possível ler o banco antigo. Confira o endereço em MIGRAR_DE (na Railway: serviço Postgres → Variables → DATABASE_PUBLIC_URL)');
      console.error('   e se a Railway ainda está com o banco ligado.');
      console.error('   Detalhe:', e.message);
    }
    console.error('   O servidor não foi iniciado para ninguém usar um banco incompleto. Corrija e faça o deploy de novo.\n');
    process.exit(1);
  }
}

try {
  await garantirAdmin();
} catch (e) {
  console.error('❌ Erro ao preparar o usuário administrador:', e.message);
  process.exit(1);
}
const port = +(process.env.PORT || 3000);
await app.listen({ port, host: '0.0.0.0' });
io = new Server(app.server, { cors: { origin: true }, path: '/socket.io' });
io.use((socket, next) => {
  try { app.jwt.verify(socket.handshake.auth?.token); next(); } catch { next(new Error('nao autenticado')); }
});
console.log(`VJOY Estoque rodando na porta ${port}`);
