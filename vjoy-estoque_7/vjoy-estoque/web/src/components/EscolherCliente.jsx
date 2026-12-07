import { useEffect, useMemo, useRef, useState } from 'react';

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
const lerRecentes = () => { try { return JSON.parse(localStorage.getItem('vjoy_clientes_recentes') || '[]'); } catch { return []; } };
export const salvarRecente = (id) => { try { localStorage.setItem('vjoy_clientes_recentes', JSON.stringify([id, ...lerRecentes().filter((x) => x !== id)].slice(0, 6))); } catch {} };
export const ruaTexto = (c) => (c?.rua ? `RUA ${c.rua}` : 'Sem rua definida');
const ehToque = () => typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
const LIMITE_TODOS = 40;

/**
 * Escolher o cliente: a lista já aparece pronta para tocar (sem precisar digitar).
 * Ordem: clientes em destaque (ex.: com pedido do mês em aberto) → usados recentemente → todos de A a Z.
 * Digitar filtra a lista; se o nome não existir, dá para usar como cliente novo.
 * destaques: [{ cliente_id, texto, tom }] — texto curto mostrado ao lado do cliente.
 */
export function EscolherCliente({ clientes, onEscolher, titulo = 'CLIENTE', dica, permitirNovo = true, destaques = [] }) {
  const [texto, setTexto] = useState('');
  const [verTodos, setVerTodos] = useState(false);
  const ref = useRef(null);
  // no computador o cursor já fica no campo; no celular não (o teclado cobriria a lista)
  useEffect(() => { if (!ehToque()) ref.current?.focus(); }, []);
  const t = norm(texto);
  const info = useMemo(() => new Map(destaques.map((d) => [d.cliente_id, d])), [destaques]);

  const secoes = useMemo(() => {
    if (t) {
      const achados = clientes.filter((c) => norm(c.nome).includes(t) || c.codigo === t || c.codigo_barras === t || (c.aliases || []).some((a) => norm(a).includes(t)));
      achados.sort((a, b) => (norm(a.nome).startsWith(t) ? 0 : 1) - (norm(b.nome).startsWith(t) ? 0 : 1) || a.nome.localeCompare(b.nome));
      return [{ id: 'busca', rotulo: null, itens: achados.slice(0, 15) }];
    }
    const usados = new Set();
    const pegar = (lista) => lista.filter((c) => c && !usados.has(c.id) && usados.add(c.id));
    const dest = pegar(destaques.map((d) => clientes.find((c) => c.id === d.cliente_id)));
    const rec = pegar(lerRecentes().map((id) => clientes.find((c) => c.id === id)));
    const todos = pegar([...clientes].sort((a, b) => a.nome.localeCompare(b.nome)));
    return [
      { id: 'dest', rotulo: '🗓️ Com pedido do mês em aberto', itens: dest },
      { id: 'rec', rotulo: '🕘 Usados recentemente neste aparelho', itens: rec },
      { id: 'todos', rotulo: dest.length || rec.length ? '👥 Todos os clientes' : null, itens: verTodos ? todos : todos.slice(0, LIMITE_TODOS), resto: verTodos ? 0 : Math.max(0, todos.length - LIMITE_TODOS) },
    ].filter((s) => s.itens.length);
  }, [t, clientes, destaques, verTodos]);

  const exato = clientes.find((c) => norm(c.nome) === t || c.codigo_barras === t || c.codigo === t);
  const encontrados = secoes.reduce((n, s) => n + s.itens.length, 0);
  const escolher = (c) => { setTexto(''); onEscolher(c); };
  return (
    <div className="scanner scanner-grande op-escolher">
      <div className="scanner-titulo">{titulo}</div>
      {dica && <div className="op-escolher-dica">{dica}</div>}
      <form className="scanner-linha" onSubmit={(e) => { e.preventDefault(); if (exato) escolher(exato); else if (t && encontrados === 1) escolher(secoes[0].itens[0]); }}>
        <input ref={ref} id="cliente-nome" className="scanner-input op-busca-cliente" value={texto} onChange={(e) => setTexto(e.target.value)}
          placeholder="🔍 Procurar pelo nome…" autoComplete="off" autoCapitalize="characters" aria-label="Procurar cliente pelo nome" />
        {texto && <button type="button" className="btn btn-leve" onClick={() => setTexto('')} aria-label="Limpar busca">✕</button>}
      </form>
      <div className="lista-clientes">
        {secoes.map((s) => (
          <div key={s.id} className="op-escolher-secao">
            {s.rotulo && <div className="op-escolher-rotulo">{s.rotulo}</div>}
            {s.itens.map((c) => {
              const d = info.get(c.id);
              return (
                <button key={c.id} type="button" className="item-cliente op-item-cliente" onClick={() => escolher(c)}>
                  <span className="op-ic-nome"><b>{c.nome}</b><span className="muted pequeno">{c.rua ? `📍 Rua ${c.rua}` : 'Sem rua definida'} · cód. {c.codigo}</span></span>
                  {d && <span className={'chip ' + (d.tom || 'azul')}>{d.texto}</span>}
                  <span className="op-ic-seta" aria-hidden>›</span>
                </button>
              );
            })}
            {s.resto > 0 && <button type="button" className="btn btn-leve btn-bloco" onClick={() => setVerTodos(true)}>Mostrar mais {s.resto} cliente(s)</button>}
          </div>
        ))}
        {permitirNovo && t.length >= 3 && !exato && (
          <button type="button" className="item-cliente novo op-item-cliente" onClick={() => escolher({ id: null, nome: t, novo: true })}>
            <span className="op-ic-nome"><b>➕ Usar novo cliente: {t}</b><span className="muted pequeno">Não achou na lista? Ele é cadastrado agora, com este nome.</span></span>
          </button>
        )}
        {t && !encontrados && t.length < 3 && <div className="muted pequeno op-escolher-aviso">Continue digitando o nome…</div>}
        {t.length >= 3 && !encontrados && !permitirNovo && <div className="muted pequeno op-escolher-aviso">Nenhum cliente com esse nome.</div>}
        {!t && !encontrados && <div className="muted pequeno op-escolher-aviso">Nenhum cliente cadastrado ainda. Digite o nome do cliente acima para cadastrar.</div>}
      </div>
    </div>
  );
}
