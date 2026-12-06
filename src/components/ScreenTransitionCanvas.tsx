import React, { useEffect, useRef } from 'react';
import type { StepId } from '../types/game';

interface ScreenTransitionCanvasProps {
  burstKey: number;
  step: StepId;
}

interface PopParticle {
  angle: number;
  maxDist: number;
  size: number;
  kind: 'dot' | 'streak' | 'spark';
  color: string;
  delay: number;
}

const STEP_PALETTES: Record<StepId, [string, string, string]> = {
  0: ['#38bdf8', '#60a5fa', '#e0f2fe'],
  1: ['#38bdf8', '#818cf8', '#e0f2fe'],
  2: ['#38bdf8', '#22d3ee', '#ffffff'],
  startcode: ['#facc15', '#f59e0b', '#fef08a'],
  3: ['#22c55e', '#4ade80', '#bbf7d0'],
  4: ['#facc15', '#38bdf8', '#ffffff'],
};

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function easeOutQuart(t: number): number {
  return 1 - Math.pow(1 - t, 4);
}

export const ScreenTransitionCanvas: React.FC<ScreenTransitionCanvasProps> = ({
  burstKey,
  step,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }

    if (burstKey <= 0) return;

    const prefersReducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReducedMotion) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }

    const rect = canvas.parentElement?.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect?.width || canvas.clientWidth || 320));
    const height = Math.max(1, Math.round(rect?.height || canvas.clientHeight || 320));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const palette = STEP_PALETTES[step] || STEP_PALETTES[0];
    const cx = width * 0.5;
    const cy = height * 0.5;
    const minDim = Math.min(width, height);
    const maxDim = Math.max(width, height);

    const particleCount = 16;
    const particles: PopParticle[] = Array.from({ length: particleCount }, (_, i) => {
      const baseAngle = (i / particleCount) * Math.PI * 2;
      const jitter = ((i % 3) - 1) * 0.11;
      const kind: PopParticle['kind'] =
        i % 3 === 0 ? 'streak' : i % 3 === 1 ? 'dot' : 'spark';
      return {
        angle: baseAngle + jitter,
        maxDist: minDim * (0.28 + (i % 4) * 0.08),
        size: kind === 'dot' ? 2.4 + (i % 3) * 0.9 : 3.2 + (i % 2) * 1.1,
        kind,
        color: palette[i % palette.length],
        delay: (i % 2) * 0.06,
      };
    });

    const durationMs = 230;
    const startMs = performance.now();

    const renderFrame = (now: number) => {
      const rawT = Math.min(1, Math.max(0, (now - startMs) / durationMs));

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      // 1. Center pop flash
      if (rawT < 0.72) {
        const flashT = rawT / 0.72;
        const flashEase = easeOutCubic(flashT);
        const flashRadius = 10 + minDim * 0.34 * flashEase;
        const flashAlpha = (1 - flashEase) * 0.24;
        const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, flashRadius);
        grad.addColorStop(0, palette[2]);
        grad.addColorStop(0.45, palette[0]);
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.save();
        ctx.globalAlpha = flashAlpha;
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy, flashRadius, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 2. Crisp expanding pop shockwave ring
      const ringEase = easeOutQuart(rawT);
      const ringRadius = 12 + maxDim * 0.56 * ringEase;
      const ringAlpha = Math.max(0, 1 - rawT) * 0.78;
      if (ringAlpha > 0.01) {
        ctx.save();
        ctx.globalAlpha = ringAlpha;
        ctx.strokeStyle = palette[0];
        ctx.lineWidth = Math.max(0.75, 3.6 * (1 - ringEase));
        ctx.beginPath();
        ctx.arc(cx, cy, ringRadius, 0, Math.PI * 2);
        ctx.stroke();

        // Inner crisp highlight ring
        if (rawT < 0.78) {
          const innerT = rawT / 0.78;
          const innerEase = easeOutCubic(innerT);
          ctx.globalAlpha = (1 - innerT) * 0.55;
          ctx.strokeStyle = palette[2];
          ctx.lineWidth = Math.max(0.5, 2 * (1 - innerEase));
          ctx.beginPath();
          ctx.arc(cx, cy, 6 + minDim * 0.38 * innerEase, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 3. Radial pop burst particles
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        if (rawT < p.delay) continue;
        const pt = Math.min(1, (rawT - p.delay) / (1 - p.delay));
        const pEase = easeOutCubic(pt);
        const alpha = pt < 0.25 ? pt / 0.25 : 1 - (pt - 0.25) / 0.75;
        if (alpha <= 0.01) continue;

        const dist = 10 + p.maxDist * pEase;
        const cos = Math.cos(p.angle);
        const sin = Math.sin(p.angle);
        const px = cx + cos * dist;
        const py = cy + sin * dist;
        const scale = 1 - pEase * 0.45;

        ctx.save();
        ctx.globalAlpha = alpha * 0.92;
        ctx.fillStyle = p.color;
        ctx.strokeStyle = p.color;

        if (p.kind === 'streak') {
          const tailLen = (8 + p.size * 2.2) * (1 - pt * 0.65);
          ctx.lineWidth = Math.max(1, 2.2 * scale);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(px - cos * tailLen, py - sin * tailLen);
          ctx.lineTo(px, py);
          ctx.stroke();
        } else if (p.kind === 'spark') {
          const r = p.size * 1.15 * scale;
          ctx.translate(px, py);
          ctx.rotate(p.angle + pt * 0.8);
          ctx.beginPath();
          ctx.moveTo(0, -r);
          ctx.lineTo(r * 0.35, -r * 0.35);
          ctx.lineTo(r, 0);
          ctx.lineTo(r * 0.35, r * 0.35);
          ctx.lineTo(0, r);
          ctx.lineTo(-r * 0.35, r * 0.35);
          ctx.lineTo(-r, 0);
          ctx.lineTo(-r * 0.35, -r * 0.35);
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.arc(px, py, p.size * scale, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      if (rawT < 1) {
        rafRef.current = window.requestAnimationFrame(renderFrame);
      } else {
        ctx.clearRect(0, 0, width, height);
        rafRef.current = null;
      }
    };

    rafRef.current = window.requestAnimationFrame(renderFrame);

    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [burstKey, step]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-[30] h-full w-full"
    />
  );
};
