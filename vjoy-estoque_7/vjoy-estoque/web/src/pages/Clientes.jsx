import { useState } from 'react';
import { Link } from 'react-router-dom';
import { get, post, put } from '../api.js';
import { Carregando, ErroBox, Modal, useCarregar, useToast, useDialog, Cabecalho, Ajuda, Campo, Vazio } from '../components/ui.jsx';

export default function Clientes() {
  const toast = useToast();
  const dialog = useDialog();
  const [busca, setBusca] = useState(''), [filtro, setFiltro] = useState('');
  const { dados, carregando, erro, recarregar } = useCarregar(() => get('/clientes'), []);
  const ruas = useCarregar(() => get('/localizacoes'), []);
  const [edit, setEdit] = useState(null);
  const lista = (dados || []).filter((c) => (!busca || (c.nome + c.codigo + (c.aliases || []).join(' ')).toUpperCase().includes(busca.toUpperCase())) && (filtro !== 'semrua' || !c.localizacao_id));
  const semRua = (dados || []).filter((c) => !c.localizacao_id).length;

  const mudarRua = async (c, localizacao_id) => {
    try {
      await put(`/clientes/${c.id}`, { localizacao_id: localizacao_id ? +localizacao_id : null });
      toast(`${c.nome} → ${ruas.dados.find((r) => r.id === +localizacao_id)?.codigo || 'sem rua'}`);
      if (c.unidades > 0) {
        const ok = await dialog({ titulo: 'Transferir estoque?', mensagem: `${c.nome} tem ${c.unidades} un. registradas na rua anterior. Registrar a transferência para a nova rua? (Mova os produtos fisicamente.)`, confirmar: 'Transferir', cancelar: 'Não agora' });
        if (ok) await post(`/clientes/${c.id}/transferir`, { localizacao_origem_id: c.localizacao_id });
      }
      recarregar(true);
    } catch (e) { toast(e.message, 'ERRO'); }
  };
  const transferir = async (c, f) => {
    try { const r = await post(`/clientes/${c.id}/transferir`, { localizacao_origem_id: f.localizacao_id }); toast(`${r.unidades} un. transferidas para ${c.rua}`); recarregar(true); } catch (e) { toast(e.message, 'ERRO'); }
  };

  const total = (dados || []).length;
  return (
    <div className="pagina">
      <Cabecalho icone="🏷️" titulo="Clientes"
        descricao="Cada cliente tem uma rua no depósito, onde ficam guardados os produtos dele. Aqui você cadastra clientes, troca a rua e junta nomes diferentes do mesmo cliente."
        acoes={<><Link className="btn btn-leve" to="/etiquetas">🖨️ Etiquetas</Link><button className="btn btn-primario" onClick={() => setEdit({})}>+ Novo cliente</button></>} />
      <Ajuda id="clientes" passos={[
        'Clientes novos aparecem sozinhos quando você importa pedidos. Use “+ Novo cliente” só para cadastrar à mão.',
        'Escolha a rua de cada cliente na coluna “Rua”. A rua é opcional: quando existe, a tela de Entrada mostra onde guardar os produtos desse cliente.',
        'Se o arquivo da fábrica escreve o nome do cliente de outro jeito, abra “Editar” e adicione esse nome como apelido.',
      ]}>Trocou a rua de um cliente que já tem produtos guardados? O sistema pergunta se deve registrar a transferência — lembre de mover as peças fisicamente.</Ajuda>
      {semRua > 0 && <div className="cad-aviso-rua">📍 <b>{semRua} cliente(s) sem rua definida.</b> A rua é opcional, mas ajuda: na Entrada, a tela mostra onde guardar os produtos. Escolha na coluna “Rua” da tabela.</div>}
      <div className="filtros">
        <Campo rotulo="Buscar cliente">
          <input className="busca" placeholder="Nome, código ou apelido" value={busca} onChange={(e) => setBusca(e.target.value)} />
        </Campo>
        <Campo rotulo="Mostrar">
          <select value={filtro} onChange={(e) => setFiltro(e.target.value)}><option value="">Todos os clientes</option><option value="semrua">Só os que estão sem rua</option></select>
        </Campo>
      </div>
      {dados && <div className="filtros-resumo"><span>Mostrando <b>{lista.length}</b> de {total} cliente(s)</span>{semRua > 0 && <span className="chip amarelo">⚠️ {semRua} sem rua</span>}</div>}
      <ErroBox erro={erro} />
      {carregando && !dados ? <Carregando /> : !lista.length ? (
        total ? <Vazio icone="🔍" titulo="Nenhum cliente encontrado" acao={<button className="btn btn-leve" onClick={() => { setBusca(''); setFiltro(''); }}>Limpar busca</button>}>Tente outro nome ou código, ou mostre todos os clientes.</Vazio>
          : <Vazio icone="🏷️" titulo="Nenhum cliente cadastrado ainda" acao={<Link className="btn btn-primario" to="/importar">Importar pedidos</Link>}>Os clientes são criados quando você importa o arquivo de pedidos da fábrica. Você também pode usar “+ Novo cliente”.</Vazio>
      ) : (
        <div className="tabela-rolagem">
          <table className="tabela cad-tabela">
            <thead><tr><th>Cliente</th><th>Rua</th><th className="num">Peças guardadas</th><th>Código da etiqueta</th><th>Situação</th><th></th></tr></thead>
            <tbody>
              {lista.map((c) => (
                <tr key={c.id} className={!c.localizacao_id ? 'linha-alerta' : ''}>
                  <td className="cad-col-nome"><Link to={`/pedidos-mensais/${c.id}`}>{c.nome}</Link>{c.aliases?.filter((a) => a !== c.nome).length > 0 && <div className="pequeno muted">também chamado de: {c.aliases.filter((a) => a !== c.nome).join(', ')}</div>}
                    {c.fora_da_rua?.map((f) => <div key={f.localizacao_id} className="pequeno txt-alerta cad-fora">⚠️ {f.qtd} un. ainda em {f.rua || 'sem rua'} <button className="btn btn-leve btn-p" onClick={() => transferir(c, f)}>Transferir p/ {c.rua}</button></div>)}
                  </td>
                  <td><select aria-label={'Rua de ' + c.nome} className="cad-sel-rua" value={c.localizacao_id || ''} onChange={(e) => mudarRua(c, e.target.value)}><option value="">— sem rua —</option>{ruas.dados?.map((r) => <option key={r.id} value={r.id}>{r.codigo}</option>)}</select></td>
                  <td className="num">{c.unidades}</td>
                  <td><b>{c.codigo}</b>{c.codigo_barras !== c.codigo && <div className="pequeno muted">barras: {c.codigo_barras}</div>}</td>
                  <td>{c.status === 'ATIVO' ? <span className="chip verde">Ativo</span> : c.status === 'INATIVO' ? <span className="chip">Inativo</span> : <span className="chip">{c.status}</span>}</td>
                  <td><button className="btn btn-leve btn-p" onClick={() => setEdit(c)}>Editar</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && <ClienteModal c={edit} ruas={ruas.dados || []} onFechar={(ok) => { setEdit(null); if (ok) recarregar(true); }} />}
    </div>
  );
}

function ClienteModal({ c, ruas, onFechar }) {
  const toast = useToast();
  const novo = !c.id;
  const [f, setF] = useState({ nome: c.nome || '', codigo: c.codigo || '', codigo_barras: c.codigo_barras || '', localizacao_id: c.localizacao_id || '', status: c.status || 'ATIVO' });
  const [alias, setAlias] = useState('');
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const salvar = async () => {
    try {
      if (novo) await post('/clientes', { ...f, localizacao_id: f.localizacao_id || null });
      else await put(`/clientes/${c.id}`, { nome: f.nome, codigo_barras: f.codigo_barras, status: f.status });
      if (!novo && alias) await post(`/clientes/${c.id}/aliases`, { nome: alias });
      toast('Cliente salvo'); onFechar(true);
    } catch (e) { toast(e.message, 'ERRO'); }
  };
  return (
    <Modal titulo={novo ? 'Novo cliente' : 'Editar cliente ' + c.codigo} onFechar={() => onFechar(false)}
      rodape={<><button className="btn btn-leve" onClick={() => onFechar(false)}>Cancelar</button><button className="btn btn-primario" disabled={!f.nome} onClick={salvar}>Salvar</button></>}>
      <div className="form">
        <Campo rotulo="Nome do cliente" dica="como aparece no arquivo de pedidos da fábrica"><input id="cliente-form-nome" value={f.nome} onChange={set('nome')} autoFocus /></Campo>
        {novo && <Campo rotulo="Código" dica="deixe vazio para o sistema criar sozinho (ex.: CLI0001)"><input value={f.codigo} onChange={set('codigo')} placeholder="CLI0001" /></Campo>}
        <Campo rotulo="Código de barras da etiqueta" dica="deixe vazio para usar o mesmo código do cliente"><input value={f.codigo_barras} onChange={set('codigo_barras')} /></Campo>
        {novo && <Campo rotulo="Rua do depósito" dica="onde os produtos deste cliente ficam guardados (opcional — na Entrada, a tela mostra essa rua)"><select value={f.localizacao_id} onChange={set('localizacao_id')}><option value="">— sem rua —</option>{ruas.map((r) => <option key={r.id} value={r.id}>{r.codigo}</option>)}</select></Campo>}
        {!novo && <Campo rotulo="Situação" dica="cliente inativo não aparece para novas operações"><select value={f.status} onChange={set('status')}><option value="ATIVO">Ativo</option><option value="INATIVO">Inativo</option></select></Campo>}
        {!novo && <Campo rotulo="Adicionar apelido (outro nome do mesmo cliente)" dica="se o arquivo de pedidos escrever este cliente de outro jeito, coloque aqui. Nas próximas importações ele será reconhecido."><input value={alias} onChange={(e) => setAlias(e.target.value)} placeholder="ex.: KINGSTAR COLCHOES" /></Campo>}
        {!novo && <p className="muted pequeno">Para trocar a rua, use a coluna “Rua” na lista de clientes.</p>}
      </div>
    </Modal>
  );
}
