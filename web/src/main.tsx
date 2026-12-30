// The start of the page. `/_design` opens the page that shows every component (for reviewers);
// every other address opens the app.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { loadMapLibrary } from './map/handle.ts';
import { startUrlSync } from './store/sync.ts';

const root = createRoot(document.getElementById('root') as HTMLElement);

if (/^\/_design\/?$/.test(window.location.pathname)) {
  void import('./pages/Design.tsx').then(({ default: Design }) => {
    root.render(
      <StrictMode>
        <Design />
      </StrictMode>,
    );
  });
} else {
  // The store first takes what the address says (language, place, period, image); from then on
  // the address follows the store.
  startUrlSync();
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  // The map library is large and comes in a script of its own. Ask for it now, so it travels
  // while the page is already in use. The map feature asks again and gets the same answer; when
  // this first try fails, it is the map feature that says so.
  loadMapLibrary().catch(() => {});
}
