import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

if (import.meta.env.PROD || import.meta.env.VITE_PWA_DEV === 'true') {
  registerSW({
    immediate: true,
    onOfflineReady() {
      window.dispatchEvent(new CustomEvent('pykachu:offline-ready'));
    },
  });
} else if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker
    .getRegistrations()
    .then((regs) =>
      Promise.all(
        regs
          .filter((r) => {
            const url =
              r.active?.scriptURL || r.waiting?.scriptURL || r.installing?.scriptURL || '';
            return url.includes('dev-sw.js');
          })
          .map((r) => r.unregister()),
      ),
    )
    .catch(() => {});
}

createRoot(document.getElementById('root')!).render(<App />);
