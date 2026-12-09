import React, { useState } from 'react';
import { motion } from 'motion/react';
import { playSound } from '../../services/audio';
import { AppIcon } from '../ui/AppIcon';

interface Step0RulesProps {
  active: boolean;
  exiting?: boolean;
  onAccept: (consentGiven: boolean) => void;
}

const RULES = [
  'No tab switching. (Jenny’s watching!)',
  'Hints cost processing time.',
  'Keys are confidential.',
  'Stay in mission sector.',
];

export const Step0Rules: React.FC<Step0RulesProps> = ({ active, exiting = false, onAccept }) => {
  const [consentGiven, setConsentGiven] = useState(false);

  return (
    <div id="step0" className={`flow-step${active ? ' active' : ''}${exiting ? ' is-exiting' : ''} h-full`}>
      <div className="min-h-full w-full flex flex-col justify-center items-center gap-3 p-2 sm:p-4 text-center">
        <div className="briefing-container shrink-0">
          <motion.div
            initial={false}
            animate={active ? { y: 0, scale: 1 } : { y: 3, scale: 0.99 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="rules-board blackboard w-full mx-auto"
          >
            <p className="rules-content text-[11px] sm:text-xs leading-relaxed text-left space-y-2 text-slate-100">
              <span className="rules-title block mb-1.5 font-bold text-center pb-1">
                Oak's Master Rules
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

        {/* Privacy Policy Consent */}
        {active && !consentGiven && (
          <div className="privacy-consent mt-4 text-left sm:text-sm max-w-md">
            <p className="text-xs text-slate-300 mb-1">
              By continuing, I agree to the <a href="/privacy-policy" className="text-blue-400 hover:text-blue-300">Privacy Policy</a> and <a href="/terms" className="text-blue-400 hover:text-blue-300">Terms of Service</a>. This includes data collection for gameplay, scoring, and multi-device session management as described in the DPDP Act, 2023.
            </p>
            <div className="form-check form-check-inline">
              <input
                className="form-check-input"
                type="checkbox"
                id="privacyConsent"
                required
                checked={consentGiven}
                onChange={(e) => setConsentGiven(e.target.checked)}
              />
              <label className="form-check-label text-xs text-slate-400" htmlFor="privacyConsent">
                I agree
              </label>
            </div>
          </div>
        )}

        <motion.button
          type="button"
          whileHover={{ scale: 1.025, y: -1 }}
          whileTap={{ scale: 0.96, y: 2 }}
          transition={{ type: 'spring', stiffness: 450, damping: 24 }}
          onClick={() => {
            playSound('ok');
            onAccept(consentGiven);
          }}
          className="btn-pokedex oak-ready-button w-full max-w-xs sm:max-w-xs flex items-center justify-center gap-2 py-3 text-xs sm:text-sm shrink-0"
          disabled={!consentGiven}
        >
          <AppIcon name="check_circle" className="text-base sm:text-lg" />
          {consentGiven ? 'I&apos;M READY, PROFESSOR!' : 'Select I agree first'}
        </motion.button>
      </div>
    </div>
  );
};
