import { useState } from 'react';
import { Link } from 'react-router-dom';
import { get, qs } from '../api.js';
import { Badge, Cabecalho, Campo, Carregando, ErroBox, Progresso, Vazio, useCarregar } from '../components/ui.jsx';
import { useAtualizacao } from '../realtime.js';
import { useAuth } from '../auth.jsx';
import { STATUS, fmtDia, baixarCSV } from '../util.js';

const n = (x) => Number(x || 0).toLocaleString('pt-BR');

export default function Pedidos() {
  const { pode } = useAuth();
  const [busca, setBusca] = useState(''), [status, setStatus] = useState(''), [etapa, setEtapa] = useState('abertos');
  const { dados, carregando, erro, recarregar } = useCarregar(() => get('/pedidos' + qs({ busca, status, etapa: status ? '' : etapa })), [busca, status, etapa]);
  useAtualizacao(() => recarregar(true));
  const [lim, setLim] = useState(60);
  const filtrado = !!busca || !!status || etapa !== 'abertos';
  const limpar = () => { setBusca(''); setStatus(''); setEtapa('abertos'); };
  const pecas = (dados || []).reduce((s, p) => s + (+p.pedida || 0), 0);
  return (
    <div className="pagina ac-pagina">
      <Cabecalho icone="📋" titulo="Pedidos"
        descricao="Pedidos importados do sistema da fábrica e em que etapa está cada um: recebendo, separando, na doca, conferido ou já saiu."
        acoes={<>
          {pode('importar') && <Link className="btn btn-primario" to="/importar">📤 Importar pedidos</Link>}
          <button className="btn btn-leve" disabled={!dados?.length} onClick={() => baixarCSV('pedidos.csv', dados, [['numero', 'Pedido'], ['clientes', 'Cliente'], ['ruas', 'Rua'], ['emissao', 'Emissão'], ['status', 'Status'], ['pedida', 'Necessidade'], ['recebido', 'Recebido'], ['expedido', 'Expedido']])}>⬇ Baixar planilha</button>
        </>} />
      <div className="filtros">
        <Campo rotulo="Buscar" className="ac-campo-largo"><input placeholder="🔎 Nº do pedido, cliente ou código do produto" value={busca} onChange={(e) => setBusca(e.target.value)} /></Campo>
        <Campo rotulo="Quais pedidos" dica={status ? 'desligado: você escolheu uma etapa' : undefined}>
          <select value={etapa} onChange={(e) => setEtapa(e.target.value)} disabled={!!status}><option value="abertos">Só os que ainda não saíram</option><option value="">Todos, inclusive já entregues</option></select>
        </Campo>
        <Campo rotulo="Etapa">
          <select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Qualquer etapa</option>{Object.entries(STATUS).map(([k, [t]]) => <option key={k} value={k}>{t}</option>)}</select>
        </Campo>
      </div>
      <div className="filtros-resumo">
        <span><b>{n(dados?.length)}</b> pedido(s) · <b>{n(pecas)}</b> peça(s) pedidas</span>
        {filtrado && <button className="btn btn-leve btn-p" onClick={limpar}>✕ Limpar filtros</button>}
      </div>
      <ErroBox erro={erro} />
      {carregando && !dados ? <Carregando /> : !dados?.length ? (
        <Vazio icone="📋" titulo={filtrado ? 'Nenhum pedido com esses filtros' : 'Nenhum pedido em aberto'}
          acao={filtrado ? <button className="btn btn-leve" onClick={limpar}>Limpar filtros</button> : pode('importar') ? <Link className="btn btn-primario" to="/importar">Importar pedidos</Link> : null}>
          {filtrado ? 'Tente outra busca ou mostre todos os pedidos.' : 'Os pedidos aparecem aqui depois que o arquivo do sistema da fábrica é importado na tela “Importar pedidos”.'}
        </Vazio>
      ) : (
        <>
          <div className="tabela-rolagem">
            <table className="tabela tabela-pedidos">
              <thead><tr><th>Pedido</th><th>Cliente</th><th>Rua</th><th>Emissão</th><th>Etapa</th><th className="num">Peças pedidas</th><th>Já entrou no estoque</th><th className="num">Já saiu</th></tr></thead>
              <tbody>
                {dados.slice(0, lim).map((p) => (
                  <tr key={p.id}>
                    <td><Link to={`/pedidos/${p.id}`}><b>{p.numero}</b></Link>{p.possivel_duplicidade && <span className="chip amarelo" title="Possível duplicidade na importação">repetido?</span>}</td>
                    <td>{p.clientes}</td>
                    <td>{p.ruas || <span className="muted">—</span>}</td>
                    <td>{fmtDia(p.emissao)}</td>
                    <td><Badge status={p.status} /></td>
                    <td className="num">{n(p.pedida)}</td>
                    <td style={{ minWidth: 120 }}><span className="pequeno">{n(p.recebido)} de {n(p.pedida)}</span><Progresso feito={p.recebido} total={p.pedida} /></td>
                    <td className="num">{n(p.expedido)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {dados.length > lim && <button className="btn btn-leve btn-bloco" style={{ marginTop: 10 }} onClick={() => setLim((l) => l + 100)}>Mostrar mais ({dados.length - lim} restantes)</button>}
        </>
      )}
    </div>
  );
}
