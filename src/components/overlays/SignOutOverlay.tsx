import React, { useEffect } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { playSound } from '../../services/audio';
import { AppIcon } from '../ui/AppIcon';

interface SignOutOverlayProps {
  visible: boolean;
  teamName: string;
  syncing: boolean;
  syncError?: string;
  canSignOutAnyway?: boolean;
  onConfirm: () => void;
  onSignOutAnyway?: () => void;
  onCancel: () => void;
}

export const SignOutOverlay: React.FC<SignOutOverlayProps> = ({
  visible,
  teamName,
  syncing,
  syncError = '',
  canSignOutAnyway = false,
  onConfirm,
  onSignOutAnyway,
  onCancel,
}) => {
  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [visible, onCancel]);

  const hasSyncError = Boolean(syncError && syncError.trim());
  const confirmLabel = syncing ? 'SYNCING...' : hasSyncError ? 'Retry Sync' : 'SIGN OUT';

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          id="signoutOverlay"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          className="absolute inset-0 z-[160] glass-panel flex flex-col items-center justify-center p-3 sm:p-4 overflow-y-auto confirm-dialog-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="signoutTitle"
          onClick={(e) => {
            if (e.target === e.currentTarget) onCancel();
          }}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.92, y: 14 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.94, y: 10 }}
            transition={{ type: 'spring', stiffness: 360, damping: 26 }}
            className="bg-[#111827] border-2 border-red-600/60 rounded-xl p-4 sm:p-5 my-auto max-h-full overflow-y-auto w-full max-w-xs sm:max-w-sm text-center"
          >
            <AppIcon name="power_settings_new" className="text-3xl text-red-500 sm:text-4xl md:text-5xl" />
            <h3 id="signoutTitle" className="font-pixel text-red-500 text-sm sm:text-base my-3">
              SIGN OUT
            </h3>
            <p className="text-gray-400 text-xs sm:text-sm mb-4 leading-relaxed">
              Trainer{' '}
              <span id="signOutTeam" className="text-white font-bold">
                {teamName || 'Trainer'}
              </span>
              <br />
              End your current session?
            </p>

            {hasSyncError && (
              <div
                role="alert"
                className="mb-3 rounded-lg border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-left text-[11px] sm:text-xs text-amber-200 leading-snug"
              >
                {syncError}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
              <motion.button
                type="button"
                disabled={syncing}
                whileTap={syncing ? undefined : { scale: 0.96 }}
                onClick={() => {
                  if (syncing) return;
                  playSound('ok', 0.26);
                  onConfirm();
                }}
                className="bg-red-600 text-white hover:bg-red-700 disabled:bg-gray-700 disabled:text-gray-300 font-bold w-full py-3 sm:py-3.5 px-2 rounded-lg text-xs sm:text-sm transition-colors min-h-[46px] cursor-pointer disabled:cursor-not-allowed"
              >
                <span className="flex items-center justify-center gap-1.5 whitespace-nowrap">
                  <AppIcon name={hasSyncError ? 'sync' : 'logout'} className="text-base sm:text-lg shrink-0" />
                  {confirmLabel}
                </span>
              </motion.button>
              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={() => {
                  playSound('cancel', 0.25);
                  onCancel();
                }}
                className="bg-gray-800 text-white font-bold w-full py-3 sm:py-3.5 px-2 rounded-lg text-xs sm:text-sm hover:bg-gray-700 transition-colors min-h-[46px] cursor-pointer"
              >
                <span className="flex items-center justify-center gap-1.5 whitespace-nowrap">
                  <AppIcon name="close" className="text-base sm:text-lg shrink-0" />
                  STAY
                </span>
              </motion.button>
            </div>

            {hasSyncError && canSignOutAnyway && !syncing && onSignOutAnyway && (
              <motion.button
                type="button"
                whileTap={{ scale: 0.97 }}
                onClick={() => {
                  playSound('ok', 0.24);
                  onSignOutAnyway();
                }}
                className="mt-2.5 w-full rounded-lg border border-slate-700 bg-slate-900/80 hover:bg-slate-800 py-2.5 px-3 text-xs font-semibold text-slate-300 transition-colors cursor-pointer"
              >
                Sign Out Anyway
              </motion.button>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
