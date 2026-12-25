import { Component, type ReactNode } from 'react';
import i18next from 'i18next';
import { Button } from './ui.jsx';

/**
 * Last line of defence: if a screen fails while drawing, the shopkeeper gets a sentence and a
 * button instead of a white window. The data is safe either way: it lives in the main process.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="screen-center">
        <div className="panel stack" role="alert">
          <h1>{i18next.t('errors.screenTitle')}</h1>
          <p>{i18next.t('errors.screenText')}</p>
          <Button variant="primary" size="lg" onClick={() => window.location.reload()}>
            {i18next.t('errors.screenReload')}
          </Button>
        </div>
      </div>
    );
  }
}
