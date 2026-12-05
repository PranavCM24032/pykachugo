import React from 'react';
import { motion } from 'motion/react';
import { playSound } from '../services/audio';
import { AppIcon } from './AppIcon';

interface Step0RulesProps {
  active: boolean;
  onAccept: () => void;
}

const RULES = [
  'No tab switching. (Jenny’s watching!)',
  'Hints cost processing time.',
  'Keys are confidential.',
  'Stay in mission sector.',
];

export const Step0Rules: React.FC<Step0RulesProps> = ({ active, onAccept }) => {
  return (
    <div id="step0" className={`flow-step${active ? ' active' : ''} h-full`}>
      <motion.div
        initial={false}
        animate={active ? { opacity: 1, y: 0, scale: 1 } : { opacity: 0, y: 10, scale: 0.98 }}
        transition={{ type: 'spring', stiffness: 320, damping: 26, mass: 0.85 }}
        className="min-h-full w-full flex flex-col justify-center items-center gap-3 p-2.5 sm:p-4 text-center"
      >
        <div className="briefing-container shrink-0">
          <motion.div
            initial={false}
            animate={active ? { opacity: 1, y: 0, scale: 1 } : { opacity: 0, y: 14, scale: 0.96 }}
            transition={{ type: 'spring', stiffness: 300, damping: 24, delay: active ? 0.04 : 0 }}
            className="rules-board blackboard w-full mx-auto"
          >
            <p className="rules-content text-[11px] sm:text-xs leading-relaxed text-left space-y-2 text-slate-100">
              <span className="rules-title block mb-1.5 font-bold text-center pb-1">
                Oak’s Master Rules
              </span>
              {RULES.map((rule, idx) => (
                <motion.span
                  key={idx}
                  initial={false}
                  animate={active ? { opacity: 1, x: 0 } : { opacity: 0, x: -8 }}
                  transition={{
                    type: 'spring',
                    stiffness: 340,
                    damping: 26,
                    delay: active ? 0.09 + idx * 0.055 : 0,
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
            animate={active ? { opacity: 1, scale: 1, rotate: 0 } : { opacity: 0, scale: 0.84, rotate: -6 }}
            transition={{ type: 'spring', stiffness: 280, damping: 18, delay: active ? 0.14 : 0 }}
            className="oak-overlap"
          >
            <img src="/assets/img/oak.png" alt="Professor Oak" decoding="async" />
          </motion.div>
        </div>

        <motion.button
          type="button"
          whileHover={{ scale: 1.025, y: -1 }}
          whileTap={{ scale: 0.96, y: 2 }}
          transition={{ type: 'spring', stiffness: 450, damping: 24 }}
          onClick={() => {
            playSound('ok');
            onAccept();
          }}
          className="btn-pokedex oak-ready-button w-full max-w-xs flex items-center justify-center gap-2 py-3 text-xs sm:text-sm shrink-0"
        >
          <AppIcon name="check_circle" className="text-base sm:text-lg" />
          I&apos;M READY, PROFESSOR!
        </motion.button>
      </motion.div>
    </div>
  );
};
