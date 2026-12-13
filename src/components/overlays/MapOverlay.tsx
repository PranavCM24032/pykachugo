import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Compass, Lock, RotateCw, X } from 'lucide-react';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { playSound } from '../../services/audio';
import {
  MAP_IMAGE_ASPECT_RATIO,
  MAP_IMAGE_HEIGHT,
  MAP_IMAGE_PATH,
  MAP_IMAGE_WIDTH,
  type MapUnlockState,
} from '../../utils/mapProgress';

interface MapOverlayProps {
  visible: boolean;
  unlockState: MapUnlockState;
  newlyUnlockedIndices?: number[];
  onClose: () => void;
}

const MAP_ASPECT_NUM = MAP_IMAGE_WIDTH / MAP_IMAGE_HEIGHT;

export const MapOverlay: React.FC<MapOverlayProps> = ({
  visible,
  unlockState,
  newlyUnlockedIndices = [],
  onClose,
}) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [imgError, setImgError] = useState(false);
  const [uprightOverride, setUprightOverride] = useState(false);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });

  useDialogFocus(
    visible,
    dialogRef,
    () => {
      playSound('cancel', 0.2);
      onClose();
    },
    closeBtnRef
  );

  useEffect(() => {
    if (visible) {
      setImgError(false);
    } else {
      setUprightOverride(false);
    }
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const el = stageRef.current;
    if (!el) return;

    const measure = () => {
      const rect = el.getBoundingClientRect();
      setStageSize({
        width: Math.max(0, Math.floor(rect.width)),
        height: Math.max(0, Math.floor(rect.height)),
      });
    };

    measure();
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [visible]);

  const isPortraitStage =
    stageSize.width > 0 && stageSize.height > 0
      ? stageSize.height > stageSize.width * 1.06
      : typeof window !== 'undefined' && window.innerHeight > window.innerWidth * 1.06;

  useEffect(() => {
    if (!isPortraitStage && uprightOverride) {
      setUprightOverride(false);
    }
  }, [isPortraitStage, uprightOverride]);

  const newlyUnlockedSet = useMemo(
    () => new Set<number>(newlyUnlockedIndices),
    [newlyUnlockedIndices]
  );

  const unlockedSet = useMemo(
    () => new Set<number>(unlockState.unlockedIndices),
    [unlockState.unlockedIndices]
  );

  if (!visible) return null;

  const { isComplete, rects } = unlockState;
  // On vertical mobile screens, automatically display the map tilted horizontally for full-screen clarity
  const activeRotate = isPortraitStage && !uprightOverride;

  let canvasStyle: React.CSSProperties;
  const availW = Math.max(40, stageSize.width - 2);
  const availH = Math.max(40, stageSize.height - 2);
  if (stageSize.width > 40 && stageSize.height > 40) {
    if (activeRotate) {
      const fitW = Math.min(availH, availW * MAP_ASPECT_NUM);
      const fitH = fitW / MAP_ASPECT_NUM;
      canvasStyle = {
        width: `${Math.floor(fitW)}px`,
        height: `${Math.floor(fitH)}px`,
        transform: 'rotate(90deg)',
      };
    } else {
      const fitW = Math.min(availW, availH * MAP_ASPECT_NUM);
      const fitH = fitW / MAP_ASPECT_NUM;
      canvasStyle = {
        width: `${Math.floor(fitW)}px`,
        height: `${Math.floor(fitH)}px`,
      };
    }
  } else {
    canvasStyle = {
      width: '100%',
      aspectRatio: MAP_IMAGE_ASPECT_RATIO,
      maxHeight: '100%',
      ...(activeRotate ? { transform: 'rotate(90deg)' } : {}),
    };
  }

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Explorer Quest Map"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          playSound('cancel', 0.2);
          onClose();
        }
      }}
      className="absolute inset-0 z-[172] flex items-center justify-center bg-[#070b14]/94 p-1 sm:p-1.5 overflow-hidden"
    >
      {/* Minimal corner action icons only (no header/footer card UI) */}
      <div className="absolute top-1.5 right-1.5 z-20 flex items-center gap-1.5">
        {isPortraitStage && (
          <button
            type="button"
            onClick={() => {
              playSound('toggle', 0.22);
              setUprightOverride((prev) => !prev);
            }}
            aria-label={activeRotate ? 'Switch to upright view' : 'Tilt map horizontally'}
            className={`size-7 rounded-full border flex items-center justify-center cursor-pointer transition-colors ${
              activeRotate
                ? 'border-cyan-400 bg-cyan-500/25 text-cyan-200'
                : 'border-slate-700/80 bg-slate-950/85 hover:bg-slate-800 text-slate-300'
            }`}
          >
            <RotateCw className="w-3.5 h-3.5" />
          </button>
        )}
        <button
          ref={closeBtnRef}
          type="button"
          onClick={() => {
            playSound('cancel', 0.2);
            onClose();
          }}
          aria-label="Close map"
          className="size-7 rounded-full border border-slate-700/80 bg-slate-950/85 hover:bg-slate-800 text-slate-300 flex items-center justify-center cursor-pointer transition-colors"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Pure Map Canvas Stage — Auto-tilted horizontally on vertical mobile; fits snugly inside Pokédex CRT */}
      <motion.div
        ref={stageRef}
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ type: 'spring', stiffness: 380, damping: 28 }}
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            playSound('cancel', 0.2);
            onClose();
          }
        }}
        className="w-full h-full flex items-center justify-center overflow-hidden"
      >
        <div
          className={`relative shrink-0 rounded-lg overflow-hidden border bg-[#070b14] ${
            isComplete
              ? 'border-amber-400/75 shadow-[0_0_24px_rgba(251,191,36,0.28)]'
              : 'border-cyan-500/45 shadow-[0_0_20px_rgba(34,211,238,0.18)]'
          }`}
          style={canvasStyle}
        >
          {/* Pure crystal-clear base map artwork — ZERO glass, ZERO tint, ZERO filter */}
          {!imgError ? (
            <img
              src={MAP_IMAGE_PATH}
              alt="Explorer Quest Map"
              onError={() => setImgError(true)}
              draggable={false}
              decoding="async"
              className="block w-full h-full object-fill select-none opacity-100"
            />
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center bg-[#090D16] text-slate-400 text-xs p-4 text-center">
              <Compass className="w-7 h-7 text-cyan-400 mb-1.5" />
              <span>Map artwork unavailable right now.</span>
            </div>
          )}

          {/* Partition Overlay: Opaque dark uncharted covers ONLY over locked tiles; unlocked tiles stay 100% clear */}
          {!imgError && (
            <div className="absolute inset-0 pointer-events-none">
              <AnimatePresence>
                {rects.map((tile) => {
                  const isUnlocked = isComplete || unlockedSet.has(tile.index);
                  const isJustUnlocked = isUnlocked && newlyUnlockedSet.has(tile.index);

                  if (!isUnlocked) {
                    return (
                      <div
                        key={`locked-${tile.index}`}
                        style={{
                          left: `${tile.leftPct}%`,
                          top: `${tile.topPct}%`,
                          width: `${tile.widthPct}%`,
                          height: `${tile.heightPct}%`,
                        }}
                        className="absolute bg-[#070b14] border border-slate-800/75 flex items-center justify-center overflow-hidden"
                      >
                        <div className="map-grid-bg absolute inset-0 opacity-20" />
                        <div className="relative z-10 flex items-center justify-center size-4 sm:size-6 rounded-full border border-slate-700/80 bg-slate-900/90 text-slate-500">
                          <Lock className="w-2.5 h-2.5 sm:w-3 sm:h-3" />
                        </div>
                      </div>
                    );
                  }

                  if (isJustUnlocked) {
                    return (
                      <React.Fragment key={`just-unlocked-${tile.index}`}>
                        <motion.div
                          initial={{ opacity: 1, scale: 1 }}
                          animate={{ opacity: 0, scale: 1.04 }}
                          transition={{ duration: 0.75, ease: 'easeOut' }}
                          style={{
                            left: `${tile.leftPct}%`,
                            top: `${tile.topPct}%`,
                            width: `${tile.widthPct}%`,
                            height: `${tile.heightPct}%`,
                          }}
                          className="absolute bg-[#070b14] border border-amber-300/60"
                        />
                        <div
                          style={{
                            left: `${tile.leftPct}%`,
                            top: `${tile.topPct}%`,
                            width: `${tile.widthPct}%`,
                            height: `${tile.heightPct}%`,
                          }}
                          className="map-tile-sparkle-ring absolute"
                        >
                          <span className="map-tile-sparkle-dot top-1.5 left-1.5" />
                          <span className="map-tile-sparkle-dot top-1.5 right-1.5 [animation-delay:120ms]" />
                          <span className="map-tile-sparkle-dot bottom-1.5 left-1.5 [animation-delay:220ms]" />
                          <span className="map-tile-sparkle-dot bottom-1.5 right-1.5 [animation-delay:300ms]" />
                        </div>
                      </React.Fragment>
                    );
                  }

                  return null;
                })}
              </AnimatePresence>
            </div>
          )}
        </div>
      </motion.div>
    </div>
  );
};
