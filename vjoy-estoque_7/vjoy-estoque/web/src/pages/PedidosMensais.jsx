import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, get, post } from '../api.js';
import { Ajuda, Cabecalho, Campo, Carregando, Cartao, ErroBox, Kpi, Progresso, useCarregar, useToast, useDialog, Vazio } from '../components/ui.jsx';
import { EscolherCliente } from '../components/EscolherCliente.jsx';
import { useAtualizacao } from '../realtime.js';
import { useAuth } from '../auth.jsx';
import { fmtDataHora } from '../util.js';
import { baixarRomaneio } from './Carregamento.jsx';

const mesAtual = () => new Date().toLocaleDateString('sv-SE').slice(0, 7);
const mesNome = (m) => new Date(m.slice(0, 7) + '-15T12:00:00Z').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });

const n = (x) => Number(x || 0).toLocaleString('pt-BR');
const pctDe = (feito, total) => (total ? Math.min(100, Math.round((feito / total) * 100)) : 0);

function SeletorMes({ mes, onMudar }) {
  const mover = (d) => { const [a, m] = mes.split('-').map(Number); const x = new Date(Date.UTC(a, m - 1 + d, 15)); onMudar(x.toISOString().slice(0, 7)); };
  const ehAtual = mes.slice(0, 7) === mesAtual();
  return (
    <div className="ac-mes" role="group" aria-label="Escolher o mês">
      <span className="ac-mes-rotulo">Mês</span>
      <div className="ac-mes-ctrl">
        <button className="btn btn-leve" onClick={() => mover(-1)} aria-label="Mês anterior">‹</button>
        <b className="ac-mes-nome">{mesNome(mes)}</b>
        <button className="btn btn-leve" onClick={() => mover(1)} aria-label="Próximo mês">›</button>
      </div>
      {ehAtual ? <span className="chip azul">mês atual</span> : <button className="btn btn-leve btn-p" onClick={() => onMudar(mesAtual())}>Voltar para o mês atual</button>}
    </div>
  );
}

export function PedidosMensais() {
  const nav = useNavigate();
  const { pode } = useAuth();
  const [sp, setSp] = useSearchParams();
  const mes = sp.get('mes') || mesAtual();
  const [escolher, setEscolher] = useState(false);
  const clientes = useCarregar(() => get('/clientes'), []);
  const { dados, carregando, erro, recarregar } = useCarregar(() => get('/pedidos-mensais?mes=' + mes), [mes]);
  useAtualizacao(() => recarregar(true));
  const lista = [...(dados?.pedidos || [])].sort((a, b) => b.total_falta - a.total_falta);
  const tot = lista.reduce((s, p) => ({ pedido: s.pedido + p.total_pedido, carregado: s.carregado + p.total_carregado, falta: s.falta + p.total_falta }), { pedido: 0, carregado: 0, falta: 0 });
  return (
    <div className="pagina ac-pagina">
      <Cabecalho icone="🗓️" titulo="Pedidos mensais"
        descricao="O que cada cliente pediu para o mês e quanto já foi carregado nos caminhões. Toque num cliente para ver produto por produto."
        acoes={pode('gestao') && <button className="btn btn-primario" onClick={() => setEscolher((x) => !x)}>{escolher ? '✕ Fechar' : '+ Pedido mensal de um cliente'}</button>} />
      <SeletorMes mes={mes} onMudar={(m) => setSp({ mes: m })} />
      {escolher && (
        <Cartao titulo="Para qual cliente?" descricao="Escolha o cliente para cadastrar ou trocar a lista dele neste mês.">
          <EscolherCliente clientes={(clientes.dados || []).filter((c) => c.status === 'ATIVO')} permitirNovo={false} titulo="ESCOLHA O CLIENTE" onEscolher={(c) => nav(`/pedidos-mensais/${c.id}?mes=${mes}`)} />
        </Cartao>
      )}
      <ErroBox erro={erro} />
      {carregando && !dados ? <Carregando /> : !lista.length ? (
        <Vazio icone="🗓️" titulo={`Nenhum pedido mensal em ${mesNome(mes)}`}
          acao={pode('gestao') && !escolher ? <button className="btn btn-primario" onClick={() => setEscolher(true)}>+ Cadastrar pedido do mês</button> : null}>
          Cadastre a lista do mês de cada cliente (código e quantidade) para acompanhar o que falta entregar.
        </Vazio>
      ) : (
        <>
          <div className="kpis2">
            <Kpi icone="👥" rotulo="Clientes com pedido" valor={n(lista.length)} dica={`em ${mesNome(mes)}`} tom="azul" />
            <Kpi icone="🧾" rotulo="Peças pedidas" valor={n(tot.pedido)} dica="somando todos os clientes" tom="roxo" />
            <Kpi icone="🚛" rotulo="Já carregadas" valor={n(tot.carregado)} dica={`${pctDe(tot.carregado, tot.pedido)}% do total`} tom="verde" />
            <Kpi icone="⏳" rotulo="Faltam entregar" valor={n(tot.falta)} dica="peças ainda não carregadas" tom={tot.falta ? 'laranja' : 'verde'} />
          </div>
          <div className="ac-cards">
            {lista.map((p) => {
              const pct = pctDe(p.total_carregado, p.total_pedido);
              return (
                <Link key={p.id} to={`/pedidos-mensais/${p.cliente_id}?mes=${mes}`} className="ac-card">
                  <div className="ac-card-topo">
                    <b className="ac-card-nome">{p.cliente}</b>
                    <span className={'ac-pct ' + (pct >= 100 ? 'ok' : pct >= 50 ? 'meio' : 'baixo')}>{pct}%</span>
                  </div>
                  <Progresso feito={p.total_carregado} total={p.total_pedido} />
                  <div className="ac-card-linha"><span><b>{n(p.total_carregado)}</b> de {n(p.total_pedido)} peças carregadas</span></div>
                  <div className="ac-card-rodape">
                    {p.total_falta ? <span className="chip vermelho">faltam {n(p.total_falta)}</span> : <span className="chip verde">✓ completo</span>}
                    <span className="chip">{n(p.produtos)} produto(s)</span>
                    {p.total_em_carregamento > 0 && <span className="chip azul">🚛 {n(p.total_em_carregamento)} carregando agora</span>}
                  </div>
                </Link>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

export function PedidoMensalCliente() {
  const { id } = useParams();
  const [sp, setSp] = useSearchParams();
  const mes = sp.get('mes') || mesAtual();
  const toast = useToast();
  const dialog = useDialog();
  const { pode } = useAuth();
  const { dados: d, carregando, erro, recarregar } = useCarregar(() => get(`/pedidos-mensais/cliente/${id}?mes=${mes}`), [id, mes]);
  useAtualizacao(() => recarregar(true));
  const [lista, setLista] = useState(null); // edição: [{codigo, quantidade, descricao, existe}]
  const [arq, setArq] = useState(null), [lendo, setLendo] = useState(false);
  const [novoCod, setNovoCod] = useState(''), [novoQtd, setNovoQtd] = useState('');
  if (carregando && !d) return <Carregando />;
  if (erro && !d) return <div className="pagina ac-pagina"><ErroBox erro={erro} /></div>;

  const pm = d.pedido;
  const editar = () => setLista((pm?.itens || []).filter((i) => !i.fora_do_pedido).map((i) => ({ codigo: i.codigo, quantidade: i.pedido, descricao: i.descricao, existe: true })));
  const lerArquivo = async () => {
    setLendo(true);
    try {
      const f = new FormData(); f.append('arquivo', arq);
      const r = await api('/pedidos-mensais/ler-arquivo', { method: 'POST', form: f });
      setLista(r.itens);
      toast(`${r.itens.length} produtos lidos · ${r.total} peças${r.ignoradas ? ` · ${r.ignoradas} linhas ignoradas` : ''}`);
    } catch (e) { toast(e.message, 'ERRO'); } finally { setLendo(false); }
  };
  const salvar = async () => {
    const ok = await dialog({ titulo: 'Salvar pedido mensal', tom: 'ok', confirmar: 'Salvar',
      mensagem: `${d.cliente.nome} — ${mesNome(mes)}: ${lista.length} produtos, ${lista.reduce((s, i) => s + Number(i.quantidade || 0), 0)} peças.${pm ? ' A lista anterior deste mês será substituída (o que já foi carregado continua contando).' : ''}` });
    if (!ok) return;
    try { await post('/pedidos-mensais', { cliente_id: +id, mes, itens: lista }); toast('Pedido mensal salvo'); setLista(null); recarregar(); } catch (e) { toast(e.message, 'ERRO'); }
  };
  const addLinha = async () => {
    const cod = novoCod.trim().toUpperCase(); const q = Math.trunc(Number(novoQtd));
    if (!cod || !(q > 0)) return;
    let info = null; try { info = await get('/produtos/identificar/' + encodeURIComponent(cod)); } catch {}
    setLista((l) => [...(l || []), { codigo: info?.produto.codigo || cod, quantidade: q, descricao: info?.produto.descricao, existe: !!info }]);
    setNovoCod(''); setNovoQtd('');
  };

  const emEstoque = (pm?.itens || []).reduce((s, i) => s + (i.em_estoque || 0), 0);
  const pct = pm ? pctDe(pm.total_carregado, pm.total_pedido) : 0;
  const situacao = (i) => {
    if (i.fora_do_pedido) return <span className="chip amarelo" title="Foi carregado, mas não está na lista do mês">fora do pedido</span>;
    if (i.falta === 0) return <span className="chip verde">✓ completo</span>;
    if (i.em_estoque >= i.falta) return <span className="chip azul">tem no estoque</span>;
    if (i.em_estoque > 0) return <span className="chip amarelo">estoque não cobre</span>;
    return <span className="chip vermelho">sem estoque</span>;
  };
  const totalLista = (lista || []).reduce((s, i) => s + Number(i.quantidade || 0), 0);

  return (
    <div className="pagina ac-pagina">
      <Cabecalho icone="🗓️" titulo={d.cliente.nome}
        descricao={`Pedido do mês deste cliente: o que ele pediu, o que já subiu no caminhão e o que ainda falta entregar.`}
        voltar={{ para: '/pedidos-mensais?mes=' + mes.slice(0, 7), texto: 'Voltar para Pedidos mensais' }}
        acoes={pode('saida') && <Link className="btn btn-primario" to={"/carregamento?cliente=" + id}>🚛 Carregar caminhão</Link>} />
      <SeletorMes mes={mes} onMudar={(m) => { setLista(null); setSp({ mes: m }); }} />

      {pm && !lista && (
        <>
          <div className="kpis2">
            <Kpi icone="🧾" rotulo="Pedido do mês" valor={n(pm.total_pedido)} dica={`peças em ${pm.itens.filter((i) => !i.fora_do_pedido).length} produto(s)`} tom="azul" />
            <Kpi icone="🚛" rotulo="Carregado" valor={n(pm.total_carregado)} dica={pm.total_em_carregamento ? `+ ${n(pm.total_em_carregamento)} subindo no caminhão agora` : `${pct}% do pedido`} tom="verde" />
            <Kpi icone="⏳" rotulo="Falta entregar" valor={n(pm.total_falta)} dica={pm.total_falta ? 'peças ainda não carregadas' : 'pedido completo 🎉'} tom={pm.total_falta ? 'vermelho' : 'verde'} />
            <Kpi icone="📦" rotulo="Em estoque" valor={n(emEstoque)} dica="peças destes produtos guardadas no depósito" tom="roxo" />
          </div>

          <Cartao semPadding titulo="Produto por produto"
            descricao="Linhas em vermelho ainda têm peças faltando. “Em estoque” mostra se dá para carregar agora."
            acoes={pode('gestao') && <button className="btn btn-leve btn-p" onClick={editar}>✏️ Editar / substituir lista</button>}>
            <div className="ac-progresso-geral">
              <Progresso feito={pm.total_carregado} total={pm.total_pedido} />
              <span className="pequeno"><b>{pct}%</b> carregado · {n(pm.total_carregado)} de {n(pm.total_pedido)} peças</span>
            </div>
            <div className="tabela-rolagem sem-borda"><table className="tabela ac-tabela-mensal">
              <thead><tr><th>Produto</th><th className="num">Falta</th><th className="num">Pedido</th><th className="num">Carregado</th><th className="num">Em estoque</th><th>Situação</th></tr></thead>
              <tbody>{pm.itens.map((i) => (
                <tr key={i.produto_id} className={i.fora_do_pedido ? 'ac-linha-alerta' : i.falta === 0 ? 'ac-linha-ok' : 'ac-linha-falta'}>
                  <td><b>{i.codigo}</b><div className="muted pequeno">{i.descricao}</div></td>
                  <td className="num">{i.falta ? <b className="ac-falta">{n(i.falta)}</b> : <span className="muted">0</span>}</td>
                  <td className="num">{i.pedido ? n(i.pedido) : '—'}</td>
                  <td className="num">{n(i.carregado)}{i.em_carregamento ? <div className="pequeno ac-subindo">+{n(i.em_carregamento)} subindo</div> : ''}</td>
                  <td className="num">{n(i.em_estoque)}</td>
                  <td>{situacao(i)}</td>
                </tr>))}</tbody>
            </table></div>
          </Cartao>
        </>
      )}

      {!pm && !lista && (
        <Vazio icone="🗓️" titulo={`Sem pedido mensal em ${mesNome(mes)}`}>
          {pode('gestao') ? 'Este cliente ainda não tem lista neste mês. Suba a planilha ou digite os produtos no quadro abaixo.' : 'Este cliente ainda não tem lista neste mês. Peça ao escritório para cadastrar.'}
        </Vazio>
      )}

      {pode('gestao') && (!pm || lista) && (
        <Cartao className="ac-upload" titulo={lista ? '✅ Confira a lista antes de salvar' : '📤 Subir lista do mês'}
          descricao={lista ? 'Veja se os códigos e quantidades estão certos. Você pode mudar a quantidade ou tirar uma linha.' : `Mande a lista de ${mesNome(mes)} deste cliente: por planilha ou digitando produto por produto.`}>
          <Ajuda id="pedido-mensal-lista" passos={[
            'Monte uma planilha (Excel .xlsx ou CSV) com duas colunas: Código e Quantidade.',
            'Escolha o arquivo e toque em “Ler arquivo”. Ou digite código e quantidade e toque em “+ Adicionar”.',
            'Confira a lista que aparece embaixo e toque em “Salvar”.',
          ]}>Se já existir lista neste mês, ela é trocada pela nova. O que já foi carregado continua contando.</Ajuda>
          <div className="campo-rotulo">Exemplo de planilha</div>
          <div className="ac-exemplo" aria-label="Exemplo de planilha">
            <div className="ac-exemplo-cab"><span>Código</span><span>Quantidade</span></div>
            <div><span>CBOT088</span><span>500</span></div>
            <div><span>BBK088PPL</span><span>200</span></div>
          </div>
          <div className="ac-upload-grade">
            <div className="ac-upload-op">
              <div className="ac-upload-t">Opção 1 · Planilha</div>
              <Campo rotulo="Arquivo (.xlsx ou .csv)" dica="cabeçalhos repetidos são ignorados">
                <input type="file" accept=".xlsx,.csv,.txt" onChange={(e) => setArq(e.target.files[0])} />
              </Campo>
              <button className="btn btn-primario" disabled={!arq || lendo} onClick={lerArquivo}>{lendo ? 'Lendo…' : 'Ler arquivo'}</button>
            </div>
            <div className="ac-upload-op">
              <div className="ac-upload-t">Opção 2 · Digitar</div>
              <div className="ac-digitar">
                <Campo rotulo="Código"><input placeholder="Ex.: CBOT088" value={novoCod} onChange={(e) => setNovoCod(e.target.value)} /></Campo>
                <Campo rotulo="Quantidade"><input placeholder="Qtd" inputMode="numeric" value={novoQtd} onChange={(e) => setNovoQtd(e.target.value.replace(/\D/g, ''))} onKeyDown={(e) => e.key === 'Enter' && addLinha()} /></Campo>
              </div>
              <button className="btn btn-leve" onClick={addLinha}>+ Adicionar</button>
            </div>
          </div>
          {lista && (
            <>
              <div className="tabela-rolagem"><table className="tabela">
                <thead><tr><th>Código</th><th>Descrição</th><th className="num">Quantidade</th><th></th></tr></thead>
                <tbody>{lista.map((i, k) => (
                  <tr key={k} className={i.existe ? '' : 'ac-linha-alerta'}>
                    <td><b>{i.codigo}</b></td><td className="pequeno">{i.descricao || <span className="chip amarelo">produto novo — será cadastrado</span>}</td>
                    <td className="num"><input className="input-qtd" inputMode="numeric" aria-label={'Quantidade de ' + i.codigo} value={i.quantidade} onChange={(e) => setLista((l) => l.map((x, j) => (j === k ? { ...x, quantidade: e.target.value.replace(/\D/g, '') } : x)))} /></td>
                    <td><button className="btn btn-leve btn-p" aria-label={'Tirar ' + i.codigo} onClick={() => setLista((l) => l.filter((_, j) => j !== k))}>✕</button></td>
                  </tr>))}</tbody>
              </table></div>
              <div className="filtros-resumo ac-resumo-lista"><span><b>{n(lista.length)}</b> produto(s) · <b>{n(totalLista)}</b> peça(s)</span></div>
              <div className="linha-botoes">
                <button className="btn btn-leve" onClick={() => setLista(null)}>Cancelar</button>
                <button className="btn btn-sucesso" disabled={!lista.length} onClick={salvar}>Salvar pedido de {mesNome(mes)}</button>
              </div>
            </>
          )}
        </Cartao>
      )}

      <Cartao titulo="🚛 Carregamentos do mês" descricao="Caminhões deste cliente no mês. Toque no número para abrir ou baixe o romaneio em PDF.">
        {!d.carregamentos.length ? (
          <Vazio icone="🚛" titulo="Nenhum carregamento neste mês"
            acao={pode('saida') ? <Link className="btn btn-leve" to={"/carregamento?cliente=" + id}>Começar um carregamento</Link> : null}>
            Quando um caminhão deste cliente for carregado, ele aparece aqui.
          </Vazio>
        ) : (
          <div className="andamento">
            {d.carregamentos.map((c) => (
              <div key={c.id} className="andamento-item ac-carreg">
                <span className={'chip ' + (c.status === 'ABERTO' ? 'amarelo' : 'verde')}>{c.status === 'ABERTO' ? 'carregando' : 'finalizado'}</span>
                <span style={{ minWidth: 0 }}>
                  <Link to={'/carregamento/' + c.id}><b>Nº {String(c.id).padStart(5, '0')}</b></Link> · <b>{n(c.pecas)}</b> peças{c.status !== 'ABERTO' && <span className="muted"> · {fmtDataHora(c.finalizado_em)}</span>}
                  <div className="muted pequeno">{c.placa ? '🚛 ' + c.placa : 'sem placa'}{c.motorista ? ' · ' + c.motorista : ''} · por {c.usuario}</div>
                </span>
                <button className="btn btn-leve btn-p" onClick={() => baixarRomaneio(c.id).catch((e) => toast(e.message, 'ERRO'))}>📄 PDF</button>
              </div>
            ))}
          </div>
        )}
      </Cartao>
    </div>
  );
}
