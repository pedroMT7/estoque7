import { useEffect, useState } from 'react';
import { api, get, post, put } from '../api.js';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import { Carregando, ErroBox, Modal, useCarregar, useToast, useDialog, Cabecalho, Ajuda, Campo, Cartao, Vazio } from '../components/ui.jsx';
import { fmtDataHora } from '../util.js';

export default function Produtos() {
  const toast = useToast();
  const { pode } = useAuth();
  const [texto, setTexto] = useState('');
  const [busca, setBusca] = useState('');
  // pesquisa enquanto digita, mas só depois de uma pausa (não faz um pedido por letra)
  useEffect(() => { const t = setTimeout(() => setBusca(texto.trim()), 250); return () => clearTimeout(t); }, [texto]);
  const limpar = () => { setTexto(''); setBusca(''); };
  const { dados, carregando, erro, recarregar } = useCarregar(() => get('/produtos?busca=' + encodeURIComponent(busca)), [busca]);
  const [edit, setEdit] = useState(null);
  const dialog = useDialog();
  const desconhecidos = useCarregar(() => get('/produtos/codigos-desconhecidos'), []);
  const [arq, setArq] = useState(null), [resImp, setResImp] = useState(null), [imp, setImp] = useState(false);
  const [arqCat, setArqCat] = useState(null), [resCat, setResCat] = useState(null), [impCat, setImpCat] = useState(false);
  const importarCatalogo = async () => {
    setImpCat(true); setResCat(null);
    try { const f = new FormData(); f.append('arquivo', arqCat); const r = await api('/produtos/catalogo/importar', { method: 'POST', form: f }); setResCat(r); recarregar(true); }
    catch (e) { toast(e.message, 'ERRO'); } finally { setImpCat(false); }
  };
  const vincular = async (codigo) => { const p = await dialog({ tipo: 'vincular', codigo }); if (p) { toast(`${codigo} vinculado a ${p.codigo}`); desconhecidos.recarregar(true); recarregar(true); } };
  const importar = async () => {
    setImp(true); setResImp(null);
    try { const f = new FormData(); f.append('arquivo', arq); const r = await api('/produtos/codigos/importar', { method: 'POST', form: f }); setResImp(r); recarregar(true); desconhecidos.recarregar(true); }
    catch (e) { toast(e.message, 'ERRO'); } finally { setImp(false); }
  };
  const salvar = async (f) => {
    try {
      if (f.id) await put('/produtos/' + f.id, { codigo_barras: f.codigo_barras, descricao: f.descricao, ativo: f.ativo });
      else await post('/produtos', f);
      toast('Produto salvo'); setEdit(null); recarregar(true);
    } catch (e) { toast(e.message, 'ERRO'); }
  };
  const pend = desconhecidos.dados?.length || 0;
  const qtd = dados?.length || 0;
  return (
    <div className="pagina">
      <Cabecalho icone="🧾" titulo="Produtos"
        descricao="Catálogo de produtos da fábrica e os códigos de barras que o sistema reconhece na hora de bipar."
        acoes={<button className="btn btn-primario" onClick={() => setEdit({ codigo: '', descricao: '', unidade: 'PC', ativo: true })}>+ Novo produto</button>} />
      <Ajuda id="produtos" passos={[
        'Produtos novos entram sozinhos quando você importa pedidos (itens do tipo PA). Para trazer o catálogo inteiro, use “Atualizar catálogo por planilha”.',
        'Na bipagem o sistema reconhece: o código do produto, o código de barras principal, códigos de barras de outro sistema ligados ao produto, o número do item do pedido (ex.: 043212/1/001) e etiquetas que têm o código do produto dentro.',
        'Se bipar uma etiqueta que o sistema não conhece, ela aparece em “Códigos não reconhecidos”. Ligue-a a um produto uma vez e pronto.',
      ]} />
      {pend > 0 && (
        <a href="#cad-desconhecidos" className="cad-aviso">
          <span className="cad-aviso-ic" aria-hidden>⚠️</span>
          <span><b>{pend} código(s) de barras bipado(s) sem produto.</b><span className="pequeno"> Toque para ver e ligar cada um ao produto certo.</span></span>
          <span aria-hidden>›</span>
        </a>
      )}

      <Cartao titulo="🔎 Pesquisar produto" descricao="Digite o código, o código de barras ou palavras da descrição (em qualquer ordem, com ou sem acento) para conferir códigos, ver quantas peças existem e onde estão, ou editar a descrição." semPadding>
        <div className="cad-cartao-filtros">
          <Campo rotulo="Pesquisar produto" dica="código, código de barras ou descrição — ex.: “baú plus” acha BAU LINHO PLUS">
            <input type="search" className="busca" placeholder="ex.: BBD079 ou BAU PLUS" value={texto} onChange={(e) => setTexto(e.target.value)} enterKeyHint="search" autoComplete="off" />
          </Campo>
          {dados && <div className="filtros-resumo cad-resumo"><span><b>{qtd}</b> produto(s){busca ? <> para “{busca}”</> : ''}</span>{qtd >= 300 && <span className="chip amarelo">mostrando os 300 primeiros — refine a pesquisa</span>}</div>}
        </div>
        <ErroBox erro={erro} />
        {carregando && !dados ? <Carregando /> : !qtd ? (
          busca ? <Vazio icone="🔍" titulo="Nenhum produto encontrado" acao={<button className="btn btn-leve" onClick={limpar}>Limpar pesquisa</button>}>Confira o código ou tente só uma parte da descrição.</Vazio>
            : <Vazio icone="🧾" titulo="O catálogo está vazio" acao={<Link className="btn btn-primario" to="/importar">Importar pedidos</Link>}>Importe pedidos da fábrica ou envie a planilha de produtos em “Atualizar catálogo por planilha”, mais abaixo.</Vazio>
        ) : (
          <div className="tabela-rolagem cad-dentro cad-tabela-alta"><table className="tabela"><thead><tr><th>Código</th><th>Descrição</th><th>Códigos de barras</th><th>Unid.</th><th className="num">Peças na empresa</th><th>Cód. laboratório</th><th></th></tr></thead>
            <tbody>{dados?.map((p) => <tr key={p.id} className={!p.ativo ? 'muted' : ''}><td><b>{p.codigo}</b>{!p.ativo && <div><span className="chip">Inativo</span></div>}</td><td className="cad-col-nome">{p.descricao}</td><td>{p.codigo_barras}{p.codigos_adicionais?.length > 0 && <div className="pequeno muted">+ {p.codigos_adicionais.join(', ')}</div>}</td><td>{p.unidade}</td><td className="num">{p.unidades}</td><td className="pequeno">{p.codigo_laboratorio}</td><td><div className="cad-acoes-linha">{pode('consulta') && <Link className="btn btn-leve btn-p" to={`/consulta?codigo=${encodeURIComponent(p.codigo)}`} title="Em quais clientes e ruas o produto está e os pedidos em aberto">Onde está</Link>}<button className="btn btn-leve btn-p" onClick={() => setEdit(p)}>Editar</button></div></td></tr>)}</tbody></table></div>
        )}
      </Cartao>

      <div id="cad-desconhecidos">
        <Cartao titulo={<>❓ Códigos não reconhecidos {pend > 0 && <span className="chip amarelo">{pend} esperando</span>}</>}
          descricao="Etiquetas que alguém bipou e o sistema não soube de qual produto eram. Toque em “Ligar a produto” e escolha o produto: daí em diante esse código é reconhecido em todas as telas." semPadding>
          {desconhecidos.carregando ? <Carregando /> : !pend ? <Vazio icone="✅" titulo="Nenhum código esperando cadastro">Quando alguém bipar uma etiqueta desconhecida, ela aparece aqui para você ligar ao produto.</Vazio> : (
            <div className="tabela-rolagem cad-dentro"><table className="tabela"><thead><tr><th>Código lido</th><th className="num">Vezes bipado</th><th>Última vez</th><th></th></tr></thead>
              <tbody>{desconhecidos.dados.map((d) => <tr key={d.codigo}><td><b className="codigo-lido">{d.codigo}</b><div className="muted pequeno">em: {d.operacoes}</div></td><td className="num">{d.leituras}</td><td className="pequeno">{fmtDataHora(d.ultima)}</td><td><button className="btn btn-primario btn-p" onClick={() => vincular(d.codigo)}>Ligar a produto</button></td></tr>)}</tbody></table></div>
          )}
        </Cartao>
      </div>

      <div className="grade-2">
        <Cartao titulo="📗 Atualizar catálogo por planilha" descricao="Traz a lista completa de produtos do sistema da fábrica.">
          <div className="form">
            <ul className="cad-lista-info">
              <li>Envie a planilha de produtos (ex.: <b>PA.xlsx</b>) com as colunas <b>Código</b>, <b>Descrição</b> e <b>Unid</b>.</li>
              <li>Produtos novos são incluídos e descrições são atualizadas. <b>Nada é apagado.</b></li>
              <li>Cabeçalhos repetidos e linhas de relatório são ignorados.</li>
            </ul>
            <Campo rotulo="Planilha de produtos" dica=".xlsx ou .csv"><input type="file" className="cad-arquivo" accept=".xlsx,.csv" onChange={(e) => setArqCat(e.target.files[0])} /></Campo>
            <button className="btn btn-primario" disabled={!arqCat || impCat} onClick={importarCatalogo}>{impCat ? 'Atualizando…' : 'Atualizar catálogo'}</button>
            {resCat && <div className="mini-cartao cad-res">✓ {resCat.total} produtos na planilha · <b>{resCat.novos}</b> novos · <b>{resCat.atualizados}</b> atualizados · {resCat.iguais} sem mudança{resCat.conflitos.length > 0 && <div className="pequeno txt-alerta">Pulados: {resCat.conflitos.slice(0, 10).join(' · ')}</div>}</div>}
          </div>
        </Cartao>
        <Cartao titulo="🔗 Códigos de barras de outro sistema" descricao="Liga etiquetas de outro sistema (EAN/GTIN) aos produtos daqui, de uma vez só.">
          <div className="form">
            <ul className="cad-lista-info">
              <li>Envie um CSV exportado do outro sistema com a coluna <b>Código</b> (o mesmo do arquivo de pedidos) e a coluna <b>Código de barras</b> (ou EAN/GTIN).</li>
              <li>Um produto pode ter vários códigos de barras. Os já ligados aparecem na busca acima, embaixo do código principal.</li>
            </ul>
            <Campo rotulo="Arquivo de códigos" dica=".csv separado por “;”"><input type="file" className="cad-arquivo" accept=".csv,text/csv" onChange={(e) => setArq(e.target.files[0])} /></Campo>
            <button className="btn btn-primario" disabled={!arq || imp} onClick={importar}>{imp ? 'Importando…' : 'Importar códigos'}</button>
            {resImp && (
              <div className="mini-cartao cad-res">
                ✓ {resImp.linhas} linhas · <b>{resImp.vinculados}</b> ligados · {resImp.ja_existiam} já existiam · {resImp.vazias} sem código
                {resImp.produto_nao_encontrado.length > 0 && <div className="pequeno txt-alerta">Produtos não encontrados ({resImp.produto_nao_encontrado.length}): {resImp.produto_nao_encontrado.slice(0, 30).join(', ')}</div>}
                {resImp.conflitos.length > 0 && <div className="pequeno txt-erro">Conflitos: {resImp.conflitos.slice(0, 10).join(' · ')}</div>}
              </div>
            )}
          </div>
        </Cartao>
      </div>
      {edit && <ProdutoModal p={edit} onSalvar={salvar} onFechar={() => setEdit(null)} />}
    </div>
  );
}
function ProdutoModal({ p, onSalvar, onFechar }) {
  const [f, setF] = useState(p);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  return (
    <Modal titulo={p.id ? 'Editar ' + p.codigo : 'Novo produto'} onFechar={onFechar}
      rodape={<><button className="btn btn-leve" onClick={onFechar}>Cancelar</button><button className="btn btn-primario" onClick={() => onSalvar(f)}>Salvar</button></>}>
      <div className="form">
        {!p.id && <Campo rotulo="Código do produto" dica="o mesmo código usado no sistema da fábrica (ex.: BBD079)"><input value={f.codigo} onChange={set('codigo')} autoFocus /></Campo>}
        <Campo rotulo="Descrição" dica="nome do produto como aparece na etiqueta e nos relatórios"><input value={f.descricao} onChange={set('descricao')} /></Campo>
        <Campo rotulo="Código de barras principal" dica="deixe vazio para usar o próprio código do produto"><input value={f.codigo_barras || ''} onChange={set('codigo_barras')} /></Campo>
        {!p.id && <Campo rotulo="Unidade" dica="ex.: PC (peça), CX (caixa)"><input value={f.unidade} onChange={set('unidade')} /></Campo>}
        {p.id && <label className="check-linha"><input type="checkbox" checked={f.ativo} onChange={set('ativo')} /> Produto ativo <span className="muted pequeno">(desmarque para esconder um produto que não é mais fabricado)</span></label>}
      </div>
    </Modal>
  );
}
