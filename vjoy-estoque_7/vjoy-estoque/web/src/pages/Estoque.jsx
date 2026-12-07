import { useState, useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import { AjusteModal } from './Sobras.jsx';
import { get, qs } from '../api.js';
import { Cabecalho, Campo, Carregando, ErroBox, Vazio, useCarregar } from '../components/ui.jsx';
import { useAtualizacao } from '../realtime.js';
import { baixarCSV } from '../util.js';

const n = (x) => Number(x || 0).toLocaleString('pt-BR');
// situação física da peça, em palavras simples + cor do chip
const SITUACAO = {
  ESTOQUE: ['Guardado na rua', 'azul'],
  SEPARADO: ['Separado', 'amarelo'],
  DOCA: ['Na doca', 'amarelo'],
  CONFERIDO: ['Conferido', 'verde'],
  EXPEDIDO: ['Já saiu', ''],
};
const FILTRO_PADRAO = { busca: '', produto: '', rua: '', pedido: '', cliente_id: '', tipo: '' };

export default function Estoque() {
  const [sp] = useSearchParams();
  const { pode } = useAuth();
  const [aj, setAj] = useState(null);
  const [f, setF] = useState({ status: sp.get('status') || 'ESTOQUE', busca: '', produto: '', rua: '', pedido: '', cliente_id: '', tipo: '' });
  const [visao, setVisao] = useState('tabela');
  const clientes = useCarregar(() => get('/clientes'), []);
  const { dados, carregando, erro, recarregar } = useCarregar(() => get('/estoque' + qs(f)), [JSON.stringify(f)]);
  useAtualizacao(() => recarregar(true), undefined, 30000); // lista grande: no máximo a cada 30 s durante bipagens
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const total = dados?.reduce((s, r) => s + r.qtd, 0) || 0;
  const nProdutos = useMemo(() => new Set((dados || []).map((r) => r.codigo)).size, [dados]);
  const filtrado = Object.keys(FILTRO_PADRAO).some((k) => f[k]) || f.status !== 'ESTOQUE';
  const limpar = () => setF({ ...FILTRO_PADRAO, status: 'ESTOQUE' });

  const arvore = useMemo(() => {
    const m = new Map();
    for (const r of dados || []) {
      const rua = r.rua || 'SEM RUA';
      if (!m.has(rua)) m.set(rua, new Map());
      const c = m.get(rua);
      if (!c.has(r.cliente)) c.set(r.cliente, []);
      c.get(r.cliente).push(r);
    }
    return m;
  }, [dados]);

  return (
    <div className="pagina ac-pagina">
      <Cabecalho icone="📦" titulo="Estoque atual"
        descricao="Quanto tem de cada produto no depósito, de qual cliente, em qual rua e se já está reservado para algum pedido."
        acoes={<>
          <div className="seg" role="group" aria-label="Como mostrar">
            <button className={visao === 'tabela' ? 'ativo' : ''} onClick={() => setVisao('tabela')}>☰ Lista</button>
            <button className={visao === 'rua' ? 'ativo' : ''} onClick={() => setVisao('rua')}>📍 Por rua</button>
          </div>
          <button className="btn btn-leve" disabled={!dados?.length} onClick={() => baixarCSV('estoque.csv', dados, [['rua', 'Rua'], ['cliente', 'Cliente'], ['codigo', 'Código'], ['descricao', 'Produto'], ['item', 'Pedido/Item'], ['status', 'Situação'], ['qtd', 'Quantidade']])}>⬇ Baixar planilha</button>
        </>} />

      <div className="filtros ac-filtros-estoque">
        <Campo rotulo="Código ou etiqueta"><input placeholder="🔎 Bipe ou digite o código" value={f.busca} onChange={set('busca')} /></Campo>
        <Campo rotulo="Cliente">
          <select value={f.cliente_id} onChange={set('cliente_id')}><option value="">Todos os clientes</option>{clientes.dados?.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select>
        </Campo>
        <Campo rotulo="Descrição do produto"><input placeholder="Ex.: BAU PLUS" value={f.produto} onChange={set('produto')} /></Campo>
        <Campo rotulo="Rua" className="ac-meio"><input placeholder="Ex.: A01" value={f.rua} onChange={set('rua')} /></Campo>
        <Campo rotulo="Nº do pedido" className="ac-meio"><input placeholder="Ex.: 12345" value={f.pedido} onChange={set('pedido')} /></Campo>
        <Campo rotulo="Onde a peça está">
          <select value={f.status} onChange={set('status')}>
            <option value="ESTOQUE">Guardada na rua (estoque)</option>
            <option value="SEPARADO">Separada — já tirada da rua</option>
            <option value="DOCA">Na doca — área de expedição</option>
            <option value="CONFERIDO">Conferida — pronta para sair</option>
            <option value="TODOS">Tudo que está na empresa</option>
          </select>
        </Campo>
        <Campo rotulo="Reservada para pedido?">
          <select value={f.tipo} onChange={set('tipo')}>
            <option value="">Todas as peças</option>
            <option value="pedido">Só as reservadas para um pedido</option>
            <option value="sobra">Só sobras (sem pedido)</option>
          </select>
        </Campo>
      </div>

      <div className="filtros-resumo">
        <span><b>{n(nProdutos)}</b> produto(s) · <b>{n(total)}</b> peça(s) · {n(dados?.length)} linha(s)</span>
        {filtrado && <button className="btn btn-leve btn-p" onClick={limpar}>✕ Limpar filtros</button>}
      </div>
      <ErroBox erro={erro} />

      {carregando && !dados ? <Carregando /> : !dados?.length ? (
        <Vazio icone="📦" titulo={filtrado ? 'Nada encontrado com esses filtros' : 'Nenhuma peça no estoque'}
          acao={filtrado ? <button className="btn btn-leve" onClick={limpar}>Limpar filtros</button> : pode('entrada') ? <Link className="btn btn-primario" to="/entrada">Registrar entrada</Link> : null}>
          {filtrado ? 'Tente mudar ou limpar os filtros acima.' : 'As peças aparecem aqui depois que são registradas na tela Entrada.'}
        </Vazio>
      ) : visao === 'tabela' ? (
        <div className="tabela-rolagem">
          <table className="tabela">
            <thead><tr><th>Rua</th><th>Cliente</th><th>Produto</th><th>Pedido</th><th>Situação</th><th className="num">Peças</th>{pode('ajuste') && <th></th>}</tr></thead>
            <tbody>
              {dados.map((s, i) => {
                const [st, cor] = SITUACAO[s.status] || [s.status, ''];
                return (
                  <tr key={i}>
                    <td>{s.rua ? <span className="chip">📍 {s.rua}</span> : <span className="muted pequeno">sem rua</span>}</td>
                    <td>{s.cliente}</td>
                    <td><b>{s.codigo}</b><div className="muted pequeno">{s.descricao}</div></td>
                    <td>{s.pedido ? <Link to={`/pedidos/${s.pedido_id}`}>{s.item}</Link> : null} {s.sobra ? <span className="chip amarelo">sobra</span> : !s.pedido && <span className="muted pequeno">livre</span>}</td>
                    <td><span className={'chip ' + cor}>{st}</span></td>
                    <td className="num"><b>{n(s.qtd)}</b></td>
                    {pode('ajuste') && <td>{s.status === 'ESTOQUE' && <button className="btn btn-leve btn-p" onClick={() => setAj(s)}>Ajustar</button>}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="ac-arvore">
          {[...arvore].map(([rua, clis]) => (
            <details key={rua} className="ac-rua" open>
              <summary><span className="chip azul">📍 {rua === 'SEM RUA' ? 'Sem rua definida' : 'Rua ' + rua}</span><span className="ac-rua-total">{n([...clis.values()].flat().reduce((s, r) => s + r.qtd, 0))} peças</span></summary>
              {[...clis].map(([cli, linhas]) => (
                <details key={cli} className="ac-cli" open>
                  <summary><b>{cli}</b><span className="muted">{n(linhas.reduce((s, r) => s + r.qtd, 0))} peças</span></summary>
                  <ul className="ac-prods">{linhas.map((l, i) => (
                    <li key={i}>
                      <span className="ac-prod-txt"><b>{l.codigo}</b> <span className="muted pequeno">{l.descricao}</span>
                        <span className="pequeno"> · {l.item ? <Link to={`/pedidos/${l.pedido_id}`}>pedido {l.item}</Link> : <span className="chip amarelo">sobra / livre</span>}</span></span>
                      <b className="ac-qtd">{n(l.qtd)}</b>
                    </li>))}</ul>
                </details>
              ))}
            </details>
          ))}
        </div>
      )}
      {aj && <AjusteModal b={aj} onFechar={() => { setAj(null); recarregar(true); }} />}
    </div>
  );
}
