import '@fontsource-variable/hanken-grotesk';
import '@fontsource-variable/anek-devanagari';
import './styles/tokens.css';
import './styles/base.css';
import './styles/app.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { backend } from '#backend';

const root = createRoot(document.getElementById('root') as HTMLElement);
void backend.boot().finally(() => {
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
