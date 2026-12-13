import React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AppIcon } from './AppIcon';
import type { ToastMessage } from '../../types/game';

interface ToastContainerProps {
  toasts: ToastMessage[];
}

export const ToastContainer: React.FC<ToastContainerProps> = ({ toasts }) => {
  const activeToast = toasts.length > 0 ? toasts[toasts.length - 1] : null;
  return (
    <div className="pointer-events-none absolute top-8 sm:top-9 left-1/2 -translate-x-1/2 z-[9999] flex flex-col items-center w-[88%] max-w-[240px] sm:max-w-[280px]">
      <AnimatePresence initial={false} mode="wait">
        {activeToast ? [activeToast].map((toast) => {
          const glassClass =
            toast.type === 'error'
              ? 'glass-black'
              : toast.type === 'success'
                ? 'glass-green'
                : 'glass-blue';
          const iconName =
            toast.type === 'error' ? 'warning' : toast.type === 'success' ? 'check_circle' : 'info';

          return (
            <motion.div
              key={toast.id}
              layout
              initial={{ opacity: 0, y: -14, scale: 0.92 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -10, scale: 0.92 }}
              transition={{ type: 'spring', stiffness: 420, damping: 28, mass: 0.75 }}
              className={`glass-toast ${glassClass} px-3 py-2 rounded-lg border shadow-xl font-pixel text-[8px] sm:text-[9px] text-white w-full`}
            >
              <div className="flex items-center gap-2 relative z-10 w-full">
                <AppIcon name={iconName} className="shrink-0 text-sm sm:text-base" />
                <span className="text-[8px] sm:text-[9px] leading-tight break-words line-clamp-2">
                  {String(toast.message || '')
                    .split(/(\d+(?:[.,:/-]\d+)*)/g)
                    .map((part, idx) =>
                      idx % 2 === 1 ? (
                        <span key={idx} className="font-mono font-bold tabular-nums text-[10px] sm:text-[11px]">
                          {part}
                        </span>
                      ) : (
                        part
                      )
                    )}
                </span>
              </div>
            </motion.div>
          );
        }) : null}
      </AnimatePresence>
    </div>
  );
};
