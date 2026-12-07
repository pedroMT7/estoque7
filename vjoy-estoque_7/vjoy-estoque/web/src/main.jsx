import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import '@fontsource-variable/inter';
import './estilo.css';
import './design.css';
import './estilo-operacao.css';
import './estilo-acompanhar.css';
import './estilo-cadastros.css';
import './estilo-etiquetas.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
