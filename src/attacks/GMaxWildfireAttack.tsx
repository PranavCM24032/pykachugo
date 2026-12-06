import React, { useEffect, useRef } from 'react';
import { getPokemonArtworkUrl } from '../services/gameBackend';
import { getCachedPreloadedImage, preloadSingleImageAsync } from '../services/assetPreloader';
import { UNIFIED_ATTACK_DURATION } from './AttackClock';
import { resolveEffectivePokemonId } from './pokemonSpriteTexture';

export const GMAX_CHARIZARD_ID = 10196;
const CHARIZARD_FALLBACK_ID = 6;

export function prewarmGMaxWildfireAssets(pokemonId?: number): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  const primaryId =
    pokemonId && Number(pokemonId) > 0
      ? resolveEffectivePokemonId(pokemonId)
      : GMAX_CHARIZARD_ID;
  return preloadSingleImageAsync(getPokemonArtworkUrl(primaryId), 2200).then((img) => {
    if (!img && primaryId !== GMAX_CHARIZARD_ID) {
      return preloadSingleImageAsync(getPokemonArtworkUrl(GMAX_CHARIZARD_ID), 1800).then(() => undefined);
    }
    return undefined;
  });
}

export interface GMaxWildfireCanvasOverlayProps {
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
  mouthOffsetXNorm: number;
  mouthOffsetYNorm: number;
}

interface InwardSpark {
  angle: number;
  dist: number;
  speed: number;
  size: number;
  tone: number; // 0 = crimson-orange, 1 = gold-white
}

interface WildfireEmber {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  tone: number; // 0 = crimson, 1 = orange, 2 = gold-white
  seed: number;
}

interface FlamePillar {
  offsetNorm: number; // -1..1 across bottom impact zone
  heightMult: number;
  widthMult: number;
  delay: number;
  seed: number;
  lean: number;
}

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
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Fast deterministic multi-octave wave noise for crisp anime fire silhouettes */
function flameNoise(x: number, t: number, seed: number): number {
  return (
    Math.sin(x * 7.8 - t * 32.0 + seed * 1.9) * 0.46 +
    Math.sin(x * 15.6 - t * 50.0 + seed * 4.1) * 0.32 +
    Math.cos(x * 28.4 - t * 68.0 - seed * 2.7) * 0.22
  );
}

function measurePokemonSprite(img: HTMLImageElement): SpriteMetrics {
  const naturalW = Math.max(1, img.naturalWidth || 256);
  const naturalH = Math.max(1, img.naturalHeight || 256);
  let visWidthFrac = 0.82;
  let visHeightFrac = 0.82;
  let visCenterXFrac = 0.5;
  let visCenterYFrac = 0.5;
  let mouthOffsetXNorm = -0.24;
  let mouthOffsetYNorm = -0.22;

  try {
    const probeSize = 96;
    const probe = document.createElement('canvas');
    probe.width = probeSize;
    probe.height = probeSize;
    const pctx = probe.getContext('2d', { willReadFrequently: true });
    if (pctx) {
      pctx.drawImage(img, 0, 0, probeSize, probeSize);
      const { data } = pctx.getImageData(0, 0, probeSize, probeSize);
      let minX = probeSize;
      let maxX = -1;
      let minY = probeSize;
      let maxY = -1;
      for (let y = 0; y < probeSize; y++) {
        for (let x = 0; x < probeSize; x++) {
          if (data[(y * probeSize + x) * 4 + 3] > 20) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX > minX && maxY > minY) {
        const boxW = maxX - minX + 1;
        const boxH = maxY - minY + 1;
        const centerX = (minX + maxX + 1) * 0.5;
        const centerY = (minY + maxY + 1) * 0.5;
        visWidthFrac = clamp(boxW / probeSize, 0.28, 1.0);
        visHeightFrac = clamp(boxH / probeSize, 0.28, 1.0);
        visCenterXFrac = centerX / probeSize;
        visCenterYFrac = centerY / probeSize;

        // Locate front face/mouth edge in upper head band (18%–42% from top)
        const bandTop = Math.max(minY, Math.floor(minY + boxH * 0.18));
        const bandBot = Math.min(maxY, Math.ceil(minY + boxH * 0.42));
        let sumFrontX = 0;
        let sumFrontY = 0;
        let count = 0;
        for (let y = bandTop; y <= bandBot; y++) {
          for (let x = minX; x <= maxX; x++) {
            if (data[(y * probeSize + x) * 4 + 3] > 64) {
              sumFrontX += x;
              sumFrontY += y;
              count++;
              break;
            }
          }
        }
        if (count > 0) {
          mouthOffsetXNorm = clamp((sumFrontX / count - centerX) / boxW, -0.4, -0.1);
          mouthOffsetYNorm = clamp((sumFrontY / count - centerY) / boxH, -0.3, -0.04);
        }
      }
    }
  } catch {
    // Fallback if canvas pixel read is blocked
  }

  return {
    img,
    naturalW,
    naturalH,
    visWidthFrac,
    visHeightFrac,
    visCenterXFrac,
    visCenterYFrac,
    mouthOffsetXNorm,
    mouthOffsetYNorm,
  };
}

function createSoftGlow(
  inner: string,
  mid: string,
  outer: string,
  size = 72
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const gctx = c.getContext('2d');
  if (!gctx) return c;
  const h = size * 0.5;
  const g = gctx.createRadialGradient(h, h, 0, h, h, h);
  g.addColorStop(0, inner);
  g.addColorStop(0.32, mid);
  g.addColorStop(0.68, outer);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  gctx.fillStyle = g;
  gctx.fillRect(0, 0, size, size);
  return c;
}

function pickEndpoints(): {
  srcNormX: number;
  srcNormY: number;
  destNormX: number;
  destNormY: number;
  curveDir: number;
} {
  // Always spawn near the top and dive straight/slightly curved down onto the enemy at the bottom
  const fromLeft = Math.random() < 0.5;
  const srcNormX = fromLeft ? 0.42 + Math.random() * 0.08 : 0.5 + Math.random() * 0.08;
  const srcNormY = 0.16 + Math.random() * 0.04;
  const destNormX = fromLeft ? 0.48 + Math.random() * 0.1 : 0.42 + Math.random() * 0.1;
  const destNormY = 0.96;
  const curveDir = fromLeft ? -1 : 1;
  return { srcNormX, srcNormY, destNormX, destNormY, curveDir };
}

const PHOENIX_HALF_MAX = 24;
const phoenixPtsX = new Float64Array(PHOENIX_HALF_MAX);
const phoenixPtsY = new Float64Array(PHOENIX_HALF_MAX);

/**
 * Traces a single symmetrical layered anime G-Max Wildfire phoenix silhouette.
 * Local space: +X is forward (beak tip aiming along dive direction), +/-Y is wingspan.
 */
function tracePhoenixLayer(
  ctx: CanvasRenderingContext2D,
  size: number,
  layerScale: number,
  flap: number,
  time: number,
  seed: number,
  roughness: number
): void {
  const s = size * layerScale;
  const wingSpan = s * (1.28 + flap * 0.16);
  const wingSweep = -s * (0.28 - flap * 0.24);
  const headTip = s * 0.92;
  const tailLen = s * 1.12;

  ctx.beginPath();
  // Start at sharp curved beak tip (+X)
  ctx.moveTo(headTip, 0);

  // Right/top half (y < 0)
  for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
    const side = sideIdx === 0 ? -1 : 1;
    let count = 0;
    const pushPt = (px: number, py: number) => {
      phoenixPtsX[count] = px;
      phoenixPtsY[count] = py;
      count++;
    };

    // Head cheek -> neck
    pushPt(s * 0.64, side * s * 0.13);
    // Flaming crown crest flare sweeping slightly outward/back
    pushPt(
      s * 0.52 + flameNoise(0.6, time, seed + side) * s * 0.06 * roughness,
      side * s * 0.27
    );
    pushPt(s * 0.34, side * s * 0.17);

    // Leading edge of sweeping wing (smooth powerful anime curve)
    const leadSteps = 6;
    for (let i = 1; i <= leadSteps; i++) {
      const u = i / leadSteps;
      const lx = lerp(s * 0.28, wingSweep + s * 0.18, Math.pow(u, 1.05)) + Math.sin(u * Math.PI) * s * 0.28;
      const ly = side * lerp(s * 0.18, wingSpan, Math.pow(u, 0.92));
      const n = flameNoise(u * 3.8 + 1.1, time * 1.1, seed + side * 2.3) * s * 0.065 * roughness * u;
      pushPt(lx + n, ly + side * n * 0.4);
    }

    // Jagged primary & secondary flaming wing feathers (5 dramatic anime plumes)
    const feathers = 5;
    for (let f = 0; f < feathers; f++) {
      const fu = f / feathers;
      const tipU = 1.0 - fu * 0.78;
      const notchU = 1.0 - (fu + 0.54) * 0.78;

      const fWave = flameNoise(fu * 4.5 + 3.0, time * 1.25, seed + f * 1.7 + side) * s * 0.09 * roughness;
      const tipX =
        lerp(-s * 0.58, wingSweep - s * 0.36, tipU) - Math.sin(tipU * Math.PI) * s * 0.24 + fWave;
      const tipY = side * (wingSpan * tipU * (0.98 - fu * 0.03));
      pushPt(tipX, tipY);

      if (f < feathers - 1) {
        const notchX = lerp(-s * 0.32, wingSweep + s * 0.04, notchU) + fWave * 0.45;
        const notchY = side * (wingSpan * Math.max(0.18, notchU));
        pushPt(notchX, notchY);
      }
    }

    // Waist taper into sweeping tail feathers
    pushPt(-s * 0.48, side * s * 0.16);
    const tailWave = Math.sin(time * 28.0 + seed + side * 1.6) * s * 0.08 * roughness;
    pushPt(-tailLen * 0.88, side * s * 0.34 + tailWave);
    pushPt(-tailLen * 0.62, side * s * 0.13 + tailWave * 0.5);

    if (side === -1) {
      for (let i = 0; i < count; i++) {
        ctx.lineTo(phoenixPtsX[i], phoenixPtsY[i]);
      }
      // Central long blazing tail tip (-X)
      const centerTailWave = Math.sin(time * 34.0 + seed) * s * 0.09 * roughness;
      ctx.lineTo(-tailLen * 1.18, centerTailWave);
    } else {
      for (let i = count - 1; i >= 0; i--) {
        ctx.lineTo(phoenixPtsX[i], phoenixPtsY[i]);
      }
    }
  }

  ctx.closePath();
}

/**
 * Draws a roaring flame pillar rising upward from the bottom edge (enemy burn field).
 */
function drawWildfirePillar(
  ctx: CanvasRenderingContext2D,
  baseX: number,
  baseY: number,
  width: number,
  height: number,
  time: number,
  seed: number,
  lean: number,
  alpha: number
): void {
  if (alpha <= 0.02 || height < 8) return;
  const steps = 16;

  const traceTongue = (wScale: number, hScale: number, rough: number, tMul: number, sOff: number) => {
    const h = height * hScale;
    const hw = width * 0.5 * wScale;
    ctx.beginPath();
    ctx.moveTo(baseX - hw, baseY + 12);
    for (let i = 1; i <= steps; i++) {
      const u = i / steps;
      const taper = Math.pow(1 - u, 0.72);
      const sway =
        lean * h * u * 0.42 +
        Math.sin(u * 7.5 - time * 26.0 * tMul + seed + sOff) * hw * 0.42 * u;
      const n = flameNoise(u * 3.8, time * tMul, seed + sOff) * hw * rough * taper;
      ctx.lineTo(baseX + sway - hw * taper - n, baseY - u * h);
    }
    const tipSway = lean * h * 0.46 + Math.sin(7.5 - time * 26.0 * tMul + seed + sOff) * hw * 0.42;
    ctx.lineTo(baseX + tipSway, baseY - h * 1.06);
    for (let i = steps; i >= 1; i--) {
      const u = i / steps;
      const taper = Math.pow(1 - u, 0.72);
      const sway =
        lean * h * u * 0.42 +
        Math.sin(u * 7.5 - time * 26.0 * tMul + seed + sOff) * hw * 0.42 * u;
      const n = flameNoise(u * 3.8 + 2.1, time * tMul * 1.08, seed + sOff + 3.4) * hw * rough * taper;
      ctx.lineTo(baseX + sway + hw * taper + n, baseY - u * h);
    }
    ctx.lineTo(baseX + hw, baseY + 12);
    ctx.closePath();
  };

  // Outer deep crimson-red silhouette (source-over keeps bold anime contrast)
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 0.9 * alpha;
  traceTongue(1.0, 1.0, 0.42, 1.0, 0);
  const gOuter = ctx.createLinearGradient(baseX, baseY, baseX, baseY - height);
  gOuter.addColorStop(0, '#ff3b00');
  gOuter.addColorStop(0.45, '#d90e1c');
  gOuter.addColorStop(1, '#7a0014');
  ctx.fillStyle = gOuter;
  ctx.fill();

  // Mid blazing orange tongue
  ctx.globalAlpha = 0.92 * alpha;
  traceTongue(0.68, 0.84, 0.36, 1.18, 2.3);
  const gMid = ctx.createLinearGradient(baseX, baseY, baseX, baseY - height * 0.84);
  gMid.addColorStop(0, '#ffd036');
  gMid.addColorStop(0.42, '#ff6a00');
  gMid.addColorStop(1, '#e61c00');
  ctx.fillStyle = gMid;
  ctx.fill();

  // Inner golden-white hot core
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = 0.88 * alpha;
  traceTongue(0.38, 0.56, 0.28, 1.32, 5.1);
  const gCore = ctx.createLinearGradient(baseX, baseY, baseX, baseY - height * 0.56);
  gCore.addColorStop(0, '#ffffff');
  gCore.addColorStop(0.55, '#ffe875');
  gCore.addColorStop(1, 'rgba(255, 130, 0, 0)');
  ctx.fillStyle = gCore;
  ctx.fill();
  ctx.restore();
}

export const GMaxWildfireCanvasOverlay: React.FC<GMaxWildfireCanvasOverlayProps> = ({
  trigger,
  playing,
  onDone,
  pokemonId,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const playingRef = useRef(playing);
  const onDoneRef = useRef(onDone);
  const spriteRef = useRef<SpriteMetrics | null>(null);
  const resetFnRef = useRef<(() => void) | null>(null);

  playingRef.current = playing;
  onDoneRef.current = onDone;

  // Load puzzle Pokémon artwork (falling back to Gigantamax Charizard #10196, then Charizard #6)
  useEffect(() => {
    let cancelled = false;
    let primaryLoaded = false;

    const applyImg = (img: HTMLImageElement, isPrimary: boolean) => {
      if (cancelled) return;
      if (!isPrimary && primaryLoaded) return;
      if (isPrimary) primaryLoaded = true;
      spriteRef.current = measurePokemonSprite(img);
    };

    const resolvedId =
      pokemonId && Number(pokemonId) > 0
        ? resolveEffectivePokemonId(pokemonId)
        : GMAX_CHARIZARD_ID;

    const primaryUrl = getPokemonArtworkUrl(resolvedId);
    const cachedPrimary = getCachedPreloadedImage(primaryUrl);
    if (cachedPrimary) {
      applyImg(cachedPrimary, true);
    } else {
      void preloadSingleImageAsync(primaryUrl, 3500).then((img) => {
        if (img) {
          applyImg(img, true);
          return;
        }
        if (cancelled) return;
        const firstFallbackId =
          resolvedId !== GMAX_CHARIZARD_ID ? GMAX_CHARIZARD_ID : CHARIZARD_FALLBACK_ID;
        void preloadSingleImageAsync(getPokemonArtworkUrl(firstFallbackId), 3000).then((fb) => {
          if (fb) {
            applyImg(fb, false);
          } else if (!cancelled && firstFallbackId !== CHARIZARD_FALLBACK_ID) {
            void preloadSingleImageAsync(getPokemonArtworkUrl(CHARIZARD_FALLBACK_ID), 2500).then(
              (fb2) => {
                if (fb2) applyImg(fb2, false);
              }
            );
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
      resetFnRef.current?.();
    }
  }, [trigger]);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    const sprites = {
      crimsonGlow: createSoftGlow(
        'rgba(255, 92, 18, 0.92)',
        'rgba(220, 20, 14, 0.6)',
        'rgba(128, 0, 8, 0.14)',
        84
      ),
      goldGlow: createSoftGlow(
        'rgba(255, 250, 210, 1)',
        'rgba(255, 178, 36, 0.85)',
        'rgba(255, 64, 0, 0.18)',
        72
      ),
      whiteHot: createSoftGlow(
        'rgba(255, 255, 255, 1)',
        'rgba(255, 240, 175, 0.9)',
        'rgba(255, 136, 18, 0.16)',
        64
      ),
      impactFlash: createSoftGlow(
        'rgba(255, 240, 179, 1)',
        'rgba(255, 85, 20, 0.85)',
        'rgba(180, 0, 24, 0.15)',
        128
      ),
    };

    let width = Math.max(280, container.clientWidth || window.innerWidth);
    let height = Math.max(180, container.clientHeight || window.innerHeight);
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      const rect = container.getBoundingClientRect();
      width = Math.max(240, Math.round(rect.width || window.innerWidth));
      height = Math.max(160, Math.round(rect.height || window.innerHeight));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    };
    resize();

    const ro = new ResizeObserver(resize);
    ro.observe(container);

    const INWARD_COUNT = 46;
    const MAX_EMBERS = 92;

    const inwardSparks: InwardSpark[] = Array.from({ length: INWARD_COUNT }, (_, i) => ({
      angle: (i / INWARD_COUNT) * Math.PI * 2 + Math.random() * 0.22,
      dist: 0.25 + Math.random() * 0.88,
      speed: 1.9 + Math.random() * 1.9,
      size: 2.4 + Math.random() * 3.8,
      tone: i % 2,
    }));

    const embers: WildfireEmber[] = [];
    const pillars: FlamePillar[] = [
      { offsetNorm: -0.92, heightMult: 0.62, widthMult: 0.85, delay: 0.08, seed: 1.1, lean: -0.24 },
      { offsetNorm: -0.64, heightMult: 0.84, widthMult: 0.96, delay: 0.04, seed: 2.7, lean: -0.15 },
      { offsetNorm: -0.35, heightMult: 1.02, widthMult: 1.08, delay: 0.01, seed: 4.3, lean: -0.08 },
      { offsetNorm: -0.08, heightMult: 1.18, widthMult: 1.18, delay: 0.0, seed: 5.9, lean: -0.02 },
      { offsetNorm: 0.16, heightMult: 1.14, widthMult: 1.14, delay: 0.01, seed: 7.2, lean: 0.04 },
      { offsetNorm: 0.44, heightMult: 0.96, widthMult: 1.02, delay: 0.03, seed: 8.8, lean: 0.1 },
      { offsetNorm: 0.72, heightMult: 0.78, widthMult: 0.92, delay: 0.06, seed: 10.4, lean: 0.18 },
      { offsetNorm: 0.95, heightMult: 0.56, widthMult: 0.8, delay: 0.09, seed: 12.1, lean: 0.26 },
    ];

    let emberCursor = 0;
    const spawnEmber = (
      x: number,
      y: number,
      vx: number,
      vy: number,
      size: number,
      maxLife: number,
      tone: number
    ) => {
      if (embers.length < MAX_EMBERS) {
        embers.push({
          x,
          y,
          vx,
          vy,
          life: 0,
          maxLife,
          size,
          tone,
          seed: Math.random() * 10,
        });
      } else {
        const slot = embers[emberCursor % MAX_EMBERS];
        emberCursor = (emberCursor + 1) % MAX_EMBERS;
        slot.x = x;
        slot.y = y;
        slot.vx = vx;
        slot.vy = vy;
        slot.life = 0;
        slot.maxLife = maxLife;
        slot.size = size;
        slot.tone = tone;
        slot.seed = Math.random() * 10;
      }
    };

    const WAKE_SEGS = 28;
    const wakeLeftX = new Float64Array(WAKE_SEGS + 1);
    const wakeLeftY = new Float64Array(WAKE_SEGS + 1);
    const wakeRightX = new Float64Array(WAKE_SEGS + 1);
    const wakeRightY = new Float64Array(WAKE_SEGS + 1);
    const wakeInLeftX = new Float64Array(WAKE_SEGS + 1);
    const wakeInLeftY = new Float64Array(WAKE_SEGS + 1);
    const wakeInRightX = new Float64Array(WAKE_SEGS + 1);
    const wakeInRightY = new Float64Array(WAKE_SEGS + 1);

    let endpoints = pickEndpoints();
    let elapsed = 0;
    let continuousTime = 0;
    let doneNotified = false;
    let impactBurstSpawned = false;
    let lastMs = performance.now();
    let rafId = 0;

    const reset = () => {
      endpoints = pickEndpoints();
      elapsed = 0;
      doneNotified = false;
      impactBurstSpawned = false;
      lastMs = performance.now();
      embers.length = 0;
      emberCursor = 0;
      for (let i = 0; i < INWARD_COUNT; i++) {
        inwardSparks[i].angle = Math.random() * Math.PI * 2;
        inwardSparks[i].dist = 0.25 + Math.random() * 0.95;
      }
      if (playingRef.current && rafId === 0 && (typeof document === 'undefined' || !document.hidden)) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };
    resetFnRef.current = reset;

    const drawFrame = (nowMs: number) => {
      if (typeof document !== 'undefined' && document.hidden) {
        rafId = 0;
        return;
      }
      const dt = Math.min(Math.max((nowMs - lastMs) * 0.001, 0), 0.036);
      lastMs = nowMs;
      continuousTime += dt;

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      if (!playingRef.current) {
        ctx.restore();
        rafId = 0;
        return;
      }

      elapsed += dt;
      const p = clamp01(elapsed / UNIFIED_ATTACK_DURATION);

      if (elapsed >= UNIFIED_ATTACK_DURATION && !doneNotified) {
        doneNotified = true;
        ctx.restore();
        rafId = 0;
        onDoneRef.current();
        return;
      }

      // Normalized 0..1 G-Max Wildfire timeline (mapped to 1.0s)
      const pokeAlpha = smoothstep(0.0, 0.08, p) * (1.0 - smoothstep(0.84, 1.0, p));
      const gatherAlpha = p < 0.26 ? smoothstep(0.0, 0.07, p) * (1.0 - smoothstep(0.17, 0.26, p)) : 0;
      const chargeOrb =
        p < 0.23
          ? smoothstep(0.02, 0.21, p)
          : p < 0.56
            ? 1.0 - smoothstep(0.24, 0.56, p) * 0.65
            : (1.0 - smoothstep(0.56, 0.72, p)) * 0.35;
      const launchFlash =
        p >= 0.2 && p < 0.36 ? Math.exp(-(p - 0.2) * 18.0) * smoothstep(0.2, 0.23, p) : 0;

      // Phoenix swoop progress (0.20 -> 0.66 hits bottom enemy, holds/blasts into 0.84)
      const diveRaw = clamp01((p - 0.2) / 0.44);
      const diveT = 1.0 - Math.pow(1.0 - diveRaw, 2.05); // explosive fast launch + relentless slam
      const birdAlpha =
        p < 0.2
          ? 0
          : p < 0.26
            ? smoothstep(0.2, 0.26, p)
            : p < 0.68
              ? 1.0
              : 1.0 - smoothstep(0.68, 0.84, p);

      // Bottom wildfire eruption (triggers as phoenix slams into bottom enemy at p ~ 0.54)
      const impactP = clamp01((p - 0.53) / 0.47);
      const impactFlash =
        p >= 0.53 && p < 0.74 ? Math.exp(-(p - 0.53) * 14.0) * smoothstep(0.53, 0.57, p) : 0;
      const wildfireAlpha =
        p < 0.53
          ? 0
          : p < 0.63
            ? smoothstep(0.53, 0.63, p)
            : 1.0 - smoothstep(0.76, 1.0, p);

      // Measure & scale Pokémon artwork cleanly at the top
      const minDim = Math.min(width, height);
      const metrics = spriteRef.current;
      const targetVisH = clamp(minDim * 0.27, 70, 230);
      let drawW = targetVisH;
      let drawH = targetVisH;
      let visW = targetVisH;
      let visH = targetVisH;

      if (metrics) {
        const asp = metrics.naturalW / metrics.naturalH;
        drawH = targetVisH / metrics.visHeightFrac;
        drawW = drawH * asp;
        const maxVisW = Math.min(width * 0.42, targetVisH * 1.95);
        if (drawW * metrics.visWidthFrac > maxVisW) {
          const k = maxVisW / (drawW * metrics.visWidthFrac);
          drawW *= k;
          drawH *= k;
        }
        visW = drawW * metrics.visWidthFrac;
        visH = drawH * metrics.visHeightFrac;
      }

      const pokeScale = clamp((visW + visH) * 0.5, 60, 250);
      const padX = clamp(visW * 0.54, 36, width * 0.26);
      const padY = clamp(visH * 0.5, 32, height * 0.22);
      const pokeX = clamp(endpoints.srcNormX * width, padX, width - padX);
      const pokeY = clamp(endpoints.srcNormY * height, padY, height * 0.29);
      const destX = clamp(endpoints.destNormX * width, width * 0.25, width * 0.75);
      const destY = height * endpoints.destNormY;

      const facingRight = destX >= pokeX;
      const flipX = facingRight ? -1 : 1;

      const shakeAmp = (launchFlash * 8.0 + impactFlash * 11.0 + wildfireAlpha * 2.4) * (pokeScale / 135);
      const shakeX = Math.sin(continuousTime * 82.0) * shakeAmp;
      const shakeY = Math.cos(continuousTime * 95.0) * shakeAmp;
      const recoil = launchFlash * 0.08 * pokeScale;
      const pokeDrawX = pokeX + shakeX * 0.45;
      const pokeDrawY = Math.max(padY * 0.8, pokeY - recoil + shakeY * 0.45);

      const leanAngle = facingRight ? 0.24 : -0.24;
      const breathe = 1.0 + Math.sin(continuousTime * 15.0) * 0.02 + launchFlash * 0.06;

      // Exact transformed mouth anchor locked to Pokémon sprite
      const localMouthX = (metrics ? metrics.mouthOffsetXNorm : -0.24) * visW;
      const localMouthY = (metrics ? metrics.mouthOffsetYNorm : -0.22) * visH;
      const smx = localMouthX * flipX * breathe;
      const smy = localMouthY * breathe;
      const cosL = Math.cos(leanAngle);
      const sinL = Math.sin(leanAngle);
      const ox = pokeDrawX + smx * cosL - smy * sinL;
      const oy = pokeDrawY + smx * sinL + smy * cosL;

      // Quadratic Bezier swoop path from Pokémon mouth (top) down to enemy (bottom)
      const ctrlX = (ox + destX) * 0.5 + endpoints.curveDir * clamp(width * 0.08, 18, 72);
      const ctrlY = lerp(oy, destY, 0.46);

      const evalPath = (t: number) => {
        const it = 1 - t;
        return {
          x: it * it * ox + 2 * it * t * ctrlX + t * t * destX,
          y: it * it * oy + 2 * it * t * ctrlY + t * t * destY,
          tx: 2 * it * (ctrlX - ox) + 2 * t * (destX - ctrlX),
          ty: 2 * it * (ctrlY - oy) + 2 * t * (destY - ctrlY),
        };
      };

      // Global subtle screen shake during heavy slam
      ctx.save();
      ctx.translate(shakeX * 0.35, shakeY * 0.35);

      // 1. Warm fiery orange-crimson aura behind Pokémon
      if (pokeAlpha > 0.01) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const auraR = pokeScale * (0.9 + chargeOrb * 0.42 + launchFlash * 0.35);
        ctx.globalAlpha = (0.28 + chargeOrb * 0.34) * pokeAlpha;
        ctx.drawImage(sprites.crimsonGlow, pokeDrawX - auraR, pokeDrawY - auraR, auraR * 2, auraR * 2);
        ctx.restore();
      }

      // 2. Render Pokémon sprite
      if (metrics && pokeAlpha > 0.01) {
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = pokeAlpha;
        ctx.translate(pokeDrawX, pokeDrawY);
        ctx.rotate(leanAngle);
        ctx.scale(flipX * breathe, breathe);
        const shiftX = (0.5 - metrics.visCenterXFrac) * drawW;
        const shiftY = (0.5 - metrics.visCenterYFrac) * drawH;
        ctx.drawImage(metrics.img, -drawW * 0.5 + shiftX, -drawH * 0.5 + shiftY, drawW, drawH);
        ctx.restore();
      }

      // 3. Straight radial inward ignition sparks (0..0.26s)
      if (gatherAlpha > 0.01) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const pullSpan = pokeScale * 1.85;
        for (let i = 0; i < INWARD_COUNT; i++) {
          const sp = inwardSparks[i];
          sp.dist -= sp.speed * dt * (1.25 + (1.0 - sp.dist) * 2.5);
          if (sp.dist <= 0.04) {
            sp.dist = 0.72 + Math.random() * 0.42;
            sp.angle = Math.random() * Math.PI * 2;
          }
          const ca = Math.cos(sp.angle);
          const sa = Math.sin(sp.angle);
          const r = sp.dist * pullSpan;
          const sx = ox + ca * r;
          const sy = oy + sa * r;
          const fade = smoothstep(0.04, 0.22, sp.dist) * (1.0 - smoothstep(0.82, 1.12, sp.dist));
          const a = gatherAlpha * fade;
          if (a <= 0.02) continue;

          const tail = Math.min(r * 0.36, (10 + (1.0 - sp.dist) * 20) * (pokeScale / 135));
          ctx.beginPath();
          ctx.moveTo(sx + ca * tail, sy + sa * tail);
          ctx.lineTo(sx, sy);
          ctx.strokeStyle =
            sp.tone === 0
              ? `rgba(255, 86, 20, ${a * 0.8})`
              : `rgba(255, 240, 150, ${a * 0.9})`;
          ctx.lineWidth = Math.max(1.2, sp.size * 0.38 * (pokeScale / 135));
          ctx.lineCap = 'round';
          ctx.stroke();

          const gr = sp.size * 1.9 * (pokeScale / 135);
          ctx.globalAlpha = a;
          ctx.drawImage(
            sp.tone === 0 ? sprites.crimsonGlow : sprites.goldGlow,
            sx - gr,
            sy - gr,
            gr * 2,
            gr * 2
          );
        }
        ctx.restore();
      }

      // 5. Roaring curved fire wake / vortex ribbon trailing behind the diving phoenix
      const trailAlpha =
        p < 0.2
          ? 0
          : p < 0.28
            ? smoothstep(0.2, 0.28, p)
            : 1.0 - smoothstep(0.62, 0.88, p);
      if (trailAlpha > 0.02 && diveT > 0.03) {
        const maxU = Math.min(1.0, diveT);
        const minU = p > 0.56 ? smoothstep(0.56, 0.88, p) * 0.72 : 0;
        if (maxU > minU + 0.02) {
          for (let i = 0; i <= WAKE_SEGS; i++) {
            const s = i / WAKE_SEGS;
            const u = lerp(minU, maxU, s);
            const pt = evalPath(u);
            const tLen = Math.max(1, Math.hypot(pt.tx, pt.ty));
            const nx = -pt.ty / tLen;
            const ny = pt.tx / tLen;

            const baseW =
              lerp(pokeScale * 0.14, clamp(minDim * 0.22, 48, 130), Math.pow(u, 0.82)) *
              (0.45 + 0.55 * Math.sin(s * Math.PI * 0.88 + 0.15));
            const nL = flameNoise(u * 5.0, continuousTime * 1.15, 1.4) * baseW * 0.42 * smoothstep(0, 0.14, s);
            const nR = flameNoise(u * 5.0 + 2.3, continuousTime * 1.2, 4.9) * baseW * 0.42 * smoothstep(0, 0.14, s);

            wakeLeftX[i] = pt.x + nx * (baseW + nL);
            wakeLeftY[i] = pt.y + ny * (baseW + nL);
            wakeRightX[i] = pt.x - nx * (baseW + nR);
            wakeRightY[i] = pt.y - ny * (baseW + nR);
            wakeInLeftX[i] = pt.x + nx * (baseW * 0.48 + nL * 0.5);
            wakeInLeftY[i] = pt.y + ny * (baseW * 0.48 + nL * 0.5);
            wakeInRightX[i] = pt.x - nx * (baseW * 0.48 + nR * 0.5);
            wakeInRightY[i] = pt.y - ny * (baseW * 0.48 + nR * 0.5);
          }

          // Smooth circular-arc origin cap near the mouth
          const startPt = evalPath(minU);
          const startAng = Math.atan2(startPt.ty, startPt.tx);
          const capR = pokeScale * 0.12;

          ctx.save();
          ctx.globalCompositeOperation = 'source-over';
          ctx.globalAlpha = 0.82 * trailAlpha;
          ctx.beginPath();
          ctx.arc(startPt.x, startPt.y, capR, startAng + Math.PI * 0.5, startAng + Math.PI * 1.5, false);
          for (let i = 0; i <= WAKE_SEGS; i++) ctx.lineTo(wakeLeftX[i], wakeLeftY[i]);
          for (let i = WAKE_SEGS; i >= 0; i--) ctx.lineTo(wakeRightX[i], wakeRightY[i]);
          ctx.closePath();

          const tg = ctx.createLinearGradient(ox, oy, destX, destY);
          tg.addColorStop(0, 'rgba(255, 120, 0, 0.92)');
          tg.addColorStop(0.5, 'rgba(224, 18, 28, 0.88)');
          tg.addColorStop(1, 'rgba(255, 72, 0, 0.95)');
          ctx.fillStyle = tg;
          ctx.fill();

          // Inner golden-orange fire core wake
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = 0.78 * trailAlpha;
          ctx.beginPath();
          for (let i = 0; i <= WAKE_SEGS; i++) {
            if (i === 0) ctx.moveTo(wakeInLeftX[i], wakeInLeftY[i]);
            else ctx.lineTo(wakeInLeftX[i], wakeInLeftY[i]);
          }
          for (let i = WAKE_SEGS; i >= 0; i--) ctx.lineTo(wakeInRightX[i], wakeInRightY[i]);
          ctx.closePath();
          const ig = ctx.createLinearGradient(ox, oy, destX, destY);
          ig.addColorStop(0, '#fff4b8');
          ig.addColorStop(0.55, '#ffae1a');
          ig.addColorStop(1, '#ff5500');
          ctx.fillStyle = ig;
          ctx.fill();
          ctx.restore();
        }
      }

      // 6. Mouth Ignition Fireball (circular-arc jagged crimson/orange/white core)
      if (chargeOrb > 0.02) {
        const pulse = 1.0 + 0.12 * Math.sin(continuousTime * 48.0);
        const orbR = pokeScale * (0.14 + 0.2 * chargeOrb + launchFlash * 0.16) * pulse;

        ctx.save();
        ctx.translate(ox, oy);
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 0.92 * chargeOrb;
        const pts = 26;
        ctx.beginPath();
        for (let i = 0; i <= pts; i++) {
          const a = (i / pts) * Math.PI * 2;
          const jag =
            1.0 +
            0.22 * Math.sin(a * 7.0 + continuousTime * 38.0) +
            0.14 * Math.cos(a * 12.0 - continuousTime * 54.0);
          const rr = orbR * 1.2 * jag;
          const px = Math.cos(a) * rr;
          const py = Math.sin(a) * rr;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        const rg = ctx.createRadialGradient(0, 0, orbR * 0.18, 0, 0, orbR * 1.45);
        rg.addColorStop(0, '#ffffff');
        rg.addColorStop(0.38, '#ffe066');
        rg.addColorStop(0.7, '#ff4800');
        rg.addColorStop(1, 'rgba(180, 0, 20, 0)');
        ctx.fillStyle = rg;
        ctx.fill();

        ctx.globalCompositeOperation = 'lighter';
        const glowR = orbR * (2.4 + launchFlash * 1.6);
        ctx.globalAlpha = 0.72 * chargeOrb;
        ctx.drawImage(sprites.goldGlow, -glowR, -glowR, glowR * 2, glowR * 2);
        ctx.globalAlpha = chargeOrb;
        ctx.drawImage(sprites.whiteHot, -orbR * 0.9, -orbR * 0.9, orbR * 1.8, orbR * 1.8);
        ctx.restore();
      }

      // 7. THE ICONIC G-MAX WILDFIRE FLAMING PHOENIX (diving top-to-bottom!)
      if (birdAlpha > 0.02) {
        const pt = evalPath(diveT);
        const diveAngle = Math.atan2(pt.ty, pt.tx);
        // Dramatic perspective growth as the giant fire bird plunges toward the bottom enemy
        const baseBirdSize = clamp(Math.min(width * 0.34, height * 0.28), 64, 210);
        const birdSize = baseBirdSize * lerp(0.28, 1.24, Math.pow(diveT, 0.72));
        const flap = Math.sin(continuousTime * 24.0 + diveT * 5.0);

        // Spawn wingtip & tail fire embers while diving
        if (p < 0.72 && dt > 0) {
          const spawnCount = Math.min(4, Math.max(1, Math.round(dt * 120)));
          const perpX = -Math.sin(diveAngle);
          const perpY = Math.cos(diveAngle);
          for (let i = 0; i < spawnCount; i++) {
            const wingOffset = (Math.random() - 0.5) * 2.2 * birdSize;
            const ex = pt.x + perpX * wingOffset - Math.cos(diveAngle) * birdSize * 0.25;
            const ey = pt.y + perpY * wingOffset - Math.sin(diveAngle) * birdSize * 0.25;
            spawnEmber(
              ex,
              ey,
              (Math.random() - 0.5) * 140 + perpX * wingOffset * 0.6,
              -80 - Math.random() * 190,
              3.5 + Math.random() * 6.5,
              0.24 + Math.random() * 0.28,
              i % 3
            );
          }
        }

        ctx.save();
        ctx.translate(pt.x, pt.y);
        ctx.rotate(diveAngle);

        // 7a. Soft additive fiery halo enveloping the phoenix
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.52 * birdAlpha;
        const haloR = birdSize * 1.75;
        ctx.drawImage(sprites.crimsonGlow, -haloR, -haloR, haloR * 2, haloR * 2);
        ctx.restore();

        // 7b. Bold deep crimson-red outer phoenix fire silhouette (source-over for crisp anime read)
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 0.96 * birdAlpha;
        tracePhoenixLayer(ctx, birdSize, 1.08, flap, continuousTime, 1.1, 1.1);
        const birdOuterGrad = ctx.createRadialGradient(
          birdSize * 0.2,
          0,
          birdSize * 0.1,
          0,
          0,
          birdSize * 1.45
        );
        birdOuterGrad.addColorStop(0, '#ff4d00');
        birdOuterGrad.addColorStop(0.55, '#d90d1e');
        birdOuterGrad.addColorStop(1, '#7a0014');
        ctx.fillStyle = birdOuterGrad;
        ctx.fill();
        ctx.restore();

        // 7c. Vibrant vermilion-orange mid plumage
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 0.96 * birdAlpha;
        tracePhoenixLayer(ctx, birdSize, 0.86, flap * 0.94, continuousTime * 1.15, 3.7, 0.92);
        const birdMidGrad = ctx.createRadialGradient(
          birdSize * 0.3,
          0,
          birdSize * 0.05,
          0,
          0,
          birdSize * 1.15
        );
        birdMidGrad.addColorStop(0, '#ffdd44');
        birdMidGrad.addColorStop(0.42, '#ff7300');
        birdMidGrad.addColorStop(1, '#e61900');
        ctx.fillStyle = birdMidGrad;
        ctx.fill();
        ctx.restore();

        // 7d. Blazing golden-yellow inner feather ridges (additive)
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.88 * birdAlpha;
        tracePhoenixLayer(ctx, birdSize, 0.62, flap * 0.85, continuousTime * 1.28, 6.4, 0.72);
        const birdGoldGrad = ctx.createRadialGradient(
          birdSize * 0.34,
          0,
          0,
          0,
          0,
          birdSize * 0.82
        );
        birdGoldGrad.addColorStop(0, '#ffffff');
        birdGoldGrad.addColorStop(0.5, '#ffe14d');
        birdGoldGrad.addColorStop(1, 'rgba(255, 115, 0, 0.25)');
        ctx.fillStyle = birdGoldGrad;
        ctx.fill();
        ctx.restore();

        // 7e. Pure white-hot core spine, chest, and beak
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 0.95 * birdAlpha;
        tracePhoenixLayer(ctx, birdSize, 0.38, flap * 0.75, continuousTime * 1.4, 9.2, 0.5);
        ctx.fillStyle = '#fffef0';
        ctx.fill();
        ctx.restore();

        // 7f. Fierce glowing phoenix eyes (sharp slanted anime diamonds)
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = birdAlpha;
        for (const side of [-1, 1] as const) {
          ctx.beginPath();
          ctx.moveTo(birdSize * 0.58, side * birdSize * 0.045);
          ctx.lineTo(birdSize * 0.46, side * birdSize * 0.125);
          ctx.lineTo(birdSize * 0.4, side * birdSize * 0.068);
          ctx.closePath();
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = '#9e0014';
          ctx.lineWidth = Math.max(1.2, birdSize * 0.018);
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();

        ctx.restore();
      }

      // 8. Bottom Wildfire Eruption (enemy zone shockwave + rising flame pillars + burst embers!)
      if (wildfireAlpha > 0.01) {
        if (!impactBurstSpawned) {
          impactBurstSpawned = true;
          for (let i = 0; i < 34; i++) {
            const spread = (Math.random() - 0.5) * width * 0.72;
            const speedY = -(240 + Math.random() * 480);
            const speedX = (spread / Math.max(120, width * 0.35)) * (160 + Math.random() * 200);
            spawnEmber(
              destX + spread * 0.45,
              height - 8,
              speedX,
              speedY,
              4.0 + Math.random() * 7.5,
              0.32 + Math.random() * 0.32,
              i % 3
            );
          }
        }

        // 8a. Expanding crimson-gold bottom shockwave ring
        const ringT = smoothstep(0.0, 0.72, impactP);
        const ringAlpha = (1.0 - smoothstep(0.28, 0.85, impactP)) * wildfireAlpha;
        if (ringAlpha > 0.02) {
          const rx = lerp(width * 0.12, width * 0.78, Math.pow(ringT, 0.65));
          const ry = lerp(height * 0.04, height * 0.2, Math.pow(ringT, 0.65));
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = ringAlpha * 0.85;
          ctx.beginPath();
          ctx.ellipse(destX, height - 4, rx, ry, 0, Math.PI, Math.PI * 2, false);
          ctx.strokeStyle = '#ffcc44';
          ctx.lineWidth = Math.max(3, (1 - ringT) * 18);
          ctx.stroke();
          ctx.restore();
        }

        // 8b. Intense bottom wildfire ambient bloom
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const bloomW = width * (0.62 + impactFlash * 0.25);
        const bloomH = height * (0.28 + impactFlash * 0.14);
        ctx.globalAlpha = 0.72 * wildfireAlpha;
        ctx.drawImage(sprites.crimsonGlow, destX - bloomW, height - bloomH, bloomW * 2, bloomH * 2);
        ctx.globalAlpha = 0.68 * wildfireAlpha;
        ctx.drawImage(
          sprites.goldGlow,
          destX - bloomW * 0.58,
          height - bloomH * 0.74,
          bloomW * 1.16,
          bloomH * 1.48
        );
        ctx.restore();

        // 8c. Roaring G-Max Wildfire flame pillars rising across the bottom enemy edge
        const spanW = Math.min(width * 0.92, Math.max(width * 0.64, 420));
        const maxPillarH = height * 0.44;
        for (let i = 0; i < pillars.length; i++) {
          const pl = pillars[i];
          const localP = clamp01((impactP - pl.delay) / (1 - pl.delay));
          const rise = Math.pow(smoothstep(0.0, 0.34, localP), 0.75);
          const fall = 1.0 - smoothstep(0.62, 1.0, localP);
          const pAlpha = rise * fall;
          if (pAlpha <= 0.02) continue;

          const px = destX + pl.offsetNorm * (spanW * 0.5);
          const pw = (spanW / pillars.length) * 1.65 * pl.widthMult;
          const ph = maxPillarH * pl.heightMult * (0.35 + 0.65 * rise);
          drawWildfirePillar(
            ctx,
            px,
            height,
            pw,
            ph,
            continuousTime,
            pl.seed,
            pl.lean,
            pAlpha
          );
        }
      }

      // 9. Flying blazing embers & flame sparks
      if (embers.length > 0) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = embers.length - 1; i >= 0; i--) {
          const e = embers[i];
          e.life += dt;
          if (e.life >= e.maxLife) {
            const lastIdx = embers.length - 1;
            if (i < lastIdx) {
              embers[i] = embers[lastIdx];
            }
            embers.pop();
            continue;
          }
          const u = e.life / e.maxLife;
          e.x += (e.vx + Math.sin(continuousTime * 18.0 + e.seed) * 48) * dt;
          e.y += e.vy * dt;
          e.vy *= Math.pow(0.45, dt);

          const fade = (1.0 - smoothstep(0.45, 1.0, u)) * (1.0 - smoothstep(0.88, 1.0, p));
          if (fade <= 0.02) continue;

          const sz = e.size * (1.0 - u * 0.45) * (pokeScale / 135);
          const spLen = Math.hypot(e.vx, e.vy);
          const dx = spLen > 1 ? e.vx / spLen : 0;
          const dy = spLen > 1 ? e.vy / spLen : -1;
          const streak = Math.min(34, sz * 3.4);

          ctx.beginPath();
          ctx.moveTo(e.x - dx * streak, e.y - dy * streak);
          ctx.lineTo(e.x + dx * sz * 0.5, e.y + dy * sz * 0.5);
          ctx.strokeStyle =
            e.tone === 0
              ? `rgba(255, 58, 18, ${fade * 0.88})`
              : e.tone === 1
                ? `rgba(255, 156, 24, ${fade * 0.92})`
                : `rgba(255, 250, 195, ${fade * 0.96})`;
          ctx.lineWidth = Math.max(1.2, sz * 0.42);
          ctx.lineCap = 'round';
          ctx.stroke();

          ctx.globalAlpha = fade * 0.85;
          const spr =
            e.tone === 0 ? sprites.crimsonGlow : e.tone === 1 ? sprites.goldGlow : sprites.whiteHot;
          ctx.drawImage(spr, e.x - sz * 1.2, e.y - sz * 1.2, sz * 2.4, sz * 2.4);
        }
        ctx.restore();
      }

      ctx.restore(); // end shake transform

      // 10. Subtle warm golden-crimson flash on launch & enemy impact
      const flashAmt = Math.max(launchFlash * 0.12, impactFlash * 0.22);
      if (flashAmt > 0.015) {
        const flashR = Math.max(width, height);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = flashAmt;
        ctx.drawImage(
          sprites.impactFlash,
          destX - flashR,
          height * 0.85 - flashR,
          flashR * 2,
          flashR * 2
        );
        ctx.restore();
      }

      ctx.restore();
      rafId = window.requestAnimationFrame(drawFrame);
    };

    const handleVisibility = () => {
      if (typeof document === 'undefined') return;
      if (document.hidden) {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
        return;
      }
      lastMs = performance.now();
      if (playingRef.current && !doneNotified && rafId === 0) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    if (playingRef.current && (typeof document === 'undefined' || !document.hidden)) {
      lastMs = performance.now();
      rafId = window.requestAnimationFrame(drawFrame);
    }

    return () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
      if (rafId) window.cancelAnimationFrame(rafId);
      ro.disconnect();
      resetFnRef.current = null;
    };
  }, []);

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className={`absolute inset-0 w-full h-full pointer-events-none [&_*]:!pointer-events-none z-[120] transition-opacity duration-150 bg-transparent overflow-hidden select-none ${
        playing ? 'opacity-100 visible' : 'opacity-0 invisible'
      }`}
    >
      <canvas ref={canvasRef} className="block w-full h-full bg-transparent" />
    </div>
  );
};

export default GMaxWildfireCanvasOverlay;
