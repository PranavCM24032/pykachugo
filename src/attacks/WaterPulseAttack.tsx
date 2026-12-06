import React, { useEffect, useRef } from 'react';
import { getPokemonArtworkUrl } from '../services/gameBackend';
import { getCachedPreloadedImage, preloadSingleImageAsync } from '../services/assetPreloader';
import { UNIFIED_ATTACK_DURATION } from './AttackClock';
import { resolveEffectivePokemonId } from './pokemonSpriteTexture';

/**
 * Water Pulse (#13 Water) — Frogadier Anime Effervescent Bubble-Core Water Sphere
 * - Transparent 2D canvas overlay (`alpha: true`), unified 1.0s duration.
 * - Pokémon positioned near the top side, facing straight toward the bottom target.
 * - Forms a giant luminous cerulean/sky-cyan water sphere packed with dense sparkling
 *   3D bubbles, a blazing pure-white frothy effervescent core, glossy outer rim, and
 *   wispy swirling white air-water spray arcs hugging its perimeter.
 * - Launches diagonally downward with dramatic perspective growth and bursts into
 *   concentric glowing water pulse ripple rings + scattering bubbles at the bottom.
 */
export const FROGADIER_ID = 657;
const WATER_PULSE_FALLBACK_ID = 658; // Greninja fallback

const CHARGE_DROP_COUNT = 12;
const IMPACT_BUBBLE_COUNT = 26;
const SPRAY_ARC_COUNT = 18;

export function prewarmWaterPulseAssets(pokemonId?: number): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  const primaryId =
    pokemonId && Number(pokemonId) > 0
      ? resolveEffectivePokemonId(pokemonId)
      : FROGADIER_ID;
  // Also pre-bake the offscreen bubble cluster sprite so the first frame has zero build cost
  getSharedBubbleCoreCanvas();
  return preloadSingleImageAsync(getPokemonArtworkUrl(primaryId), 2200).then((img) => {
    if (!img && primaryId !== FROGADIER_ID) {
      return preloadSingleImageAsync(getPokemonArtworkUrl(FROGADIER_ID), 1800).then(
        () => undefined
      );
    }
    return undefined;
  });
}

export interface WaterPulseCanvasOverlayProps {
  trigger: number;
  playing: boolean;
  onDone: () => void;
  pokemonId?: number;
}

interface SpriteMetrics {
  img: HTMLImageElement;
  naturalW: number;
  naturalH: number;
  visWidthFrac: number;
  visHeightFrac: number;
  visCenterXFrac: number;
  visCenterYFrac: number;
  handOffsetXNorm: number;
  handOffsetYNorm: number;
}

interface ChargeDrop {
  angle: number;
  startDist: number;
  size: number;
  delay: number;
}

interface SprayArc {
  radiusMul: number;
  startAngle: number;
  sweep: number;
  speed: number;
  widthFrac: number;
  alpha: number;
}

interface ImpactBubble {
  angle: number;
  speed: number;
  size: number;
  delay: number;
  isSolidDrop: boolean;
}

const spriteMetricsCache = new WeakMap<HTMLImageElement, SpriteMetrics>();
let cachedBubbleCore: HTMLCanvasElement | null = null;
let cachedBubbleRim: HTMLCanvasElement | null = null;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(0.0001, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

// Deterministic pseudo-random for crisp repeatable offscreen bubble baking
function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Pre-bakes a crisp high-density translucent bubble & frothy white core sprite
 * matching the Frogadier anime Water Pulse reference. Reused across all frames for 60fps.
 */
function getSharedBubbleCoreCanvas(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (cachedBubbleCore) return cachedBubbleCore;

  const size = 320;
  const half = size * 0.5;
  const maxR = half * 0.92;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return null;

  const rand = seededRand(6572026);

  // Soft internal caustic clouds
  for (let i = 0; i < 28; i++) {
    const ang = rand() * Math.PI * 2;
    const dist = Math.pow(rand(), 0.72) * maxR * 0.78;
    const bx = half + Math.cos(ang) * dist;
    const by = half + Math.sin(ang) * dist;
    const br = (14 + rand() * 30) * (1 - (dist / maxR) * 0.35);
    const cg = ctx.createRadialGradient(bx, by, 0, bx, by, br);
    cg.addColorStop(0, 'rgba(225, 252, 255, 0.34)');
    cg.addColorStop(0.55, 'rgba(130, 232, 255, 0.14)');
    cg.addColorStop(1, 'rgba(80, 200, 255, 0)');
    ctx.fillStyle = cg;
    ctx.beginPath();
    ctx.arc(bx, by, br, 0, Math.PI * 2);
    ctx.fill();
  }

  // Dense sparkling 3D translucent water bubbles clustered from core to rim
  for (let i = 0; i < 165; i++) {
    const ang = rand() * Math.PI * 2;
    // Denser ring-and-core distribution like the reference frame
    const dist = Math.pow(rand(), 0.62) * maxR * 0.91;
    const bx = half + Math.cos(ang) * dist;
    const by = half + Math.sin(ang) * dist;
    const edgeFactor = 1 - (dist / maxR) * 0.25;
    const br = (2.1 + Math.pow(rand(), 1.9) * 10.5) * edgeFactor;
    const alpha = 0.28 + rand() * 0.56;

    // Subtle translucent bubble fill
    ctx.fillStyle = `rgba(210, 248, 255, ${(alpha * 0.34).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(bx, by, br, 0, Math.PI * 2);
    ctx.fill();

    // Crisp white-cyan bubble rim
    ctx.strokeStyle = `rgba(240, 253, 255, ${(alpha * 0.88).toFixed(3)})`;
    ctx.lineWidth = clamp(br * 0.18, 0.7, 1.8);
    ctx.stroke();

    // Tiny glossy specular dot on upper-left of each bubble
    if (br >= 3.2) {
      ctx.fillStyle = `rgba(255, 255, 255, ${(Math.min(1, alpha + 0.25)).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(bx - br * 0.32, by - br * 0.32, br * 0.24, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Bright pure-white effervescent foam cluster in the center (signature Frogadier core)
  for (let i = 0; i < 44; i++) {
    const ang = rand() * Math.PI * 2;
    const dist = Math.pow(rand(), 1.35) * maxR * 0.42;
    const fx = half + Math.cos(ang) * dist;
    const fy = half + Math.sin(ang) * dist;
    const fr = (5 + rand() * 14) * (1 - (dist / (maxR * 0.48)) * 0.55);
    ctx.fillStyle = `rgba(255, 255, 255, ${(0.45 + rand() * 0.48).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(fx, fy, fr, 0, Math.PI * 2);
    ctx.fill();
  }

  cachedBubbleCore = c;
  return c;
}

/**
 * Secondary sparser outer bubble layer rotated in opposite direction for lush 3D churning depth.
 */
function getSharedBubbleRimCanvas(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (cachedBubbleRim) return cachedBubbleRim;

  const size = 256;
  const half = size * 0.5;
  const maxR = half * 0.93;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return null;

  const rand = seededRand(991657);
  for (let i = 0; i < 82; i++) {
    const ang = rand() * Math.PI * 2;
    const dist = (0.36 + rand() * 0.58) * maxR;
    const bx = half + Math.cos(ang) * dist;
    const by = half + Math.sin(ang) * dist;
    const br = 1.6 + Math.pow(rand(), 1.8) * 7.2;
    const alpha = 0.28 + rand() * 0.52;

    ctx.fillStyle = `rgba(235, 253, 255, ${(alpha * 0.28).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(bx, by, br, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = `rgba(255, 255, 255, ${(alpha * 0.85).toFixed(3)})`;
    ctx.lineWidth = clamp(br * 0.2, 0.65, 1.5);
    ctx.stroke();

    if (br >= 2.8) {
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.beginPath();
      ctx.arc(bx - br * 0.3, by - br * 0.3, br * 0.22, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  cachedBubbleRim = c;
  return c;
}

function measurePokemonSprite(img: HTMLImageElement): SpriteMetrics {
  const cached = spriteMetricsCache.get(img);
  if (cached) return cached;

  const naturalW = Math.max(1, img.naturalWidth || 475);
  const naturalH = Math.max(1, img.naturalHeight || 475);
  let visWidthFrac = 0.78;
  let visHeightFrac = 0.78;
  let visCenterXFrac = 0.5;
  let visCenterYFrac = 0.5;
  let handOffsetXNorm = -0.36;
  let handOffsetYNorm = 0.04;

  try {
    const probe = 64;
    const c = document.createElement('canvas');
    c.width = probe;
    c.height = probe;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      ctx.drawImage(img, 0, 0, probe, probe);
      const data = ctx.getImageData(0, 0, probe, probe).data;
      let minX = probe;
      let maxX = 0;
      let minY = probe;
      let maxY = 0;
      for (let y = 0; y < probe; y++) {
        for (let x = 0; x < probe; x++) {
          if (data[(y * probe + x) * 4 + 3] > 32) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX > minX && maxY > minY) {
        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;
        const cx = (minX + maxX) * 0.5;
        const cy = (minY + maxY) * 0.5;
        visWidthFrac = clamp(bw / probe, 0.35, 1);
        visHeightFrac = clamp(bh / probe, 0.35, 1);
        visCenterXFrac = cx / probe;
        visCenterYFrac = cy / probe;

        const y0 = Math.floor(minY + bh * 0.3);
        const y1 = Math.floor(minY + bh * 0.65);
        let sumX = 0;
        let sumY = 0;
        let count = 0;
        for (let y = y0; y <= y1; y++) {
          for (let x = minX; x <= maxX; x++) {
            if (data[(y * probe + x) * 4 + 3] > 64) {
              sumX += x;
              sumY += y;
              count++;
              break;
            }
          }
        }
        if (count > 0) {
          handOffsetXNorm = clamp((sumX / count - cx) / bw, -0.46, -0.2);
          handOffsetYNorm = clamp((sumY / count - cy) / bh, -0.18, 0.16);
        }
      }
    }
  } catch {
    // Keep clean defaults
  }

  const res: SpriteMetrics = {
    img,
    naturalW,
    naturalH,
    visWidthFrac,
    visHeightFrac,
    visCenterXFrac,
    visCenterYFrac,
    handOffsetXNorm,
    handOffsetYNorm,
  };
  spriteMetricsCache.set(img, res);
  return res;
}

function buildChargeDrops(): ChargeDrop[] {
  const arr: ChargeDrop[] = [];
  for (let i = 0; i < CHARGE_DROP_COUNT; i++) {
    arr.push({
      angle: (i / CHARGE_DROP_COUNT) * Math.PI * 2 + (Math.random() - 0.5) * 0.26,
      startDist: 1.0 + Math.random() * 0.65,
      size: 0.75 + Math.random() * 0.65,
      delay: Math.random() * 0.06,
    });
  }
  return arr;
}

function buildSprayArcs(): SprayArc[] {
  const arr: SprayArc[] = [];
  for (let i = 0; i < SPRAY_ARC_COUNT; i++) {
    const outerBand = i >= 10;
    arr.push({
      radiusMul: outerBand
        ? 1.08 + Math.random() * 0.14
        : 1.0 + Math.random() * 0.08,
      startAngle: (i / SPRAY_ARC_COUNT) * Math.PI * 2 + Math.random() * 0.5,
      sweep: 0.55 + Math.random() * 1.15,
      speed: (i % 3 === 0 ? -1 : 1) * (2.6 + Math.random() * 2.8),
      widthFrac: outerBand ? 0.022 + Math.random() * 0.028 : 0.016 + Math.random() * 0.024,
      alpha: outerBand ? 0.22 + Math.random() * 0.34 : 0.34 + Math.random() * 0.42,
    });
  }
  return arr;
}

function buildImpactBubbles(): ImpactBubble[] {
  const arr: ImpactBubble[] = [];
  for (let i = 0; i < IMPACT_BUBBLE_COUNT; i++) {
    arr.push({
      angle: -Math.PI + (i / (IMPACT_BUBBLE_COUNT - 1)) * Math.PI + (Math.random() - 0.5) * 0.22,
      speed: 0.42 + Math.random() * 1.05,
      size: 0.65 + Math.random() * 1.35,
      delay: Math.random() * 0.09,
      isSolidDrop: i % 3 === 0,
    });
  }
  return arr;
}

function pickEndpoints(): {
  srcNormX: number;
  srcNormY: number;
  destNormX: number;
  destNormY: number;
} {
  // Always top-to-bottom diagonal (defaulting to Frogadier's iconic right-side perch 50% of the time)
  const fromRight = Math.random() < 0.6;
  return {
    srcNormX: fromRight ? 0.72 + Math.random() * 0.08 : 0.20 + Math.random() * 0.08,
    srcNormY: 0.20 + Math.random() * 0.05,
    destNormX: fromRight ? 0.42 + Math.random() * 0.10 : 0.48 + Math.random() * 0.10,
    destNormY: 0.94,
  };
}

/**
 * Draws the iconic Frogadier anime Water Pulse sphere:
 * - Soft outer cyan aura
 * - Swirling wispy white mist/spray vortex arcs tightly hugging the perimeter
 * - Translucent cerulean/sky-cyan water globe (source-over so colors never wash out)
 * - Dual counter-rotating dense 3D sparkling bubble & frothy white core layers
 * - Glossy white-cyan specular crescent highlight & crisp outer water rim
 */
function drawWaterPulseOrb(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  t: number,
  alpha: number,
  sprayArcs: SprayArc[],
  bubbleCore: HTMLCanvasElement | null,
  bubbleRim: HTMLCanvasElement | null
): void {
  if (radius <= 1 || alpha <= 0.01) return;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.globalAlpha = alpha;

  // 1. Soft atmospheric sky-cyan outer halo
  const halo = ctx.createRadialGradient(0, 0, radius * 0.65, 0, 0, radius * 1.48);
  halo.addColorStop(0, 'rgba(92, 224, 255, 0.42)');
  halo.addColorStop(0.55, 'rgba(32, 178, 250, 0.18)');
  halo.addColorStop(1, 'rgba(18, 140, 240, 0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(0, 0, radius * 1.48, 0, Math.PI * 2);
  ctx.fill();

  // 2. Swirling wispy white air-water vapor arcs hugging just outside the sphere
  ctx.lineCap = 'round';
  for (let i = 0; i < sprayArcs.length; i++) {
    const arc = sprayArcs[i];
    const r = radius * arc.radiusMul;
    const a0 = arc.startAngle + t * arc.speed;
    const a1 = a0 + arc.sweep;

    // Soft feathered outer mist pass
    ctx.strokeStyle = `rgba(220, 248, 255, ${(arc.alpha * 0.42).toFixed(3)})`;
    ctx.lineWidth = Math.max(1.2, radius * arc.widthFrac * 2.4);
    ctx.beginPath();
    ctx.arc(0, 0, r, a0, a1);
    ctx.stroke();

    // Crisp silky white spray streak
    ctx.strokeStyle = `rgba(255, 255, 255, ${(arc.alpha * 0.85).toFixed(3)})`;
    ctx.lineWidth = Math.max(0.8, radius * arc.widthFrac * 0.95);
    ctx.beginPath();
    ctx.arc(0, 0, r, a0 + arc.sweep * 0.12, a1 - arc.sweep * 0.12);
    ctx.stroke();
  }

  // 3. Base luminous translucent cerulean/sky-cyan water globe
  const bodyGrad = ctx.createRadialGradient(
    -radius * 0.14,
    -radius * 0.14,
    radius * 0.05,
    0,
    0,
    radius
  );
  bodyGrad.addColorStop(0, 'rgba(248, 254, 255, 0.96)');
  bodyGrad.addColorStop(0.28, 'rgba(148, 240, 255, 0.92)');
  bodyGrad.addColorStop(0.68, 'rgba(42, 194, 252, 0.86)');
  bodyGrad.addColorStop(0.92, 'rgba(28, 166, 242, 0.82)');
  bodyGrad.addColorStop(1, 'rgba(215, 249, 255, 0.95)');

  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.fill();

  // 4. Clipped dense counter-rotating internal 3D bubbles & frothy white core
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.985, 0, Math.PI * 2);
  ctx.clip();

  const diam = radius * 2.04;
  if (bubbleCore) {
    ctx.save();
    ctx.rotate(t * 2.4);
    ctx.drawImage(bubbleCore, -diam * 0.5, -diam * 0.5, diam, diam);
    ctx.restore();
  }
  if (bubbleRim) {
    ctx.save();
    ctx.rotate(-t * 3.1 + 0.8);
    ctx.globalAlpha = alpha * 0.82;
    ctx.drawImage(bubbleRim, -diam * 0.52, -diam * 0.52, diam * 1.04, diam * 1.04);
    ctx.restore();
  }

  // Blazing soft frothy pure-white center pulse
  const corePulse = 1 + 0.08 * Math.sin(t * 36);
  const coreR = radius * 0.52 * corePulse;
  const coreGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, coreR);
  coreGrad.addColorStop(0, 'rgba(255, 255, 255, 0.98)');
  coreGrad.addColorStop(0.45, 'rgba(235, 253, 255, 0.72)');
  coreGrad.addColorStop(1, 'rgba(130, 234, 255, 0)');
  ctx.fillStyle = coreGrad;
  ctx.beginPath();
  ctx.arc(0, 0, coreR, 0, Math.PI * 2);
  ctx.fill();

  // Deep cool cerulean inner edge shading on lower-right for true 3D glass-sphere volume
  const shadeGrad = ctx.createRadialGradient(
    -radius * 0.28,
    -radius * 0.28,
    radius * 0.45,
    0,
    0,
    radius
  );
  shadeGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
  shadeGrad.addColorStop(0.75, 'rgba(0, 120, 215, 0.08)');
  shadeGrad.addColorStop(1, 'rgba(10, 128, 224, 0.34)');
  ctx.fillStyle = shadeGrad;
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore(); // end sphere clip

  // 5. Crisp glowing white-cyan water sphere rim
  ctx.strokeStyle = 'rgba(165, 242, 255, 0.55)';
  ctx.lineWidth = Math.max(2, radius * 0.07);
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.99, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(248, 254, 255, 0.95)';
  ctx.lineWidth = Math.max(1.2, radius * 0.026);
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.99, 0, Math.PI * 2);
  ctx.stroke();

  // Bright glossy upper-left anime specular crescent highlight
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.94)';
  ctx.lineWidth = Math.max(2, radius * 0.062);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.95, Math.PI * 1.06, Math.PI * 1.46);
  ctx.stroke();

  ctx.restore();
}

export const WaterPulseCanvasOverlay: React.FC<WaterPulseCanvasOverlayProps> = ({
  trigger,
  playing,
  onDone,
  pokemonId,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const spriteRef = useRef<SpriteMetrics | null>(null);
  const playingRef = useRef(playing);
  const onDoneRef = useRef(onDone);
  const resetRef = useRef<(() => void) | null>(null);

  playingRef.current = playing;
  onDoneRef.current = onDone;

  // Reuse cached decoded Pokémon artwork synchronously when available
  useEffect(() => {
    let cancelled = false;
    const applyImg = (img: HTMLImageElement) => {
      if (cancelled) return;
      spriteRef.current = measurePokemonSprite(img);
    };

    const resolvedId =
      pokemonId && Number(pokemonId) > 0
        ? resolveEffectivePokemonId(pokemonId)
        : FROGADIER_ID;

    const primaryUrl = getPokemonArtworkUrl(resolvedId);
    const cachedPrimary = getCachedPreloadedImage(primaryUrl);
    if (cachedPrimary) {
      applyImg(cachedPrimary);
    } else {
      void preloadSingleImageAsync(primaryUrl, 3500).then((img) => {
        if (img) {
          applyImg(img);
          return;
        }
        if (cancelled) return;
        const firstFallbackId =
          resolvedId !== FROGADIER_ID ? FROGADIER_ID : WATER_PULSE_FALLBACK_ID;
        void preloadSingleImageAsync(getPokemonArtworkUrl(firstFallbackId), 3000).then((fb) => {
          if (fb) {
            applyImg(fb);
          } else if (!cancelled && firstFallbackId !== WATER_PULSE_FALLBACK_ID) {
            void preloadSingleImageAsync(
              getPokemonArtworkUrl(WATER_PULSE_FALLBACK_ID),
              2500
            ).then((fb2) => {
              if (fb2) applyImg(fb2);
            });
          }
        });
      });
    }

    return () => {
      cancelled = true;
    };
  }, [pokemonId]);

  useEffect(() => {
    if (trigger > 0) {
      resetRef.current?.();
    }
  }, [trigger]);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    const bubbleCore = getSharedBubbleCoreCanvas();
    const bubbleRim = getSharedBubbleRimCanvas();

    let width = 1;
    let height = 1;
    let dpr = 1;

    const resize = () => {
      const rect = container.getBoundingClientRect();
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    };
    resize();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(resize);
      ro.observe(container);
    } else {
      window.addEventListener('resize', resize);
    }

    let rafId: number | null = null;
    let startMs = 0;
    let finished = false;
    let endpoints = pickEndpoints();
    let chargeDrops = buildChargeDrops();
    let sprayArcs = buildSprayArcs();
    let impactBubbles = buildImpactBubbles();

    const clearCanvas = () => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };

    const renderFrame = (nowMs: number) => {
      rafId = null;
      if (!playingRef.current) {
        clearCanvas();
        return;
      }

      const elapsed = (nowMs - startMs) * 0.001;
      const duration = UNIFIED_ATTACK_DURATION;
      if (elapsed >= duration) {
        clearCanvas();
        if (!finished) {
          finished = true;
          onDoneRef.current();
        }
        return;
      }

      const t = clamp01(elapsed / duration);
      const minDim = Math.min(width, height);

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const srcCenterX = endpoints.srcNormX * width;
      const srcCenterY = endpoints.srcNormY * height;
      const destX = endpoints.destNormX * width;
      const destY = endpoints.destNormY * height;

      const roughUx = destX - srcCenterX;
      const facingRight = roughUx >= 0;
      const flipX = facingRight ? -1 : 1;

      // Timing phases:
      // 0.00 -> 0.28: Charge & swell the giant glowing bubble sphere beside the Pokémon
      // 0.28 -> 0.64: Launch the sphere diagonally downward with strong perspective scale
      // 0.62 -> 1.00: Impact splash + concentric sonar/water pulse rings + flying bubbles
      const chargeT = clamp01(t / 0.28);
      const launchT = clamp01((t - 0.28) / 0.36);
      const impactT = clamp01((t - 0.62) / 0.38);

      const spriteAlpha = smoothstep(0.0, 0.07, t) * (1 - smoothstep(0.82, 0.98, t));
      const metrics = spriteRef.current;
      const targetVisSize = clamp(minDim * 0.26, 86, 210);

      // Sphere origin sits smoothly beside the Pokémon's front/side toward the destination
      let orbStartX = srcCenterX + (facingRight ? minDim * 0.16 : -minDim * 0.16);
      let orbStartY = srcCenterY + minDim * 0.05;

      // Recoil kick when throwing the sphere downward at t = 0.28
      const throwKick = smoothstep(0.25, 0.33, t) * (1 - smoothstep(0.35, 0.68, t));
      const kickDx = (facingRight ? -1 : 1) * throwKick * minDim * 0.032;
      const kickDy = -throwKick * minDim * 0.024;
      const popScale = lerp(0.86, 1.0, smoothstep(0.0, 0.1, t)) + throwKick * 0.04;

      if (metrics) {
        const aspect = metrics.naturalW / metrics.naturalH;
        let drawW = targetVisSize / metrics.visWidthFrac;
        let drawH = drawW / aspect;
        if (drawH * metrics.visHeightFrac > targetVisSize * 1.15) {
          drawH = (targetVisSize * 1.15) / metrics.visHeightFrac;
          drawW = drawH * aspect;
        }
        const visW = drawW * metrics.visWidthFrac;
        const visH = drawH * metrics.visHeightFrac;
        orbStartX =
          srcCenterX +
          flipX * (metrics.handOffsetXNorm * visW - minDim * 0.085);
        orbStartY =
          srcCenterY +
          metrics.handOffsetYNorm * visH +
          minDim * 0.045;

        // Draw Pokémon sprite behind/beside the glowing water sphere (like Frogadier ref!)
        ctx.save();
        ctx.globalAlpha = spriteAlpha;
        ctx.translate(srcCenterX + kickDx, srcCenterY + kickDy);
        ctx.scale(flipX * popScale, popScale);
        ctx.drawImage(
          metrics.img,
          -metrics.visCenterXFrac * drawW,
          -metrics.visCenterYFrac * drawH,
          drawW,
          drawH
        );
        ctx.restore();
      }

      // Compute active orb position & radius
      const travelEase = Math.pow(launchT, 1.55);
      const orbX = lerp(orbStartX, destX, travelEase);
      const orbY = lerp(orbStartY, destY, travelEase);

      const baseChargeR = minDim * 0.155 * (1 - Math.pow(1 - chargeT, 2.4));
      const pulseWobble = 1 + 0.035 * Math.sin(t * 42);
      const flightR = lerp(minDim * 0.155, minDim * 0.285, Math.pow(launchT, 1.15));
      const orbR = (t < 0.28 ? baseChargeR : flightR) * pulseWobble;

      // 1. Straight radial water droplets pulling inward during charge (no spiral!)
      if (t < 0.30) {
        for (let i = 0; i < chargeDrops.length; i++) {
          const cd = chargeDrops[i];
          const p = clamp01((t - cd.delay) / 0.20);
          if (p <= 0 || p >= 1) continue;
          const dist = lerp(minDim * 0.26 * cd.startDist, orbR * 0.72, p * p);
          const dx = orbStartX + Math.cos(cd.angle) * dist;
          const dy = orbStartY + Math.sin(cd.angle) * dist;
          const r = clamp(minDim * 0.01 * cd.size * (1 - p * 0.4), 2.2, 8);
          const a = Math.sin(p * Math.PI) * 0.9;

          ctx.fillStyle = `rgba(175, 244, 255, ${(a * 0.55).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(dx, dy, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = `rgba(255, 255, 255, ${a.toFixed(3)})`;
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }
      }

      // 2. Trailing aquatic pulse rings emitted behind the sphere in flight (0.28–0.70s)
      if (launchT > 0.02 && t < 0.78) {
        const moveAngle = Math.atan2(destY - orbStartY, destX - orbStartX);
        for (let k = 0; k < 3; k++) {
          const ringStart = 0.29 + k * 0.095;
          const ru = clamp01((t - ringStart) / 0.30);
          if (ru <= 0 || ru >= 1) continue;
          const anchorFrac = Math.pow(clamp01((ringStart - 0.28) / 0.36), 1.55);
          const rxPos = lerp(orbStartX, destX, anchorFrac);
          const ryPos = lerp(orbStartY, destY, anchorFrac);
          const ringR = lerp(minDim * 0.11, minDim * 0.29, ru);
          const ra = (1 - ru) * 0.72;

          ctx.save();
          ctx.translate(rxPos, ryPos);
          ctx.rotate(moveAngle);
          ctx.strokeStyle = `rgba(82, 218, 255, ${(ra * 0.55).toFixed(3)})`;
          ctx.lineWidth = Math.max(2, minDim * 0.016 * (1 - ru * 0.5));
          ctx.beginPath();
          ctx.ellipse(0, 0, ringR * 0.34, ringR, 0, 0, Math.PI * 2);
          ctx.stroke();

          ctx.strokeStyle = `rgba(245, 254, 255, ${(ra * 0.92).toFixed(3)})`;
          ctx.lineWidth = Math.max(1, minDim * 0.006 * (1 - ru * 0.5));
          ctx.beginPath();
          ctx.ellipse(0, 0, ringR * 0.34, ringR, 0, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      }

      // 3. The Hero Water Pulse Bubble Sphere (swells, hurls downward, pops smoothly on impact)
      if (t < 0.70) {
        const orbAlpha =
          smoothstep(0.0, 0.06, t) * (1 - smoothstep(0.61, 0.70, t));
        const burstExpand = 1 + smoothstep(0.60, 0.70, t) * 0.32;
        drawWaterPulseOrb(
          ctx,
          orbX,
          orbY,
          orbR * burstExpand,
          t,
          orbAlpha,
          sprayArcs,
          bubbleCore,
          bubbleRim
        );
      }

      // 4. Bottom impact eruption: concentric glowing water pulse rings + frothy dome + bubbles
      if (impactT > 0) {
        const fade = 1 - smoothstep(0.42, 1.0, impactT);
        const ix = destX;
        const iy = Math.min(height - minDim * 0.02, destY);

        // Bright white-cyan splash flash dome
        const flashR = lerp(minDim * 0.16, minDim * 0.54, 1 - Math.pow(1 - impactT, 2.2));
        const fg = ctx.createRadialGradient(ix, iy, 0, ix, iy, flashR);
        fg.addColorStop(0, `rgba(255, 255, 255, ${(0.92 * fade).toFixed(3)})`);
        fg.addColorStop(0.38, `rgba(118, 232, 255, ${(0.62 * fade).toFixed(3)})`);
        fg.addColorStop(0.75, `rgba(28, 172, 248, ${(0.24 * fade).toFixed(3)})`);
        fg.addColorStop(1, 'rgba(18, 130, 235, 0)');
        ctx.fillStyle = fg;
        ctx.beginPath();
        ctx.arc(ix, iy, flashR, 0, Math.PI * 2);
        ctx.fill();

        // 3 crisp expanding concentric Water Pulse sonar ripple rings
        for (let rIdx = 0; rIdx < 3; rIdx++) {
          const ru = clamp01((impactT - rIdx * 0.11) / 0.78);
          if (ru <= 0 || ru >= 1) continue;
          const ease = 1 - Math.pow(1 - ru, 2.3);
          const rr = lerp(minDim * 0.08, minDim * (0.58 + rIdx * 0.12), ease);
          const ra = (1 - ru) * 0.92;

          ctx.strokeStyle = `rgba(52, 206, 255, ${(ra * 0.6).toFixed(3)})`;
          ctx.lineWidth = Math.max(2.5, minDim * 0.024 * (1 - ru * 0.65));
          ctx.beginPath();
          ctx.ellipse(ix, iy, rr, rr * 0.44, 0, 0, Math.PI * 2);
          ctx.stroke();

          ctx.strokeStyle = `rgba(255, 255, 255, ${(ra * 0.96).toFixed(3)})`;
          ctx.lineWidth = Math.max(1.2, minDim * 0.008 * (1 - ru * 0.65));
          ctx.beginPath();
          ctx.ellipse(ix, iy, rr, rr * 0.44, 0, 0, Math.PI * 2);
          ctx.stroke();
        }

        // Scattering glossy 3D bubbles & spray droplets
        for (let i = 0; i < impactBubbles.length; i++) {
          const b = impactBubbles[i];
          const bu = clamp01((impactT - b.delay) / 0.85);
          if (bu <= 0 || bu >= 1) continue;
          const ease = 1 - Math.pow(1 - bu, 2.0);
          const dist = minDim * 0.48 * b.speed * ease;
          const bx = ix + Math.cos(b.angle) * dist;
          const by = iy + Math.sin(b.angle) * dist * 0.85 + bu * bu * minDim * 0.06;
          const br = clamp(minDim * 0.015 * b.size * (1 - bu * 0.35), 2.2, 14);
          const ba = (1 - smoothstep(0.55, 1.0, bu)) * 0.94;

          if (b.isSolidDrop) {
            ctx.fillStyle = `rgba(215, 250, 255, ${ba.toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(bx, by, br * 0.62, 0, Math.PI * 2);
            ctx.fill();
          } else {
            ctx.fillStyle = `rgba(142, 236, 255, ${(ba * 0.38).toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(bx, by, br, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = `rgba(255, 255, 255, ${(ba * 0.94).toFixed(3)})`;
            ctx.lineWidth = clamp(br * 0.18, 0.9, 2.0);
            ctx.stroke();
            ctx.fillStyle = `rgba(255, 255, 255, ${ba.toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(bx - br * 0.3, by - br * 0.3, br * 0.24, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }

      rafId = window.requestAnimationFrame(renderFrame);
    };

    const startBurst = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      finished = false;
      endpoints = pickEndpoints();
      chargeDrops = buildChargeDrops();
      sprayArcs = buildSprayArcs();
      impactBubbles = buildImpactBubbles();
      startMs = performance.now();
      rafId = window.requestAnimationFrame(renderFrame);
    };

    resetRef.current = startBurst;
    if (playingRef.current) {
      startBurst();
    } else {
      clearCanvas();
    }

    return () => {
      resetRef.current = null;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (ro) ro.disconnect();
      else window.removeEventListener('resize', resize);
    };
  }, []);

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className="pointer-events-none [&_*]:!pointer-events-none absolute inset-0 w-full h-full z-[120] overflow-hidden bg-transparent"
    >
      <canvas ref={canvasRef} className="block w-full h-full bg-transparent" />
    </div>
  );
};

export default WaterPulseCanvasOverlay;
