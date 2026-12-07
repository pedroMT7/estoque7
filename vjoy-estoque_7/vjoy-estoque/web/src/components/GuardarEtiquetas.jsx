// Guardar sozinho as etiquetas que o ZebraDesigner imprime para arquivo (pedido de 25/11/2026: "vc n consegue pegar os modelos
// que mandei de etiqueta e armazenar?"). Os arquivos .nlbl do ZebraDesigner são trancados (só ele abre), então cada etiqueta
// precisa ser impressa uma vez para arquivo. Para não ter de salvar e enviar um por um: a impressora "TLP 2844 - Arquivo" grava
// numa pasta do computador e esta tela vigia a pasta (Chrome/Edge, com a permissão da pessoa). Cada etiqueta nova é enviada na
// hora e ligada ao produto pelo código de barras de dentro dela; se não ligar, a pessoa escolhe o produto ali mesmo.
import { useCallback, useEffect, useRef, useState } from 'react';
import { get, post, put } from '../api.js';
import { atualizarEtiquetas, configEtiqueta } from '../etiqueta.js';
import { prepararArquivoEtiqueta } from '../etiquetaArquivo.js';
import { Miniatura } from './EtiquetaAuto.jsx';

const PODE = typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
const INTERVALO = 1500;

// a pasta escolhida fica lembrada neste computador (IndexedDB): da próxima vez é só tocar em "Continuar"
const BANCO = 'vjoy-pastas', TABELA = 'pastas', CHAVE = 'etiquetas-zebradesigner';
function abrirBanco() {
  return new Promise((ok, erro) => {
    const r = indexedDB.open(BANCO, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(TABELA);
    r.onsuccess = () => ok(r.result); r.onerror = () => erro(r.error);
  });
}
async function lembrarPasta(h) {
  try { const b = await abrirBanco(); await new Promise((ok, erro) => { const t = b.transaction(TABELA, 'readwrite'); t.objectStore(TABELA).put(h, CHAVE); t.oncomplete = ok; t.onerror = () => erro(t.error); }); b.close(); }
  catch { /* sem IndexedDB (janela anônima): escolhe a pasta de novo da próxima vez */ }
}
async function pastaLembrada() {
  try { const b = await abrirBanco(); const h = await new Promise((ok) => { const r = b.transaction(TABELA).objectStore(TABELA).get(CHAVE); r.onsuccess = () => ok(r.result || null); r.onerror = () => ok(null); }); b.close(); return h; }
  catch { return null; }
}
const marca = (f) => `${f.lastModified}:${f.size}`;
const hora = () => new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Escolher o produto de uma etiqueta que não ligou sozinha */
function EscolherProduto({ onEscolher }) {
  const [txt, setTxt] = useState('');
  const [lista, setLista] = useState([]);
  useEffect(() => {
    const t = txt.trim();
    if (t.length < 2) { setLista([]); return undefined; }
    let vivo = true;
    const id = setTimeout(() => get('/produtos?limite=8&busca=' + encodeURIComponent(t)).then((l) => vivo && setLista(Array.isArray(l) ? l : [])).catch(() => vivo && setLista([])), 250);
    return () => { vivo = false; clearTimeout(id); };
  }, [txt]);
  return (
    <div className="gz-escolher">
      <input className="dp-input" value={txt} onChange={(e) => setTxt(e.target.value)} placeholder="De qual produto é? Digite o código ou parte da descrição" aria-label="Produto da etiqueta" />
      {lista.map((p) => <button key={p.codigo} type="button" className="etq-sugestao" onClick={() => onEscolher(p.codigo)}><b>{p.codigo}</b> <span className="muted">{p.descricao}</span></button>)}
    </div>
  );
}

export default function GuardarEtiquetas({ aoGuardar }) {
  const [pasta, setPasta] = useState(null); // FileSystemDirectoryHandle vigiada agora
  const [lembrada, setLembrada] = useState(null); // pasta da vez anterior (precisa de um toque para continuar)
  const [guardadas, setGuardadas] = useState([]); // { chave, id, nome, produto_codigo, ligada_por, substituidas, mantidas, erro, em }
  const [jaEstavam, setJaEstavam] = useState([]); // arquivos que já estavam na pasta quando começou a vigiar
  const [erro, setErro] = useState('');
  const vistos = useRef(new Map()); // nome → marca do arquivo já tratado
  const quase = useRef(new Map()); // nome → marca vista na volta anterior (só envia quando parar de mudar)
  const nomes = useRef(new Set()); // nomes já usados nesta vez (a porta com nome fixo grava sempre o mesmo arquivo)
  const ocupado = useRef(false);

  useEffect(() => { if (PODE) pastaLembrada().then(setLembrada); }, []);

  const enviar = useCallback(async (arquivo) => {
    const chave = arquivo.name + ':' + marca(arquivo);
    let nome = arquivo.name;
    if (nomes.current.has(nome)) nome = nome.replace(/(\.[^.]+)?$/, ` ${hora()}$1`);
    nomes.current.add(arquivo.name);
    try {
      const dados = await prepararArquivoEtiqueta(arquivo, configEtiqueta());
      if (dados.formato !== 'PRN') return; // a pasta pode ter outros arquivos: só as etiquetas da Zebra entram
      const r = await post('/etiquetas-imagem', { nome, ...dados });
      setGuardadas((g) => [{ chave, id: r.id, nome, produto_codigo: r.produto_codigo, ligada_por: r.ligada_por, substituidas: r.substituidas || [], em: hora() }, ...g].slice(0, 100));
      atualizarEtiquetas(true).catch(() => {});
      aoGuardar?.();
    } catch (e) {
      if (/não é um arquivo de etiqueta/.test(e.message)) return; // outro tipo de arquivo na pasta: ignora
      setGuardadas((g) => [{ chave, nome, erro: e.message, em: hora() }, ...g].slice(0, 100));
    }
  }, [aoGuardar]);

  // vigia a pasta: arquivo novo ou que mudou (a porta com nome fixo grava por cima) é enviado quando parar de mudar
  useEffect(() => {
    if (!pasta) return undefined;
    let vivo = true;
    const volta = async () => {
      if (ocupado.current) return;
      ocupado.current = true;
      try {
        for await (const h of pasta.values()) {
          if (!vivo) break;
          if (h.kind !== 'file') continue;
          const f = await h.getFile();
          const m = marca(f);
          if (vistos.current.get(f.name) === m) continue;
          if (quase.current.get(f.name) !== m) { quase.current.set(f.name, m); continue; } // ainda pode estar sendo gravado
          vistos.current.set(f.name, m);
          await enviar(f);
        }
        setErro('');
      } catch (e) {
        if (vivo) setErro('Não consegui ler a pasta (' + (e.message || e.name) + '). Toque em "Escolher a pasta" de novo.');
      } finally { ocupado.current = false; }
    };
    const t = setInterval(volta, INTERVALO);
    return () => { vivo = false; clearInterval(t); };
  }, [pasta, enviar]);

  const comecar = async (h) => {
    // os arquivos que já estão na pasta não são enviados sozinhos (podem ser antigos): ficam num botão à parte
    const ja = [];
    vistos.current = new Map(); quase.current = new Map();
    for await (const x of h.values()) if (x.kind === 'file') { const f = await x.getFile(); vistos.current.set(f.name, marca(f)); ja.push(x); }
    setJaEstavam(ja); setPasta(h); setErro('');
  };
  const escolher = async () => {
    try {
      const h = await window.showDirectoryPicker({ id: 'vjoy-etiquetas', mode: 'read' });
      await lembrarPasta(h);
      setLembrada(h);
      await comecar(h);
    } catch (e) { if (e?.name !== 'AbortError') setErro(e.message || String(e)); }
  };
  const continuar = async () => {
    try {
      const p = await lembrada.requestPermission?.({ mode: 'read' });
      if (p && p !== 'granted') return setErro('Sem permissão para ler a pasta. Toque em "Escolher a pasta".');
      await comecar(lembrada);
    } catch (e) { setErro(e.message || String(e)); }
  };
  const enviarAntigos = async () => {
    const lista = jaEstavam; setJaEstavam([]);
    for (const h of lista) await enviar(await h.getFile());
  };
  const ligar = async (g, codigo) => {
    try {
      const r = await put(`/etiquetas-imagem/${g.id}`, { produto_codigo: codigo });
      setGuardadas((l) => l.map((x) => (x.chave === g.chave ? { ...x, produto_codigo: codigo, ligada_por: 'escolhida', substituidas: r.substituidas || [] } : x)));
      atualizarEtiquetas(true).catch(() => {});
      aoGuardar?.();
    } catch (e) { setGuardadas((l) => l.map((x) => (x.chave === g.chave ? { ...x, erroLigar: e.message } : x))); }
  };
  // a nova trocou a que o produto tinha; "manter as duas" (ex.: volume 1 e volume 2 em arquivos separados) liga a anterior de novo
  const manterAsDuas = async (g) => {
    try {
      for (const x of g.substituidas) await put(`/etiquetas-imagem/${x.id}`, { produto_codigo: g.produto_codigo, manter: true });
      setGuardadas((l) => l.map((y) => (y.chave === g.chave ? { ...y, substituidas: [], mantidas: true } : y)));
      atualizarEtiquetas(true).catch(() => {});
      aoGuardar?.();
    } catch (e) { setGuardadas((l) => l.map((y) => (y.chave === g.chave ? { ...y, erroLigar: e.message } : y))); }
  };

  const semProduto = guardadas.filter((g) => g.id && !g.produto_codigo).length;
  return (
    <div className="gz">
      {!PODE ? (
        <p className="pequeno txt-alerta">Para guardar sozinho, abra o sistema no <b>Chrome</b> ou no <b>Edge</b> deste computador. Neste navegador, use "Enviar etiquetas" com os arquivos.</p>
      ) : pasta ? (
        <div className="gz-vigiando">
          <span className="est-pulso" aria-hidden /> <span><b>Vigiando a pasta {pasta.name}</b> <span className="muted pequeno">— imprima as etiquetas no ZebraDesigner na impressora "TLP 2844 - Arquivo": cada uma aparece aqui</span></span>
          <button type="button" className="btn btn-leve btn-p" onClick={() => setPasta(null)}>Parar</button>
        </div>
      ) : (
        <div className="linha-botoes">
          <button type="button" className="btn btn-primario" onClick={escolher}>📂 Escolher a pasta (ex.: C:\Etiquetas)</button>
          {lembrada && <button type="button" className="btn btn-secundario" onClick={continuar}>▶ Continuar vigiando "{lembrada.name}"</button>}
        </div>
      )}
      {erro && <div className="pequeno txt-erro">{erro}</div>}
      {pasta && jaEstavam.length > 0 && (
        <div className="pequeno gz-antigos">Já havia {jaEstavam.length} arquivo(s) na pasta. <button type="button" className="btn btn-leve btn-p" onClick={enviarAntigos}>Enviar também esses</button></div>
      )}
      {guardadas.length > 0 && (
        <div className="gz-lista">
          <div className="pequeno"><b>{guardadas.filter((g) => g.id).length} guardada(s)</b>{semProduto ? <> · <span className="txt-alerta">{semProduto} sem produto: escolha abaixo</span></> : null}</div>
          {guardadas.map((g) => (
            <div key={g.chave} className={'gz-item' + (g.erro ? ' erro' : !g.produto_codigo ? ' sem-produto' : '')}>
              {g.id ? <Miniatura id={g.id} /> : <div className="etq-mini"><span className="pequeno txt-erro">não entrou</span></div>}
              <div className="gz-info">
                <div className="etq-img-nome">{g.nome} <span className="muted pequeno">· {g.em}</span></div>
                {g.erro ? <div className="pequeno txt-erro">{g.erro}</div>
                  : g.produto_codigo ? <>
                    <div className="pequeno"><span className="chip verde">✓ {g.produto_codigo}</span> {g.ligada_por === 'codigo_de_barras' ? 'ligada pelo código de barras da etiqueta' : g.ligada_por === 'nome' ? 'ligada pelo nome do arquivo' : 'ligada'}</div>
                    {g.substituidas?.length > 0 && (
                      <div className="pequeno gz-trocou">🔁 <b>Trocou a etiqueta que esse produto tinha</b> ({g.substituidas.map((x) => x.nome).join(', ')}). A anterior ficou guardada.{' '}
                        <button type="button" className="btn btn-link pequeno" onClick={() => manterAsDuas(g)}>Manter as duas</button> <span className="muted">(ex.: volume 1 e volume 2)</span></div>
                    )}
                    {g.mantidas && <div className="pequeno muted">As duas valem: saem as duas a cada peça.</div>}
                    {g.erroLigar && <div className="pequeno txt-erro">{g.erroLigar}</div>}
                  </>
                    : <><div className="pequeno txt-alerta">Não achei o produto pelo código de barras.</div><EscolherProduto onEscolher={(c) => ligar(g, c)} />{g.erroLigar && <div className="pequeno txt-erro">{g.erroLigar}</div>}</>}
              </div>
            </div>
          ))}
        </div>
      )}
      <details className="etq-passos gz-passos" open={!pasta && !lembrada}>
        <summary>Como preparar (uma vez só, no computador do ZebraDesigner)</summary>
        <ol>
          <li><b>Crie a pasta</b> <code>C:\Etiquetas</code>.</li>
          <li><b>Impressora que grava na pasta.</b> No Windows: Impressoras e scanners → Adicionar impressora → "A impressora que eu quero não está na lista" → "Adicionar uma impressora local ou de rede com configurações manuais" → <i>Criar uma nova porta</i>: <b>Local Port</b> → nome da porta <code>C:\Etiquetas\etiqueta.prn</code> → o mesmo driver ZDesigner da TLP 2844 ("usar o driver já instalado") → nome <b>TLP 2844 - Arquivo</b>. Já tem a "TLP 2844 - Arquivo"? Em Propriedades da impressora → Portas → Adicionar porta → Local Port → <code>C:\Etiquetas\etiqueta.prn</code>. Assim o Windows grava sem perguntar o nome.</li>
          <li><b>Aqui:</b> toque em "Escolher a pasta", escolha <code>C:\Etiquetas</code> e permita ver os arquivos.</li>
          <li><b>No ZebraDesigner:</b> abra a etiqueta → Imprimir → impressora <b>TLP 2844 - Arquivo</b> → Imprimir. Ela aparece aqui na hora, já ligada ao produto pelo código de barras (ou escolha o produto). Abra a próxima e repita. Comece pelos produtos que mais saem ("Faltam etiquetas").</li>
        </ol>
      </details>
    </div>
  );
}
