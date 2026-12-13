import React, { useEffect, useRef } from 'react';
import {
  playPatakhaBurstAudio,
  playPatakhaLaunchAudio,
  startAnarFountainAudio,
  stopMiniCelebrationAudio,
} from '../../services/audio';
import { isSoftwareWebGl } from '../../utils/webglCapabilities';

export interface MiniCelebrationOverlayProps {
  /** Increment to trigger a fresh beat-synced celebration matched to /assets/minicelebration.mp3; 0 = idle. */
  burstKey: number;
  /** Intensity level: 1 = Low, 2 = Medium (default), 3 = High. */
  intensity?: 1 | 2 | 3;
  /** Optional total celebration duration in seconds; defaults to 14.86 (exact length of minicelebration.mp3). */
  durationSec?: number;
  /** Optional override for number of sky-shot rockets; defaults to 5 or 6 beat-synced bursts. */
  rocketCount?: number;
  /** 'mini' (default) runs the full show; 'finale' runs the Anar fountain with 3–4 colorful sky shots. */
  mode?: 'mini' | 'finale';
  /** Optional callback fired once after every firework, spark, and confetti particle has finished. */
  onComplete?: () => void;
}

type SparkPalette = 'gold' | 'copper' | 'titanium' | 'shell' | 'tail' | 'custom';
type BurstStyle = 'chrysanthemum' | 'double_ring' | 'pride_rainbow';

interface ColorPair {
  halo: string;
  core: string;
  flash: string;
}

const PRIDE_THEMES: readonly ColorPair[] = [
  { halo: 'rgb(255, 76, 118)', core: 'rgb(255, 224, 232)', flash: 'rgba(255, 92, 132, 0.55)' }, // Ruby Rose
  { halo: 'rgb(255, 146, 48)', core: 'rgb(255, 238, 200)', flash: 'rgba(255, 162, 62, 0.55)' }, // Festive Orange
  { halo: 'rgb(255, 214, 58)', core: 'rgb(255, 253, 226)', flash: 'rgba(255, 224, 96, 0.62)' }, // Royal Gold
  { halo: 'rgb(52, 232, 158)', core: 'rgb(220, 255, 240)', flash: 'rgba(64, 238, 168, 0.52)' }, // Emerald Mint
  { halo: 'rgb(56, 204, 255)', core: 'rgb(226, 248, 255)', flash: 'rgba(72, 212, 255, 0.54)' }, // Electric Sky
  { halo: 'rgb(168, 108, 255)', core: 'rgb(240, 228, 255)', flash: 'rgba(178, 122, 255, 0.54)' }, // Ultraviolet
];

const CONFETTI_COLORS = [
  '#ff4d79',
  '#ff9f38',
  '#ffe047',
  '#38e89e',
  '#38ccff',
  '#b170ff',
  '#fff6cc',
];

interface NeedleSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  width: number;
  streakMul: number;
  gravity: number;
  drag: number;
  phase: number;
  palette: SparkPalette;
  customHalo?: string;
  customCore?: string;
  bounced: boolean;
  canSplit: boolean;
}

interface RibbonConfetti {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  rot: number;
  vRot: number;
  tilt: number;
  vTilt: number;
  life: number;
  maxLife: number;
  color: string;
}

interface TwinkleStar {
  x: number;
  y: number;
  vy: number;
  size: number;
  life: number;
  maxLife: number;
  phase: number;
  color: string;
}

interface SmokePuff {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  grow: number;
  life: number;
  maxLife: number;
  alpha: number;
  tint: 'warm' | 'cool';
}

interface Rocket {
  launch: number;
  burst: number;
  startX: number;
  targetX: number;
  targetY: number;
  pitch: number;
  power: number;
  style: BurstStyle;
  themeIdx: number;
  launched: boolean;
  done: boolean;
  tailAcc: number;
  isPostSound?: boolean;
  isFinale?: boolean;
}

interface SkyFlash {
  x: number;
  y: number;
  radius: number;
  alpha: number;
  decay: number;
}

const rand = (a: number, b: number): number => a + Math.random() * (b - a);

/** Pre-bake soft radial smoke & flash sprites once for zero per-frame gradient overhead */
let cachedWarmSmoke: HTMLCanvasElement | null = null;
let cachedCoolSmoke: HTMLCanvasElement | null = null;
let cachedFlashGlow: HTMLCanvasElement | null = null;
let cachedRocketHead: HTMLCanvasElement | null = null;

function getSmokeSprite(tint: 'warm' | 'cool'): HTMLCanvasElement {
  if (tint === 'warm' && cachedWarmSmoke) return cachedWarmSmoke;
  if (tint === 'cool' && cachedCoolSmoke) return cachedCoolSmoke;
  const sz = 96;
  const c = document.createElement('canvas');
  c.width = sz;
  c.height = sz;
  const g = c.getContext('2d');
  if (g) {
    const grad = g.createRadialGradient(sz / 2, sz / 2, 2, sz / 2, sz / 2, sz / 2);
    if (tint === 'warm') {
      grad.addColorStop(0, 'rgba(255, 224, 178, 0.36)');
      grad.addColorStop(0.38, 'rgba(218, 176, 138, 0.14)');
      grad.addColorStop(0.72, 'rgba(140, 122, 112, 0.04)');
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    } else {
      grad.addColorStop(0, 'rgba(226, 238, 255, 0.30)');
      grad.addColorStop(0.4, 'rgba(170, 194, 232, 0.12)');
      grad.addColorStop(0.74, 'rgba(115, 130, 160, 0.04)');
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    }
    g.fillStyle = grad;
    g.fillRect(0, 0, sz, sz);
  }
  if (tint === 'warm') cachedWarmSmoke = c;
  else cachedCoolSmoke = c;
  return c;
}

function getFlashGlowSprite(): HTMLCanvasElement {
  if (cachedFlashGlow) return cachedFlashGlow;
  const sz = 128;
  const c = document.createElement('canvas');
  c.width = sz;
  c.height = sz;
  const g = c.getContext('2d');
  if (g) {
    const grad = g.createRadialGradient(sz / 2, sz / 2, 0, sz / 2, sz / 2, sz / 2);
    grad.addColorStop(0, 'rgba(255, 250, 224, 0.85)');
    grad.addColorStop(0.36, 'rgba(255, 190, 88, 0.34)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, sz, sz);
  }
  cachedFlashGlow = c;
  return c;
}

function getRocketHeadSprite(): HTMLCanvasElement {
  if (cachedRocketHead) return cachedRocketHead;
  const sz = 48;
  const c = document.createElement('canvas');
  c.width = sz;
  c.height = sz;
  const g = c.getContext('2d');
  if (g) {
    const grad = g.createRadialGradient(sz / 2, sz / 2, 0, sz / 2, sz / 2, sz / 2);
    grad.addColorStop(0, 'rgba(255, 255, 250, 1)');
    grad.addColorStop(0.35, 'rgba(255, 224, 130, 0.72)');
    grad.addColorStop(1, 'rgba(255, 140, 24, 0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, sz, sz);
  }
  cachedRocketHead = c;
  return c;
}

function drawFourPointStar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  color: string,
  alpha: number
) {
  if (alpha <= 0.02 || r <= 0.8) return;
  const inner = r * 0.24;
  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha = alpha * 0.32;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.7, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = alpha;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.quadraticCurveTo(inner * 0.4, -inner * 0.4, r, 0);
  ctx.quadraticCurveTo(inner * 0.4, inner * 0.4, 0, r);
  ctx.quadraticCurveTo(-inner * 0.4, inner * 0.4, -r, 0);
  ctx.quadraticCurveTo(-inner * 0.4, -inner * 0.4, 0, -r);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

interface AnarPlasmaSprites {
  floor: HTMLCanvasElement;
  outer: HTMLCanvasElement;
  mid: HTMLCanvasElement;
  lance: HTMLCanvasElement;
}

let cachedAnarSprites: AnarPlasmaSprites | null = null;
let anarSpritesAttempted = false;

function bakeRadialSprite(
  size: number,
  x0: number,
  y0: number,
  r0: number,
  stops: Array<[number, string]>
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const gCtx = c.getContext('2d');
  if (!gCtx || typeof gCtx.createRadialGradient !== 'function') return null;
  const half = size * 0.5;
  const grad = gCtx.createRadialGradient(
    half + x0 * half,
    half + y0 * half,
    Math.max(0.5, r0 * half),
    half,
    half,
    half
  );
  for (let i = 0; i < stops.length; i++) {
    grad.addColorStop(stops[i][0], stops[i][1]);
  }
  gCtx.fillStyle = grad;
  gCtx.fillRect(0, 0, size, size);
  return c;
}

function getAnarPlasmaSprites(): AnarPlasmaSprites | null {
  if (cachedAnarSprites) return cachedAnarSprites;
  if (anarSpritesAttempted) return null;
  anarSpritesAttempted = true;
  const floor = bakeRadialSprite(128, 0, 0, 0.015, [
    [0, 'rgba(255, 232, 168, 0.56)'],
    [0.38, 'rgba(255, 162, 64, 0.28)'],
    [0.75, 'rgba(205, 92, 24, 0.08)'],
    [1, 'rgba(0, 0, 0, 0)'],
  ]);
  const outer = bakeRadialSprite(128, 0, 0.22, 0.02, [
    [0, 'rgba(255, 236, 152, 0.40)'],
    [0.32, 'rgba(255, 182, 58, 0.21)'],
    [0.68, 'rgba(255, 124, 28, 0.075)'],
    [1, 'rgba(220, 82, 16, 0)'],
  ]);
  const mid = bakeRadialSprite(128, 0, 0.3, 0.02, [
    [0, 'rgba(255, 255, 240, 0.76)'],
    [0.36, 'rgba(255, 224, 118, 0.38)'],
    [0.74, 'rgba(255, 156, 38, 0.10)'],
    [1, 'rgba(255, 140, 24, 0)'],
  ]);
  const lance = bakeRadialSprite(128, 0, 0.32, 0, [
    [0, 'rgba(255, 255, 255, 0.96)'],
    [0.42, 'rgba(255, 250, 224, 0.70)'],
    [0.78, 'rgba(255, 220, 138, 0.20)'],
    [1, 'rgba(255, 210, 120, 0)'],
  ]);
  if (floor && outer && mid && lance) {
    cachedAnarSprites = { floor, outer, mid, lance };
  }
  return cachedAnarSprites;
}

/**
 * Softly feathered elliptical corner fountain plasma glow erupting strictly from
 * bottom-left `(0, height)` and bottom-right `(width, height)` — zero sharp cuts or cone bodies.
 */
function drawAnarPlasmaColumn(
  ctx: CanvasRenderingContext2D,
  nozzleX: number,
  nozzleY: number,
  bottomY: number,
  tiltRad: number,
  height: number,
  intensity: number,
  elapsed: number,
  seed: number
) {
  if (intensity <= 0.01) return;

  const flicker1 = 0.88 + 0.16 * Math.sin(elapsed * 58 + seed);
  const flicker2 = 0.91 + 0.14 * Math.cos(elapsed * 83 + seed * 2.1);
  const colHeight = height * (0.4 + 0.08 * flicker1) * (0.45 + 0.55 * intensity);
  const coreHeight = height * (0.135 + 0.03 * flicker2) * (0.4 + 0.6 * intensity);
  const floorR = Math.max(46, Math.min(104, height * 0.175)) * flicker1;
  const outerR = Math.max(26, colHeight * 0.24) * flicker1;
  const midH = colHeight * 0.56;
  const midR = Math.max(11, midH * 0.14) * flicker2;
  const lanceR = Math.max(5.5, coreHeight * 0.14) * flicker2;

  const sprites = getAnarPlasmaSprites();
  if (sprites) {
    const prevAlpha = ctx.globalAlpha;
    const clampedAlpha = prevAlpha * Math.min(1, intensity);

    ctx.save();
    ctx.globalAlpha = clampedAlpha;
    ctx.drawImage(
      sprites.floor,
      nozzleX - floorR,
      bottomY - 1 - floorR * 0.24,
      floorR * 2,
      floorR * 0.48
    );

    ctx.translate(nozzleX, nozzleY);
    ctx.rotate(tiltRad);
    ctx.drawImage(
      sprites.outer,
      -outerR,
      -colHeight * 0.42 - colHeight * 0.54,
      outerR * 2,
      colHeight * 1.08
    );
    ctx.drawImage(
      sprites.mid,
      -midR,
      -midH * 0.44 - midH * 0.52,
      midR * 2,
      midH * 1.04
    );
    ctx.drawImage(
      sprites.lance,
      -lanceR,
      -coreHeight * 0.36 - coreHeight * 0.46,
      lanceR * 2,
      coreHeight * 0.92
    );
    ctx.restore();
    return;
  }

  // Fallback path if offscreen sprite baking isn't supported
  ctx.save();
  ctx.translate(nozzleX, bottomY - 1);
  ctx.scale(1, 0.24);
  const floorGrad = ctx.createRadialGradient(0, 0, 1, 0, 0, floorR);
  floorGrad.addColorStop(0, `rgba(255, 232, 168, ${(0.56 * intensity).toFixed(3)})`);
  floorGrad.addColorStop(0.38, `rgba(255, 162, 64, ${(0.28 * intensity).toFixed(3)})`);
  floorGrad.addColorStop(0.75, `rgba(205, 92, 24, ${(0.08 * intensity).toFixed(3)})`);
  floorGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = floorGrad;
  ctx.beginPath();
  ctx.arc(0, 0, floorR, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.translate(nozzleX, nozzleY);
  ctx.rotate(tiltRad);

  ctx.save();
  ctx.translate(0, -colHeight * 0.42);
  ctx.scale(outerR, colHeight * 0.54);
  const outerGrad = ctx.createRadialGradient(0, 0.22, 0.02, 0, 0, 1);
  outerGrad.addColorStop(0, `rgba(255, 236, 152, ${(0.4 * intensity).toFixed(3)})`);
  outerGrad.addColorStop(0.32, `rgba(255, 182, 58, ${(0.21 * intensity).toFixed(3)})`);
  outerGrad.addColorStop(0.68, `rgba(255, 124, 28, ${(0.075 * intensity).toFixed(3)})`);
  outerGrad.addColorStop(1, 'rgba(220, 82, 16, 0)');
  ctx.fillStyle = outerGrad;
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.translate(0, -midH * 0.44);
  ctx.scale(midR, midH * 0.52);
  const midGrad = ctx.createRadialGradient(0, 0.3, 0.02, 0, 0, 1);
  midGrad.addColorStop(0, `rgba(255, 255, 240, ${(0.76 * intensity).toFixed(3)})`);
  midGrad.addColorStop(0.36, `rgba(255, 224, 118, ${(0.38 * intensity).toFixed(3)})`);
  midGrad.addColorStop(0.74, `rgba(255, 156, 38, ${(0.1 * intensity).toFixed(3)})`);
  midGrad.addColorStop(1, 'rgba(255, 140, 24, 0)');
  ctx.fillStyle = midGrad;
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.translate(0, -coreHeight * 0.36);
  ctx.scale(lanceR, coreHeight * 0.46);
  const lanceGrad = ctx.createRadialGradient(0, 0.32, 0, 0, 0, 1);
  lanceGrad.addColorStop(0, `rgba(255, 255, 255, ${(0.96 * intensity).toFixed(3)})`);
  lanceGrad.addColorStop(0.42, `rgba(255, 250, 224, ${(0.7 * intensity).toFixed(3)})`);
  lanceGrad.addColorStop(0.78, `rgba(255, 220, 138, ${(0.2 * intensity).toFixed(3)})`);
  lanceGrad.addColorStop(1, 'rgba(255, 210, 120, 0)');
  ctx.fillStyle = lanceGrad;
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.restore();
}

/**
 * Energy curve matched to the updated `/assets/minicelebration.mp3` (14.99s):
 * - 0.0–0.9s: brief upbeat intro swell (0.45–0.65)
 * - 1.0–11.2s: full high-energy celebration groove (0.98–1.18, max peak @ 9.5s)
 * - 11.2–12.2s: brief musical breakdown (0.72)
 * - 12.3–13.3s: final musical hit surge (1.08)
 * - 13.3–15.6s: smooth gradual wind-down taper as the post-sound fire shots fire
 */
function sampleTrackEnergy(elapsed: number, totalDuration: number): number {
  const s = totalDuration / 14.99;
  const t = elapsed / Math.max(0.25, s);
  if (t < 0.14) return (t / 0.14) * 0.5;
  if (t < 0.92) {
    const u = (t - 0.14) / (0.92 - 0.14);
    return 0.48 + 0.56 * u * u;
  }
  if (t < 11.2) {
    const peakBoost = Math.exp(-Math.pow((t - 9.4) / 1.1, 2)) * 0.16;
    return 1.0 + 0.1 * Math.sin(t * 5.2) + peakBoost;
  }
  if (t < 12.25) {
    // Brief dynamic breath before final musical hit
    return 0.72 + 0.06 * Math.sin(t * 3.5);
  }
  if (t < 13.25) {
    // Final musical hit surge (12.5s pk 0.79)
    return 1.04 + 0.08 * Math.sin(t * 6.0);
  }
  // Smooth gradual wind-down across 13.25s -> 15.6s
  const tailDur = 2.35;
  const remain = Math.max(0, 1 - (t - 13.25) / tailDur);
  return 1.02 * Math.pow(remain, 1.9);
}

/**
 * Beat-Synced Mini Celebration matched to `/assets/minicelebration.mp3` (14.99s):
 * - During the track: 5–6 sky shots locked to the real drops/peaks (1.05s, 3.1s, 5.05s, 8.05s, 9.55s, 12.6s).
 * - After the sound finishes (~14.8s–16.5s): 2–3 dramatic post-music fire shots with loud whistle & boom
 *   (ending with a massive rainbow + lingering golden willow shower that fades out naturally).
 */
export const MiniCelebrationOverlay: React.FC<MiniCelebrationOverlayProps> = ({
  burstKey,
  intensity = 2,
  durationSec = 14.99,
  rocketCount,
  mode = 'mini',
  onComplete,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const onCompleteRef = useRef<(() => void) | undefined>(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    const container = containerRef.current;
    const bgCanvas = bgCanvasRef.current;
    const fgCanvas = fgCanvasRef.current;
    if (!container || !bgCanvas || !fgCanvas) return;
    const bgCtx = bgCanvas.getContext('2d', { alpha: true });
    const fgCtx = fgCanvas.getContext('2d', { alpha: true });
    if (!bgCtx || !fgCtx) return;

    const clearBoth = () => {
      bgCtx.setTransform(1, 0, 0, 1, 0, 0);
      bgCtx.clearRect(0, 0, bgCanvas.width, bgCanvas.height);
      fgCtx.setTransform(1, 0, 0, 1, 0, 0);
      fgCtx.clearRect(0, 0, fgCanvas.width, fgCanvas.height);
    };

    const isFinale = mode === 'finale';

    if (burstKey <= 0) {
      if (!isFinale) {
        stopMiniCelebrationAudio(true);
      } else {
        stopMiniCelebrationAudio(false);
      }
      clearBoth();
      return;
    }

    const prefersReducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReducedMotion) {
      stopMiniCelebrationAudio(!isFinale);
      clearBoth();
      const rmTimer = window.setTimeout(() => {
        onCompleteRef.current?.();
      }, 120);
      return () => {
        window.clearTimeout(rmTimer);
      };
    }

    const softwareGl = isSoftwareWebGl();
    const isLowSpec =
      softwareGl ||
      (typeof navigator !== 'undefined' &&
        typeof navigator.hardwareConcurrency === 'number' &&
        navigator.hardwareConcurrency <= 4);
    const densityScale = softwareGl ? 0.55 : isLowSpec ? 0.72 : 1;

    let width = 1;
    let height = 1;
    let dpr = 1;

    const resize = () => {
      const rect = container.getBoundingClientRect();
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      const rawDpr = window.devicePixelRatio || 1;
      dpr = softwareGl
        ? 1
        : window.innerWidth < 768 || isLowSpec
          ? Math.min(rawDpr, 1.4)
          : Math.min(rawDpr, 1.75);
      const pw = Math.round(width * dpr);
      const ph = Math.round(height * dpr);
      bgCanvas.width = pw;
      bgCanvas.height = ph;
      fgCanvas.width = pw;
      fgCanvas.height = ph;
    };

    const ro = new ResizeObserver(resize);
    ro.observe(container);
    resize();

    const power = Math.max(1, Math.min(3, Math.round(intensity)));
    const TOTAL_DURATION = Math.max(4, Math.min(24, durationSec || 14.99));
    const timeScale = TOTAL_DURATION / 14.99;
    // 5 or 6 beat-synced sky shots during the song + 2 or 3 dramatic fire shots AFTER the sound finishes
    const targetRocketCount =
      typeof rocketCount === 'number'
        ? Math.max(1, Math.min(12, Math.round(rocketCount)))
        : Math.random() < 0.35
          ? 5
          : 6;

    const warmSmokeImg = getSmokeSprite('warm');
    const coolSmokeImg = getSmokeSprite('cool');
    const flashGlowImg = getFlashGlowSprite();
    const rocketHeadImg = getRocketHeadSprite();

    const fgSparks: NeedleSpark[] = [];
    const bgSparks: NeedleSpark[] = [];
    const confetti: RibbonConfetti[] = [];
    const stars: TwinkleStar[] = [];
    const smokes: SmokePuff[] = [];
    const flashes: SkyFlash[] = [];
    const rockets: Rocket[] = [];

    // Beat-synced sky shots matching updated minicelebration.mp3 peaks:
    // 1.05s (big drop 0.89), 3.10s (0.88), 5.05s (0.88), 8.05s (0.89), 9.55s (MAX PEAK 0.98!), 12.60s (final hit 0.79)
    const beatShots: Array<{
      burstAt: number;
      flight: number;
      xMin: number;
      xMax: number;
      yMin: number;
      yMax: number;
      startX: 0 | 1;
      power: number;
      style: BurstStyle;
      themeIdx: number;
      priority: number;
    }> = [
      {
        burstAt: 1.05,
        flight: 0.62,
        xMin: 0.2,
        xMax: 0.32,
        yMin: 0.16,
        yMax: 0.27,
        startX: 0,
        power: 1.18,
        style: 'pride_rainbow',
        themeIdx: 2,
        priority: 1,
      },
      {
        burstAt: 3.1,
        flight: 0.58,
        xMin: 0.68,
        xMax: 0.82,
        yMin: 0.16,
        yMax: 0.29,
        startX: 1,
        power: 1.12,
        style: 'double_ring',
        themeIdx: 3,
        priority: 4,
      },
      {
        burstAt: 5.05,
        flight: 0.6,
        xMin: 0.28,
        xMax: 0.42,
        yMin: 0.14,
        yMax: 0.26,
        startX: 0,
        power: 1.16,
        style: 'chrysanthemum',
        themeIdx: 2,
        priority: 5,
      },
      {
        burstAt: 8.05,
        flight: 0.6,
        xMin: 0.6,
        xMax: 0.75,
        yMin: 0.15,
        yMax: 0.27,
        startX: 1,
        power: 1.2,
        style: 'double_ring',
        themeIdx: 4,
        priority: 6,
      },
      {
        burstAt: 9.55,
        flight: 0.64,
        xMin: 0.45,
        xMax: 0.55,
        yMin: 0.1,
        yMax: 0.2,
        startX: 0,
        power: 1.38,
        style: 'pride_rainbow',
        themeIdx: 0,
        priority: 2,
      },
      {
        burstAt: 12.6,
        flight: 0.58,
        xMin: 0.32,
        xMax: 0.46,
        yMin: 0.15,
        yMax: 0.26,
        startX: 1,
        power: 1.24,
        style: 'chrysanthemum',
        themeIdx: 1,
        priority: 3,
      },
    ];

    const selectedShots = beatShots
      .slice()
      .sort((a, b) => a.priority - b.priority)
      .slice(0, Math.min(targetRocketCount, beatShots.length))
      .sort((a, b) => a.burstAt - b.burstAt);

    let lastRocketBurstAt = isFinale ? 0 : TOTAL_DURATION;

    if (isFinale) {
      // End celebration post-animation finale: 3 to 4 BIG colorful sky shots!
      const finaleShotCount = Math.random() < 0.4 ? 3 : 4;
      const startColorOffset = Math.floor(Math.random() * PRIDE_THEMES.length);
      const finaleBlueprints: Array<{
        burst: number;
        flight: number;
        startX: 0 | 1;
        xMin: number;
        xMax: number;
        yMin: number;
        yMax: number;
        power: number;
        style: BurstStyle;
        themeIdx: number;
        isFinale: boolean;
      }> =
        finaleShotCount === 3
          ? [
              {
                burst: 0.72,
                flight: 0.64,
                startX: 0,
                xMin: 0.2,
                xMax: 0.34,
                yMin: 0.17,
                yMax: 0.28,
                power: 1.44,
                style: 'double_ring',
                themeIdx: (startColorOffset + 0) % PRIDE_THEMES.length, // vibrant Ruby / Electric / etc.
                isFinale: false,
              },
              {
                burst: 1.5,
                flight: 0.66,
                startX: 1,
                xMin: 0.66,
                xMax: 0.8,
                yMin: 0.15,
                yMax: 0.27,
                power: 1.5,
                style: 'pride_rainbow',
                themeIdx: (startColorOffset + 3) % PRIDE_THEMES.length,
                isFinale: false,
              },
              {
                burst: 2.42,
                flight: 0.8,
                startX: 0,
                xMin: 0.45,
                xMax: 0.55,
                yMin: 0.1,
                yMax: 0.19,
                power: 1.78,
                style: 'pride_rainbow',
                themeIdx: 2,
                isFinale: true,
              },
            ]
          : [
              {
                burst: 0.68,
                flight: 0.62,
                startX: 0,
                xMin: 0.18,
                xMax: 0.31,
                yMin: 0.18,
                yMax: 0.3,
                power: 1.4,
                style: 'double_ring',
                themeIdx: (startColorOffset + 0) % PRIDE_THEMES.length,
                isFinale: false,
              },
              {
                burst: 1.38,
                flight: 0.65,
                startX: 1,
                xMin: 0.69,
                xMax: 0.82,
                yMin: 0.16,
                yMax: 0.27,
                power: 1.46,
                style: 'pride_rainbow',
                themeIdx: (startColorOffset + 2) % PRIDE_THEMES.length,
                isFinale: false,
              },
              {
                burst: 2.08,
                flight: 0.66,
                startX: 0,
                xMin: 0.28,
                xMax: 0.43,
                yMin: 0.14,
                yMax: 0.24,
                power: 1.52,
                style: 'chrysanthemum',
                themeIdx: (startColorOffset + 4) % PRIDE_THEMES.length,
                isFinale: false,
              },
              {
                burst: 2.98,
                flight: 0.82,
                startX: 1,
                xMin: 0.45,
                xMax: 0.55,
                yMin: 0.1,
                yMax: 0.18,
                power: 1.8,
                style: 'pride_rainbow',
                themeIdx: 5,
                isFinale: true,
              },
            ];

      finaleBlueprints.forEach((fb) => {
        lastRocketBurstAt = Math.max(lastRocketBurstAt, fb.burst);
        rockets.push({
          launch: Math.max(0.04, fb.burst - fb.flight),
          burst: fb.burst,
          startX: fb.startX,
          targetX: rand(fb.xMin, fb.xMax),
          targetY: rand(fb.yMin, fb.yMax),
          pitch: fb.isFinale ? 600 : rand(530, 740),
          power: fb.power,
          style: fb.style,
          themeIdx: fb.themeIdx,
          launched: false,
          done: false,
          tailAcc: 0,
          isPostSound: true,
          isFinale: fb.isFinale,
        });
      });
    } else {
      selectedShots.forEach((shot) => {
        const burst = shot.burstAt * timeScale;
        const launch = Math.max(0.04, burst - shot.flight);
        rockets.push({
          launch,
          burst,
          startX: shot.startX,
          targetX: rand(shot.xMin, shot.xMax),
          targetY: rand(shot.yMin, shot.yMax),
          pitch: rand(500, 760),
          power: shot.power,
          style: shot.style,
          themeIdx: shot.themeIdx,
          launched: false,
          done: false,
          tailAcc: 0,
        });
      });

      // 2 to 3 BIG celebratory fire shots AFTER the music finishes (~14.99s -> 16.5s)
      const postCount = Math.random() < 0.35 ? 2 : 3;
      const postBase = TOTAL_DURATION - 0.15;
      const postBlueprints: Array<{
        delay: number;
        flight: number;
        startX: 0 | 1;
        xMin: number;
        xMax: number;
        yMin: number;
        yMax: number;
        power: number;
        style: BurstStyle;
        themeIdx: number;
        isFinale: boolean;
      }> =
        postCount === 2
          ? [
              {
                delay: 0.25,
                flight: 0.66,
                startX: 0,
                xMin: 0.24,
                xMax: 0.36,
                yMin: 0.18,
                yMax: 0.28,
                power: 1.38,
                style: 'chrysanthemum',
                themeIdx: 1,
                isFinale: false,
              },
              {
                delay: 1.15,
                flight: 0.78,
                startX: 1,
                xMin: 0.45,
                xMax: 0.55,
                yMin: 0.11,
                yMax: 0.2,
                power: 1.66,
                style: 'pride_rainbow',
                themeIdx: 2,
                isFinale: true,
              },
            ]
          : [
              {
                delay: 0.15,
                flight: 0.64,
                startX: 0,
                xMin: 0.2,
                xMax: 0.32,
                yMin: 0.19,
                yMax: 0.3,
                power: 1.34,
                style: 'chrysanthemum',
                themeIdx: 1,
                isFinale: false,
              },
              {
                delay: 0.85,
                flight: 0.66,
                startX: 1,
                xMin: 0.68,
                xMax: 0.8,
                yMin: 0.17,
                yMax: 0.28,
                power: 1.4,
                style: 'double_ring',
                themeIdx: 0,
                isFinale: false,
              },
              {
                delay: 1.72,
                flight: 0.8,
                startX: 0,
                xMin: 0.45,
                xMax: 0.55,
                yMin: 0.11,
                yMax: 0.2,
                power: 1.68,
                style: 'pride_rainbow',
                themeIdx: 2,
                isFinale: true,
              },
            ];

      postBlueprints.forEach((pb) => {
        const burst = postBase + pb.delay;
        lastRocketBurstAt = Math.max(lastRocketBurstAt, burst);
        rockets.push({
          launch: Math.max(0.05, burst - pb.flight),
          burst,
          startX: pb.startX,
          targetX: rand(pb.xMin, pb.xMax),
          targetY: rand(pb.yMin, pb.yMax),
          pitch: pb.isFinale ? 610 : rand(540, 720),
          power: pb.power,
          style: pb.style,
          themeIdx: pb.themeIdx,
          launched: false,
          done: false,
          tailAcc: 0,
          isPostSound: true,
          isFinale: pb.isFinale,
        });
      });
    }

    const emitConfettiBurst = (originX: number, originY: number, tiltRad: number, count: number) => {
      if (confetti.length > (isLowSpec ? 52 : 104)) return;
      const hScale = Math.max(0.75, Math.min(1.35, height / 520));
      for (let i = 0; i < count; i++) {
        const angle = -Math.PI / 2 + tiltRad + rand(-0.78, 0.78);
        const speed = rand(180, 470) * hScale;
        const life = rand(2.2, 4.1);
        confetti.push({
          x: originX + rand(-4, 4),
          y: originY - rand(0, 12),
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          w: rand(5, 9),
          h: rand(2.8, 5.2),
          rot: rand(0, Math.PI * 2),
          vRot: rand(-8, 8),
          tilt: rand(0, Math.PI * 2),
          vTilt: rand(6, 13),
          life,
          maxLife: life,
          color: CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)],
        });
      }
    };

    const emitTwinkleStar = (x: number, y: number, color: string) => {
      if (stars.length > (isLowSpec ? 26 : 52)) return;
      const life = rand(0.75, 1.55);
      stars.push({
        x,
        y,
        vy: rand(-24, 16),
        size: rand(4.5, 10.5),
        life,
        maxLife: life,
        phase: rand(0, Math.PI * 2),
        color,
      });
    };

    const emitAnarNeedles = (nx: number, ny: number, tiltRad: number, fadeScale: number) => {
      if (fgSparks.length > (isLowSpec ? 340 : 680)) return;
      const hScale = Math.max(0.75, Math.min(1.4, height / 520));
      const coneScale = Math.min(1.16, Math.max(0.48, fadeScale));

      const coreNeedles = Math.max(2, Math.round((5 + power * 2.6) * densityScale * coneScale));
      for (let i = 0; i < coreNeedles; i++) {
        const gSpread = (Math.random() + Math.random() + Math.random() - 1.5) * 0.21;
        const angle = -Math.PI / 2 + tiltRad + gSpread;
        const speed = rand(280, 660) * hScale * (0.62 + 0.38 * Math.min(1.15, fadeScale));
        const life = rand(0.42, 1.1);
        fgSparks.push({
          x: nx + rand(-2.2, 2.2),
          y: ny + rand(-4, 0),
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          life,
          maxLife: life,
          width: rand(0.75, 1.65),
          streakMul: rand(0.026, 0.044),
          gravity: rand(310, 470) * hScale,
          drag: rand(0.976, 0.99),
          phase: rand(0, 6.28),
          palette: Math.random() < 0.72 ? 'gold' : 'copper',
          bounced: false,
          canSplit: Math.random() < 0.055,
        });
      }

      const fanNeedles = Math.max(1, Math.round((2.8 + power * 1.6) * densityScale * coneScale));
      for (let i = 0; i < fanNeedles; i++) {
        const angle = -Math.PI / 2 + tiltRad + rand(-0.66, 0.66);
        const speed = rand(175, 450) * hScale * (0.62 + 0.38 * Math.min(1.15, fadeScale));
        const life = rand(0.68, 1.44);
        const isPrideSpark = Math.random() < 0.16;
        const prideCol = isPrideSpark
          ? PRIDE_THEMES[Math.floor(Math.random() * PRIDE_THEMES.length)]
          : null;
        fgSparks.push({
          x: nx + rand(-3, 3),
          y: ny + rand(-6, 0),
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          life,
          maxLife: life,
          width: rand(0.65, 1.35),
          streakMul: rand(0.028, 0.048),
          gravity: rand(360, 520) * hScale,
          drag: rand(0.972, 0.986),
          phase: rand(0, 6.28),
          palette: prideCol ? 'custom' : 'copper',
          customHalo: prideCol?.halo,
          customCore: prideCol?.core,
          bounced: false,
          canSplit: false,
        });
      }

      const tiCount = Math.max(1, Math.round((1.4 + power * 0.85) * densityScale * coneScale));
      for (let i = 0; i < tiCount; i++) {
        const gSpread = (Math.random() + Math.random() - 1) * 0.24;
        const angle = -Math.PI / 2 + tiltRad + gSpread;
        const speed = rand(370, 730) * hScale * (0.68 + 0.32 * Math.min(1.15, fadeScale));
        const life = rand(0.3, 0.74);
        fgSparks.push({
          x: nx + rand(-1.5, 1.5),
          y: ny - rand(0, 8),
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          life,
          maxLife: life,
          width: rand(0.9, 1.85),
          streakMul: rand(0.036, 0.056),
          gravity: rand(260, 380) * hScale,
          drag: rand(0.982, 0.992),
          phase: rand(0, 6.28),
          palette: 'titanium',
          bounced: false,
          canSplit: Math.random() < 0.09,
        });
      }
    };

    const emitSmokePuff = (nx: number, ny: number, tiltRad: number, fadeScale: number) => {
      if (smokes.length > (isLowSpec ? 20 : 38)) return;
      const hScale = Math.max(0.75, Math.min(1.3, height / 520));
      const life = rand(0.95, 1.85);
      smokes.push({
        x: nx + Math.sin(tiltRad) * rand(24, 80) * hScale + rand(-8, 8),
        y: ny - rand(34, 110) * hScale,
        vx: Math.sin(tiltRad) * rand(18, 46) + rand(-14, 14),
        vy: -rand(55, 125) * hScale,
        radius: rand(16, 30) * hScale,
        grow: rand(28, 52) * hScale,
        life,
        maxLife: life,
        alpha: rand(0.12, 0.24) * Math.min(1, fadeScale),
        tint: Math.random() < 0.58 ? 'warm' : 'cool',
      });
    };

    const explodePatakha = (
      x: number,
      y: number,
      shellPower: number,
      style: BurstStyle,
      themeIdx: number,
      isFinale = false
    ) => {
      const sScale = Math.max(0.7, Math.min(1.28, Math.min(width, height) / 410));
      const themeLen = PRIDE_THEMES.length;
      const safeThemeIdx = ((themeIdx % themeLen) + themeLen) % themeLen;
      const theme = PRIDE_THEMES[safeThemeIdx];
      const accentTheme = PRIDE_THEMES[(safeThemeIdx + 3) % themeLen];

      flashes.push({
        x,
        y,
        radius: Math.max(width, height) * (isFinale ? 0.56 : 0.4) * shellPower,
        alpha: (isFinale ? 0.56 : 0.4) * Math.min(1.35, shellPower),
        decay: isFinale ? 1.15 : 1.9,
      });

      // Sparkle star glints around the burst crown
      const starBurstCount = isFinale ? (isLowSpec ? 9 : 16) : isLowSpec ? 5 : 8;
      for (let s = 0; s < starBurstCount; s++) {
        const ang = (s / starBurstCount) * Math.PI * 2 + rand(-0.3, 0.3);
        const rad = rand(20, 74) * sScale * shellPower;
        const starCol =
          style === 'pride_rainbow' ? PRIDE_THEMES[s % themeLen].halo : theme.halo;
        emitTwinkleStar(x + Math.cos(ang) * rad, y + Math.sin(ang) * rad, starCol);
      }

      if (style === 'pride_rainbow') {
        const count = Math.round(88 * (0.68 + power * 0.2) * shellPower * densityScale);
        const tau = Math.PI * 2;
        for (let i = 0; i < count; i++) {
          const angle = (i / count) * tau + rand(-0.05, 0.05);
          const normAngle = ((angle % tau) + tau) % tau;
          const sector = Math.floor((normAngle / tau) * themeLen);
          const col = PRIDE_THEMES[(((sector + safeThemeIdx) % themeLen) + themeLen) % themeLen];
          const depth = 0.45 + 0.55 * Math.sqrt(Math.random());
          const speed = rand(150, 345) * depth * sScale * shellPower;
          const life = rand(0.95, 1.75);
          bgSparks.push({
            x,
            y,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed,
            life,
            maxLife: life,
            width: rand(1.0, 2.05),
            streakMul: rand(0.036, 0.056),
            gravity: rand(92, 160) * sScale,
            drag: rand(0.964, 0.979),
            phase: rand(0, 6.28),
            palette: i % 8 === 0 ? 'titanium' : 'custom',
            customHalo: col.halo,
            customCore: col.core,
            bounced: false,
            canSplit: i % 8 === 0,
          });
        }
      } else if (style === 'double_ring') {
        const outerN = Math.round(58 * shellPower * densityScale);
        const innerN = Math.round(34 * shellPower * densityScale);
        for (let i = 0; i < outerN; i++) {
          const angle = (i / outerN) * Math.PI * 2 + rand(-0.03, 0.03);
          const speed = rand(235, 305) * sScale * shellPower;
          const life = rand(1.0, 1.65);
          bgSparks.push({
            x,
            y,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed,
            life,
            maxLife: life,
            width: rand(1.05, 2.0),
            streakMul: rand(0.036, 0.054),
            gravity: rand(96, 152) * sScale,
            drag: rand(0.965, 0.978),
            phase: rand(0, 6.28),
            palette: 'custom',
            customHalo: theme.halo,
            customCore: theme.core,
            bounced: false,
            canSplit: i % 9 === 0,
          });
        }
        for (let i = 0; i < innerN; i++) {
          const angle = (i / innerN) * Math.PI * 2 + rand(-0.04, 0.04);
          const speed = rand(112, 165) * sScale * shellPower;
          const life = rand(0.75, 1.25);
          bgSparks.push({
            x,
            y,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed,
            life,
            maxLife: life,
            width: rand(0.9, 1.6),
            streakMul: 0.034,
            gravity: 92 * sScale,
            drag: 0.966,
            phase: rand(0, 6.28),
            palette: i % 3 === 0 ? 'titanium' : 'custom',
            customHalo: accentTheme.halo,
            customCore: accentTheme.core,
            bounced: false,
            canSplit: false,
          });
        }
      } else {
        const outerCount = Math.round(78 * (0.68 + power * 0.2) * shellPower * densityScale);
        for (let i = 0; i < outerCount; i++) {
          const angle = (i / outerCount) * Math.PI * 2 + rand(-0.07, 0.07);
          const depth = Math.sqrt(Math.random());
          const speed = rand(140, 340) * depth * sScale * shellPower;
          const life = rand(0.88, 1.68);
          const useTheme = safeThemeIdx !== 2 && i % 3 === 0;
          bgSparks.push({
            x,
            y,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed,
            life,
            maxLife: life,
            width: rand(0.95, 1.95),
            streakMul: rand(0.036, 0.056),
            gravity: rand(102, 175) * sScale,
            drag: rand(0.964, 0.98),
            phase: rand(0, 6.28),
            palette: i % 5 === 0 ? 'titanium' : useTheme ? 'custom' : 'shell',
            customHalo: useTheme ? theme.halo : undefined,
            customCore: useTheme ? theme.core : undefined,
            bounced: false,
            canSplit: i % 10 === 0,
          });
        }
      }

      // Extra long-lingering golden willow cascade on the grand finale sky shot for a gentle fading curtain
      if (isFinale) {
        const willowCount = Math.round(58 * densityScale);
        for (let i = 0; i < willowCount; i++) {
          const angle = (i / willowCount) * Math.PI * 2 + rand(-0.04, 0.04);
          const speed = rand(180, 390) * sScale;
          const life = rand(1.75, 2.85);
          bgSparks.push({
            x,
            y,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed - rand(10, 35),
            life,
            maxLife: life,
            width: rand(1.1, 2.2),
            streakMul: rand(0.046, 0.072),
            gravity: rand(125, 175) * sScale,
            drag: rand(0.968, 0.982),
            phase: rand(0, 6.28),
            palette: i % 4 === 0 ? 'titanium' : 'gold',
            bounced: false,
            canSplit: i % 6 === 0,
          });
        }
      }

      const innerCount = Math.round((isFinale ? 32 : 22) * shellPower * densityScale);
      for (let i = 0; i < innerCount; i++) {
        const angle = rand(0, Math.PI * 2);
        const speed = rand(38, 128) * sScale * shellPower;
        const life = rand(0.38, 0.72);
        bgSparks.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          life,
          maxLife: life,
          width: rand(0.95, 1.65),
          streakMul: 0.03,
          gravity: 88 * sScale,
          drag: 0.958,
          phase: rand(0, 6.28),
          palette: 'titanium',
          bounced: false,
          canSplit: false,
        });
      }
    };

    // Subtle background spark crackle underneath /assets/minicelebration.mp3 (mini mode only)
    stopMiniCelebrationAudio(false);
    if (!isFinale) {
      startAnarFountainAudio(TOTAL_DURATION, 0.07);
      // Opening subtle confetti pop + beat-synced waves matched to new minicelebration.mp3 peaks
      emitConfettiBurst(0, height, 0.44, isLowSpec ? 7 : 12);
      emitConfettiBurst(width, height, -0.44, isLowSpec ? 7 : 12);
    }

    const waveTriggers = isFinale
      ? [{ at: lastRocketBurstAt, confetti: isLowSpec ? 14 : 24, done: false }]
      : [
          { at: 1.0 * timeScale, confetti: isLowSpec ? 12 : 22, done: false }, // BIG 1.0s DROP!
          { at: 3.05 * timeScale, confetti: isLowSpec ? 8 : 14, done: false },
          { at: 5.0 * timeScale, confetti: isLowSpec ? 9 : 16, done: false },
          { at: 8.0 * timeScale, confetti: isLowSpec ? 10 : 18, done: false },
          { at: 9.5 * timeScale, confetti: isLowSpec ? 14 : 26, done: false }, // MAX 0.98 PEAK!
          { at: 12.55 * timeScale, confetti: isLowSpec ? 12 : 22, done: false }, // FINAL HIT!
        ];

    let active = true;
    let didComplete = false;
    let raf = 0;
    let lastNow = 0;
    let elapsed = 0;
    let sparkAcc = 0;
    let smokeAcc = 0;
    let starAcc = 0;

    const renderSparkList = (
      targetCtx: CanvasRenderingContext2D,
      list: NeedleSpark[],
      dt: number,
      bottomY: number,
      allowBounce: boolean
    ) => {
      targetCtx.lineCap = 'round';
      const maxSplitCap = isLowSpec ? 460 : 940;
      for (let i = list.length - 1; i >= 0; i--) {
        const s = list[i];
        s.life -= dt;
        if (s.life <= 0) {
          list[i] = list[list.length - 1];
          list.pop();
          continue;
        }

        const dragPow = Math.pow(s.drag, dt * 60);
        s.vx *= dragPow;
        s.vy *= dragPow;
        s.vy += s.gravity * dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;

        if (allowBounce && !s.bounced && s.y >= bottomY && s.vy > 35) {
          s.y = bottomY;
          s.vy = -s.vy * rand(0.22, 0.42);
          s.vx = s.vx * rand(0.55, 0.85) + rand(-42, 42);
          s.bounced = true;
          s.life = Math.min(s.life, rand(0.14, 0.34));
        }

        if (s.canSplit && s.life < s.maxLife * 0.42 && list.length < maxSplitCap) {
          s.canSplit = false;
          for (let k = 0; k < 2; k++) {
            const a = rand(0, Math.PI * 2);
            const sp = rand(45, 115);
            const ml = rand(0.14, 0.26);
            list.push({
              x: s.x,
              y: s.y,
              vx: s.vx * 0.25 + Math.cos(a) * sp,
              vy: s.vy * 0.25 + Math.sin(a) * sp,
              life: ml,
              maxLife: ml,
              width: rand(0.65, 1.15),
              streakMul: 0.025,
              gravity: 210,
              drag: 0.94,
              phase: rand(0, 6.28),
              palette: 'titanium',
              bounced: true,
              canSplit: false,
            });
          }
        }

        const t = s.life / s.maxLife;
        const flicker = 0.72 + 0.28 * Math.sin(elapsed * 46 + s.phase);
        const alpha = Math.min(1, t * flicker * (s.palette === 'titanium' ? 1.2 : 1.06));
        if (alpha <= 0.025) continue;

        const tailX = s.x - s.vx * s.streakMul;
        const tailY = s.y - s.vy * s.streakMul;
        const lw = Math.max(0.5, s.width * (0.45 + 0.55 * t));

        let haloCol: string;
        let coreCol: string;
        if (s.palette === 'custom' && s.customHalo && s.customCore) {
          haloCol = s.customHalo;
          coreCol = t > 0.35 ? s.customCore : s.customHalo;
        } else if (s.palette === 'titanium') {
          haloCol = t > 0.45 ? 'rgb(188, 218, 255)' : 'rgb(255, 224, 178)';
          coreCol = '#ffffff';
        } else if (s.palette === 'copper') {
          haloCol = t > 0.5 ? 'rgb(255, 148, 42)' : 'rgb(218, 68, 16)';
          coreCol = t > 0.55 ? 'rgb(255, 218, 128)' : 'rgb(255, 122, 34)';
        } else if (s.palette === 'shell' || s.palette === 'gold') {
          if (t > 0.72) {
            haloCol = 'rgb(255, 224, 118)';
            coreCol = 'rgb(255, 254, 238)';
          } else if (t > 0.38) {
            haloCol = 'rgb(255, 176, 48)';
            coreCol = 'rgb(255, 238, 164)';
          } else {
            haloCol = 'rgb(228, 86, 18)';
            coreCol = 'rgb(255, 152, 48)';
          }
        } else {
          haloCol = 'rgb(255, 184, 72)';
          coreCol = 'rgb(255, 240, 184)';
        }

        targetCtx.globalAlpha = alpha * (s.palette === 'titanium' ? 0.42 : 0.32);
        targetCtx.strokeStyle = haloCol;
        targetCtx.lineWidth = lw * 2.55;
        targetCtx.beginPath();
        targetCtx.moveTo(tailX, tailY);
        targetCtx.lineTo(s.x, s.y);
        targetCtx.stroke();

        targetCtx.globalAlpha = alpha;
        targetCtx.strokeStyle = coreCol;
        targetCtx.lineWidth = lw;
        targetCtx.beginPath();
        targetCtx.moveTo(tailX + (s.x - tailX) * 0.22, tailY + (s.y - tailY) * 0.22);
        targetCtx.lineTo(s.x, s.y);
        targetCtx.stroke();
      }
    };

    const frame = (now: number) => {
      if (!active || document.hidden) {
        raf = 0;
        return;
      }
      raf = window.requestAnimationFrame(frame);

      const dt = lastNow ? Math.min(0.038, Math.max(0.001, (now - lastNow) / 1000)) : 1 / 60;
      lastNow = now;
      elapsed += dt;

      bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      bgCtx.clearRect(0, 0, width, height);
      fgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      fgCtx.clearRect(0, 0, width, height);

      const bottomY = height;
      const leftNozzleX = 0;
      const leftNozzleY = height;
      const rightNozzleX = width;
      const rightNozzleY = height;
      const tiltL = 0.34;
      const tiltR = -0.34;

      const finaleEnergy =
        Math.min(1, elapsed / 0.2) * Math.max(0, Math.min(1, (4.4 - elapsed) / 1.2)) * 0.85;
      const energy = isFinale ? finaleEnergy : sampleTrackEnergy(elapsed, TOTAL_DURATION);

      // Fire beat-synced confetti waves right on minicelebration.mp3's peaks
      for (let w = 0; w < waveTriggers.length; w++) {
        const wt = waveTriggers[w];
        if (!wt.done && elapsed >= wt.at) {
          wt.done = true;
          emitConfettiBurst(leftNozzleX, leftNozzleY, 0.46, wt.confetti);
          emitConfettiBurst(rightNozzleX, rightNozzleY, -0.46, wt.confetti);
        }
      }

      if (energy > 0.01) {
        sparkAcc += dt * (isLowSpec ? 30 : 38) * Math.max(0.55, Math.min(1.15, energy));
        while (sparkAcc >= 1) {
          sparkAcc -= 1;
          emitAnarNeedles(leftNozzleX, leftNozzleY, tiltL, energy);
          emitAnarNeedles(rightNozzleX, rightNozzleY, tiltR, energy);
        }

        smokeAcc += dt * 7.5;
        while (smokeAcc >= 1) {
          smokeAcc -= 1;
          emitSmokePuff(leftNozzleX, leftNozzleY, tiltL, energy);
          emitSmokePuff(rightNozzleX, rightNozzleY, tiltR, energy);
        }

        starAcc += dt * (isLowSpec ? 2.4 : 4.2) * Math.max(0.6, energy);
        while (starAcc >= 1) {
          starAcc -= 1;
          const tCol = PRIDE_THEMES[Math.floor(Math.random() * PRIDE_THEMES.length)].halo;
          emitTwinkleStar(rand(width * 0.08, width * 0.92), rand(height * 0.08, height * 0.62), tCol);
        }
      }

      // ===== BACKGROUND LAYER (z-[2]): 5-6 Beat-Synced Sky-Shot Fireworks =====
      bgCtx.save();
      bgCtx.globalCompositeOperation = 'lighter';

      for (let i = flashes.length - 1; i >= 0; i--) {
        const f = flashes[i];
        f.alpha -= f.decay * dt;
        if (f.alpha <= 0.005) {
          flashes[i] = flashes[flashes.length - 1];
          flashes.pop();
          continue;
        }
        bgCtx.globalAlpha = Math.min(1, f.alpha);
        bgCtx.drawImage(flashGlowImg, f.x - f.radius, f.y - f.radius, f.radius * 2, f.radius * 2);
      }

      for (let r = 0; r < rockets.length; r++) {
        const rocket = rockets[r];
        if (elapsed >= rocket.launch && !rocket.launched) {
          rocket.launched = true;
          playPatakhaLaunchAudio(
            rocket.burst - rocket.launch,
            rocket.pitch,
            rocket.isFinale ? 0.32 : rocket.isPostSound ? 0.24 : 0.08
          );
        }
        if (elapsed >= rocket.launch && elapsed < rocket.burst) {
          const prog = (elapsed - rocket.launch) / (rocket.burst - rocket.launch);
          const eased = 1 - Math.pow(1 - prog, 2.15);
          const rx = (rocket.startX + (rocket.targetX - rocket.startX) * prog) * width;
          const ry = (1 - (1 - rocket.targetY) * eased) * height;

          rocket.tailAcc += dt * (rocket.isFinale ? 66 : rocket.isPostSound ? 56 : 46);
          while (rocket.tailAcc >= 1) {
            rocket.tailAcc -= 1;
            const life = rand(0.18, rocket.isPostSound ? 0.44 : 0.34);
            const rTheme = PRIDE_THEMES[rocket.themeIdx % PRIDE_THEMES.length];
            bgSparks.push({
              x: rx + rand(-1.4, 1.4),
              y: ry + 2,
              vx: rand(-22, 22),
              vy: rand(35, 98),
              life,
              maxLife: life,
              width: rand(rocket.isPostSound ? 1.0 : 0.75, rocket.isPostSound ? 1.85 : 1.35),
              streakMul: rocket.isPostSound ? 0.038 : 0.03,
              gravity: 120,
              drag: 0.94,
              phase: rand(0, 6.28),
              palette: rocket.isPostSound ? 'gold' : Math.random() < 0.4 ? 'custom' : 'tail',
              customHalo: rTheme.halo,
              customCore: rTheme.core,
              bounced: false,
              canSplit: false,
            });
          }

          bgCtx.globalAlpha = 1;
          const headSz = rocket.isFinale ? 34 : rocket.isPostSound ? 28 : 24;
          bgCtx.drawImage(rocketHeadImg, rx - headSz / 2, ry - headSz / 2, headSz, headSz);
        } else if (elapsed >= rocket.burst && !rocket.done) {
          rocket.done = true;
          explodePatakha(
            rocket.targetX * width,
            rocket.targetY * height,
            rocket.power,
            rocket.style,
            rocket.themeIdx,
            Boolean(rocket.isFinale)
          );
          playPatakhaBurstAudio(
            rocket.isFinale ? 1.52 : rocket.isPostSound ? 1.32 : rocket.power,
            rocket.isFinale ? 0.68 : rocket.isPostSound ? 0.52 : 0.16
          );
        }
      }

      renderSparkList(bgCtx, bgSparks, dt, bottomY, false);

      for (let i = stars.length - 1; i >= 0; i--) {
        const st = stars[i];
        st.life -= dt;
        if (st.life <= 0) {
          stars[i] = stars[stars.length - 1];
          stars.pop();
          continue;
        }
        st.y += st.vy * dt;
        const p = 1 - st.life / st.maxLife;
        const env = p < 0.25 ? p / 0.25 : 1 - (p - 0.25) / 0.75;
        const twinkle = 0.55 + 0.45 * Math.sin(elapsed * 18 + st.phase);
        drawFourPointStar(bgCtx, st.x, st.y, st.size * (0.7 + 0.3 * twinkle), st.color, env * twinkle * 0.9);
      }

      bgCtx.restore();

      // ===== FOREGROUND LAYER (z-[35]): Corner Spark Fountains + Confetti =====
      if (smokes.length > 0) {
        fgCtx.save();
        fgCtx.globalCompositeOperation = 'screen';
        for (let i = smokes.length - 1; i >= 0; i--) {
          const sm = smokes[i];
          sm.life -= dt;
          if (sm.life <= 0) {
            smokes[i] = smokes[smokes.length - 1];
            smokes.pop();
            continue;
          }
          sm.x += sm.vx * dt;
          sm.y += sm.vy * dt;
          sm.vx *= Math.pow(0.985, dt * 60);
          sm.radius += sm.grow * dt;
          const p = 1 - sm.life / sm.maxLife;
          const fade = p < 0.2 ? p / 0.2 : Math.pow(1 - (p - 0.2) / 0.8, 1.4);
          fgCtx.globalAlpha = sm.alpha * fade;
          const sprite = sm.tint === 'warm' ? warmSmokeImg : coolSmokeImg;
          fgCtx.drawImage(sprite, sm.x - sm.radius, sm.y - sm.radius, sm.radius * 2, sm.radius * 2);
        }
        fgCtx.restore();
      }

      // Tumbling metallic pride confetti ribbons
      if (confetti.length > 0) {
        fgCtx.save();
        for (let i = confetti.length - 1; i >= 0; i--) {
          const cf = confetti[i];
          cf.life -= dt;
          if (cf.life <= 0 || cf.y > height + 24) {
            confetti[i] = confetti[confetti.length - 1];
            confetti.pop();
            continue;
          }
          cf.vx *= Math.pow(0.986, dt * 60);
          cf.vy = Math.min(185, cf.vy + 210 * dt);
          cf.x += (cf.vx + Math.sin(elapsed * 4.5 + cf.tilt) * 26) * dt;
          cf.y += cf.vy * dt;
          cf.rot += cf.vRot * dt;
          cf.tilt += cf.vTilt * dt;
          const fade = Math.min(1, cf.life / 0.65);
          const scaleY = Math.max(0.18, Math.abs(Math.cos(cf.tilt)));
          const cosR = Math.cos(cf.rot);
          const sinR = Math.sin(cf.rot);
          fgCtx.setTransform(
            dpr * cosR,
            dpr * sinR,
            -dpr * sinR * scaleY,
            dpr * cosR * scaleY,
            dpr * cf.x,
            dpr * cf.y
          );
          fgCtx.globalAlpha = fade * 0.92;
          fgCtx.fillStyle = cf.color;
          fgCtx.fillRect(-cf.w * 0.5, -cf.h * 0.5, cf.w, cf.h);
        }
        fgCtx.restore();
      }

      fgCtx.save();
      fgCtx.globalCompositeOperation = 'lighter';

      if (energy > 0.01) {
        drawAnarPlasmaColumn(
          fgCtx,
          leftNozzleX,
          leftNozzleY,
          bottomY,
          tiltL,
          height,
          Math.min(1.16, energy),
          elapsed,
          0.7
        );
        drawAnarPlasmaColumn(
          fgCtx,
          rightNozzleX,
          rightNozzleY,
          bottomY,
          tiltR,
          height,
          Math.min(1.16, energy),
          elapsed,
          3.1
        );
      }

      renderSparkList(fgCtx, fgSparks, dt, bottomY, true);
      fgCtx.restore();

      const allRocketsDone = rockets.every((r) => r.done);
      if (
        elapsed > lastRocketBurstAt + 3.4 &&
        allRocketsDone &&
        fgSparks.length === 0 &&
        bgSparks.length === 0 &&
        confetti.length === 0 &&
        stars.length === 0 &&
        smokes.length === 0 &&
        flashes.length === 0
      ) {
        active = false;
        window.cancelAnimationFrame(raf);
        bgCtx.clearRect(0, 0, width, height);
        fgCtx.clearRect(0, 0, width, height);
        if (!didComplete) {
          didComplete = true;
          onCompleteRef.current?.();
        }
      }
    };

    const handleVisibilityChange = () => {
      if (!active) return;
      if (document.hidden) {
        if (raf) {
          window.cancelAnimationFrame(raf);
          raf = 0;
        }
        lastNow = 0;
      } else if (!raf) {
        lastNow = 0;
        raf = window.requestAnimationFrame(frame);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    if (!document.hidden) {
      raf = window.requestAnimationFrame(frame);
    }

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (raf) {
        window.cancelAnimationFrame(raf);
      }
      ro.disconnect();
      stopMiniCelebrationAudio(!isFinale);
      clearBoth();
    };
  }, [burstKey, intensity, durationSec, rocketCount, mode]);

  return (
    <>
      {/* Background sky-shot Patakha layer (behind Pokémon & badge card) */}
      <div
        ref={containerRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-[2] overflow-hidden"
      >
        <canvas ref={bgCanvasRef} className="block h-full w-full" />
      </div>
      {/* Foreground corner-spark fountain + confetti layer */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-[35] overflow-hidden"
      >
        <canvas ref={fgCanvasRef} className="block h-full w-full" />
      </div>
    </>
  );
};
