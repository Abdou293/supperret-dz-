import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/global.css';
import { setupI18n } from './i18n/index.js';
import { ErrorBoundary } from './components/ErrorBoundary.jsx';
import { App } from './App.jsx';

/**
 * Renderer entry point.
 *
 * i18n is initialised BEFORE the first render so the very first paint is
 * already Arabic and right-to-left — no flash of English, no layout jump.
 */
async function start(): Promise<void> {
  await setupI18n('ar');

  const container = document.getElementById('root');
  if (container === null) throw new Error('#root is missing from index.html');

  createRoot(container).render(
    <StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
}

void start();
