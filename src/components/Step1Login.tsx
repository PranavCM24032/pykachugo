import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AppIcon } from './AppIcon';
import { playSound } from '../services/audio';
import { CustomSelect } from './CustomSelect';
import type { GameConfig, LanguageCode } from '../types/game';

interface Step1LoginProps {
  active: boolean;
  email: string;
  onEmailChange: (val: string) => void;
  securityKey: string;
  onSecurityKeyChange: (val: string) => void;
  language: LanguageCode;
  onLanguageChange: (val: LanguageCode) => void;
  missionLevel: string;
  onMissionLevelChange: (val: string) => void;
  config: GameConfig | null;
  feedback: { message: string; type: 'error' | 'success' | 'info' } | null;
  shakeField: 'email' | 'teamSecurityKey' | null;
  isSubmitting: boolean;
  onSubmit: (e: React.FormEvent) => void;
}

export const Step1Login: React.FC<Step1LoginProps> = ({
  active,
  email,
  onEmailChange,
  securityKey,
  onSecurityKeyChange,
  language,
  onLanguageChange,
  missionLevel,
  onMissionLevelChange,
  config,
  feedback,
  shakeField,
  isSubmitting,
  onSubmit,
}) => {
  const [showKey, setShowKey] = useState(false);
  const onSecurityKeyChangeRef = useRef(onSecurityKeyChange);
  onSecurityKeyChangeRef.current = onSecurityKeyChange;

  useEffect(() => {
    if (!active) return;
    onSecurityKeyChangeRef.current('');
    setShowKey(false);
  }, [active]);

  const feedbackClass =
    feedback?.type === 'error'
      ? 'text-xs p-3 rounded border bg-red-900/30 border-red-700 text-red-200'
      : feedback?.type === 'success'
        ? 'text-xs p-3 rounded border bg-green-900/30 border-green-700 text-green-200'
        : 'text-xs p-3 rounded border bg-blue-900/30 border-blue-700 text-blue-200';

  return (
    <div id="step1" className={`flow-step${active ? ' active' : ''} h-full`}>
      <motion.div
        initial={false}
        animate={active ? { opacity: 1, y: 0, scale: 1 } : { opacity: 0, y: 10, scale: 0.985 }}
        transition={{ type: 'spring', stiffness: 320, damping: 26, mass: 0.85 }}
        className="step1-scroll-wrap min-h-full w-full flex flex-col items-center justify-center px-2.5 py-1.5 sm:px-4 sm:py-3"
      >
        <div className="step1-inner my-auto w-full max-w-[380px] sm:max-w-[560px] flex flex-col sm:grid sm:grid-cols-[150px_minmax(0,1fr)] md:grid-cols-[172px_minmax(0,1fr)] sm:items-center gap-1.5 sm:gap-4 md:gap-5">
          <div className="text-center w-full shrink-0 flex flex-row sm:flex-col items-center justify-center gap-2.5 sm:gap-2.5 sm:pr-4 sm:border-r sm:border-slate-800/75">
            <motion.div
              initial={false}
              animate={active ? { opacity: 1, scale: 1, rotate: 0 } : { opacity: 0, scale: 0.85, rotate: -6 }}
              transition={{ type: 'spring', stiffness: 300, damping: 20, delay: active ? 0.06 : 0 }}
              className="relative flex justify-center shrink-0"
            >
              <div className="step1-avatar relative w-[clamp(44px,7.5vh,68px)] h-[clamp(44px,7.5vh,68px)] sm:w-24 sm:h-24 md:w-28 md:h-28 bg-gray-900 rounded-full flex items-center justify-center border border-yellow-500/30 shadow-[0_0_18px_rgba(234,179,8,0.16)]">
                <div className="p-0.5 sm:p-1 w-full h-full">
                  <img
                    src="/assets/img/ash-3.png"
                    alt="Ash"
                    decoding="async"
                    className="w-full h-full rounded-full object-cover filter brightness-95"
                  />
                </div>
              </div>
            </motion.div>

            <div className="text-left sm:text-center min-w-0">
              <h2 className="font-pixel text-blue-400 mb-0.5 sm:mb-1 tracking-normal sm:tracking-wide uppercase text-[clamp(9px,2.5vw,11px)] sm:text-[10px] md:text-[11px] leading-snug text-balance">
                Trainer Check
              </h2>
              <p className="text-gray-400 text-[10px] sm:text-[11px] leading-tight">
                Sync Kanto Network
              </p>
            </div>
          </div>

          <form
            id="registrationForm"
            onSubmit={onSubmit}
            className="w-full min-w-0 flex flex-col gap-1.5 sm:gap-2"
          >
            <div className="min-w-0">
              <label
                htmlFor="trainerEmail"
                className="block text-gray-500 uppercase tracking-widest mb-0.5 ml-1 font-bold text-[9px] sm:text-[10px]"
              >
                Team ID / Email
              </label>
              <div className="relative">
                <input
                  type="email"
                  id="trainerEmail"
                  value={email}
                  onChange={(e) => {
                    if (e.target.value !== email) playSound('keystroke', 0.14);
                    onEmailChange(e.target.value);
                  }}
                  className={`w-full bg-[#070b14] border border-slate-800 rounded-lg pl-3 pr-10 py-0 text-white focus:border-blue-500 focus:outline-none placeholder-gray-600 transition-colors text-xs sm:text-sm${
                    shakeField === 'email' ? ' animate-shake' : ''
                  }`}
                  placeholder="trainer@pykachu.go"
                  autoComplete="email"
                  inputMode="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  maxLength={100}
                />
                <span className="inset-y-0 right-0 w-10 absolute flex items-center justify-center pointer-events-none text-slate-400/75">
                  <AppIcon name="mail" className="reg-input-icon leading-none" />
                </span>
              </div>
            </div>

            <div className="min-w-0">
              <label
                htmlFor="teamSecurityKey"
                className="block text-gray-500 uppercase tracking-widest mb-0.5 ml-1 font-bold text-[9px] sm:text-[10px]"
              >
                Security Key
              </label>
              <div className="relative">
                <input
                  type={showKey ? 'text' : 'password'}
                  id="teamSecurityKey"
                  value={securityKey}
                  onChange={(e) => {
                    if (e.target.value !== securityKey) playSound('keystroke', 0.14);
                    onSecurityKeyChange(e.target.value);
                  }}
                  className={`w-full bg-[#070b14] border border-slate-800 rounded-lg pl-3 pr-10 py-0 text-white focus:border-blue-500 focus:outline-none placeholder-gray-600 transition-colors font-mono text-xs sm:text-sm${
                    shakeField === 'teamSecurityKey' ? ' animate-shake' : ''
                  }`}
                  placeholder="••••"
                  autoComplete="new-password"
                  name="trainer-security-key"
                  required
                  maxLength={50}
                />
                <button
                  type="button"
                  aria-label={showKey ? 'Hide security key' : 'Show security key'}
                  onClick={() => {
                    playSound('toggle', 0.24);
                    setShowKey((prev) => !prev);
                  }}
                  className="absolute inset-y-0 right-0 w-10 flex items-center justify-center leading-none text-slate-400/75 hover:text-yellow-400 transition-colors focus:outline-none focus-visible:text-yellow-400 cursor-pointer"
                >
                  <AppIcon id="securityKeyToggleIcon" name={showKey ? 'visibility' : 'visibility_off'} className="reg-input-icon leading-none" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 min-[400px]:grid-cols-2 gap-1.5 sm:gap-2 w-full">
              <div className="min-w-0">
                <label className="block text-gray-500 uppercase tracking-widest mb-0.5 ml-1 font-bold text-[9px] sm:text-[10px] truncate">
                  Language
                </label>
                <div className="relative group">
                  <CustomSelect
                    id="codeLanguage"
                    value={language}
                    onChange={(v) => onLanguageChange(v as LanguageCode)}
                    options={config?.languages || []}
                    placeholder="Select Language"
                    accent="blue"
                  />
                </div>
              </div>

              <div className="min-w-0">
                <label className="block text-gray-500 uppercase tracking-widest mb-0.5 ml-1 font-bold text-[9px] sm:text-[10px] truncate">
                  Mission Discovery
                </label>
                <div className="relative group">
                  <CustomSelect
                    id="missionLevel"
                    value={missionLevel}
                    onChange={onMissionLevelChange}
                    groups={config?.missionGroups || []}
                    placeholder="Select Mission"
                    accent="blue"
                  />
                </div>
              </div>
            </div>

            <AnimatePresence initial={false}>
              {feedback && feedback.type !== 'success' && (
                <motion.div
                  id="registrationFeedback"
                  initial={{ opacity: 0, y: -6, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -4, scale: 0.97 }}
                  transition={{ type: 'spring', stiffness: 380, damping: 28 }}
                  className={`${feedbackClass} break-words leading-relaxed`}
                >
                  <div>{feedback.message}</div>
                </motion.div>
              )}
            </AnimatePresence>

            <motion.button
              type="submit"
              disabled={isSubmitting}
              whileHover={isSubmitting ? undefined : { scale: 1.02, y: -1 }}
              whileTap={isSubmitting ? undefined : { scale: 0.96, y: 2 }}
              transition={{ type: 'spring', stiffness: 450, damping: 24 }}
              onClick={() => playSound('ok', 0.28)}
              className="btn-pokedex w-full mt-0.5 flex items-center justify-center gap-1.5 sm:gap-2 py-2 sm:py-2.5 text-xs sm:text-sm whitespace-nowrap shrink-0"
            >
              <AppIcon name="play_arrow" className="text-base sm:text-lg" />
              {isSubmitting ? 'SYNCING...' : 'START GO'}
            </motion.button>
          </form>
        </div>
      </motion.div>
    </div>
  );
};
