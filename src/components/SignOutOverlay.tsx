import React, { useEffect } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { playSound } from '../services/audio';
import { AppIcon } from './AppIcon';

interface SignOutOverlayProps {
  visible: boolean;
  teamName: string;
  syncing: boolean;
  syncError: string;
  canSignOutAnyway: boolean;
  onConfirm: () => void;
  onSignOutAnyway: () => void;
  onCancel: () => void;
}

export const SignOutOverlay: React.FC<SignOutOverlayProps> = ({
  visible,
  teamName,
  syncing,
  syncError,
  canSignOutAnyway,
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
              {syncing
                ? 'Saving progress to the cloud. Keep this window open.'
                : syncError || 'End your current session?'}
            </p>

            {syncError ? (
              <div className="flex flex-col gap-2">
                <motion.button
                  type="button"
                  disabled={syncing}
                  whileTap={syncing ? undefined : { scale: 0.96 }}
                  onClick={() => {
                    if (syncing) return;
                    playSound('ok', 0.26);
                    onConfirm();
                  }}
                  className="bg-blue-600 text-white hover:bg-blue-500 disabled:bg-gray-700 disabled:text-gray-300 font-bold w-full py-3 sm:py-3.5 px-3 rounded-lg text-xs sm:text-sm transition-colors min-h-[46px] cursor-pointer disabled:cursor-not-allowed"
                >
                  <span className="flex items-center justify-center gap-1.5 whitespace-nowrap">
                    <AppIcon name="sync" className="text-base sm:text-lg shrink-0" />
                    {syncing ? 'SYNCING...' : 'RETRY SYNC'}
                  </span>
                </motion.button>
                {canSignOutAnyway && (
                  <motion.button
                    type="button"
                    disabled={syncing}
                    whileTap={syncing ? undefined : { scale: 0.96 }}
                    onClick={() => {
                      if (syncing) return;
                      playSound('ok', 0.26);
                      onSignOutAnyway();
                    }}
                    className="bg-red-600 text-white hover:bg-red-700 disabled:bg-gray-700 disabled:text-gray-300 font-bold w-full py-3 sm:py-3.5 px-3 rounded-lg text-xs sm:text-sm transition-colors min-h-[46px] cursor-pointer disabled:cursor-not-allowed"
                  >
                    <span className="flex items-center justify-center gap-1.5 whitespace-nowrap">
                      <AppIcon name="logout" className="text-base sm:text-lg shrink-0" />
                      SIGN OUT ANYWAY
                    </span>
                  </motion.button>
                )}
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  onClick={() => {
                    playSound('cancel', 0.25);
                    onCancel();
                  }}
                  className="bg-gray-800 text-white font-bold w-full py-3 sm:py-3.5 px-3 rounded-lg text-xs sm:text-sm hover:bg-gray-700 transition-colors min-h-[46px] cursor-pointer"
                >
                  <span className="flex items-center justify-center gap-1.5 whitespace-nowrap">
                    <AppIcon name="close" className="text-base sm:text-lg shrink-0" />
                    STAY
                  </span>
                </motion.button>
              </div>
            ) : (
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
                    <AppIcon name={syncing ? 'sync' : 'logout'} className="text-base sm:text-lg shrink-0" />
                    {syncing ? 'SYNCING...' : 'SIGN OUT'}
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
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
