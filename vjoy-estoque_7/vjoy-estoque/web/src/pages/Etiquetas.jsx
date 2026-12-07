import { useEffect, useRef, useState } from 'react';
import JsBarcode from 'jsbarcode';
import { Link, useSearchParams } from 'react-router-dom';
import { get } from '../api.js';
import { useCarregar, Cabecalho, Ajuda, Campo, Cartao, Vazio } from '../components/ui.jsx';
import EtiquetasTermica from './EtiquetasTermica.jsx';

function Barras({ valor, altura = 70 }) {
  const ref = useRef();
  useEffect(() => { try { JsBarcode(ref.current, valor, { format: 'CODE128', height: altura, displayValue: true, fontSize: 16, margin: 4 }); } catch {} }, [valor, altura]);
  return <svg ref={ref} />;
}

export default function Etiquetas() {
  const [params, setParams] = useSearchParams();
  const [tipo, setTipoBruto] = useState(params.get('aba') === 'termica' ? 'termica' : 'clientes');
  const setTipo = (t) => { setTipoBruto(t); setParams(t === 'termica' ? { aba: 'termica' } : {}, { replace: true }); };
  const [sel, setSel] = useState(new Set());
  const [busca, setBusca] = useState('');
  const clientes = useCarregar(() => get('/clientes'), []);
  const ruas = useCarregar(() => get('/localizacoes'), []);
  const produtos = useCarregar(() => get('/produtos?busca=' + encodeURIComponent(busca)), [busca]);
  const lista = tipo === 'clientes' ? (clientes.dados || []).filter((c) => !busca || c.nome.includes(busca.toUpperCase())) : tipo === 'ruas' ? ruas.dados || [] : produtos.dados || [];
  const alternar = (id) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const escolhidos = lista.filter((x) => sel.has(x.id));
  const abas = (
<div className="abas">{[['clientes', '🏷️ Clientes'], ['ruas', '🛣️ Ruas'], ['produtos', '🧾 Produtos'], ['termica', '🖨️ Térmica (ao bipar)']].map(([k, t]) => <button key={k} className={tipo === k ? 'ativa' : ''} onClick={() => { setTipo(k); setSel(new Set()); }}>{t}</button>)}</div>
  );
  if (tipo === 'termica') return (
    <div className="pagina">
      <Cabecalho icone="🖨️" titulo="Etiquetas" descricao="Etiqueta da impressora térmica (TLP 2844): sai sozinha, uma por peça, quando o produto é bipado no Carregamento." />
      {abas}
      <EtiquetasTermica />
    </div>
  );
  return (
    <div className="pagina">
      <div className="nao-imprimir">
        <Cabecalho icone="🖨️" titulo="Etiquetas"
          descricao="Imprima etiquetas com código de barras para colar nas ruas do depósito, nos produtos dos clientes ou nos próprios produtos."
          acoes={<button className="btn btn-primario" disabled={!escolhidos.length} onClick={() => window.print()}>🖨️ Imprimir {escolhidos.length} etiqueta(s)</button>} />
        <Ajuda id="etiquetas" passos={[
          'Escolha o tipo de etiqueta: Clientes, Ruas ou Produtos.',
          'Marque as que quer imprimir (ou “Selecionar todos”). Elas aparecem na pré-visualização no fim da página.',
          'Toque em “Imprimir”. Saem 2 etiquetas por linha na folha; o resto da tela não é impresso.',
        ]} />
        {abas}
        <div className="filtros cad-filtros-et">
          {tipo !== 'ruas' && <Campo rotulo={tipo === 'clientes' ? 'Buscar cliente' : 'Buscar produto'}><input className="busca" placeholder={tipo === 'clientes' ? 'Nome do cliente' : 'Código ou descrição'} value={busca} onChange={(e) => setBusca(e.target.value)} /></Campo>}
          <div className="linha-botoes cad-sel-botoes">
            <button className="btn btn-leve" onClick={() => setSel(new Set(lista.map((x) => x.id)))}>Selecionar todos ({lista.length})</button>
            <button className="btn btn-leve" onClick={() => setSel(new Set())}>Limpar</button>
          </div>
        </div>
        <div className="filtros-resumo"><span><b>{escolhidos.length}</b> de {lista.length} marcada(s) para imprimir</span></div>
        {!lista.length ? (
          tipo === 'ruas' ? <Vazio icone="🛣️" titulo="Nenhuma rua cadastrada" acao={<Link className="btn btn-primario" to="/ruas">Cadastrar ruas</Link>}>Cadastre as ruas do depósito para imprimir as etiquetas delas.</Vazio>
            : busca ? <Vazio icone="🔍" titulo="Nada encontrado" acao={<button className="btn btn-leve" onClick={() => setBusca('')}>Limpar busca</button>}>Tente outro nome ou código.</Vazio>
              : <Vazio icone={tipo === 'clientes' ? '🏷️' : '🧾'} titulo={tipo === 'clientes' ? 'Nenhum cliente cadastrado' : 'Nenhum produto no catálogo'} acao={<Link className="btn btn-primario" to={tipo === 'clientes' ? '/clientes' : '/produtos'}>{tipo === 'clientes' ? 'Ir para Clientes' : 'Ir para Produtos'}</Link>}>Eles aparecem aqui depois de cadastrados ou importados.</Vazio>
        ) : (
          <div className="lista-sel cad-lista-sel">
            {lista.map((x) => <label key={x.id} className="check-linha"><input type="checkbox" checked={sel.has(x.id)} onChange={() => alternar(x.id)} /> <span className="cad-sel-txt"><b>{x.nome || x.codigo}</b> {x.rua && <span className="chip azul">📍 {x.rua}</span>} {tipo === 'produtos' && <span className="muted pequeno">{x.descricao}</span>}{tipo === 'ruas' && x.descricao && <span className="muted pequeno">{x.descricao}</span>}</span></label>)}
          </div>
        )}
        <h2 className="cad-sec">Pré-visualização <span className="muted pequeno">— é assim que vai sair no papel</span></h2>
        {!escolhidos.length && <Vazio icone="🖨️" titulo="Nenhuma etiqueta marcada">Marque itens na lista acima para ver como as etiquetas vão ficar.</Vazio>}
      </div>
      <div className="etiquetas">
        {escolhidos.map((x) => (
          <div key={x.id} className="etiqueta">
            {tipo === 'clientes' && <><div className="et-nome">{x.nome}</div><div className="et-rua">📍 RUA {x.rua || '—'}</div><Barras valor={x.codigo_barras} /></>}
            {tipo === 'ruas' && <><div className="et-rua et-rua-g">RUA {x.codigo}</div><Barras valor={x.codigo} /></>}
            {tipo === 'produtos' && <><div className="et-nome">{x.descricao}</div><Barras valor={x.codigo_barras} altura={60} /></>}
          </div>
        ))}
      </div>
    </div>
  );
}
