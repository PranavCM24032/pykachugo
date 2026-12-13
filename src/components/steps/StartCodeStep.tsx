import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AppIcon } from '../ui/AppIcon';
import { playSound } from '../../services/audio';
import { getBadgeUrl } from '../../services/gameBackend';
import type { Puzzle } from '../../types/game';

interface StartCodeStepProps {
  active: boolean;
  exiting?: boolean;
  lockedPuzzle: Puzzle | null;
  unlockCode: string;
  onUnlockCodeChange: (val: string) => void;
  feedback: { message: string; type: 'error' | 'success' | 'info' } | null;
  shakeInput: boolean;
  onSubmit: (e: React.FormEvent) => void;
  onBack: () => void;
}

export const StartCodeStep: React.FC<StartCodeStepProps> = ({
  active,
  exiting = false,
  lockedPuzzle,
  unlockCode,
  onUnlockCodeChange,
  feedback,
  shakeInput,
  onSubmit,
  onBack,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [badgeFailed, setBadgeFailed] = useState(false);

  const badgeId = lockedPuzzle?.badgeId;
  const badgeUrl = badgeId ? getBadgeUrl(badgeId) : '';

  useEffect(() => {
    setBadgeFailed(false);
  }, [badgeUrl]);

  useEffect(() => {
    if (!active) return;
    const focusTimer = window.setTimeout(() => {
      inputRef.current?.focus({ preventScroll: true });
    }, 190);
    return () => window.clearTimeout(focusTimer);
  }, [active]);

  const resolvedBadgeSrc = badgeUrl ? (badgeFailed ? '/assets/img/pokeball.svg' : badgeUrl) : '';

  const feedbackClass =
    feedback?.type === 'error'
      ? 'text-xs p-3 rounded border bg-red-900/30 border-red-700 text-red-200 mb-2'
      : 'text-xs p-3 rounded border bg-blue-900/30 border-blue-700 text-blue-200 mb-2';

  return (
    <div id="startcode" className={`flow-step${active ? ' active' : ''}${exiting ? ' is-exiting' : ''} h-full`}>
      <div className="min-h-full w-full flex flex-col justify-center items-center gap-3 sm:gap-4 p-2.5 sm:p-5">
        <div className="w-full text-center shrink-0">
          <motion.div
            id="step3BadgeContainer"
            initial={false}
            animate={active ? { scale: 1, rotate: 0 } : { scale: 0.88, rotate: -8 }}
            transition={{ type: 'spring', stiffness: 420, damping: 24 }}
            className={`gym-badge-container${resolvedBadgeSrc ? '' : ' hidden'}`}
          >
            <div className="badge-sparkle"></div>
            {resolvedBadgeSrc && (
              <img
                id="gymBadgeImg"
                src={resolvedBadgeSrc}
                alt="Gym Badge"
                decoding="async"
                onError={() => {
                  if (!badgeFailed) setBadgeFailed(true);
                }}
                className="gym-badge-image"
              />
            )}
          </motion.div>

          <h2 className="font-pixel text-yellow-500 mb-1 tracking-widest uppercase text-xs sm:text-sm">
            Encryption Detected
          </h2>
          <p className="hidden text-gray-400 text-[10px] sm:text-xs">Input decryption key to proceed</p>
        </div>

        <form
          id="unlockForm"
          onSubmit={(e) => {
            inputRef.current?.blur();
            onSubmit(e);
          }}
          className="player-cta-width"
        >
          <div className="mb-3 sm:mb-4">
            <label className="block text-gray-500 uppercase tracking-widest mb-1 font-bold text-[10px] sm:text-xs">
              Start Key
            </label>
            <div className="relative group">
              <input
                ref={inputRef}
                type="text"
                id="unlockCode"
                value={unlockCode}
                onChange={(e) => {
                  if (e.target.value !== unlockCode) playSound('keystroke', 0.14);
                  onUnlockCodeChange(e.target.value);
                }}
                className={`w-full bg-[#070b14] border-2 border-gray-800 rounded-xl pl-3 pr-9 sm:pr-10 py-2.5 sm:py-3 text-white focus:border-yellow-500 focus:outline-none placeholder-gray-600 uppercase transition-colors text-base sm:text-sm${
                  shakeInput ? ' animate-shake' : ''
                }`}
                placeholder="ENCRYPTION KEY"
                autoComplete="off"
                required
                maxLength={50}
                autoCapitalize="characters"
              />
              <AppIcon name="key" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-base text-yellow-500/50 transition-colors group-focus-within:text-yellow-500 sm:text-lg md:text-xl" />
            </div>
          </div>

          <AnimatePresence initial={false}>
            {feedback && (
              <motion.div
                id="unlockFeedback"
                initial={{ opacity: 0, y: -6, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -4, scale: 0.97 }}
                transition={{ type: 'spring', stiffness: 380, damping: 28 }}
                className={feedbackClass}
              >
                {feedback.message}
              </motion.div>
            )}
          </AnimatePresence>

          <div className="flex gap-2">
            <motion.button
              type="submit"
              whileHover={{ scale: 1.02, y: -1 }}
              whileTap={{ scale: 0.96, y: 2 }}
              transition={{ type: 'spring', stiffness: 450, damping: 24 }}
              onClick={() => playSound('ok', 0.28)}
              className="btn-pokedex flex-[2]"
              style={{
                background: 'linear-gradient(145deg, #F59E0B, #D97706)',
                borderBottom: '3px solid #92400E',
              }}
            >
              <AppIcon name="lock_open" className="text-base sm:text-lg md:text-xl" />
              VERIFY
            </motion.button>

            <motion.button
              type="button"
              aria-label="Back to scanner"
              whileHover={{ scale: 1.03 }}
              whileTap={{ scale: 0.95 }}
              transition={{ type: 'spring', stiffness: 450, damping: 24 }}
              onClick={() => {
                inputRef.current?.blur();
                playSound('cancel', 0.25);
                onBack();
              }}
              className="flex-1 min-h-[44px] min-w-[44px] bg-[#1e293b] border-2 border-gray-700 rounded-xl flex items-center justify-center text-gray-300 hover:text-white transition-colors py-2.5 sm:py-3 cursor-pointer"
            >
              <AppIcon name="arrow_back" className="text-base sm:text-lg md:text-xl" />
            </motion.button>
          </div>
        </form>
      </div>
    </div>
  );
};
