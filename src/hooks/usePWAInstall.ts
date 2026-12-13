import { useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

let globalDeferredPrompt: BeforeInstallPromptEvent | null = null;
let globalInstalled = false;
const listeners = new Set<() => void>();

const notifyInstallSubscribers = () => {
  listeners.forEach((cb) => cb());
};

if (typeof window !== 'undefined') {
  globalInstalled =
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true;

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    globalDeferredPrompt = e as BeforeInstallPromptEvent;
    notifyInstallSubscribers();
  });

  window.addEventListener('appinstalled', () => {
    globalInstalled = true;
    globalDeferredPrompt = null;
    notifyInstallSubscribers();
  });
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(
    globalDeferredPrompt
  );
  const [isInstalled, setIsInstalled] = useState(globalInstalled);
  const [isIOS, setIsIOS] = useState(false);

  useEffect(() => {
    const syncState = () => {
      const standaloneNow =
        globalInstalled ||
        window.matchMedia('(display-mode: standalone)').matches ||
        (window.navigator as unknown as { standalone?: boolean }).standalone === true;
      setIsInstalled(standaloneNow);
      setDeferredPrompt(globalDeferredPrompt);
    };

    syncState();
    const userAgent = window.navigator.userAgent.toLowerCase();
    setIsIOS(/iphone|ipad|ipod/.test(userAgent));

    listeners.add(syncState);
    return () => {
      listeners.delete(syncState);
    };
  }, []);

  const install = async () => {
    // Read from the shared slot rather than this hook's render snapshot: the
    // state setter is asynchronous, so another click can otherwise reuse the
    // just-consumed event before React renders again.
    const promptEvent = globalDeferredPrompt;
    if (!promptEvent) return false;
    // The browser's BeforeInstallPromptEvent can only be consumed once, even
    // when the user dismisses it. Clear it before prompting so rapid clicks
    // or a rejected prompt cannot leave a stale, reusable event in the UI.
    if (globalDeferredPrompt === promptEvent) {
      globalDeferredPrompt = null;
      notifyInstallSubscribers();
    }
    try {
      await promptEvent.prompt();
      const { outcome } = await promptEvent.userChoice;
      if (outcome === 'accepted') {
        globalInstalled = true;
        notifyInstallSubscribers();
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  return {
    isInstallable: !!deferredPrompt,
    isInstalled,
    isIOS,
    install,
  };
}
