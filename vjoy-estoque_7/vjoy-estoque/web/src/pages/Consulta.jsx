import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import Scanner from '../components/Scanner.jsx';
import { Badge, Cabecalho, Ajuda, Cartao, Vazio, useToast } from '../components/ui.jsx';
import { get, qs } from '../api.js';
import { feedback } from '../feedback.js';
import { useDialog } from '../components/ui.jsx';
import { useAuth } from '../auth.jsx';
import { tratarCodigoDesconhecido, dicaSemPermissao } from '../components/codigoDesconhecido.js';

const STATUS_T = { ESTOQUE: 'Na rua', SEPARADO: 'Separado', DOCA: 'Na doca', CONFERIDO: 'Conferido' };

export function TabelaSaldo({ linhas, mostrarCliente = true, onAjustar }) {
  if (!linhas?.length) return <div className="vazio">Sem saldo físico.</div>;
  return (
    <div className="tabela-rolagem">
      <table className="tabela">
        <thead><tr><th>Rua</th>{mostrarCliente && <th>Cliente</th>}<th>Código</th><th>Pedido</th><th>Situação</th><th className="num">Qtd</th>{onAjustar && <th></th>}</tr></thead>
        <tbody>
          {linhas.map((s, i) => (
            <tr key={i}>
              <td><b>{s.rua || '—'}</b></td>
              {mostrarCliente && <td>{s.cliente}</td>}
              <td><b>{s.codigo}</b><div className="muted pequeno">{s.descricao}</div></td>
              <td>{s.pedido ? <Link to={`/pedidos/${s.pedido_id}`}>{s.item}</Link> : <span className="muted">livre</span>} {s.sobra && <span className="badge badge-amarelo">sobra</span>}</td>
              <td>{STATUS_T[s.status] || s.status}</td>
              <td className="num"><b>{s.qtd}</b></td>
              {onAjustar && <td>{s.status === 'ESTOQUE' && <button className="btn btn-leve btn-p" onClick={() => onAjustar(s)}>Ajustar</button>}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Pesquisa de produto pelo nome ou por parte do código, para quem está sem a etiqueta (pedido de 23/11/2026) */
function PesquisaProduto({ aoEscolher }) {
  const [termo, setTermo] = useState('');
  const [achados, setAchados] = useState(null);
  const [procurando, setProcurando] = useState(false);
  useEffect(() => {
    const t = termo.trim();
    if (t.length < 2) { setAchados(null); setProcurando(false); return undefined; }
    let vivo = true;
    setProcurando(true);
    const h = setTimeout(() => {
      get('/produtos' + qs({ busca: t, limite: 30 }))
        .then((lista) => { if (vivo) setAchados(lista); })
        .catch(() => { if (vivo) setAchados([]); })
        .finally(() => { if (vivo) setProcurando(false); });
    }, 250);
    return () => { vivo = false; clearTimeout(h); };
  }, [termo]);
  return (
    <Cartao titulo="🔎 Pesquisar produto pelo nome" descricao="Sem a etiqueta? Digite palavras da descrição ou parte do código (em qualquer ordem, com ou sem acento) e toque no produto." className="op-pesquisa">
      <input type="search" className="busca" placeholder="ex.: BAU PLUS ou BBD079" value={termo} onChange={(e) => setTermo(e.target.value)}
        aria-label="Pesquisar produto pelo nome ou código" enterKeyHint="search" autoComplete="off" />
      {procurando && !achados && <p className="pequeno muted op-pesquisa-estado">Procurando…</p>}
      {achados && (!achados.length ? <p className="pequeno muted op-pesquisa-estado">Nenhum produto com “{termo.trim()}”. Tente só uma palavra ou parte do código.</p> : (
        <>
          <p className="pequeno muted op-pesquisa-estado">{achados.length >= 30 ? 'Mostrando os 30 primeiros — digite mais para afinar.' : `${achados.length} produto(s)`}</p>
          <ul className="op-achados">
            {achados.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => aoEscolher(p.codigo)}>
                  <b>{p.codigo}</b>
                  <span className="op-achado-desc">{p.descricao}{!p.ativo && <span className="muted"> (inativo)</span>}</span>
                  <span className={'chip' + (p.unidades > 0 ? ' verde' : '')}>{p.unidades} un.</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ))}
    </Cartao>
  );
}

export default function Consulta() {
  const [r, setR] = useState(null);
  const dialog = useDialog();
  const toast = useToast();
  const { pode } = useAuth();
  const [sp] = useSearchParams();
  const resultado = useRef(null);
  // produto escolhido na pesquisa (ou vindo da tela Produtos → Onde está): mostra igual à leitura da etiqueta, sem bipe
  const abrirProduto = async (codigo) => {
    try {
      const x = await get('/consulta/' + encodeURIComponent(codigo) + qs({ tipo: 'produto' }));
      setR({ ...x, codigo });
      setTimeout(() => resultado.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }), 60);
    } catch (e) { toast(e.message, 'ERRO'); }
  };
  useEffect(() => { const c = sp.get('codigo'); if (c) abrirProduto(c); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const onLeitura = async (codigo) => {
    try {
      const x = await get('/consulta/' + encodeURIComponent(codigo));
      setR({ ...x, codigo });
      if (x.tipo === 'nenhum') {
        feedback('ERRO');
        if (await tratarCodigoDesconhecido({ dialog, pode, codigo })) return onLeitura(codigo);
        return { nivel: 'ERRO', titulo: 'CÓDIGO NÃO ENCONTRADO', sub: 'Lido: ' + codigo };
      }
      feedback('SUCESSO');
      const tot = x.saldo.reduce((s, l) => s + l.qtd, 0);
      if (x.tipo === 'cliente') return { nivel: 'SUCESSO', titulo: x.cliente.nome, sub: `📍 RUA ${x.cliente.rua || '—'} · ${tot} un.` };
      if (x.tipo === 'rua') return { nivel: 'SUCESSO', titulo: 'RUA ' + x.rua.codigo, sub: `${tot} un.` };
      return { nivel: 'SUCESSO', titulo: x.produto.codigo, sub: `${tot} un. na empresa` };
    } catch (e) { feedback('ERRO'); return { nivel: 'ERRO', titulo: e.message }; }
  };
  const tot = r?.saldo?.reduce((s, l) => s + l.qtd, 0);
  return (
    <div className="pagina pagina-op op-consulta">
      <Cabecalho icone="🔎" titulo="Consultar código" descricao="Bipe qualquer etiqueta ou pesquise o produto pelo nome para ver o que é e onde está." />
      <Ajuda id="consulta" passos={[
        'Bipe a etiqueta de um produto, de um cliente ou de uma rua (ou digite o código).',
        'Sem a etiqueta: em “Pesquisar produto pelo nome”, digite palavras da descrição ou parte do código e toque no produto.',
        'Produto: mostra a descrição, em quais ruas está, quanto tem e os pedidos em aberto.',
        'Cliente ou rua: mostra tudo o que está guardado ali.',
      ]}>Só consulta: nada é registrado nem muda no estoque.</Ajuda>
      <Scanner titulo="BIPAR ETIQUETA" placeholder="Produto, cliente ou rua…" onLeitura={onLeitura} />
      <PesquisaProduto aoEscolher={abrirProduto} />
      <div ref={resultado} />
      {!r && <Vazio icone="🏷️" titulo="Nenhuma etiqueta lida ainda">Bipe uma etiqueta no campo acima ou pesquise o produto pelo nome. O resultado aparece aqui.</Vazio>}
      {r?.tipo === 'nenhum' && <div className="resultado erro"><div className="resultado-titulo">❌ Código não encontrado</div><div className="resultado-linha">Código lido: <b className="codigo-lido">{r.codigo}</b></div><div className="resultado-linha">{pode('cadastros') ? 'Não é cliente, rua nem produto cadastrado. Bipe de novo para vincular a um produto.' : dicaSemPermissao(r.codigo)}</div></div>}
      {r?.tipo === 'cliente' && (
        <div className="painel op-consulta-res">
          <div className="op-consulta-tipo">👤 Cliente</div>
          <div className="cliente-card"><div><div className="cliente-nome">{r.cliente.nome}</div><div className="muted">Código {r.cliente.codigo}</div></div><div className="rua-grande"><small>RUA</small>{r.cliente.rua || '—'}</div></div>
          <h3 className="sec">Guardado no estoque · {tot} un.</h3>
          <TabelaSaldo linhas={r.saldo} mostrarCliente={false} />
        </div>
      )}
      {r?.tipo === 'rua' && (
        <div className="painel op-consulta-res">
          <div className="op-consulta-tipo">📍 Rua</div>
          <h2 className="op-consulta-nome">Rua {r.rua.codigo}</h2>
          <p className="muted">Clientes desta rua: <b>{r.clientes.map((c) => c.nome).join(', ') || 'nenhum'}</b></p>
          <h3 className="sec">Guardado nesta rua · {tot} un.</h3>
          <TabelaSaldo linhas={r.saldo} />
        </div>
      )}
      {r?.tipo === 'produto' && (
        <div className="painel op-consulta-res">
          <div className="op-consulta-tipo">📦 Produto</div>
          <div className="op-consulta-prod">
            <div><h2 className="op-consulta-nome">{r.produto.codigo}</h2><p className="muted">{r.produto.descricao}</p></div>
            <div className="op-consulta-total"><b>{tot}</b><small>un. na empresa</small></div>
          </div>
          <h3 className="sec">Onde está</h3>
          <TabelaSaldo linhas={r.saldo} />
          <h3 className="sec">Pedidos em aberto deste produto</h3>
          {!r.pedidos.length ? <div className="vazio">Nenhum pedido em aberto pede este produto.</div> : (
            <div className="tabela-rolagem"><table className="tabela"><thead><tr><th>Pedido</th><th>Cliente</th><th className="num">Pedido</th><th className="num">Recebido</th><th className="num">Já saiu</th></tr></thead>
              <tbody>{r.pedidos.map((p) => <tr key={p.pedido_item_id}><td><Link to={`/pedidos/${p.pedido_id}`}>{p.numero_origem}</Link></td><td>{p.cliente} <span className="muted">({p.rua || 'sem rua'})</span></td><td className="num">{p.qtd_pedida}</td><td className="num">{p.recebido}</td><td className="num">{p.expedido}</td></tr>)}</tbody></table></div>
          )}
        </div>
      )}
    </div>
  );
}
