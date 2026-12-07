import { useState } from 'react';
import { get, post, put } from '../api.js';
import { Carregando, Modal, useCarregar, useToast, Cabecalho, Cartao, Campo, Vazio } from '../components/ui.jsx';
import { PERFIS, fmtData } from '../util.js';

// o que cada perfil pode fazer, em linguagem simples (só texto de tela)
const PODE = {
  ADMIN: { ic: '🛡️', tom: 'azul', faz: 'Pode tudo, inclusive cadastrar usuários e trocar senhas.' },
  ESTOQUE: { ic: '📥', tom: 'verde', faz: 'Dá entrada nos produtos que chegam, faz carregamento e saída por pedido, consulta o estoque.' },
  EXPEDICAO: { ic: '🧺', tom: 'amarelo', faz: 'Separa os pedidos nas ruas, faz carregamento e saída por pedido, consulta o estoque. Monta rotas, acompanha a frota e pode usar a tela Minha viagem.' },
  CONFERENCIA: { ic: '✅', tom: 'verde', faz: 'Confere na doca o que foi separado e libera a expedição; também faz carregamento e saída.' },
  GESTAO: { ic: '📊', tom: 'azul', faz: 'Vê painel e relatórios, importa pedidos, cuida de clientes, ruas e produtos, faz ajustes e autoriza divergências. Monta rotas e acompanha a frota.' },
  MOTORISTA: { ic: '🚚', tom: 'amarelo', faz: 'Só a tela Minha viagem: vê a rota do dia, abre a navegação, confirma as entregas e envia a localização do caminhão.' },
};
const DESC = { ADMIN: 'Acesso total', ESTOQUE: 'Entrada e movimentação', EXPEDICAO: 'Separação', CONFERENCIA: 'Conferência e saída', GESTAO: 'Dashboard, relatórios, análise, importação, ajustes, cadastros', MOTORISTA: 'Rota do dia e entregas' };

export default function Usuarios() {
  const toast = useToast();
  const { dados, carregando, recarregar } = useCarregar(() => get('/usuarios'), []);
  const [edit, setEdit] = useState(null);
  const salvar = async (f) => {
    try {
      if (f.id) await put('/usuarios/' + f.id, { nome: f.nome, perfil: f.perfil, ativo: f.ativo, senha: f.senha || undefined });
      else await post('/usuarios', f);
      toast('Usuário salvo'); setEdit(null); recarregar(true);
    } catch (e) { toast(e.message, 'ERRO'); }
  };
  const lista = dados || [];
  const ativos = lista.filter((u) => u.ativo).length;
  return (
    <div className="pagina">
      <Cabecalho icone="👥" titulo="Usuários"
        descricao="Quem pode entrar no sistema e o que cada pessoa pode fazer. O perfil escolhido define quais telas aparecem para ela."
        acoes={<button className="btn btn-primario" onClick={() => setEdit({ nome: '', login: '', senha: '', perfil: 'ESTOQUE', ativo: true })}>+ Novo usuário</button>} />

      <Cartao titulo="O que cada perfil pode fazer" descricao="Escolha o perfil de acordo com o trabalho da pessoa. Dá para trocar depois em “Editar”.">
        <div className="cad-perfis">
          {Object.keys(PODE).map((k) => (
            <div key={k} className="cad-perfil">
              <span className="cad-perfil-ic" aria-hidden>{PODE[k].ic}</span>
              <div><b>{PERFIS[k]}</b><p>{PODE[k].faz}</p></div>
            </div>
          ))}
        </div>
      </Cartao>

      <Cartao titulo="Pessoas cadastradas" descricao={dados ? `${lista.length} usuário(s) · ${ativos} ativo(s). Usuário inativo não consegue entrar.` : null} semPadding>
        {carregando ? <Carregando /> : !lista.length ? (
          <Vazio icone="👥" titulo="Nenhum usuário cadastrado" acao={<button className="btn btn-primario" onClick={() => setEdit({ nome: '', login: '', senha: '', perfil: 'ESTOQUE', ativo: true })}>+ Novo usuário</button>}>Cadastre cada pessoa que vai usar o sistema, com o perfil do trabalho dela.</Vazio>
        ) : (
          <div className="tabela-rolagem cad-dentro"><table className="tabela"><thead><tr><th>Nome</th><th>Login (para entrar)</th><th>Perfil</th><th>Situação</th><th>Cadastrado em</th><th></th></tr></thead>
            <tbody>{lista.map((u) => <tr key={u.id} className={!u.ativo ? 'muted' : ''}><td><b>{u.nome}</b></td><td><code>{u.login}</code></td><td><span className={'chip ' + (PODE[u.perfil]?.tom || '')}>{PODE[u.perfil]?.ic} {PERFIS[u.perfil]}</span></td><td>{u.ativo ? <span className="chip verde">Ativo</span> : <span className="chip">Inativo</span>}</td><td>{fmtData(u.criado_em)}</td><td><button className="btn btn-leve btn-p" onClick={() => setEdit({ ...u, senha: '' })}>Editar</button></td></tr>)}</tbody></table></div>
        )}
      </Cartao>
      {edit && <UsuarioModal u={edit} onSalvar={salvar} onFechar={() => setEdit(null)} />}
    </div>
  );
}
function UsuarioModal({ u, onSalvar, onFechar }) {
  const [f, setF] = useState(u);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  return (
    <Modal titulo={u.id ? 'Editar ' + u.login : 'Novo usuário'} onFechar={onFechar}
      rodape={<><button className="btn btn-leve" onClick={onFechar}>Cancelar</button><button className="btn btn-primario" onClick={() => onSalvar(f)}>Salvar</button></>}>
      <div className="form">
        <Campo rotulo="Nome da pessoa" dica="aparece no histórico de quem bipou o quê"><input value={f.nome} onChange={set('nome')} autoFocus /></Campo>
        {!u.id && <Campo rotulo="Login" dica="o que a pessoa digita para entrar — sem espaços, ex.: maria"><input value={f.login} onChange={set('login')} autoCapitalize="none" /></Campo>}
        <Campo rotulo={u.id ? 'Nova senha' : 'Senha'} dica={u.id ? 'deixe vazio para manter a senha atual' : 'combine com a pessoa; ela usa junto com o login'}><input type="password" value={f.senha} onChange={set('senha')} autoComplete="new-password" /></Campo>
        <Campo rotulo="Perfil" dica={PODE[f.perfil]?.faz}><select value={f.perfil} onChange={set('perfil')}>{Object.entries(PERFIS).map(([k, v]) => <option key={k} value={k}>{v} — {DESC[k]}</option>)}</select></Campo>
        {u.id && <label className="check-linha"><input type="checkbox" checked={f.ativo} onChange={set('ativo')} /> Pode entrar no sistema (ativo) <span className="muted pequeno">— desmarque quando a pessoa sair da empresa</span></label>}
      </div>
    </Modal>
  );
}
