import { useParams, useNavigate, Link } from 'react-router-dom';
import { get, post } from '../api.js';
import { Ajuda, Badge, Cabecalho, Cartao, Carregando, ErroBox, Kpi, Progresso, Vazio, useCarregar, useDialog, useToast } from '../components/ui.jsx';
import { useAtualizacao } from '../realtime.js';
import { useAuth } from '../auth.jsx';
import { fmtDia, fmtDataHora } from '../util.js';
import { useExpedir } from './Conferencia.jsx';

export default function PedidoDetalhe() {
  const { id } = useParams();
  const nav = useNavigate();
  const { pode } = useAuth();
  const toast = useToast();
  const dialog = useDialog();
  const expedir = useExpedir();
  const { dados: p, carregando, erro, recarregar } = useCarregar(() => get('/pedidos/' + id), [id]);
  useAtualizacao(() => recarregar(true));
  if (carregando && !p) return <Carregando />;
  if (erro && !p) return (
    <div className="pagina ac-pagina">
      <Cabecalho icone="📋" titulo="Pedido" voltar={{ para: '/pedidos', texto: 'Voltar para Pedidos' }} />
      <ErroBox erro={erro} />
      <Vazio icone="📋" titulo="Não foi possível abrir este pedido" acao={<Link className="btn btn-leve" to="/pedidos">Ver lista de pedidos</Link>}>Ele pode ter sido removido ou o endereço está errado.</Vazio>
    </div>
  );

  const separar = async () => { try { const s = await post(`/pedidos/${id}/separacao`); nav('/separacao/' + s.id); } catch (e) { toast(e.message, 'ERRO'); } };
  const conferir = async () => { try { const c = await post(`/pedidos/${id}/conferencia`); nav('/conferencia/' + c.id); } catch (e) { toast(e.message, 'ERRO'); } };
  const cancelar = async () => {
    const resp = await dialog({ titulo: 'Cancelar pedido?', tom: 'erro', mensagem: 'O pedido deixa de receber entradas. O que já está em estoque vira sobra.', confirmar: 'Cancelar pedido', cancelar: 'Voltar', campo: { rotulo: 'Motivo do cancelamento', minimo: 3 } });
    const motivo = resp?.texto;
    if (!motivo) return;
    try { await post(`/pedidos/${id}/cancelar`, { motivo }); recarregar(); } catch (e) { toast(e.message, 'ERRO'); }
  };
  const podeSeparar = pode('separacao') && ['PRONTO', 'RECEBENDO', 'EM_SEPARACAO', 'EXPEDIDO_PARCIAL'].includes(p.status) && p.em_estoque + p.separado > 0;
  const podeConferir = pode('conferencia') && ['NA_DOCA', 'EM_CONFERENCIA'].includes(p.status);
  const podeExpedir = pode('expedicao') && p.status === 'CONFERIDO';

  const n = (x) => Number(x || 0).toLocaleString('pt-BR');
  const excedente = Math.max(0, p.recebido - p.pedida);
  const vaz = (t) => <div className="vazio ac-vazio-p">{t}</div>;
  return (
    <div className="pagina ac-pagina">
      <Cabecalho icone="📋" titulo={<>Pedido {p.numero} <Badge status={p.status} /></>}
        descricao={`${p.clientes} · emitido em ${fmtDia(p.emissao)}. Acompanhe cada peça: entrou no estoque, foi separada, conferida e saiu.`}
        voltar={{ para: '/pedidos', texto: 'Voltar para Pedidos' }}
        acoes={<>
          {podeSeparar && <button className="btn btn-primario" onClick={separar}>🧺 {p.separacao_aberta ? 'Continuar separação' : 'Separar'}</button>}
          {podeConferir && <button className="btn btn-primario" onClick={conferir}>✅ Conferir</button>}
          {podeExpedir && <button className="btn btn-sucesso" onClick={() => expedir(p, () => recarregar())}>🚚 Registrar saída</button>}
          {pode('saida') && !p.cancelado && <Link className="btn btn-leve" to={`/carregamento?pedido=${encodeURIComponent(p.numero)}`}>🚛 Carregar no caminhão</Link>}
          {pode('gestao') && <Link className="btn btn-leve" to={`/rastreio?pedido=${p.numero}`}>🧭 Rastrear</Link>}
          {pode('gestao') && !p.cancelado && p.status !== 'EXPEDIDO' && <button className="btn btn-leve" onClick={cancelar}>Cancelar</button>}
        </>} />

      <Ajuda id="pedido-detalhe" titulo="O que significa cada etapa" passos={[
        'Entrou: peças que chegaram da fábrica e foram registradas no estoque.',
        'Na rua: guardadas no depósito, na rua do cliente.',
        'Separado: tiradas da rua para este pedido. Doca: levadas para a área de expedição.',
        'Conferido: checadas antes de sair. Saiu: já foram entregues.',
      ]}>Excedente = entrou mais do que o pedido precisava (vira sobra).</Ajuda>

      <div className="kpis2">
        <Kpi icone="🧾" rotulo="Pedido" valor={n(p.pedida)} dica="peças que o pedido precisa" tom="azul" />
        <Kpi icone="📥" rotulo="Entrou" valor={n(p.recebido)} dica={`${p.pedida ? Math.min(100, Math.round((p.recebido / p.pedida) * 100)) : 0}% do pedido`} tom="roxo" />
        <Kpi icone="📍" rotulo="Na rua" valor={n(p.em_estoque)} dica="guardadas no depósito" />
        <Kpi icone="🧺" rotulo="Separado / doca" valor={n(p.separado + p.na_doca)} dica="já tiradas da rua" tom="amarelo" />
        <Kpi icone="✅" rotulo="Conferido" valor={n(p.conferido)} dica="checado, pronto para sair" tom="verde" />
        <Kpi icone="🚚" rotulo="Saiu" valor={n(p.expedido)} dica="já entregue" tom="verde" />
        {excedente > 0 && <Kpi icone="⚠️" rotulo="Excedente" valor={n(excedente)} dica="entrou a mais que o pedido" tom="laranja" />}
      </div>

      <Cartao semPadding titulo="Itens do pedido" descricao="Linhas em amarelo já saíram por completo mas ainda têm peças no depósito (sobra).">
        <div className="tabela-rolagem sem-borda">
          <table className="tabela">
            <thead><tr><th>Item</th><th>Produto</th><th>Cliente / Rua</th><th className="num">Pedido</th><th>Entrou</th><th className="num">Na rua</th><th className="num">Separado</th><th className="num">Doca</th><th className="num">Conferido</th><th className="num">Saiu</th><th className="num">Ainda aqui</th></tr></thead>
          <tbody>
            {p.itens.map((i) => {
              const saldo = i.em_estoque + i.separado + i.na_doca + i.conferido;
              const sobra = i.expedido >= i.qtd_pedida && saldo > 0;
              return (
                <tr key={i.pedido_item_id} className={sobra ? 'ac-linha-alerta' : i.expedido >= i.qtd_pedida ? 'ac-linha-ok' : ''}>
                  <td className="pequeno">{i.numero_origem}{i.possivel_duplicidade && <span className="chip amarelo" title="Possível duplicidade na importação">repetido?</span>}</td>
                  <td><b>{i.codigo}</b><div className="muted pequeno">{i.descricao}</div></td>
                  <td>{i.cliente}<div className="pequeno">{i.rua ? <span className="chip">📍 {i.rua}</span> : <span className="muted">sem rua</span>}</div></td>
                  <td className="num">{n(i.qtd_pedida)}</td>
                  <td style={{ minWidth: 100 }}><span className="pequeno">{n(i.recebido)} de {n(i.qtd_pedida)}{i.vinculado ? ` (${i.vinculado} de sobra)` : ''}</span><Progresso feito={i.recebido} total={i.qtd_pedida} /></td>
                  <td className="num">{n(i.em_estoque)}</td><td className="num">{n(i.separado)}</td><td className="num">{n(i.na_doca)}</td><td className="num">{n(i.conferido)}</td><td className="num">{n(i.expedido)}</td>
                  <td className="num">{saldo ? <b className={sobra ? 'txt-alerta' : ''}>{n(saldo)}{sobra ? ' ⚠️' : ''}</b> : 0}</td>
                </tr>
              );
            })}
          </tbody>
          </table>
        </div>
      </Cartao>

      <div className="grade-2">
        <Cartao titulo="🧺 Separações" descricao="Quando as peças foram tiradas das ruas e por quem.">
          {p.separacoes.length ? <div className="ac-hist">{p.separacoes.map((s) => <div key={s.id} className="ac-hist-item"><b>#{s.id}</b> <span className="chip">{s.status}</span><div className="muted pequeno">{s.usuario} · {fmtDataHora(s.iniciado_em)}{s.finalizado_em && ` → ${fmtDataHora(s.finalizado_em)} (${s.finalizado_por_nome})`}</div></div>)}</div> : vaz('Nenhuma separação ainda.')}
        </Cartao>
        <Cartao titulo="✅ Conferências" descricao="Checagens feitas na doca antes de sair.">
          {p.conferencias.length ? <div className="ac-hist">{p.conferencias.map((c) => <div key={c.id} className={'ac-hist-item' + (c.divergencias ? ' alerta' : '')}><b>#{c.id}</b> <span className="chip">{c.status}</span>{c.divergencias ? <span className="chip amarelo">{c.divergencias} divergência(s)</span> : <span className="chip verde">sem divergência</span>}<div className="muted pequeno">{c.usuario} · {fmtDataHora(c.iniciado_em)}{c.parcial ? ' · parcial, autorizada por ' + c.autorizado_por_nome : ''}</div></div>)}</div> : vaz('Nenhuma conferência ainda.')}
        </Cartao>
        <Cartao titulo="🚚 Saídas" descricao="Quando as peças saíram da empresa.">
          {p.expedicoes.length ? <div className="ac-hist">{p.expedicoes.map((e) => <div key={e.id} className="ac-hist-item"><b>{n(e.quantidade)} peças</b><div className="muted pequeno">{e.usuario} · {fmtDataHora(e.criado_em)}</div></div>)}</div> : vaz('Nenhuma saída ainda.')}
        </Cartao>
      </div>
    </div>
  );
}
