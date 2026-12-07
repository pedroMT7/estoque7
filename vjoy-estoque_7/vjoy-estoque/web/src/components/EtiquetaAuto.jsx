// Impressão automática da etiqueta do produto (impressora térmica), exatamente como foi desenhada no ZebraDesigner:
// configuração deste computador, prévia das etiquetas enviadas e avisos do Carregamento.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { get, post, put } from '../api.js';
import { Modal, Campo, useToast } from './ui.jsx';
import {
  configEtiqueta, salvarConfigEtiqueta, aoMudarEtiqueta, TAMANHOS, atualizarEtiquetas, etiquetasNoAparelho, ultimaImpressao,
  podeReimprimir, reimprimirUltima, previaEtiqueta, imprimirTeste, estacaoAbertaAqui, imprimirReservando, etiquetasDoProduto,
} from '../etiqueta.js';
import { impressorasZebra } from '../zebra.js';
import { PASSOS_ARQUIVO, prepararArquivoEtiqueta } from '../etiquetaArquivo.js';
import { aoMudarJa } from '../realtime.js';

/** Configuração da etiqueta neste aparelho (atualiza sozinha quando muda) */
export function useConfigEtiqueta() {
  const [c, setC] = useState(() => ({ cfg: configEtiqueta(), n: 0 }));
  useEffect(() => aoMudarEtiqueta(() => setC((x) => ({ cfg: configEtiqueta(), n: x.n + 1 }))), []);
  return c.cfg;
}

/** Prévia de uma etiqueta enviada (o .prn desenhado ponto a ponto, ou a imagem), de pé para ler */
export function Miniatura({ id, grande = false }) {
  const [p, setP] = useState(null);
  const [erro, setErro] = useState('');
  useEffect(() => {
    let vivo = true;
    setP(null); setErro('');
    previaEtiqueta(id).then((x) => vivo && setP(x)).catch((e) => vivo && setErro(e.message));
    return () => { vivo = false; };
  }, [id]);
  return (
    <div className={'etq-mini' + (grande ? ' grande' : '')} title={erro || undefined}>
      {p ? <img src={p.url} alt="" style={p.invertida ? { transform: 'rotate(180deg)' } : undefined} />
        : <span className={'pequeno ' + (erro ? 'txt-erro' : 'muted')}>{erro ? 'sem prévia' : '…'}</span>}
    </div>
  );
}

/** Texto do atalho que abre o sistema com a impressão sem janela (impressão pelo navegador), já na tela certa */
function textoDoAtalho(caminho = '/carregamento') {
  const navegador = /Edg\//.test(navigator.userAgent) ? 'msedge' : 'chrome';
  return `cmd /c start "" ${navegador} --kiosk-printing --user-data-dir="%LOCALAPPDATA%\\VJOY-Impressao" --app=${location.origin}${caminho}`;
}

/** Escolha da impressora no Zebra Browser Print */
function ImpressoraZebra({ cfg }) {
  const [lista, setLista] = useState(null);
  const [procurando, setProcurando] = useState(false);
  const [erro, setErro] = useState('');
  const procurar = async () => {
    setProcurando(true); setErro('');
    try {
      const l = await impressorasZebra();
      setLista(l);
      if (!l.length) setErro('O Zebra Browser Print está aberto, mas não achou nenhuma impressora. Confira o cabo USB e se a impressora está ligada.');
      else if (!cfg.impressora || !l.some((d) => d.uid === cfg.impressora.uid)) salvarConfigEtiqueta({ impressora: l.find((d) => /2844|zdesigner|zebra/i.test(d.name || '')) || l[0] });
    } catch (e) { setErro(e.message); setLista(null); } finally { setProcurando(false); }
  };
  useEffect(() => { procurar(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="etq-zebra">
      <div className="linha-flex">
        <span>{cfg.impressora ? <>Impressora: <b>{cfg.impressora.name}</b> {lista?.some((d) => d.uid === cfg.impressora.uid) && <span className="chip verde">encontrada</span>}</> : <span className="muted">Nenhuma impressora escolhida</span>}</span>
        <button type="button" className="btn btn-leve btn-p" disabled={procurando} onClick={procurar}>{procurando ? 'Procurando…' : 'Procurar de novo'}</button>
      </div>
      {lista?.length > 1 && (
        <select value={cfg.impressora?.uid || ''} onChange={(e) => salvarConfigEtiqueta({ impressora: lista.find((d) => d.uid === e.target.value) || null })} aria-label="Impressora">
          {lista.map((d) => <option key={d.uid} value={d.uid}>{d.name}</option>)}
        </select>
      )}
      {erro && <div className="pequeno txt-erro">{erro}</div>}
    </div>
  );
}

/**
 * Janela "Etiqueta automática": liga/desliga neste computador, como imprimir, teste e o passo a passo.
 * estacao: aberta na Estação de etiquetas (computador da impressora que imprime as peças bipadas nos celulares).
 */
export function ConfigEtiquetaModal({ onFechar, podeCadastrar, estacao = false }) {
  const cfg = useConfigEtiqueta();
  const toast = useToast();
  const [imprimindo, setImprimindo] = useState(false);
  const [copiado, setCopiado] = useState(false);
  const [noAparelho, setNoAparelho] = useState(etiquetasNoAparelho());
  const padrao = TAMANHOS.some(([l, a]) => l === cfg.largura && a === cfg.altura);
  const [outro, setOutro] = useState(!padrao);
  useEffect(() => { atualizarEtiquetas(true).then(setNoAparelho); }, []);
  const atalho = textoDoAtalho(estacao ? '/estacao-etiquetas' : '/carregamento');
  const testar = async () => {
    setImprimindo(true);
    try { await imprimirTeste(cfg); toast('Etiqueta de teste enviada para a impressora'); }
    catch (e) { toast(e.message, 'ERRO'); } finally { setImprimindo(false); }
  };
  const copiar = async () => {
    try { await navigator.clipboard.writeText(atalho); setCopiado(true); setTimeout(() => setCopiado(false), 2500); }
    catch { toast('Não deu para copiar sozinho. Selecione o texto e copie com Ctrl+C.', 'ALERTA'); }
  };
  const direto = cfg.modo === 'direto';
  return (
    <Modal titulo={estacao ? '🖨️ Impressora da estação' : '🖨️ Etiqueta automática'} onFechar={onFechar} largo
      rodape={<button className="btn btn-primario" onClick={onFechar}>Pronto</button>}>
      <div className="form etq-config">
        {estacao ? (
          <div className="etq-liga ligada etq-liga-estacao">
            <span><b>Este computador é a Estação de etiquetas</b>
              <span className="muted pequeno">Ele imprime a etiqueta de cada peça bipada nos celulares. Escolha aqui como a etiqueta sai na impressora e imprima um teste.</span></span>
          </div>
        ) : (
          <label className={'etq-liga' + (cfg.ativo ? ' ligada' : '')}>
            <input type="checkbox" checked={cfg.ativo} onChange={(e) => salvarConfigEtiqueta({ ativo: e.target.checked })} />
            <span><b>Imprimir a etiqueta sozinha ao bipar, neste computador</b>
              <span className="muted pequeno">Só para quem bipa no próprio computador da impressora. Bipando no celular? Deixe desligado e use a{' '}
                <Link to="/estacao-etiquetas" onClick={onFechar}>Estação de etiquetas</Link> no computador da impressora.</span></span>
          </label>
        )}

        <div className="etq-modos" role="radiogroup" aria-label="Como a etiqueta sai na impressora">
          <label className={'etq-modo' + (direto ? ' escolhido' : '')}>
            <input type="radio" name="etq-modo" checked={direto} onChange={() => salvarConfigEtiqueta({ modo: 'direto' })} />
            <span><b>Direto na impressora (Zebra Browser Print)</b> <span className="chip verde">recomendado</span>
              <span className="muted pequeno">O arquivo da etiqueta vai para a impressora como está, igual ao ZebraDesigner: sai idêntica e sem janela.</span></span>
          </label>
          <label className={'etq-modo' + (!direto ? ' escolhido' : '')}>
            <input type="radio" name="etq-modo" checked={!direto} onChange={() => salvarConfigEtiqueta({ modo: 'navegador' })} />
            <span><b>Pelo navegador</b>
              <span className="muted pequeno">Sem instalar nada. A etiqueta vai como imagem, ponto a ponto e no tamanho real, pelo driver do Windows.</span></span>
          </label>
        </div>

        {direto && <ImpressoraZebra cfg={cfg} />}

        <div className="etq-config-grade">
          <Campo rotulo="Resolução da impressora" dica="a TLP 2844 é de 203 dpi">
            <select value={cfg.dpi} onChange={(e) => salvarConfigEtiqueta({ dpi: +e.target.value })}>
              <option value={203}>203 dpi (TLP 2844, GC420…)</option>
              <option value={300}>300 dpi</option>
            </select>
          </Campo>
          <Campo rotulo="Rolo de etiqueta" dica="usado na etiqueta de teste e nas que vieram de PDF ou imagem">
            <select value={outro ? 'outro' : cfg.largura + 'x' + cfg.altura} onChange={(e) => {
              if (e.target.value === 'outro') return setOutro(true);
              const [l, a] = e.target.value.split('x').map(Number); setOutro(false); salvarConfigEtiqueta({ largura: l, altura: a });
            }}>
              {TAMANHOS.map(([l, a]) => <option key={l + 'x' + a} value={l + 'x' + a}>{l} x {a} mm</option>)}
              <option value="outro">Outro tamanho…</option>
            </select>
          </Campo>
        </div>
        {outro && (
          <div className="etq-medidas">
            <Campo rotulo="Largura (mm)"><input type="number" min="25" max="110" value={cfg.largura} onChange={(e) => salvarConfigEtiqueta({ largura: e.target.value })} /></Campo>
            <Campo rotulo="Altura (mm)"><input type="number" min="20" max="300" value={cfg.altura} onChange={(e) => salvarConfigEtiqueta({ altura: e.target.value })} /></Campo>
          </div>
        )}
        <div className="linha-botoes">
          <button type="button" className="btn btn-secundario" disabled={imprimindo || (direto && !cfg.impressora)} onClick={testar}>{imprimindo ? 'Imprimindo…' : '🖨️ Imprimir etiqueta de teste'}</button>
          <span className="muted pequeno">Etiquetas de produto guardadas neste computador: <b>{noAparelho}</b>.{' '}
            {podeCadastrar && <Link to="/etiquetas?aba=termica" onClick={onFechar}>Enviar ou ligar etiquetas ›</Link>}</span>
        </div>

        {direto ? (
          <details className="etq-passos" open={!cfg.impressora}>
            <summary>Como instalar o Zebra Browser Print (uma vez só)</summary>
            <ol>
              <li><b>Baixe e instale.</b> No site da Zebra, procure <i>Zebra Browser Print</i>, baixe a versão para Windows e instale (é gratuito).</li>
              <li><b>Deixe aberto.</b> Ele fica perto do relógio do Windows e abre sozinho quando o computador liga.</li>
              <li><b>Aceite este site.</b> Na primeira vez, o Browser Print pergunta se este endereço pode imprimir: clique em <i>Sim</i>. O Chrome também pode perguntar se o site pode acessar outros aplicativos do computador: clique em <i>Permitir</i>.</li>
              <li><b>Procure a impressora</b> aqui em cima e imprima a etiqueta de teste.</li>
            </ol>
          </details>
        ) : (
          <details className="etq-passos" open={!estacao && !cfg.ativo}>
            <summary>Como fazer sair sozinha, sem aparecer a janela de impressão</summary>
            <ol>
              <li><b>Impressora padrão.</b> No Windows, abra <i>Impressoras e scanners</i>, desmarque <i>Permitir que o Windows gerencie a impressora padrão</i>, clique na impressora de etiquetas e escolha <i>Definir como padrão</i>.</li>
              <li><b>Tamanho da etiqueta.</b> Na mesma tela, abra <i>Preferências de impressão</i> e coloque o tamanho do rolo (ex.: <b>{cfg.largura} x {cfg.altura} mm</b>).</li>
              <li><b>Atalho.</b> Na Área de Trabalho, clique com o botão direito → <i>Novo</i> → <i>Atalho</i>, cole o texto abaixo, avance e dê o nome <b>VJOY Etiquetas</b>.
                <div className="etq-atalho"><code>{atalho}</code><button type="button" className="btn btn-leve btn-p" onClick={copiar}>{copiado ? '✓ Copiado' : 'Copiar'}</button></div>
              </li>
              <li><b>Abra o sistema por esse atalho.</b> Entre com o seu usuário, volte aqui{estacao ? '' : ', ligue a opção lá em cima'} e imprima a etiqueta de teste. Ela tem que sair sem aparecer nenhuma janela.</li>
            </ol>
          </details>
        )}
      </div>
    </Modal>
  );
}

/**
 * Etiquetas do caminhão, no Carregamento (pedido de 25/11/2026: "quando for bipando vai formando uma lista e imprime tudo de uma
 * vez"). Mostra quantas faltam imprimir e onde elas saem. Imprimir tudo de uma vez é no computador da impressora (26/11/2026, escolha
 * da usuária): no celular só aparece a informação; no computador da impressora com "Imprimir etiqueta ao bipar" (local), o botão
 * "Imprimir agora" imprime ali mesmo. Empresa sem nenhuma etiqueta enviada: não aparece.
 */
export function EtiquetasDoCaminhao({ c, local }) {
  const toast = useToast();
  const [e, setE] = useState(null);
  const [enviando, setEnviando] = useState(false);
  useEffect(() => {
    let vivo = true;
    const ver = () => get('/estacao-etiquetas/estado').then((r) => { if (vivo) setE(r); }).catch(() => {});
    ver();
    const t = setInterval(() => { if (document.visibilityState === 'visible') ver(); }, 30000);
    // estação ligou ou desligou no computador da impressora: muda aqui na hora
    const fora = aoMudarJa((x) => { if (/\/estacao-etiquetas\/(ligar|desligar)/.test(x?.url || '') || x?.url === '*reconectou') ver(); });
    return () => { vivo = false; clearInterval(t); fora(); };
  }, []);
  let para = 0, sem = 0, impressas = 0;
  for (const it of c.itens || []) {
    const falta = Math.max(0, it.quantidade - (it.etiquetas_impressas || 0));
    impressas += Math.min(it.quantidade, it.etiquetas_impressas || 0);
    if (it.tem_etiqueta) para += falta; else sem += falta;
  }
  const aqui = local && !estacaoAbertaAqui();
  if (!aqui && !e?.etiquetas) return null;
  const estacoes = (e?.ligadas || []).map((x) => x.nome);
  const naHora = (e?.ligadas || []).some((x) => x.modo === 'hora');
  // computador da impressora com a etiqueta ao bipar ligada: imprime aqui o que falta (só os produtos que têm etiqueta; os outros
  // ficam na faixa de aviso para enviar o arquivo)
  const imprimir = async () => {
    if (enviando) return;
    setEnviando(true);
    try {
      const falta = (c.itens || []).filter((it) => it.tem_etiqueta && it.quantidade > (it.etiquetas_impressas || 0));
      if (falta.some((it) => !etiquetasDoProduto(it.codigo, c.cliente_id)?.length)) await atualizarEtiquetas(true).catch(() => {});
      const itens = falta.filter((it) => etiquetasDoProduto(it.codigo, c.cliente_id)?.length)
        .map((it) => ({ produto_id: it.produto_id, quantidade: it.quantidade - (it.etiquetas_impressas || 0) }));
      const r = await imprimirReservando(c.id, { itens });
      const erro = r.itens.find((x) => x.estado === 'erro');
      if (erro) toast(erro.erro, 'ERRO'); else toast(r.impressas ? `${r.impressas} etiqueta(s) impressa(s)` : 'Nada para imprimir');
    } catch (x) { toast(x.message, 'ERRO'); } finally { setEnviando(false); }
  };
  return (
    <div className={'etq-caminhao' + (!aqui && !estacoes.length ? ' desligada' : '')} role="status">
      <div className="etq-caminhao-linha">
        <span>🏷️ <b>Etiquetas:</b> <b className="etq-caminhao-para">{para}</b> para imprimir · {impressas} impressa{impressas === 1 ? '' : 's'}{sem ? <> · <span className="txt-alerta">{sem} sem etiqueta</span></> : null}</span>
        {aqui && <button type="button" className="btn btn-primario btn-p etq-imprimir-agora" disabled={!para || enviando} onClick={imprimir}>{enviando ? 'Imprimindo…' : `🖨️ Imprimir agora${para ? ` (${para})` : ''}`}</button>}
      </div>
      <div className="pequeno etq-caminhao-onde">
        {aqui ? 'Saem nesta impressora (etiqueta ao bipar ligada neste computador).'
          : naHora ? <>Saem na <b>Estação de etiquetas</b> ({estacoes.join(', ')}) assim que você bipa.</>
            : estacoes.length ? <>Vão para a lista da <b>Estação de etiquetas</b> ({estacoes.join(', ')}): lá, toque em <b>Imprimir tudo</b> e sai tudo de uma vez.</>
              : <>⚠️ As etiquetas ficam na lista. No computador da impressora, abra <b>Estação de etiquetas</b> e toque em <b>Imprimir tudo</b>.</>}
      </div>
    </div>
  );
}

/** Faixa no Carregamento mostrando que a etiqueta automática está ligada (e o resultado da última impressão) */
export function FaixaEtiqueta({ cfg, onConfigurar, onReimprimir }) {
  const u = ultimaImpressao();
  return (
    <div className={'etq-faixa' + (u?.erro ? ' erro' : '')}>
      <span>🖨️ <b>Etiqueta automática ligada</b> · {cfg.modo === 'direto' ? 'direto na Zebra' : 'pelo navegador'}{u?.erro ? <> · ❌ {u.erro}</> : u ? <> · última: {u.etiquetas} etiqueta{u.etiquetas === 1 ? '' : 's'} às {new Date(u.em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</> : null}</span>
      <span className="linha-flex">
        {(podeReimprimir() || u?.erro) && <button type="button" className="btn btn-leve btn-p" onClick={() => (onReimprimir ? onReimprimir() : reimprimirUltima())} title="Imprime de novo a última etiqueta, sem bipar de novo (papel enroscou, saiu falhada…)">↻ Reimprimir</button>}
        <button type="button" className="btn btn-leve btn-p" onClick={onConfigurar}>Configurar</button>
      </span>
    </div>
  );
}

/**
 * Faixa no Carregamento com os produtos bipados que ficaram SEM etiqueta (não tinham nenhuma enviada). Não trava a bipagem:
 * a lista fica ali até alguém escolher a etiqueta (e aí imprime todas as que faltaram) ou dispensar.
 */
export function AvisoSemEtiqueta({ pendentes, onResolver, onDescartar }) {
  const mostrar = pendentes.slice(0, 3);
  return (
    <div className="etq-aviso" role="alert">
      <div className="etq-aviso-titulo">⚠️ <b>Etiqueta não impressa</b> <span className="muted pequeno">· produto sem etiqueta enviada (a peça foi carregada)</span></div>
      {mostrar.map((p) => (
        <div key={p.codigo} className="etq-aviso-item">
          <span className="etq-aviso-produto"><b>{p.codigo}</b>{p.quantidade > 1 ? <b> ×{p.quantidade}</b> : null} <span className="muted pequeno">{p.descricao}</span></span>
          <span className="etq-aviso-botoes">
            <button type="button" className="btn btn-alerta btn-p" onClick={() => onResolver(p)}>Enviar ou escolher etiqueta</button>
            <button type="button" className="btn btn-leve btn-p" onClick={() => onDescartar(p.codigo)} title="Dispensar: não imprimir a etiqueta desta peça" aria-label={'Dispensar ' + p.codigo}>✕</button>
          </span>
        </div>
      ))}
      {pendentes.length > mostrar.length && <div className="muted pequeno">e mais {pendentes.length - mostrar.length} produto(s)</div>}
    </div>
  );
}

/**
 * Janela da etiqueta de um produto bipado que não tinha nenhuma: enviar o arquivo dela ali mesmo (já fica ligado a este produto e
 * imprime na hora; o arquivo pode ter qualquer nome) ou escolher entre as já enviadas (as de nome mais parecido com a descrição
 * do produto vêm primeiro; uma etiqueta que já é de outro produto passa a valer para os dois). Mostra a prévia antes de usar.
 * Fica fora da coluna do leitor (que é "grudada" na tela), para não abrir por baixo da tabela.
 */
export function SemEtiquetaModal({ item, onSalvo, onFechar }) {
  const cfg = useConfigEtiqueta();
  const [env, setEnv] = useState(false);
  const [erro, setErro] = useState('');
  const [etiquetas, setEtiquetas] = useState(null);
  const [filtro, setFiltro] = useState('');
  const [escolha, setEscolha] = useState('');
  const arquivo = useRef();
  useEffect(() => { get('/etiquetas-imagem?para=' + encodeURIComponent(item.codigo)).then(setEtiquetas).catch(() => setEtiquetas([])); }, [item.codigo]);
  const ligar = async () => {
    if (!escolha || env) return;
    setEnv(true); setErro('');
    const e = (etiquetas || []).find((x) => String(x.id) === String(escolha));
    try { await put(`/etiquetas-imagem/${escolha}`, { produto_codigo: item.codigo, copiar: !!e?.produto_id }); await atualizarEtiquetas(true); onSalvo(item); }
    catch (x) { setErro(x.message); setEnv(false); }
  };
  // arquivo novo: vai ligado a este produto (não importa o nome) e as etiquetas que faltaram saem na hora
  const enviarArquivo = async (ev) => {
    const arq = ev.target.files?.[0];
    ev.target.value = '';
    if (!arq || env) return;
    setEnv(true); setErro('');
    try {
      const dados = await prepararArquivoEtiqueta(arq, cfg);
      await post('/etiquetas-imagem', { nome: arq.name, ...dados, produto_codigo: item.codigo });
      await atualizarEtiquetas(true);
      onSalvo(item);
    } catch (x) { setErro(`${arq.name}: ${x.message}`); setEnv(false); }
  };
  const lista = etiquetas || [];
  const f = filtro.trim().toUpperCase();
  const visiveis = f ? lista.filter((e) => e.nome.toUpperCase().includes(f) || (e.produto_codigo || '').includes(f)) : lista;
  const semProduto = lista.filter((e) => !e.produto_id && !e.substituida_em).length;
  const qtd = item.quantidade > 1 ? ` (${item.quantidade} etiquetas)` : '';
  return (
    <Modal titulo={'🖨️ Etiqueta de ' + item.codigo} onFechar={onFechar} rodape={<button type="button" className="btn btn-leve" onClick={onFechar}>Agora não</button>}>
      <div className="etq-sem">
        <div><b>{item.codigo}</b> <span className="muted">{item.descricao}</span></div>
        <div className="etq-sem-bloco etq-sem-enviar">
          <div className="pequeno"><b>Tem o arquivo da etiqueta deste produto?</b> Envie aqui: ela fica ligada a {item.codigo}, imprime agora e nas próximas leituras. O arquivo pode ter qualquer nome.</div>
          <input ref={arquivo} type="file" hidden onChange={enviarArquivo} aria-label={'Arquivo da etiqueta de ' + item.codigo} />
          <button type="button" className="btn btn-primario" disabled={env} onClick={() => arquivo.current.click()}>{env ? 'Enviando…' : '📤 Enviar o arquivo da etiqueta' + qtd}</button>
          <details className="pequeno etq-sem-como">
            <summary>Como gerar o arquivo</summary>
            <ol>{PASSOS_ARQUIVO.map((p) => <li key={p}>{p}</li>)}</ol>
          </details>
        </div>
        {!etiquetas ? <div className="muted pequeno">Carregando as etiquetas…</div> : lista.length > 0 && (
          <div className="etq-sem-bloco">
            <div className="pequeno"><b>Ou escolha entre as já enviadas</b> ({semProduto} sem produto). As de nome mais parecido vêm primeiro. Vale para as próximas leituras.</div>
            <input className="dp-input" value={filtro} onChange={(e) => { setFiltro(e.target.value); setEscolha(''); }} placeholder="Procurar pelo nome da etiqueta" aria-label="Procurar etiqueta" />
            <select value={escolha} onChange={(e) => setEscolha(e.target.value)} aria-label="Etiqueta enviada">
              <option value="">{visiveis.length ? `Escolha (${visiveis.length})…` : 'Nenhuma com esse nome'}</option>
              {visiveis.slice(0, 300).map((e) => <option key={e.id} value={e.id}>{e.nome}{e.produto_codigo ? ` — já usada em ${e.produto_codigo}` : e.substituida_em ? ` — substituída (era de ${e.substituida_produto_codigo || 'outro produto'})` : ''}</option>)}
            </select>
            {escolha && <Miniatura id={Number(escolha)} grande />}
            <button type="button" className="btn btn-primario" disabled={!escolha || env} onClick={ligar}>{env ? '…' : 'Usar esta e imprimir' + qtd}</button>
          </div>
        )}
        {erro && <div className="pequeno txt-erro">{erro}</div>}
      </div>
    </Modal>
  );
}
