import React, { useEffect, useRef } from 'react';
import { MAP_IMAGE_PATH, type MapRewardEvent } from '../../utils/mapProgress';

export const SILVER_SPARKLE_PALETTE = [
  '#ffffff',
  '#f8fafc',
  '#e2e8f0',
  '#cbd5e1',
  '#bae6fd',
  '#fde68a',
] as const;

export interface MapDustTransferOverlayProps {
  active?: boolean;
  revealKey: number;
  mapRewardEvent: MapRewardEvent | null;
  unlockedIndices: number[];
  isMapCelebration: boolean;
  screenRef: React.RefObject<HTMLDivElement | null>;
  pokeballStageRef: React.RefObject<HTMLDivElement | null>;
  orbRef: React.RefObject<HTMLButtonElement | null>;
  onOrbAbsorb: () => void;
  onComplete: () => void;
}

interface DustParticle {
  delay: number;
  duration: number;
  jitterX: number;
  jitterY: number;
  ctrlOffsetX: number;
  ctrlOffsetY: number;
  radius: number;
  color: string;
  twinklePhase: number;
  twinkleSpeed: number;
  isStar: boolean;
}

function easeOutCubic(t: number): number {
  const inv = 1 - Math.max(0, Math.min(1, t));
  return 1 - inv * inv * inv;
}

function easeInOutQuad(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return clamped < 0.5
    ? 2 * clamped * clamped
    : 1 - Math.pow(-2 * clamped + 2, 2) / 2;
}

export const MapDustTransferOverlay: React.FC<MapDustTransferOverlayProps> = ({
  active = true,
  revealKey,
  mapRewardEvent,
  unlockedIndices,
  isMapCelebration,
  screenRef,
  pokeballStageRef,
  orbRef,
  onOrbAbsorb,
  onComplete,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onOrbAbsorbRef = useRef(onOrbAbsorb);
  const onCompleteRef = useRef(onComplete);

  onOrbAbsorbRef.current = onOrbAbsorb;
  onCompleteRef.current = onComplete;

  useEffect(() => {
    if (!active) return;

    // Preload the explorer map artwork so opening the orb after dust absorption is instant
    if (typeof Image === 'function') {
      const prewarmImg = new Image();
      prewarmImg.decoding = 'async';
      prewarmImg.src = MAP_IMAGE_PATH;
    }

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReducedMotion) {
      onOrbAbsorbRef.current();
      const quickDone = window.setTimeout(() => {
        onCompleteRef.current();
      }, 60);
      return () => window.clearTimeout(quickDone);
    }

    const canvas = canvasRef.current;
    if (!canvas) {
      onOrbAbsorbRef.current();
      onCompleteRef.current();
      return;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      onOrbAbsorbRef.current();
      onCompleteRef.current();
      return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const resizeCanvas = () => {
      const width = Math.max(1, window.innerWidth);
      const height = Math.max(1, window.innerHeight);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { width, height };
    };

    let viewport = resizeCanvas();
    const handleResize = () => {
      viewport = resizeCanvas();
    };
    window.addEventListener('resize', handleResize);

    const resolveOrigin = () => {
      const stageRect = pokeballStageRef.current?.getBoundingClientRect();
      if (stageRect && stageRect.width > 0 && stageRect.height > 0) {
        return {
          x: stageRect.left + stageRect.width * 0.5,
          y: stageRect.top + stageRect.height * 0.48,
        };
      }
      const screenRect = screenRef.current?.getBoundingClientRect();
      if (screenRect && screenRect.width > 0 && screenRect.height > 0) {
        return {
          x: screenRect.left + screenRect.width * 0.5,
          y: screenRect.top + screenRect.height * 0.42,
        };
      }
      return { x: viewport.width * 0.5, y: viewport.height * 0.45 };
    };

    const resolveTarget = () => {
      const orbRect = orbRef.current?.getBoundingClientRect();
      if (orbRect && orbRect.width > 0 && orbRect.height > 0) {
        return {
          x: orbRect.left + orbRect.width * 0.5,
          y: orbRect.top + orbRect.height * 0.5,
        };
      }
      return { x: Math.max(44, viewport.width * 0.14), y: 52 };
    };

    const origin = resolveOrigin();
    const isRichCelebration =
      isMapCelebration ||
      mapRewardEvent?.kind === 'complete' ||
      unlockedIndices.length >= 4;
    const particleCount = isRichCelebration ? 44 : 28;

    const particles: DustParticle[] = Array.from({ length: particleCount }, (_, idx) => {
      const spreadAngle = (Math.PI * 2 * idx) / particleCount + ((idx * 17) % 11) * 0.08;
      const burstRadius = 10 + (idx % 5) * 7;
      const archSign = idx % 2 === 0 ? 1 : -1;
      return {
        delay: (idx / particleCount) * 260,
        duration: 580 + (idx % 6) * 45,
        jitterX: Math.cos(spreadAngle) * burstRadius,
        jitterY: Math.sin(spreadAngle) * burstRadius,
        ctrlOffsetX: archSign * (28 + (idx % 7) * 14),
        ctrlOffsetY: -(36 + (idx % 5) * 18),
        radius: 1.6 + (idx % 4) * 0.85,
        color: SILVER_SPARKLE_PALETTE[idx % SILVER_SPARKLE_PALETTE.length],
        twinklePhase: idx * 0.7,
        twinkleSpeed: 0.012 + (idx % 3) * 0.004,
        isStar: idx % 3 === 0,
      };
    });

    let rafId = 0;
    let absorbedNotified = false;
    let finishedNotified = false;
    const startMs = performance.now();
    const absorbTriggerMs = 640;
    const maxFinishMs = 1120;

    const drawSparkle = (
      x: number,
      y: number,
      radius: number,
      color: string,
      alpha: number,
      isStar: boolean
    ) => {
      if (alpha <= 0.01) return;
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
      ctx.fillStyle = color;
      ctx.shadowColor = color;
      ctx.shadowBlur = isStar ? 10 : 6;

      if (isStar) {
        ctx.translate(x, y);
        ctx.beginPath();
        const outer = radius * 1.9;
        const inner = radius * 0.55;
        for (let i = 0; i < 8; i++) {
          const r = i % 2 === 0 ? outer : inner;
          const a = (i * Math.PI) / 4;
          if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
          else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
        }
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    };

    const tick = (now: number) => {
      const elapsed = now - startMs;
      ctx.clearRect(0, 0, viewport.width, viewport.height);

      const liveTarget = resolveTarget();
      const midX = (origin.x + liveTarget.x) * 0.5;
      const midY = (origin.y + liveTarget.y) * 0.5;

      let activeCount = 0;

      for (const p of particles) {
        const localElapsed = elapsed - p.delay;
        if (localElapsed < 0) {
          activeCount++;
          continue;
        }
        const progress = Math.min(1, localElapsed / p.duration);
        if (progress < 1) {
          activeCount++;
        }

        const p0x = origin.x + p.jitterX * easeOutCubic(Math.min(1, progress * 2.4));
        const p0y = origin.y + p.jitterY * easeOutCubic(Math.min(1, progress * 2.4));
        const cx = midX + p.ctrlOffsetX;
        const cy = midY + p.ctrlOffsetY;
        const t = easeInOutQuad(progress);
        const omt = 1 - t;

        const x = omt * omt * p0x + 2 * omt * t * cx + t * t * liveTarget.x;
        const y = omt * omt * p0y + 2 * omt * t * cy + t * t * liveTarget.y;

        const fadeIn = Math.min(1, progress * 5);
        const fadeOut = progress > 0.78 ? Math.max(0, (1 - progress) / 0.22) : 1;
        const twinkle = 0.72 + 0.28 * Math.sin(now * p.twinkleSpeed + p.twinklePhase);
        const alpha = fadeIn * fadeOut * twinkle;

        // Subtle trailing mote just behind head
        if (progress > 0.06 && progress < 0.96) {
          const trailT = Math.max(0, t - 0.08);
          const trailOmt = 1 - trailT;
          const tx = trailOmt * trailOmt * p0x + 2 * trailOmt * trailT * cx + trailT * trailT * liveTarget.x;
          const ty = trailOmt * trailOmt * p0y + 2 * trailOmt * trailT * cy + trailT * trailT * liveTarget.y;
          drawSparkle(tx, ty, p.radius * 0.6, '#ffffff', alpha * 0.4, false);
        }

        drawSparkle(x, y, p.radius, p.color, alpha, p.isStar);
      }

      if (!absorbedNotified && elapsed >= absorbTriggerMs) {
        absorbedNotified = true;
        onOrbAbsorbRef.current();
      }

      if ((activeCount === 0 && elapsed > absorbTriggerMs) || elapsed >= maxFinishMs) {
        ctx.clearRect(0, 0, viewport.width, viewport.height);
        if (!absorbedNotified) {
          absorbedNotified = true;
          onOrbAbsorbRef.current();
        }
        if (!finishedNotified) {
          finishedNotified = true;
          onCompleteRef.current();
        }
        return;
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.removeEventListener('resize', handleResize);
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
      ctx.clearRect(0, 0, viewport.width, viewport.height);
    };
  }, [active, isMapCelebration, mapRewardEvent, orbRef, pokeballStageRef, revealKey, screenRef, unlockedIndices]);

  if (!active) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="fixed inset-0 z-[120] pointer-events-none"
    />
  );
};
