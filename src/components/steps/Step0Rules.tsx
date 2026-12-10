import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { playSound } from '../../services/audio';
import { AppIcon } from '../ui/AppIcon';
import type { LegalDocTab } from '../legal/LegalDocsPage';

interface Step0RulesProps {
  active: boolean;
  exiting?: boolean;
  externalConsentTick?: number;
  onAccept: (consentGiven: boolean) => void;
  onOpenLegalDoc: (tab: LegalDocTab) => void;
  onBlockedSubmit?: () => void;
}

const RULES = [
  'No tab switching — triggers auto-block.',
  'No multi-device login (1 team, 1 device).',
  'Never tear, remove, or damage any QR.',
  'No misbehavior, cheating, or key sharing.',
  'Admin’s ultimate decision is final.',
];

export const Step0Rules: React.FC<Step0RulesProps> = ({
  active,
  exiting = false,
  externalConsentTick = 0,
  onAccept,
  onOpenLegalDoc,
  onBlockedSubmit,
}) => {
  const [consentGiven, setConsentGiven] = useState(false);
  const [blockedAttempt, setBlockedAttempt] = useState(false);
  const [shakeNonce, setShakeNonce] = useState(0);

  useEffect(() => {
    if (externalConsentTick > 0) {
      setConsentGiven(true);
      setBlockedAttempt(false);
    }
  }, [externalConsentTick]);

  const handleToggleCheckbox = () => {
    const next = !consentGiven;
    playSound('toggle', 0.25);
    setConsentGiven(next);
    if (next) {
      setBlockedAttempt(false);
    }
  };

  const handleReadyClick = () => {
    if (!consentGiven) {
      playSound('error', 0.35);
      setBlockedAttempt(true);
      setShakeNonce((prev) => prev + 1);
      onBlockedSubmit?.();
      return;
    }

    setBlockedAttempt(false);
    playSound('ok');
    onAccept(true);
  };

  return (
    <div
      id="step0"
      className={`flow-step${active ? ' active' : ''}${exiting ? ' is-exiting' : ''} h-full`}
    >
      <div className="min-h-full w-full flex flex-col justify-center items-center gap-3 p-2 sm:p-4 text-center overflow-y-auto">
        <div className="briefing-container shrink-0">
          <motion.div
            initial={false}
            animate={active ? { y: 0, scale: 1 } : { y: 3, scale: 0.99 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="rules-board blackboard w-full mx-auto"
          >
            <p className="rules-content text-[10.5px] sm:text-xs leading-snug sm:leading-relaxed text-left space-y-1 sm:space-y-1.5 text-slate-100">
              <span className="rules-title block mb-1 font-bold text-center pb-1">
                Oak&apos;s Master Rules
              </span>
              {RULES.map((rule, idx) => (
                <motion.span
                  key={idx}
                  initial={false}
                  animate={active ? { opacity: 1, x: 0 } : { opacity: 1, x: -3 }}
                  transition={{
                    duration: 0.18,
                    ease: [0.22, 1, 0.36, 1],
                    delay: active ? 0.02 + idx * 0.022 : 0,
                  }}
                  className="flex items-start gap-1.5"
                >
                  <span className="chalk-bullet">{idx + 1}.</span>
                  <span>{rule}</span>
                </motion.span>
              ))}
            </p>
          </motion.div>

          <motion.div
            initial={false}
            animate={active ? { scale: 1, rotate: 0 } : { scale: 0.94, rotate: -3 }}
            transition={{ type: 'spring', stiffness: 420, damping: 28, delay: active ? 0.03 : 0 }}
            className="oak-overlap"
          >
            <img src="/assets/img/oak.png" alt="Professor Oak" decoding="async" />
          </motion.div>
        </div>

        {/* Terms & Conditions + Privacy Policy Consent Checkbox */}
        <div
          className={`max-w-[440px] px-2.5 py-1.5 rounded-lg flex items-start justify-center gap-2.5 text-left transition-colors ${
            blockedAttempt && !consentGiven ? 'ring-1 ring-red-400/80 bg-red-950/25' : ''
          }`}
        >
          <button
            type="button"
            id="privacyConsent"
            role="checkbox"
            aria-checked={consentGiven}
            aria-label="Accept Terms & Conditions and Privacy Policy"
            onClick={handleToggleCheckbox}
            className="w-10 h-10 -my-2 -ml-2 rounded-lg flex items-center justify-center shrink-0 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            <span
              className={`w-5 h-5 rounded flex items-center justify-center border-2 transition-all ${
                consentGiven
                  ? 'bg-emerald-400 border-emerald-200 text-slate-950 shadow-[0_0_8px_rgba(52,211,153,0.7)]'
                  : blockedAttempt
                    ? 'bg-red-950/60 border-red-300 text-transparent'
                    : 'bg-slate-950/65 border-slate-300/85 hover:border-white text-transparent'
              }`}
            >
              {consentGiven && (
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  className="w-3.5 h-3.5"
                  aria-hidden="true"
                >
                  <path
                    d="M3.5 8.5L6.5 11.5L12.5 4.5"
                    stroke="currentColor"
                    strokeWidth="2.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </span>
          </button>

          <p className="text-[11px] sm:text-xs text-slate-300 leading-relaxed">
            Review{' '}
            <a
              href="/terms"
              onClick={(e) => {
                e.preventDefault();
                playSound('click');
                onOpenLegalDoc('terms');
              }}
              className="text-blue-400 hover:text-blue-300 underline underline-offset-2 font-semibold"
            >
              Terms &amp; Conditions
            </a>{' '}
            and{' '}
            <a
              href="/privacy-policy"
              onClick={(e) => {
                e.preventDefault();
                playSound('click');
                onOpenLegalDoc('privacy');
              }}
              className="text-blue-400 hover:text-blue-300 underline underline-offset-2 font-semibold"
            >
              Privacy Policy
            </a>{' '}
            (DPDP Act, 2023).
          </p>
        </div>

        {/* Blue Pokédex Action Button with Circle Tick Icon */}
        <motion.div
          key={`ready-bar-${shakeNonce}`}
          initial={false}
          animate={
            blockedAttempt && shakeNonce > 0
              ? { x: [0, -6, 6, -4, 4, 0] }
              : { x: 0 }
          }
          transition={{ duration: 0.32 }}
          className={`oak-ready-bar w-full max-w-[390px] rounded-[10px] bg-gradient-to-br from-[#3b82f6] to-[#2563eb] border-b-[4px] border-[#1d4ed8] shadow-[0_6px_16px_rgba(37,99,235,0.35),inset_0_1px_0_rgba(255,255,255,0.22)] flex items-stretch overflow-hidden shrink-0 ${
            blockedAttempt && !consentGiven ? 'ring-2 ring-red-400' : ''
          }`}
        >
          <button
            type="button"
            onClick={handleReadyClick}
            className="flex-1 min-w-0 min-h-[48px] px-2.5 sm:px-4 py-2.5 bg-transparent hover:bg-white/10 active:bg-black/10 text-white font-pixel text-[8px] min-[360px]:text-[9px] sm:text-[10.5px] tracking-normal flex items-center justify-center gap-1.5 sm:gap-2 cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            <AppIcon name="check_circle" className="text-base sm:text-lg text-white shrink-0" />
            <span className="truncate">I&apos;M READY, PROFESSOR!</span>
          </button>
        </motion.div>

        <AnimatePresence initial={false}>
          {blockedAttempt && !consentGiven && (
            <motion.div
              role="alert"
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              className="w-full max-w-[390px] flex items-center justify-center gap-1.5 rounded-lg bg-red-950/75 border border-red-500/65 px-3 py-2 text-[11px] sm:text-xs text-red-200 leading-snug"
            >
              <AppIcon name="warning" className="text-red-400 text-sm shrink-0" />
              <span>Not working — tick the checkbox above first!</span>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};
