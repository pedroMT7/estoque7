// Etiquetas da impressora térmica (TLP 2844), que saem sozinhas ao bipar no Carregamento, EXATAMENTE como foram desenhadas
// no ZebraDesigner (pedido de 16/11/2026: "o modelo da etiqueta tem que sair exatamente como mandei"). O sistema não desenha
// etiqueta: guarda o arquivo de cada uma e imprime ele.
// - .prn (ZPL): o que o ZebraDesigner manda para a impressora, salvo pela impressora "TLP 2844 - Arquivo" (porta FILE: do
//   Windows, mesmo driver). Pode ter qualquer nome: o produto vem da tela (lista do que falta, aviso do Carregamento), do nome
//   do arquivo ou do código de barras desenhado na etiqueta.
// - PDF/PNG: vira imagem preto e branco na resolução da impressora, no tamanho real.
// Pedido de 25/11/2026 ("vai dar muito trabalho salvar um por um"): não precisa fazer todas — a lista "Faltam etiquetas" mostra
// só os produtos que saem, do que mais sai para o que menos sai.
import { useRef, useState, useEffect } from 'react';
import { get, post, put } from '../api.js';
import { fmtData } from '../util.js';
import { useCarregar, Cartao, Campo, Vazio, useToast, useDialog, Ajuda } from '../components/ui.jsx';
import { useConfigEtiqueta, ConfigEtiquetaModal, Miniatura } from '../components/EtiquetaAuto.jsx';
import { imprimirEtiquetas, atualizarEtiquetas } from '../etiqueta.js';
import { dpmmDe } from '../zebra.js';
import { PASSOS_ARQUIVO, prepararArquivoEtiqueta } from '../etiquetaArquivo.js';
import GuardarEtiquetas from '../components/GuardarEtiquetas.jsx';

export default function EtiquetasTermica() {
  const cfg = useConfigEtiqueta();
  const [config, setConfig] = useState(false);
  const [versao, setVersao] = useState(0); // as duas listas se atualizam juntas quando uma etiqueta é enviada ou ligada
  const mudou = () => setVersao((v) => v + 1);
  const clientes = useCarregar(() => get('/clientes').catch(() => []), []);
  return (
    <div className="etq-termica">
      <div className={'etq-este-pc' + (cfg.ativo ? ' ligada' : '')}>
        <span>🖨️ <b>Neste computador:</b> {cfg.ativo ? <>imprime sozinha ao bipar no Carregamento · {cfg.modo === 'direto' ? 'direto na Zebra' : 'pelo navegador'}</> : 'impressão automática desligada'}</span>
        <button type="button" className="btn btn-leve btn-p" onClick={() => setConfig(true)}>Configurar e imprimir teste</button>
      </div>
      <EtiquetasQueFaltam versao={versao} aoEnviar={mudou} />
      <Cartao titulo="📂 Guardar sozinho as etiquetas do ZebraDesigner"
        descricao="Os arquivos do ZebraDesigner (.nlbl) são trancados: só ele abre. Imprima cada etiqueta uma vez na impressora &quot;TLP 2844 - Arquivo&quot; e ela entra aqui sozinha, já ligada ao produto — sem salvar nem enviar arquivo por arquivo.">
        <GuardarEtiquetas aoGuardar={mudou} />
      </Cartao>
      <EtiquetasDosArquivos clientes={clientes.dados || []} versao={versao} aoMudar={mudou} />
      {config && <ConfigEtiquetaModal podeCadastrar onFechar={() => setConfig(false)} />}
    </div>
  );
}

/** Medida real da etiqueta, em mm (pontos da impressora ÷ pontos por mm) */
const medida = (e) => { const k = dpmmDe(e.dpi); return [e.largura_px / k, e.altura_px / k]; };

function TamanhoEtiqueta({ e, cfg }) {
  const [l, a] = medida(e);
  if (e.formato === 'PRN') return <div className="pequeno muted"><span className="chip verde">arquivo do ZebraDesigner</span> {Math.round(l)} x {Math.round(a)} mm · sai idêntica</div>;
  const grande = l > cfg.largura + 0.5 || a > cfg.altura + 0.5;
  return <div className={'pequeno ' + (grande ? 'txt-alerta' : 'muted')}><span className="chip">imagem</span> {Math.round(l)} x {Math.round(a)} mm{grande ? ` · maior que o rolo configurado (${cfg.largura} x ${cfg.altura}): sai no tamanho dela, use o rolo certo` : ''}</div>;
}

/** Produtos com a descrição parecida com o nome da etiqueta: ligar com um toque (a pessoa confere antes) */
function Sugestoes({ id, onEscolher }) {
  const [lista, setLista] = useState(null);
  useEffect(() => { let vivo = true; get(`/etiquetas-imagem/${id}/sugestoes`).then((l) => vivo && setLista(l)).catch(() => vivo && setLista([])); return () => { vivo = false; }; }, [id]);
  if (!lista?.length) return null;
  return (
    <div className="etq-sugestoes">
      <span className="muted pequeno">Parecidos — confira e toque para ligar:</span>
      {lista.map((p) => <button key={p.codigo} type="button" className="etq-sugestao" onClick={() => onEscolher(p.codigo)}><b>{p.codigo}</b> <span className="muted">{p.descricao}</span></button>)}
    </div>
  );
}

/** Produtos que saíram nos carregamentos e não têm etiqueta: enviar o arquivo direto no produto (já fica ligado) */
function EtiquetasQueFaltam({ versao, aoEnviar }) {
  const cfg = useConfigEtiqueta();
  const toast = useToast();
  const lista = useCarregar(() => get('/etiquetas-imagem/faltando?dias=60'), [versao]);
  const [todos, setTodos] = useState(false);
  const [enviando, setEnviando] = useState(null);
  const arquivo = useRef(), alvo = useRef(null);
  const escolher = (codigo) => { alvo.current = codigo; arquivo.current.click(); };
  const enviar = async (ev) => {
    const arq = ev.target.files?.[0];
    ev.target.value = '';
    const codigo = alvo.current;
    if (!arq || !codigo) return;
    setEnviando(codigo);
    try {
      const dados = await prepararArquivoEtiqueta(arq, cfg);
      await post('/etiquetas-imagem', { nome: arq.name, ...dados, produto_codigo: codigo });
      toast(`Etiqueta de ${codigo} enviada e ligada ao produto`);
      atualizarEtiquetas(true);
      aoEnviar();
    } catch (x) { toast(`${arq.name}: ${x.message}`, 'ERRO'); }
    finally { setEnviando(null); }
  };
  const prods = lista.dados?.produtos || [];
  if (lista.dados && !prods.length) return null; // nenhum produto que saiu está sem etiqueta
  const visiveis = todos ? prods : prods.slice(0, 12);
  return (
    <Cartao titulo={<>📋 Faltam etiquetas {prods.length > 0 && <span className="chip amarelo">{prods.length} produto(s)</span>}</>} semPadding
      descricao="Produtos que saíram nos carregamentos dos últimos 60 dias e ainda não têm etiqueta, do que mais sai para o que menos sai. Não precisa fazer todas: comece pelos de cima. O arquivo pode ter qualquer nome — ao enviar aqui, ele já fica ligado ao produto.">
      <input ref={arquivo} type="file" hidden onChange={enviar} aria-label="Arquivo da etiqueta" />
      {!lista.dados ? <div className="muted etq-falta-carregando">Carregando…</div> : (
        <ul className="etq-falta">
          {visiveis.map((p) => (
            <li key={p.codigo} className="etq-falta-item">
              <span className="etq-falta-txt"><b>{p.codigo}</b> <span className="muted pequeno">{p.descricao}</span>
                <span className="pequeno">{p.quantidade} peça(s) em {p.carregamentos} carregamento(s)</span></span>
              <button type="button" className="btn btn-primario btn-p" disabled={!!enviando} onClick={() => escolher(p.codigo)}>{enviando === p.codigo ? 'Enviando…' : '📤 Enviar arquivo'}</button>
            </li>
          ))}
        </ul>
      )}
      {prods.length > 12 && <div className="etq-falta-mais"><button type="button" className="btn btn-leve btn-p" onClick={() => setTodos((x) => !x)}>{todos ? 'Mostrar só os 12 primeiros' : `Mostrar todos (${prods.length})`}</button></div>}
    </Cartao>
  );
}

function EtiquetasDosArquivos({ clientes, versao, aoMudar }) {
  const cfg = useConfigEtiqueta();
  const toast = useToast();
  const dialog = useDialog();
  const lista = useCarregar(() => get('/etiquetas-imagem'), [versao]);
  const [soSem, setSoSem] = useState(false);
  const [busca, setBusca] = useState('');
  const [envio, setEnvio] = useState(null); // { feito, total, ligadas, erros: [], trocas: [{ produto_codigo, nova, antigas, mantidas }] }
  const [codigos, setCodigos] = useState({}); // id -> código digitado
  const [outro, setOutro] = useState(null); // id da etiqueta em que está aberto "usar também em outro produto"
  const arquivo = useRef();
  const recarregar = () => { lista.recarregar(true); atualizarEtiquetas(true); aoMudar?.(); };
  const enviar = async (ev) => {
    const arqs = [...(ev.target.files || [])];
    ev.target.value = '';
    if (!arqs.length) return;
    const st = { feito: 0, total: arqs.length, ligadas: 0, erros: [], trocas: [] };
    setEnvio({ ...st });
    for (const arq of arqs) {
      try {
        const dados = await prepararArquivoEtiqueta(arq, cfg);
        const r = await post('/etiquetas-imagem', { nome: arq.name, ...dados });
        if (r.produto_codigo) st.ligadas++;
        if (r.substituidas?.length) st.trocas.push({ produto_codigo: r.produto_codigo, nova: arq.name, antigas: r.substituidas });
      } catch (e) { st.erros.push(`${arq.name}: ${e.message}`); }
      st.feito++;
      setEnvio({ ...st });
    }
    recarregar();
  };
  const ligar = async (e, mudanca) => {
    try {
      const r = await put(`/etiquetas-imagem/${e.id}`, mudanca);
      recarregar();
      if (mudanca.produto_codigo !== undefined) setCodigos((c) => ({ ...c, [e.id]: '' }));
      if (mudanca.copiar) setOutro(null);
      // a etiqueta nova troca a que o produto tinha (a anterior fica guardada, no fim da lista)
      if (r.substituidas?.length) toast(`${r.produto_codigo}: esta etiqueta trocou a anterior (a anterior ficou guardada no fim da lista, como substituída)`);
      else if (mudanca.manter) toast(`As duas etiquetas valem para ${r.produto_codigo}: saem as duas a cada peça`);
      else if (mudanca.copiar) toast(`Esta etiqueta agora vale também para ${r.produto_codigo}`);
    }
    catch (x) { toast(x.message, 'ERRO'); }
  };
  // envio de vários: a nova trocou a anterior de um produto e era para valerem as duas (volume 1 e volume 2)
  const manterAsDuas = async (t) => {
    try {
      for (const x of t.antigas) await put(`/etiquetas-imagem/${x.id}`, { produto_codigo: t.produto_codigo, manter: true });
      setEnvio((v) => (v ? { ...v, trocas: v.trocas.map((y) => (y === t ? { ...y, mantidas: true } : y)) } : v));
      recarregar();
    } catch (x) { toast(x.message, 'ERRO'); }
  };
  const excluir = async (e) => {
    if (!(await dialog({ titulo: 'Excluir etiqueta?', mensagem: e.nome + (e.produto_codigo ? ` (produto ${e.produto_codigo})` : ''), confirmar: 'Excluir', tom: 'erro' }))) return;
    try {
      const r = await post(`/etiquetas-imagem/${e.id}/excluir`);
      recarregar();
      if (r.voltaram?.length) toast(`A etiqueta que esta tinha substituído voltou a valer para ${e.produto_codigo}`);
    } catch (x) { toast(x.message, 'ERRO'); }
  };
  const testar = (e) => imprimirEtiquetas([{ id: e.id, mm: medida(e), formato: e.formato }], 1, e.produto_codigo || '')
    .then(() => toast('Etiqueta enviada para a impressora')).catch((x) => toast(x.message, 'ERRO'));
  const todas = lista.dados || [];
  const b = busca.trim().toUpperCase();
  const visiveis = todas.filter((e) => (!soSem || (!e.produto_id && !e.substituida_em)) && (!b || e.nome.toUpperCase().includes(b) || (e.produto_codigo || e.substituida_produto_codigo || '').includes(b)));
  const semProduto = todas.filter((e) => !e.produto_id && !e.substituida_em).length;
  return (
    <Cartao titulo="🏷️ Etiquetas do ZebraDesigner" descricao="Cada etiqueta sai exatamente como foi desenhada: o sistema guarda o arquivo de impressão (.prn) que o próprio ZebraDesigner gera e manda ele para a impressora."
      acoes={<><input ref={arquivo} type="file" multiple hidden onChange={enviar} />
        <button className="btn btn-primario" disabled={envio && envio.feito < envio.total} onClick={() => arquivo.current.click()}>📤 Enviar etiquetas (.prn)</button></>}>
      <Ajuda id="etq-prn" passos={[
        ...PASSOS_ARQUIVO,
        'Aqui, em "Faltam etiquetas", toque em Enviar arquivo no produto certo: a etiqueta já fica ligada a ele. Ou mande vários de uma vez em "Enviar etiquetas" — ligam sozinhos quando o código de barras da etiqueta, ou o nome do arquivo, bate com o produto; os outros você liga tocando num dos parecidos.',
        'Bipando no celular? No computador da impressora, abra "Estação de etiquetas" (menu Dia a dia): conforme bipam, a lista do que falta imprimir vai se formando ali, por caminhão, e "Imprimir tudo" solta tudo de uma vez. O produto sem etiqueta aparece na própria lista para enviar o arquivo.',
        'Bipando no próprio computador da impressora: no Carregamento, ligue "Imprimir etiqueta ao bipar". O produto sem etiqueta aparece no aviso amarelo, com "Enviar ou escolher etiqueta" para mandar o arquivo ali mesmo.',
        'Não precisa fazer todas de uma vez: comece pelos produtos que mais saem. Na primeira, compare com a impressa pelo ZebraDesigner.',
        'O mesmo desenho serve para vários produtos? Ligue no primeiro e use "usar também em outro produto". PDF e PNG também são aceitos, mas viram imagem; o .prn é o que garante a etiqueta idêntica.',
      ]} />
      {envio && (
        <div className="etq-import">
          <div>{envio.feito < envio.total ? <>Enviando {envio.feito + 1} de {envio.total}…</> : <><b>{envio.total - envio.erros.length}</b> etiqueta(s) enviada(s), {envio.ligadas} já ligada(s) ao produto (pelo nome do arquivo ou pelo código de barras da etiqueta).</>}</div>
          {envio.erros.length > 0 && <div className="txt-erro pequeno">{envio.erros.slice(0, 5).join(' · ')}{envio.erros.length > 5 ? ` e mais ${envio.erros.length - 5}` : ''}</div>}
          {envio.feito >= envio.total && envio.trocas?.length > 0 && (
            <div className="pequeno etq-trocas">🔁 <b>{envio.trocas.length} {envio.trocas.length === 1 ? 'trocou' : 'trocaram'} a etiqueta que o produto já tinha</b> (a anterior ficou guardada no fim da lista, como substituída):
              <ul>{envio.trocas.map((t) => (
                <li key={t.produto_codigo + t.nova}><b>{t.produto_codigo}</b>: {t.nova} no lugar de {t.antigas.map((x) => x.nome).join(', ')}{' '}
                  {t.mantidas ? <span className="muted">· as duas valem</span>
                    : <button type="button" className="btn btn-link pequeno" onClick={() => manterAsDuas(t)}>manter as duas</button>}</li>
              ))}</ul>
            </div>
          )}
          {envio.feito >= envio.total && <button className="btn btn-leve btn-p" onClick={() => setEnvio(null)}>Fechar</button>}
        </div>
      )}
      {todas.length > 0 && (
        <div className="filtros">
          <Campo rotulo="Procurar"><input className="busca" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Nome da etiqueta ou código do produto" /></Campo>
          <label className="check-linha"><input type="checkbox" checked={soSem} onChange={(e) => setSoSem(e.target.checked)} /> Só as sem produto ({semProduto})</label>
        </div>
      )}
      {!lista.dados ? <div className="muted">Carregando…</div> : !todas.length ? (
        <Vazio icone="🏷️" titulo="Nenhuma etiqueta enviada">Envie os arquivos .prn das etiquetas, gerados no ZebraDesigner (veja "Como funciona").</Vazio>
      ) : (
        <div className="etq-imgs">
          {visiveis.slice(0, 200).map((e) => (
            <div key={e.id} className={'etq-img' + (e.produto_id ? '' : e.substituida_em ? ' substituida' : ' sem-produto')}>
              <Miniatura id={e.id} />
              <div className="etq-img-info">
                <div className="etq-img-nome" title={e.nome}>{e.nome}</div>
                <TamanhoEtiqueta e={e} cfg={cfg} />
                {e.produto_id ? (
                  <>
                    <div className="pequeno">✓ <b>{e.produto_codigo}</b> <span className="muted">{e.produto_descricao}</span>
                      <button className="btn btn-link pequeno" onClick={() => ligar(e, { produto_codigo: null })}>desligar</button>
                      {outro !== e.id && <button className="btn btn-link pequeno" onClick={() => setOutro(e.id)}>usar também em outro produto</button>}</div>
                    {outro === e.id && (
                      <form className="linha-flex" onSubmit={(ev) => { ev.preventDefault(); ligar(e, { produto_codigo: codigos[e.id], copiar: true }); }}>
                        <input className="dp-input" autoFocus value={codigos[e.id] || ''} onChange={(ev) => setCodigos((c) => ({ ...c, [e.id]: ev.target.value.toUpperCase() }))} placeholder="Código do outro produto" aria-label={'Outro produto para a etiqueta ' + e.nome} />
                        <button className="btn btn-primario btn-p" disabled={!codigos[e.id]}>Ligar também</button>
                        <button type="button" className="btn btn-leve btn-p" onClick={() => setOutro(null)}>✕</button>
                      </form>
                    )}
                  </>
                ) : e.substituida_em ? (
                  <div className="pequeno etq-substituida">🔁 Substituída em {fmtData(e.substituida_em)} por uma etiqueta nova de <b>{e.substituida_produto_codigo || 'um produto que foi excluído'}</b>.
                    {e.substituida_produto_codigo && <>{' '}<button className="btn btn-link pequeno" onClick={() => ligar(e, { produto_codigo: e.substituida_produto_codigo, manter: true })}>usar as duas</button>
                      {' · '}<button className="btn btn-link pequeno" onClick={() => ligar(e, { produto_codigo: e.substituida_produto_codigo })}>voltar a usar esta</button></>}
                  </div>
                ) : (
                  <>
                    <form className="linha-flex" onSubmit={(ev) => { ev.preventDefault(); ligar(e, { produto_codigo: codigos[e.id] }); }}>
                      <input className="dp-input" value={codigos[e.id] || ''} onChange={(ev) => setCodigos((c) => ({ ...c, [e.id]: ev.target.value.toUpperCase() }))} placeholder="Código do produto" aria-label={'Produto da etiqueta ' + e.nome} />
                      <button className="btn btn-primario btn-p" disabled={!codigos[e.id]}>Ligar</button>
                    </form>
                    <Sugestoes id={e.id} onEscolher={(codigo) => ligar(e, { produto_codigo: codigo })} />
                  </>
                )}
                <div className="linha-flex">
                  <select value={e.cliente_id || ''} onChange={(ev) => ligar(e, { cliente_id: ev.target.value || null })} aria-label="Cliente">
                    <option value="">Todos os clientes</option>{clientes.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
                  </select>
                  <button className="btn btn-leve btn-p" onClick={() => testar(e)} title="Imprimir esta etiqueta">🖨️</button>
                  <button className="btn btn-leve btn-p" onClick={() => excluir(e)} title="Excluir">✕</button>
                </div>
              </div>
            </div>
          ))}
          {visiveis.length > 200 && <div className="muted pequeno">Mostrando 200 de {visiveis.length}. Use a busca.</div>}
        </div>
      )}
    </Cartao>
  );
}
