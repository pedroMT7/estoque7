// Estação de etiquetas (pedidos de 25/11/2026: "lembrando que estamos bipando no celular" e "quando for bipando vai formando uma
// lista e imprime tudo de uma vez").
// Fica aberta no computador onde a TLP 2844 está ligada (USB). Conforme os celulares bipam no Carregamento, a lista do que falta
// imprimir vai se formando aqui, por caminhão. Imprime tudo de uma vez quando tocarem em "Imprimir tudo" aqui (26/11/2026: o botão
// fica no computador da impressora, escolha da usuária) ou, no modo "na hora", cada peça assim que é bipada. A lista fica no
// servidor: a estação pode fechar e abrir sem perder nada, e a mesma peça nunca sai duas vezes (quem imprime reserva antes e
// devolve o que não saiu).
import { useCallback, useEffect, useRef, useState } from 'react';
import { get, post, qs, semConexao } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Ajuda, Cabecalho, Campo, Cartao, Vazio, useDialog, useToast } from '../components/ui.jsx';
import { ConfigEtiquetaModal, SemEtiquetaModal, useConfigEtiqueta } from '../components/EtiquetaAuto.jsx';
import {
  atualizarEtiquetas, avisarEstacaoDesligada, dadosDaEstacao, desmarcarEstacaoAberta, etiquetasDoProduto, imprimirDoProduto,
  imprimirReservando, marcarEstacaoAberta, salvarEstacao,
} from '../etiqueta.js';
import { aoMudarJa } from '../realtime.js';
import GuardarEtiquetas from '../components/GuardarEtiquetas.jsx';
import { fmtDataHora } from '../util.js';

const ESTADOS = { imprimindo: 'imprimindo…', ok: '✓ impressa', erro: '❌ não saiu' };
const hora = (iso) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const numero = (id) => 'Nº ' + String(id).padStart(5, '0');
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

export default function EstacaoEtiquetas() {
  const { pode } = useAuth();
  const dialog = useDialog();
  const toast = useToast();
  const cfg = useConfigEtiqueta();
  const [est, setEst] = useState(() => dadosDaEstacao());
  const ligada = !!est.ligada;
  const [config, setConfig] = useState(false);
  const [dados, setDados] = useState(null); // { caminhoes, para_imprimir, sem_etiqueta, outras_estacoes }
  const [conferido, setConferido] = useState(null);
  const [aviso, setAviso] = useState(null);
  const [historico, setHistorico] = useState([]); // últimas impressões: { chave, em, carregamento_id, cliente, codigo, descricao, cliente_id, quantidade, estado, erro }
  const [imprimindo, setImprimindo] = useState(false);
  const [resolver, setResolver] = useState(null); // produto sem etiqueta: { carregamento_id, produto_id, codigo, descricao, cliente_id, quantidade }
  const estRef = useRef(est); estRef.current = est;
  const fila = useRef({ tudo: false, caminhoes: new Set(), rodando: false });

  /** Lista do servidor. Ligada, manda o id, o nome e o modo deste computador: é assim que os celulares sabem onde e como saem. */
  const carregar = useCallback(async () => {
    const e = estRef.current;
    try {
      const r = await get('/estacao-etiquetas/pendentes' + qs(e.ligada ? { estacao: e.id, nome: e.nome, modo: e.modo } : {}));
      setDados(r); setAviso(null); setConferido(new Date().toISOString());
      return r;
    } catch (x) {
      setAviso(semConexao(x) ? 'Sem internet agora: a lista e as impressões voltam quando a conexão voltar.' : x.message);
      return null;
    }
  }, []);

  const registrar = useCallback((cam, item) => setHistorico((h) => {
    const linha = { chave: item.chave, em: new Date().toISOString(), carregamento_id: cam.id, cliente: cam.cliente, codigo: item.codigo, descricao: item.descricao,
      cliente_id: item.cliente_id, quantidade: item.quantidade, estado: item.estado, erro: item.erro };
    const k = h.findIndex((x) => x.chave === item.chave);
    if (k < 0) return [linha, ...h].slice(0, 60);
    const c = [...h]; c[k] = { ...c[k], estado: item.estado, erro: item.erro }; return c;
  }), []);

  /** Imprime o que falta de um caminhão (só os produtos que têm etiqueta; `produtos` = só esses). Devolve quantas saíram. */
  const imprimirCaminhao = useCallback(async (cam, produtos) => {
    let itens = cam.itens.filter((it) => it.tem_etiqueta && (!produtos || produtos.includes(it.produto_id)));
    // etiqueta enviada agora há pouco em outro computador: atualiza a cópia daqui antes
    if (itens.some((it) => !etiquetasDoProduto(it.codigo, cam.cliente_id)?.length)) await atualizarEtiquetas(true).catch(() => {});
    itens = itens.filter((it) => etiquetasDoProduto(it.codigo, cam.cliente_id)?.length);
    if (!itens.length) return 0;
    const r = await imprimirReservando(cam.id, { itens: itens.map((it) => ({ produto_id: it.produto_id, quantidade: it.pendentes })), aoProduto: (item) => registrar(cam, item) });
    return r.impressas;
  }, [registrar]);

  /** Uma impressão por vez, na ordem. alvo = 'tudo' ou o número de um caminhão (botões daqui; no modo na hora, as peças novas). */
  const rodar = async () => {
    const f = fila.current;
    f.rodando = true; setImprimindo(true);
    try {
      while (f.tudo || f.caminhoes.size) {
        const tudo = f.tudo, ids = [...f.caminhoes];
        f.tudo = false; f.caminhoes.clear();
        const r = await carregar();
        if (!r) break;
        for (const cam of r.caminhoes.filter((c) => tudo || ids.includes(c.id))) {
          try { await imprimirCaminhao(cam); } catch (e) { setAviso(semConexao(e) ? 'Sem internet agora: imprima de novo quando a conexão voltar.' : e.message); }
        }
      }
    } finally { f.rodando = false; setImprimindo(false); carregar(); }
  };
  const rodarRef = useRef(rodar); rodarRef.current = rodar;
  const pedir = useCallback((alvo) => {
    const f = fila.current;
    if (alvo === 'tudo') f.tudo = true; else f.caminhoes.add(alvo);
    if (!f.rodando) rodarRef.current();
  }, []);

  // lista sempre atualizada (com a tela aberta, ligada ou não)
  useEffect(() => {
    atualizarEtiquetas(true).catch(() => {});
    carregar();
    let t = null;
    const agendar = () => { clearTimeout(t); t = setTimeout(() => (estRef.current.ligada && estRef.current.modo === 'hora' ? pedir('tudo') : carregar()), 300); };
    const fora = aoMudarJa((e) => {
      const u = e?.url || '';
      if (/\/etiquetas-imagem/.test(u)) { atualizarEtiquetas(true).catch(() => {}).finally(agendar); return; }
      if (/\/carregamentos\/\d+\/(bipar|retirar|finalizar|cancelar)|\/estacao-etiquetas\/(reservar|devolver)/.test(u) || u === '*reconectou') agendar();
    });
    const intervalo = setInterval(() => (estRef.current.ligada && estRef.current.modo === 'hora' ? pedir('tudo') : carregar()), 10000);
    return () => { fora(); clearInterval(intervalo); clearTimeout(t); };
  }, [carregar, pedir]);

  // ligada: avisa os celulares, marca "estação aberta neste computador" e mantém a tela acesa
  useEffect(() => {
    if (!ligada) return undefined;
    marcarEstacaoAberta();
    const avisarLigada = () => post('/estacao-etiquetas/ligar', { estacao: estRef.current.id, nome: estRef.current.nome, modo: estRef.current.modo }).catch(() => {});
    const avisarDesligada = () => avisarEstacaoDesligada(estRef.current.id);
    const mostrou = (e) => { if (e.persisted) { avisarLigada(); carregar(); } };
    avisarLigada();
    carregar();
    if (estRef.current.modo === 'hora') pedir('tudo');
    const viva = setInterval(marcarEstacaoAberta, 2000);
    window.addEventListener('pagehide', avisarDesligada);
    window.addEventListener('pageshow', mostrou);
    let trava = null;
    const prender = async () => { try { trava = await navigator.wakeLock?.request('screen'); } catch { /* sem trava de tela */ } };
    prender();
    const voltou = () => { if (document.visibilityState === 'visible') { prender(); carregar(); } };
    document.addEventListener('visibilitychange', voltou);
    return () => {
      clearInterval(viva);
      window.removeEventListener('pagehide', avisarDesligada);
      window.removeEventListener('pageshow', mostrou);
      document.removeEventListener('visibilitychange', voltou);
      try { trava?.release?.(); } catch { /* já solta */ }
      desmarcarEstacaoAberta();
      avisarDesligada();
    };
  }, [ligada, carregar, pedir]);

  const ligar = () => setEst(salvarEstacao({ ligada: true }));
  const desligar = () => setEst(salvarEstacao({ ligada: false }));
  const mudarNome = (nome) => setEst(salvarEstacao({ nome: nome.slice(0, 60) }));
  const mudarModo = async (modo) => {
    if (modo === est.modo) return;
    if (modo === 'hora' && ligada && (dados?.para_imprimir || 0) > 0) {
      const ok = await dialog({ titulo: 'Imprimir na hora?', tom: 'ok', confirmar: `Imprimir as ${dados.para_imprimir} agora`,
        mensagem: `Daqui em diante cada peça bipada sai na hora. As ${dados.para_imprimir} etiquetas que estão na lista também vão sair agora.` });
      if (!ok) return;
    }
    const novo = salvarEstacao({ modo });
    estRef.current = novo; // as consultas que saem agora já levam o modo novo
    setEst(novo);
    // os celulares passam a dizer "saem assim que você bipa" ou "vão para a lista"
    if (ligada) post('/estacao-etiquetas/ligar', { estacao: novo.id, nome: novo.nome, modo }).catch(() => {});
    if (modo === 'hora' && ligada) pedir('tudo');
  };
  const dispensar = async (cam) => {
    const ok = await dialog({ titulo: 'Não imprimir estas etiquetas?', tom: 'erro', confirmar: 'Não imprimir',
      mensagem: `${numero(cam.id)} · ${cam.cliente}: as ${plural(cam.para_imprimir + cam.sem_etiqueta, 'etiqueta', 'etiquetas')} que faltam saem da lista sem imprimir (ex.: este cliente não usa etiqueta, ou já foram impressas por fora).` });
    if (!ok) return;
    try { await post('/estacao-etiquetas/reservar', { carregamento_id: cam.id, dispensar: true }); toast('Etiquetas dispensadas'); carregar(); }
    catch (e) { toast(e.message, 'ERRO'); }
  };
  const reimprimir = (x) => {
    const r = imprimirDoProduto({ codigo: x.codigo, descricao: x.descricao, cliente_id: x.cliente_id, quantidade: x.quantidade });
    if (!r.ok) return toast('Este produto não tem mais etiqueta neste computador.', 'ALERTA');
    const chave = x.chave + ':r' + Date.now();
    const linha = { ...x, chave, em: new Date().toISOString(), estado: 'imprimindo', erro: null, reimpressa: true };
    setHistorico((h) => [linha, ...h].slice(0, 60));
    r.impressao.then(() => setHistorico((h) => h.map((y) => (y.chave === chave ? { ...y, estado: 'ok' } : y))),
      (e) => setHistorico((h) => h.map((y) => (y.chave === chave ? { ...y, estado: 'erro', erro: e.message } : y))));
  };

  const caminhoes = dados?.caminhoes || [];
  const total = dados?.para_imprimir || 0;
  const outras = dados?.outras_estacoes || [];
  const direto = cfg.modo === 'direto';
  const ultimaFalhou = historico.find((x) => x.estado === 'ok' || x.estado === 'erro')?.estado === 'erro';
  return (
    <div className="pagina est-pagina">
      <Cabecalho icone="🖨️" titulo="Estação de etiquetas"
        descricao="Deixe esta tela aberta no computador da impressora. Conforme bipam no Carregamento (no celular), a lista do que falta imprimir vai se formando aqui, por caminhão." />

      <Cartao className={'est-status' + (ligada ? ' ligada' : '')}>
        <div className="est-luz">
          {ligada ? <><span className="est-pulso" aria-hidden /> <b>Estação ligada</b> <span className="muted">— {est.modo === 'hora' ? 'cada peça bipada sai na hora' : 'as peças bipadas vão para a lista abaixo; toque em Imprimir tudo quando quiser'}</span></>
            : <><span className="est-apagada" aria-hidden /> <b>Estação desligada</b> <span className="muted">— {est.modo === 'hora' ? 'as etiquetas não estão saindo na hora' : 'a lista continua se formando; dá para imprimir tudo daqui a qualquer hora'}</span></>}
        </div>
        <div className="pequeno muted">
          Impressora: {direto ? <>{cfg.impressora?.name || 'Zebra (escolha em Configurar)'} · direto pelo Zebra Browser Print</> : 'pela janela de impressão do navegador'} · rolo {cfg.largura} x {cfg.altura} mm
          {conferido && <> · lista conferida às {hora(conferido)}</>}
        </div>
        <div className="est-linha">
          <Campo rotulo="Nome deste computador" dica="aparece para quem bipa no celular"><input value={est.nome || ''} onChange={(e) => mudarNome(e.target.value)} placeholder="ex.: Computador da expedição" /></Campo>
          <div className="linha-botoes est-botoes">
            {ligada ? <button type="button" className="btn btn-leve" onClick={desligar}>■ Desligar</button>
              : <button type="button" className="btn btn-primario est-ligar" onClick={ligar}>▶ Ligar a estação</button>}
            <button type="button" className="btn btn-leve" onClick={() => setConfig(true)}>Configurar impressora e imprimir teste</button>
          </div>
        </div>
        <div className="est-modos" role="radiogroup" aria-label="Quando imprimir">
          <span className="campo-rotulo">Quando imprimir</span>
          <label className={'est-modo' + (est.modo === 'lista' ? ' escolhido' : '')}>
            <input type="radio" name="est-modo" checked={est.modo === 'lista'} onChange={() => mudarModo('lista')} />
            <span><b>Tudo de uma vez</b><span className="muted pequeno">A lista vai juntando as peças bipadas nos celulares; sai tudo quando você tocar em Imprimir tudo, aqui.</span></span>
          </label>
          <label className={'est-modo' + (est.modo === 'hora' ? ' escolhido' : '')}>
            <input type="radio" name="est-modo" checked={est.modo === 'hora'} onChange={() => mudarModo('hora')} />
            <span><b>Na hora</b><span className="muted pequeno">Cada peça bipada já sai, com a estação ligada.</span></span>
          </label>
        </div>
        {!direto && <p className="pequeno txt-alerta est-dica">Recomendado: em Configurar, escolha "Direto na impressora (Zebra Browser Print)". Pelo navegador, cada produto abre a janela de impressão (a não ser pelo atalho que a tela de Configurar mostra).</p>}
        {direto && !cfg.impressora && <p className="pequeno txt-alerta est-dica">Escolha a impressora em Configurar e imprima uma etiqueta de teste.</p>}
        {ligada && outras.length > 0 && <div className="est-aviso">Outro computador também está ligado como estação ({outras.join(', ')}). As etiquetas não saem em dobro, mas podem se dividir entre as duas impressoras: deixe só um ligado.</div>}
        {aviso && <div className="est-aviso">{aviso}</div>}
        {ultimaFalhou && (
          <div className="est-aviso est-falhou" role="alert">
            <b>A última etiqueta não saiu</b> e voltou para a lista. {direto ? 'Confira se o Zebra Browser Print está aberto (perto do relógio do Windows), se a impressora está ligada e tem etiqueta.' : 'Confira se a impressora está ligada e tem etiqueta.'}
            {' '}<button type="button" className="btn btn-alerta btn-p" disabled={imprimindo} onClick={() => pedir('tudo')}>↻ Imprimir de novo</button>
          </div>
        )}
      </Cartao>

      <Cartao className="est-lista" semPadding
        titulo={<>🧾 Para imprimir {total > 0 && <span className="chip azul">{plural(total, 'etiqueta', 'etiquetas')}</span>}</>}
        descricao="Peças bipadas que ainda não tiveram etiqueta, por caminhão (os abertos e os fechados nos últimos 3 dias)."
        acoes={<button type="button" className="btn btn-primario est-imprimir-tudo" disabled={!total || imprimindo} onClick={() => pedir('tudo')}>{imprimindo ? 'Imprimindo…' : `🖨️ Imprimir tudo${total ? ` (${total})` : ''}`}</button>}>
        {!dados ? <div className="est-carregando muted pequeno">Carregando a lista…</div> : !caminhoes.length ? (
          <Vazio icone="✅" titulo="Nada para imprimir">Quando bipar peças no Carregamento, elas aparecem aqui até a etiqueta sair.</Vazio>
        ) : caminhoes.map((cam) => (
          <section key={cam.id} className="est-caminhao" aria-label={'Caminhão ' + numero(cam.id)}>
            <div className="est-caminhao-cab">
              <div className="est-caminhao-txt">
                <b>🚛 {numero(cam.id)} · {cam.cliente}</b>
                <span className="muted pequeno">{cam.placa ? cam.placa + ' · ' : ''}{cam.status === 'ABERTO' ? 'carregando' : `fechado ${fmtDataHora(cam.finalizado_em)}`}
                  {' · '}{plural(cam.para_imprimir, 'etiqueta', 'etiquetas')} para imprimir{cam.sem_etiqueta ? ` · ${cam.sem_etiqueta} sem etiqueta` : ''}</span>
              </div>
              <div className="linha-botoes">
                <button type="button" className="btn btn-secundario btn-p est-imprimir" disabled={!cam.para_imprimir || imprimindo} onClick={() => pedir(cam.id)}>🖨️ Imprimir {cam.para_imprimir || ''}</button>
                <button type="button" className="btn btn-leve btn-p" onClick={() => dispensar(cam)}>Não imprimir</button>
              </div>
            </div>
            <div className="tabela-rolagem sem-borda"><table className="tabela est-tabela">
              <thead><tr><th>Produto</th><th className="num">No caminhão</th><th className="num">Já impressas</th><th className="num">Para imprimir</th><th></th></tr></thead>
              <tbody>{cam.itens.map((it) => (
                <tr key={it.produto_id} className={it.tem_etiqueta ? '' : 'est-l-sem'}>
                  <td><b>{it.codigo}</b><div className="muted pequeno">{it.descricao}</div></td>
                  <td className="num">{it.no_caminhao}</td>
                  <td className="num">{it.impressas}</td>
                  <td className="num"><b>{it.pendentes}</b></td>
                  <td>{it.tem_etiqueta ? null : (
                    <span className="est-sem-etq"><span className="pequeno txt-alerta">⚠️ sem etiqueta</span>
                      <button type="button" className="btn btn-alerta btn-p" onClick={() => setResolver({ carregamento_id: cam.id, produto_id: it.produto_id, codigo: it.codigo, descricao: it.descricao, cliente_id: cam.cliente_id, quantidade: it.pendentes })}>Enviar ou escolher etiqueta</button></span>
                  )}</td>
                </tr>
              ))}</tbody>
            </table></div>
          </section>
        ))}
      </Cartao>

      {historico.length > 0 && (
        <Cartao titulo="🧾 Últimas impressas" semPadding>
          <div className="tabela-rolagem"><table className="tabela est-tabela est-historico">
            <thead><tr><th>Hora</th><th>Caminhão</th><th>Produto</th><th className="num">Peças</th><th>Etiqueta</th><th></th></tr></thead>
            <tbody>{historico.map((x) => (
              <tr key={x.chave} className={'est-l-' + x.estado}>
                <td>{hora(x.em)}</td>
                <td className="pequeno">{numero(x.carregamento_id)}<div className="muted">{x.cliente}</div></td>
                <td><b>{x.codigo}</b><div className="muted pequeno">{x.descricao}</div></td>
                <td className="num">{x.quantidade}</td>
                <td className="pequeno est-estado">{ESTADOS[x.estado]}{x.reimpressa ? ' (de novo)' : ''}{x.erro && <div className="txt-erro">{x.erro}</div>}</td>
                <td>{x.estado === 'ok' && <button type="button" className="btn btn-leve btn-p" onClick={() => reimprimir(x)} title="Papel enroscou ou saiu falhada: imprime de novo">↻ Reimprimir</button>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </Cartao>
      )}

      <details className="cartao est-guardar">
        <summary><b>📂 Guardar as etiquetas do ZebraDesigner</b> <span className="muted pequeno">— para os produtos que ainda não têm etiqueta: imprima cada uma uma vez e ela entra sozinha</span></summary>
        <GuardarEtiquetas aoGuardar={() => carregar()} />
      </details>

      <Ajuda id="estacao-etiquetas" passos={[
        'Neste computador (o que está com a TLP 2844 no USB): instale o Zebra Browser Print, toque em Configurar, escolha "Direto na impressora" e imprima uma etiqueta de teste. Faça isso uma vez só.',
        'Toque em "Ligar a estação" e deixe esta tela aberta: os celulares passam a mostrar em qual computador as etiquetas saem. Ela pode ficar atrás de outras janelas. Ao abrir de novo, liga sozinha.',
        'Nos celulares, bipe normalmente no Carregamento: cada peça entra aqui, em "Para imprimir", e o celular mostra quantas faltam. Terminou (ou quer as etiquetas agora)? Toque em "Imprimir tudo" aqui (ou em "Imprimir" de um caminhão) — sai tudo de uma vez, produto por produto.',
        'Prefere que cada peça saia assim que for bipada? Em "Quando imprimir", escolha "Na hora" e deixe a estação ligada (o computador não pode dormir).',
        'Produto sem etiqueta aparece com "Enviar ou escolher etiqueta": envie o arquivo dele e as que faltam saem na hora. Peça retirada do caminhão sai da lista sozinha. A mesma peça nunca sai duas vezes; a que não sair (impressora desligada) volta para a lista.',
      ]} />

      {config && <ConfigEtiquetaModal estacao podeCadastrar={pode('cadastros')} onFechar={() => setConfig(false)} />}
      {resolver && (
        <SemEtiquetaModal item={resolver} onFechar={() => setResolver(null)}
          onSalvo={async (it) => {
            setResolver(null);
            const r = await carregar();
            const cam = r?.caminhoes.find((c) => c.id === it.carregamento_id);
            if (cam) imprimirCaminhao(cam, [it.produto_id]).catch((e) => toast(e.message, 'ERRO')).finally(carregar);
          }} />
      )}
    </div>
  );
}
