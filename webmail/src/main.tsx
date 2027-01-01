import '@fontsource-variable/hanken-grotesk';
import '@fontsource-variable/anek-devanagari';
import './styles/tokens.css';
import './styles/base.css';
import './styles/app.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { mockControls } from './mail';
import { parseScenario } from './mail/mock/scenario';
import { sessionStore } from './state/session';

// `?state=offline` opens signed in with that condition on. See the README.
const state = new URLSearchParams(window.location.search).get('state');
if (state) {
  const scenario = parseScenario(state);
  mockControls.reset(scenario);
  if (!scenario.wrongPassword) sessionStore.set((session) => ({ ...session, signedIn: true }));
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
