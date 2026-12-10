import React, { useState } from 'react';
import { Download } from 'lucide-react';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { playSound } from '../../services/audio';
import { AppIcon } from './AppIcon';

interface PWAInstallButtonProps {
  onOpenGuide?: (isIOS: boolean) => void;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ onOpenGuide }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showInstallGuide, setShowInstallGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const openGuideModal = () => {
    if (onOpenGuide) {
      onOpenGuide(isIOS);
    } else {
      setShowInstallGuide(true);
    }
  };

  const handleClick = async () => {
    if (isInstallable) {
      playSound('ok', 0.26);
      const installed = await install();
      if (!installed) {
        openGuideModal();
      }
      return;
    }
    playSound('toggle', 0.24);
    openGuideModal();
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        title={isIOS ? 'Install on iPhone / iPad' : 'Install Pykachu Go for offline play'}
        className="flex items-center gap-1 rounded-full border border-blue-400/50 bg-slate-900 min-h-[38px] sm:min-h-[36px] px-2.5 sm:px-3 py-1 text-[9px] sm:text-[10px] font-bold tracking-wider text-blue-300 uppercase shadow-sm transition-colors hover:border-blue-400 hover:bg-slate-800 hover:text-white cursor-pointer shrink-0"
      >
        {isIOS && !isInstallable ? (
          <AppIcon name="ios_share" className="text-xs leading-none" />
        ) : (
          <Download aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        )}
        <span>Install</span>
      </button>

      {!onOpenGuide && showInstallGuide && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-[#070b14]/95 p-4 overscroll-contain">
          <div className="w-full max-w-xs rounded-xl border border-blue-500/40 bg-slate-950 p-5 text-left shadow-2xl">
            <div className="flex items-center gap-2 mb-2">
              <AppIcon name="install_mobile" className="text-xl text-blue-400" />
              <h3 className="font-pixel text-xs text-blue-300 uppercase">Install Offline App</h3>
            </div>
            {isIOS ? (
              <p className="text-xs text-slate-300 leading-relaxed">
                1. Tap the <strong className="text-white">Share</strong> icon in Safari&apos;s toolbar.
                <br />
                2. Scroll down and select <strong className="text-white">Add to Home Screen</strong>.
              </p>
            ) : (
              <p className="text-xs text-slate-300 leading-relaxed">
                1. Open your browser menu (<strong className="text-white">⋮</strong>) or click the{' '}
                <strong className="text-white">Install</strong> icon in the address bar.
                <br />
                2. Select <strong className="text-white">Install Pykachu Go</strong> /{' '}
                <strong className="text-white">Add to Home Screen</strong>.
              </p>
            )}
            <button
              type="button"
              onClick={() => {
                playSound('ok', 0.25);
                setShowInstallGuide(false);
              }}
              className="btn-pokedex mt-4 w-full py-2 text-xs"
            >
              GOT IT
            </button>
          </div>
        </div>
      )}
    </>
  );
};
