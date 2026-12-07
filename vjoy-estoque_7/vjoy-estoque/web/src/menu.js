// Itens do menu. perm = permissão necessária; op = tela de operação (bipagem); d = para que serve a tela.
export const MENU = [
  { to: '/', ic: '🏠', t: 'Início', perm: null, fim: true, d: 'Resumo do dia e atalhos' },

  { to: '/entrada', ic: '📥', t: 'Entrada', curto: 'Entrada', perm: 'entrada', op: true, grupo: 'Dia a dia', d: 'Registrar os produtos que chegaram no estoque do cliente' },
  { to: '/carregamento', ic: '🚛', t: 'Carregamento', curto: 'Carregar', perm: 'saida', op: true, grupo: 'Dia a dia', d: 'Bipar o que sobe no caminhão e gerar o romaneio para faturar' },
  { to: '/estacao-etiquetas', ic: '🖨️', t: 'Estação de etiquetas', perm: 'etiquetas', grupo: 'Dia a dia', d: 'No computador da impressora: a lista das peças bipadas nos celulares e Imprimir tudo de uma vez' },
  { to: '/saida', ic: '🚚', t: 'Saída por pedido', curto: 'Saída', perm: 'saida', op: true, grupo: 'Dia a dia', d: 'Dar saída de um pedido bipando os produtos' },
  { to: '/consulta', ic: '🔎', t: 'Consultar código', curto: 'Consultar', perm: 'consulta', op: true, grupo: 'Dia a dia', d: 'Bipar uma etiqueta ou pesquisar o produto pelo nome e ver onde está' },

  { to: '/estoque', ic: '📦', t: 'Estoque atual', perm: 'consulta', grupo: 'Acompanhar', d: 'Quanto tem de cada produto, por cliente e rua' },
  { to: '/pedidos-mensais', ic: '🗓️', t: 'Pedidos mensais', perm: null, grupo: 'Acompanhar', d: 'O que cada cliente pediu no mês e quanto falta entregar' },
  { to: '/pedidos', ic: '📋', t: 'Pedidos', perm: null, grupo: 'Acompanhar', d: 'Pedidos importados e em que etapa está cada um' },

  { to: '/rotas', ic: '🗺️', t: 'Rotas de entrega', perm: 'rotas', grupo: 'Entregas', d: 'Mapa, km, tempo, pedágio e diesel; melhor ordem das entregas' },
  { to: '/rastreamento', ic: '📡', t: 'Rastreamento', perm: 'rastreamento', grupo: 'Entregas', d: 'Onde está cada caminhão agora e por onde passou' },
  { to: '/localizar-tags', ic: '📌', t: 'Localizar tags', perm: 'rastreamento', grupo: 'Entregas', d: 'Abrir o localizador do Google e trazer a posição da tag de cada caminhão' },
  { to: '/motorista', ic: '📍', t: 'Minha viagem', curto: 'Viagem', perm: 'motorista', op: true, grupo: 'Entregas', d: 'No celular do motorista: rota do dia, entregas e localização' },

  { to: '/separacao', ic: '🧺', t: 'Separação', perm: 'separacao', op: true, grupo: 'Fluxo por etapas', d: 'Tirar das ruas os produtos de um pedido' },
  { to: '/conferencia', ic: '✅', t: 'Conferência', perm: 'conferencia', op: true, grupo: 'Fluxo por etapas', d: 'Conferir na doca o que foi separado antes de expedir' },

  { to: '/dashboard', ic: '📊', t: 'Painel geral', perm: 'gestao', grupo: 'Gestão', d: 'Números do estoque e dos pedidos em tempo real' },
  { to: '/sobras', ic: '⚠️', t: 'Sobras e excedentes', perm: 'gestao', grupo: 'Gestão', d: 'Produtos no estoque que nenhum pedido precisa' },
  { to: '/relatorios', ic: '📑', t: 'Relatórios', perm: 'gestao', grupo: 'Gestão', d: 'Planilhas de entradas, saídas e estoque' },
  { to: '/rastreio', ic: '🧭', t: 'Rastreabilidade', perm: 'gestao', grupo: 'Gestão', d: 'Histórico completo: quem bipou o quê e quando' },
  { to: '/importar', ic: '📤', t: 'Importar pedidos', perm: 'importar', grupo: 'Gestão', d: 'Subir o arquivo de pedidos do sistema da fábrica' },

  { to: '/clientes', ic: '🏷️', t: 'Clientes', perm: 'cadastros', grupo: 'Cadastros', d: 'Clientes, apelidos e a rua de cada um' },
  { to: '/ruas', ic: '🛣️', t: 'Ruas', perm: 'cadastros', grupo: 'Cadastros', d: 'Ruas do depósito onde ficam os produtos' },
  { to: '/produtos', ic: '🧾', t: 'Produtos', perm: 'cadastros', grupo: 'Cadastros', d: 'Catálogo e códigos de barras ligados a cada produto' },
  { to: '/etiquetas', ic: '🖨️', t: 'Etiquetas', perm: 'cadastros', grupo: 'Cadastros', d: 'Imprimir etiquetas de ruas e clientes' },
  { to: '/usuarios', ic: '👥', t: 'Usuários', perm: 'usuarios', grupo: 'Cadastros', d: 'Quem acessa o sistema e o que cada um pode fazer' },
];
export const itemDaRota = (caminho) => MENU.filter((m) => m.to !== '/' && (caminho === m.to || caminho.startsWith(m.to + '/'))).sort((a, b) => b.to.length - a.to.length)[0] || (caminho === '/' ? MENU[0] : null);
