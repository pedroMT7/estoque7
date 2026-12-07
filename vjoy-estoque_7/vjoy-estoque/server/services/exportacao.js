// Exportação completa do banco (rota GET /api/migracao/exportar, só administrador).
// Serve para a mudança de servidor quando o banco antigo não pode ser acessado de fora (ex.: plano grátis da Railway):
// o servidor novo pede a cópia pelo endereço do sistema antigo, o mesmo que se abre no navegador (ver copiaBanco.js).
// Este arquivo não importa o pacote 'pg' (as rotas também são carregadas na versão de teste no navegador).
export const FORMATO = 'vjoy-estoque/1';
export const IGNORAR = new Set(['_migracoes']);
export const id = (n) => '"' + String(n).replace(/"/g, '""') + '"';

export async function tabelas(c) {
  const { rows } = await c.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'`);
  return rows.map((r) => r.table_name).filter((t) => !IGNORAR.has(t));
}

export async function colunas(c, tabela, gravaveis) {
  const { rows } = await c.query(`SELECT column_name, is_generated FROM information_schema.columns
    WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`, [tabela]);
  return rows.filter((r) => !gravaveis || r.is_generated !== 'ALWAYS').map((r) => r.column_name);
}

const TEXTO = { getTypeParser: () => (v) => v }; // valores como texto puro, exatamente como estão no banco

/** Retrato completo do banco: { formato, gerado_em, migracoes, tabelas: { nome: { colunas, linhas: [[...]] } } } */
export async function exportarBanco(pool) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'); // um retrato único, mesmo com gente usando o sistema
    const lista = await tabelas(c);
    const temMig = (await c.query(`SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='_migracoes'`)).rowCount > 0;
    const migracoes = temMig ? (await c.query('SELECT nome FROM _migracoes ORDER BY nome')).rows.map((x) => x.nome) : [];
    const saida = {};
    for (const t of lista) {
      const cols = await colunas(c, t, false);
      const { rows } = await c.query({ text: `SELECT ${cols.map(id).join(', ')} FROM ${id(t)}${cols.includes('id') ? ' ORDER BY id' : ''}`, rowMode: 'array', types: TEXTO });
      saida[t] = { colunas: cols, linhas: rows };
    }
    await c.query('COMMIT');
    return { formato: FORMATO, gerado_em: new Date().toISOString(), migracoes, tabelas: saida };
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
