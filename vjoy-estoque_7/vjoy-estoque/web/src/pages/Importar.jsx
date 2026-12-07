import { useState } from 'react';
import { api, get, post } from '../api.js';
import { Carregando, ErroBox, useCarregar, useToast, useDialog, Cabecalho, Ajuda, Campo, Cartao, Kpi, Vazio } from '../components/ui.jsx';
import { fmtDataHora, fmtDia } from '../util.js';

export default function Importar() {
  const toast = useToast();
  const dialog = useDialog();
  const [arquivo, setArquivo] = useState(null);
  const [pv, setPv] = useState(null);
  const [erro, setErro] = useState(null);
  const [env, setEnv] = useState(false);
  const [mapa, setMapa] = useState({});
  const [aba, setAba] = useState('clientes');
  const hist = useCarregar(() => get('/importacoes'), []);

  const analisar = async () => {
    setEnv(true); setErro(null); setPv(null);
    try {
      const f = new FormData(); f.append('arquivo', arquivo);
      const r = await api('/importacoes/previa', { method: 'POST', form: f });
      // sugestão padrão: se há semelhante com score alto, pré-seleciona
      const m = {};
      for (const c of r.clientesNovos) {
        const s = c.sugestoes[0];
        m[c.nome] = s && s.score >= 0.95 ? (s.tipo === 'existente' ? { acao: 'existente', cliente_id: s.cliente_id } : { acao: 'mesmo_que', nome: s.nome }) : { acao: 'novo' };
      }
      // evita ciclo "A mesmo que B" e "B mesmo que A": o primeiro em ordem alfabética fica como novo
      for (const [n, a] of Object.entries(m)) if (a.acao === 'mesmo_que' && m[a.nome]?.acao === 'mesmo_que' && m[a.nome].nome === n) m[n < a.nome ? n : a.nome] = { acao: 'novo' };
      setMapa(m); setPv(r); setAba(r.clientesNovos.length ? 'clientes' : 'pendentes');
    } catch (e) { setErro(e); } finally { setEnv(false); }
  };
  const confirmar = async () => {
    const R = pv.resumo;
    const ok = await dialog({ tom: 'ok', titulo: 'Confirmar importação', confirmar: 'Importar',
      mensagem: <>Serão importados <b>{R.itens_novos}</b> itens ({R.unidades_novas} un.) em <b>{R.pedidos_novos}</b> pedidos novos e {R.pedidos_existentes_com_itens_novos} existentes. <br />Nada já importado será duplicado.</> });
    if (!ok) return;
    setEnv(true);
    try {
      const r = await post(`/importacoes/${pv.importacao_id}/confirmar`, { clientes: mapa });
      toast(`Importado: ${r.pedidos_criados} pedidos, ${r.itens_criados} itens, ${r.clientes_criados} clientes e ${r.produtos_criados} produtos novos`);
      setPv(null); setArquivo(null); hist.recarregar();
    } catch (e) { setErro(e); } finally { setEnv(false); }
  };
  const descartar = async () => { await post(`/importacoes/${pv.importacao_id}/descartar`).catch(() => {}); setPv(null); };

  const R = pv?.resumo;
  const nomesNovos = pv?.clientesNovos.map((c) => c.nome) || [];
  const passo = !pv ? 1 : 2;
  return (
    <div className="pagina">
      <Cabecalho icone="📤" titulo="Importar pedidos"
        descricao="Suba o arquivo de pedidos exportado do sistema da fábrica. Antes de gravar, o sistema mostra uma prévia para você conferir." />
      <Ajuda id="importar" passos={[
        'Escolha o arquivo CSV exportado do sistema da fábrica (colunas separadas por “;”).',
        'Confira a prévia: quantos pedidos e itens são novos, clientes novos e linhas com problema.',
        'Toque em “Confirmar importação”. Só então os pedidos são gravados.',
      ]}>
        <b>Regras:</b> só as linhas do tipo <b>PA</b> (produto acabado) viram itens de pedido; as linhas <b>SA</b> (componentes) são ignoradas.
        O número do pedido é a parte antes da primeira barra do campo Número — ex.: <code>043334/K/001</code> → pedido <b>043334</b>.
        A quantidade pedida vem da coluna <b>Qtde. Produzir</b>. Pode importar o mesmo arquivo de novo: nada é duplicado.
      </Ajuda>

      <ol className="cad-passos" aria-label="Etapas da importação">
        <li className={passo === 1 ? 'atual' : 'feito'}><span>{passo > 1 ? '✓' : '1'}</span>Escolher arquivo</li>
        <li className={passo === 2 ? 'atual' : ''}><span>2</span>Conferir a prévia</li>
        <li className={env && pv ? 'atual' : ''}><span>3</span>Confirmar</li>
      </ol>

      {!pv && (
        <Cartao titulo="1. Escolha o arquivo de pedidos" descricao="Nada é gravado agora: primeiro o sistema lê o arquivo e mostra o que vai entrar.">
          <div className="cad-regra">📌 Só as linhas <b>PA</b> (produto acabado) viram pedido. O número do pedido é o que vem antes da primeira barra: <code>043334/K/001</code> → pedido <b>043334</b>.</div>
          <div className="cad-upload">
            <Campo rotulo="Arquivo CSV da fábrica" dica={arquivo ? `Escolhido: ${arquivo.name}` : 'formato .csv, separado por “;”'}>
              <input type="file" className="cad-arquivo" accept=".csv,text/csv" onChange={(e) => setArquivo(e.target.files[0])} />
            </Campo>
            <button className="btn btn-primario btn-g" disabled={!arquivo || env} onClick={analisar}>{env ? 'Analisando…' : 'Analisar arquivo →'}</button>
          </div>
        </Cartao>
      )}
      <ErroBox erro={erro} />
      {pv && (
        <Cartao titulo={<>2. Confira a prévia</>} descricao={<>Arquivo: <b>{pv.arquivo}</b>. Ainda não foi gravado nada.</>}>
          {pv.ja_importado_em && <div className="resultado alerta compacto"><div className="resultado-titulo">⚠️ Este mesmo arquivo já foi importado em {fmtDataHora(pv.ja_importado_em)}. Nada será duplicado.</div></div>}
          <div className="cad-resumo-imp">
            <p className="grande">Existem <b>{R.pedidos_no_arquivo}</b> pedidos no arquivo. <b>{R.pedidos_novos}</b> são novos, <b>{R.pedidos_ja_existentes_sem_novidade}</b> já existem{R.pedidos_existentes_com_itens_novos ? <> e <b>{R.pedidos_existentes_com_itens_novos}</b> existentes recebem itens novos</> : ''}.</p>
            <p><b>{R.itens_novos}</b> itens ({R.unidades_novas} unidades) serão importados.</p>
          </div>
          <div className="kpis2">
            <Kpi icone="📄" rotulo="Linhas no arquivo" valor={R.total_linhas} />
            <Kpi icone="✅" rotulo="Produto acabado (PA)" valor={R.linhas_pa} dica="viram itens de pedido" tom="verde" />
            <Kpi icone="➖" rotulo="Componentes (SA)" valor={R.ignoradas_sa} dica="ignorados, é normal" />
            <Kpi icone="♻️" rotulo="Itens já importados" valor={R.itens_existentes} dica="não serão duplicados" />
            <Kpi icone="⛔" rotulo="Linhas com problema" valor={R.pendentes + R.duplicadas_arquivo} dica="não entram — veja a aba “Não importadas”" tom={R.pendentes ? 'vermelho' : ''} />
            <Kpi icone="⚠️" rotulo="Possíveis duplicidades" valor={R.possiveis_duplicidades} dica="veja a aba “Alertas”" tom={R.possiveis_duplicidades ? 'amarelo' : ''} />
            <Kpi icone="🏷️" rotulo="Clientes novos" valor={R.clientes_novos} dica="confira na aba “Clientes novos”" tom="azul" />
            <Kpi icone="🧾" rotulo="Produtos novos" valor={R.produtos_novos} dica="entram no catálogo" tom="roxo" />
          </div>
          <div className="abas">
            <button className={aba === 'clientes' ? 'ativa' : ''} onClick={() => setAba('clientes')}>Clientes novos ({pv.clientesNovos.length})</button>
            <button className={aba === 'pendentes' ? 'ativa' : ''} onClick={() => setAba('pendentes')}>Não importadas ({pv.pendentes.length})</button>
            <button className={aba === 'alertas' ? 'ativa' : ''} onClick={() => setAba('alertas')}>Alertas ({pv.alertas.length + pv.pedidosMultiCliente.length})</button>
            <button className={aba === 'amostra' ? 'ativa' : ''} onClick={() => setAba('amostra')}>Itens novos</button>
          </div>
          {aba === 'clientes' && (pv.clientesNovos.length ? (
            <>
              <p className="muted pequeno cad-explica">Estes nomes não batem com nenhum cliente cadastrado. Para cada um, diga se é um cliente novo ou se é o mesmo de um já cadastrado (escrito de outro jeito). Linhas em amarelo têm nome parecido com outro.</p>
              <div className="tabela-rolagem"><table className="tabela"><thead><tr><th>Nome no arquivo</th><th className="num">Itens</th><th>O que fazer</th></tr></thead>
              <tbody>{pv.clientesNovos.map((c) => {
                const a = mapa[c.nome] || { acao: 'novo' };
                const val = a.acao === 'existente' ? 'e:' + a.cliente_id : a.acao === 'mesmo_que' ? 'm:' + a.nome : 'novo';
                return (
                  <tr key={c.nome} className={c.sugestoes.length ? 'linha-alerta' : ''}>
                    <td><b>{c.nome}</b>{c.sugestoes.length > 0 && <div className="pequeno txt-alerta">⚠️ Parecido com: {c.sugestoes.map((s) => s.nome).join(', ')}</div>}</td>
                    <td className="num">{c.itens}</td>
                    <td>
                      <select className="cad-sel-acao" aria-label={'O que fazer com ' + c.nome} value={val} onChange={(e) => { const v = e.target.value; setMapa((m) => ({ ...m, [c.nome]: v === 'novo' ? { acao: 'novo' } : v.startsWith('e:') ? { acao: 'existente', cliente_id: +v.slice(2) } : { acao: 'mesmo_que', nome: v.slice(2) } })); }}>
                        <option value="novo">Criar cliente novo</option>
                        {c.sugestoes.filter((s) => s.tipo === 'existente').map((s) => <option key={s.cliente_id} value={'e:' + s.cliente_id}>É o cliente já cadastrado: {s.nome}</option>)}
                        {nomesNovos.filter((n) => n !== c.nome).sort((x, y) => (c.sugestoes.some((s) => s.nome === y) ? 1 : 0) - (c.sugestoes.some((s) => s.nome === x) ? 1 : 0)).map((n) => <option key={n} value={'m:' + n}>Mesmo cliente que: {n}</option>)}
                      </select>
                    </td>
                  </tr>
                );
              })}</tbody></table></div>
            </>
          ) : <Vazio icone="🏷️" titulo="Nenhum cliente novo">Todos os clientes do arquivo já estão cadastrados.</Vazio>)}
          {aba === 'pendentes' && <TabelaLinhas linhas={pv.pendentes} campo="motivo" vazio="Nenhuma linha com problema — tudo pode ser importado." />}
          {aba === 'alertas' && (
            <>
              {pv.pedidosMultiCliente.length > 0 && <div className="mini-cartao alerta"><b>Pedidos com mais de um cliente</b> (cada item fica na rua do seu cliente): {pv.pedidosMultiCliente.map((p) => `${p.pedido} (${p.clientes.join(' / ')})`).join('; ')}</div>}
              <TabelaLinhas linhas={pv.alertas} campo="alerta" vazio="Nenhum alerta para este arquivo." />
            </>
          )}
          {aba === 'amostra' && <TabelaLinhas linhas={pv.amostraNovos} campo={null} vazio="Nenhum item novo neste arquivo." />}
          <div className="cad-confirmar-txt"><b>3. Confirmar</b><span className="muted pequeno">Ao confirmar, os pedidos, itens, clientes e produtos novos são gravados. Itens já importados não são duplicados. “Descartar” cancela sem gravar nada.</span></div>
          <div className="barra-acao linha-botoes cad-barra">
            <button className="btn btn-leve" onClick={descartar} disabled={env}>Descartar</button>
            <button className="btn btn-sucesso btn-g" disabled={env || !R.itens_novos} onClick={confirmar}>{env ? 'Importando…' : `Confirmar importação de ${R.itens_novos} itens`}</button>
          </div>
        </Cartao>
      )}
      <Cartao titulo="🕘 Importações anteriores" descricao="Arquivos já enviados e o que cada um criou." semPadding>
        {hist.carregando ? <Carregando /> : !hist.dados?.length ? (
          <Vazio icone="📤" titulo="Nenhuma importação ainda">Escolha o arquivo de pedidos da fábrica no passo 1 acima para fazer a primeira.</Vazio>
        ) : (
          <div className="tabela-rolagem cad-dentro"><table className="tabela"><thead><tr><th>Data</th><th>Arquivo</th><th>Quem enviou</th><th>Situação</th><th className="num">Pedidos criados</th><th className="num">Itens criados</th></tr></thead>
            <tbody>{hist.dados?.map((h) => <tr key={h.id}><td>{fmtDataHora(h.confirmado_em || h.criado_em)}</td><td className="cad-quebra">{h.arquivo_nome}</td><td>{h.usuario}</td><td>{h.status === 'CONFIRMADA' ? <span className="chip verde">Importada</span> : <span className="chip">Prévia não confirmada</span>}</td><td className="num">{h.resumo.pedidos_criados ?? '—'}</td><td className="num">{h.resumo.itens_criados ?? '—'}</td></tr>)}</tbody></table></div>
        )}
      </Cartao>
    </div>
  );
}

function TabelaLinhas({ linhas, campo, vazio = 'Nada aqui.' }) {
  if (!linhas.length) return <Vazio icone="✅" titulo="Tudo certo">{vazio}</Vazio>;
  return (
    <div className="tabela-rolagem"><table className="tabela"><thead><tr><th className="num">Linha</th><th>Número</th><th>Tipo</th><th>Produto</th><th>Cliente</th><th className="num">Qtd</th><th>Emissão</th>{campo && <th>{campo === 'alerta' ? 'Alerta' : 'Por que não entra'}</th>}</tr></thead>
      <tbody>{linhas.map((l) => <tr key={l.linha}><td className="num">{l.linha}</td><td>{l.numero}</td><td><span className={'chip ' + (l.tipo === 'PA' ? 'verde' : '')}>{l.tipo}</span></td><td>{l.codigo}</td><td>{l.cliente || <span className="txt-erro">vazio</span>}</td><td className="num">{l.qtd}</td><td>{fmtDia(l.emissao)}</td>{campo && <td className="pequeno">{l[campo]}</td>}</tr>)}</tbody></table></div>
  );
}
