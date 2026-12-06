import React, { useEffect, useRef } from 'react';
import { getPokemonArtworkUrl } from '../services/gameBackend';
import { getCachedPreloadedImage, preloadSingleImageAsync } from '../services/assetPreloader';
import { UNIFIED_ATTACK_DURATION } from './AttackClock';
import { resolveEffectivePokemonId } from './pokemonSpriteTexture';

export const MEGA_CHARIZARD_X_ID = 10034;

export function prewarmFlamethrowerAssets(pokemonId?: number): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  const primaryId =
    pokemonId && Number(pokemonId) > 0
      ? resolveEffectivePokemonId(pokemonId)
      : MEGA_CHARIZARD_X_ID;
  return preloadSingleImageAsync(getPokemonArtworkUrl(primaryId), 2200).then((img) => {
    if (!img && primaryId !== MEGA_CHARIZARD_X_ID) {
      return preloadSingleImageAsync(getPokemonArtworkUrl(MEGA_CHARIZARD_X_ID), 1800).then(() => undefined);
    }
    return undefined;
  });
}

export interface FlamethrowerCanvasOverlayProps {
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

interface FlameEmber {
  u: number;
  lane: number;
  speed: number;
  drift: number;
  size: number;
  tone: number; // 0 = cobalt, 1 = cyan, 2 = white-hot
  phase: number;
}

interface BillowPuff {
  u: number;
  speed: number;
  lane: number;
  radiusMult: number;
  phase: number;
  tone: number; // 0 = deep cobalt, 1 = electric blue, 2 = cyan
}

interface InwardSpark {
  angle: number;
  dist: number;
  speed: number;
  size: number;
  tone: number;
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

/** Fast deterministic multi-octave wave noise for crisp anime flame tongues */
function flameNoise(x: number, t: number, seed: number): number {
  return (
    Math.sin(x * 7.3 - t * 34.0 + seed * 1.7) * 0.45 +
    Math.sin(x * 16.1 - t * 52.0 + seed * 4.3) * 0.32 +
    Math.cos(x * 29.7 - t * 71.0 - seed * 2.9) * 0.23
  );
}

function measurePokemonSprite(img: HTMLImageElement): SpriteMetrics {
  const naturalW = Math.max(1, img.naturalWidth || 256);
  const naturalH = Math.max(1, img.naturalHeight || 256);
  let visWidthFrac = 0.8;
  let visHeightFrac = 0.8;
  let visCenterXFrac = 0.5;
  let visCenterYFrac = 0.5;
  let mouthOffsetXNorm = -0.32;
  let mouthOffsetYNorm = -0.18;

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

        // Locate front face/mouth edge in the upper head band (20%–44% from top)
        const bandTop = Math.max(minY, Math.floor(minY + boxH * 0.2));
        const bandBot = Math.min(maxY, Math.ceil(minY + boxH * 0.44));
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
          mouthOffsetXNorm = clamp((sumFrontX / count - centerX) / boxW, -0.44, -0.18);
          mouthOffsetYNorm = clamp((sumFrontY / count - centerY) / boxH, -0.28, -0.04);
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
  size = 64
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
} {
  // Always originate near the top and blast downward toward the enemy at the bottom
  const fromLeft = Math.random() < 0.5;
  const srcNormX = fromLeft ? 0.38 + Math.random() * 0.1 : 0.52 + Math.random() * 0.1;
  const srcNormY = 0.15 + Math.random() * 0.06;
  const destNormX = fromLeft ? 0.48 + Math.random() * 0.14 : 0.38 + Math.random() * 0.14;
  const destNormY = 1.02;
  return { srcNormX, srcNormY, destNormX, destNormY };
}

const MAX_FLAME_CONE_STEPS = 64;
const flameTopX = new Float64Array(MAX_FLAME_CONE_STEPS + 1);
const flameTopY = new Float64Array(MAX_FLAME_CONE_STEPS + 1);
const flameBotX = new Float64Array(MAX_FLAME_CONE_STEPS + 1);
const flameBotY = new Float64Array(MAX_FLAME_CONE_STEPS + 1);

/**
 * Draws a closed organic jagged anime flame ribbon/cone starting with a smooth circular arc
 * cap at x = 0 (hugging the Pokémon's mouth) and flaring dramatically toward beamEndLen.
 */
function traceTurbulentFlameCone(
  ctx: CanvasRenderingContext2D,
  beamEndLen: number,
  beamMaxLen: number,
  nearR: number,
  farR: number,
  roughness: number,
  time: number,
  seed: number,
  steps = 44
): void {
  const safeSteps = Math.min(steps, MAX_FLAME_CONE_STEPS);
  const len = Math.max(nearR * 1.2, beamEndLen);

  for (let i = 0; i <= safeSteps; i++) {
    const s = i / safeSteps;
    const x = s * len;
    const u = x / Math.max(1, beamMaxLen);
    // Concave anime flare — tighter near the mouth, surging wider across the screen
    const flare = Math.pow(u, 0.88);
    const baseR = lerp(nearR, farR, flare);
    const edgeAmp = baseR * roughness * smoothstep(0.0, 0.12, s);
    // Taper slightly right at the advancing front tip during launch
    const tipPinch = beamEndLen < beamMaxLen * 0.98 ? 1.0 - smoothstep(0.84, 1.0, s) * 0.55 : 1.0;

    const nTop = flameNoise(u * 4.2, time, seed) * edgeAmp;
    const nBot = flameNoise(u * 4.2 + 1.9, time * 1.06, seed + 5.7) * edgeAmp;

    // Sweeping center-axis wave for roaring fluid turbulence
    const sway =
      Math.sin(u * 9.5 - time * 26.0 + seed) * baseR * roughness * 0.28 * smoothstep(0.0, 0.16, s);

    flameTopX[i] = x;
    flameTopY[i] = -(baseR + nTop) * tipPinch + sway;
    flameBotX[i] = x;
    flameBotY[i] = (baseR + nBot) * tipPinch + sway;
  }

  ctx.beginPath();
  // Smooth semicircular arc around the mouth origin (x <= 0, zero flat vertical edge)
  const capR = Math.max(2.5, nearR);
  ctx.arc(0, 0, capR, Math.PI * 0.5, Math.PI * 1.5, false);

  for (let i = 0; i <= safeSteps; i++) {
    ctx.lineTo(flameTopX[i], flameTopY[i]);
  }
  // Rounded/jagged flame front tip
  if (beamEndLen < beamMaxLen * 0.98) {
    const tipX = len + lerp(nearR, farR, len / Math.max(1, beamMaxLen)) * 0.28;
    ctx.quadraticCurveTo(
      tipX,
      (flameTopY[safeSteps] + flameBotY[safeSteps]) * 0.5,
      flameBotX[safeSteps],
      flameBotY[safeSteps]
    );
  } else {
    ctx.lineTo(flameBotX[safeSteps], flameBotY[safeSteps]);
  }
  for (let i = safeSteps; i >= 0; i--) {
    ctx.lineTo(flameBotX[i], flameBotY[i]);
  }
  ctx.closePath();
}

export const FlamethrowerCanvasOverlay: React.FC<FlamethrowerCanvasOverlayProps> = ({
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

  // Load puzzle Pokémon artwork (falling back to Mega Charizard X if unset)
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
        : MEGA_CHARIZARD_X_ID;

    const primaryUrl = getPokemonArtworkUrl(resolvedId);
    const cachedPrimary = getCachedPreloadedImage(primaryUrl);
    if (cachedPrimary) {
      applyImg(cachedPrimary, true);
    } else {
      void preloadSingleImageAsync(primaryUrl, 3500).then((img) => {
        if (img) {
          applyImg(img, true);
        } else if (!cancelled && resolvedId !== MEGA_CHARIZARD_X_ID) {
          void preloadSingleImageAsync(getPokemonArtworkUrl(MEGA_CHARIZARD_X_ID), 3000).then((fb) => {
            if (fb) applyImg(fb, false);
          });
        }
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
      cobaltPuff: createSoftGlow(
        'rgba(14, 90, 255, 0.88)',
        'rgba(4, 52, 224, 0.56)',
        'rgba(2, 24, 150, 0.16)',
        72
      ),
      electricPuff: createSoftGlow(
        'rgba(56, 175, 255, 0.9)',
        'rgba(12, 98, 255, 0.58)',
        'rgba(0, 42, 195, 0.14)',
        72
      ),
      cyanGlow: createSoftGlow(
        'rgba(235, 254, 255, 1)',
        'rgba(34, 228, 255, 0.82)',
        'rgba(0, 118, 255, 0.18)',
        64
      ),
      whiteGlow: createSoftGlow(
        'rgba(255, 255, 255, 1)',
        'rgba(195, 245, 255, 0.88)',
        'rgba(28, 175, 255, 0.16)',
        64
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

    const EMBER_COUNT = 84;
    const BILLOW_COUNT = 54;
    const INWARD_COUNT = 48;

    const embers: FlameEmber[] = Array.from({ length: EMBER_COUNT }, (_, i) => ({
      u: Math.random(),
      lane: (Math.random() - 0.5) * 2.1,
      speed: 1.8 + Math.random() * 2.4,
      drift: (Math.random() - 0.5) * 0.9,
      size: 3.5 + Math.random() * 7.0,
      tone: i % 3,
      phase: Math.random() * Math.PI * 2,
    }));

    const billows: BillowPuff[] = Array.from({ length: BILLOW_COUNT }, (_, i) => ({
      u: Math.random(),
      speed: 1.55 + Math.random() * 1.45,
      lane: (Math.random() - 0.5) * 1.45,
      radiusMult: 0.42 + Math.random() * 0.48,
      phase: Math.random() * Math.PI * 2,
      tone: i % 3,
    }));

    const inwardSparks: InwardSpark[] = Array.from({ length: INWARD_COUNT }, (_, i) => ({
      angle: (i / INWARD_COUNT) * Math.PI * 2 + Math.random() * 0.25,
      dist: 0.25 + Math.random() * 0.85,
      speed: 1.8 + Math.random() * 1.8,
      size: 2.2 + Math.random() * 3.8,
      tone: i % 2,
    }));

    let endpoints = pickEndpoints();
    let elapsed = 0;
    let continuousTime = 0;
    let doneNotified = false;
    let lastMs = performance.now();
    let rafId = 0;

    const reset = () => {
      endpoints = pickEndpoints();
      elapsed = 0;
      doneNotified = false;
      lastMs = performance.now();
      for (let i = 0; i < EMBER_COUNT; i++) {
        embers[i].u = Math.random() * 0.35;
        embers[i].lane = (Math.random() - 0.5) * 2.1;
      }
      for (let i = 0; i < BILLOW_COUNT; i++) {
        billows[i].u = Math.random();
      }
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

      // Normalized 0..1 anime Flamethrower timeline (mapped cleanly to 1.0s)
      const pokeAlpha = smoothstep(0.0, 0.09, p) * (1.0 - smoothstep(0.86, 1.0, p));
      const chargeOrb =
        p < 0.24
          ? smoothstep(0.02, 0.22, p)
          : p < 0.78
            ? 0.92 + 0.08 * Math.sin(continuousTime * 42.0)
            : 1.0 - smoothstep(0.78, 0.96, p);
      const gatherAlpha = p < 0.28 ? smoothstep(0.0, 0.08, p) * (1.0 - smoothstep(0.18, 0.28, p)) : 0;
      const igniteFlash =
        p >= 0.22 && p < 0.42
          ? Math.exp(-(p - 0.22) * 16.0) * smoothstep(0.22, 0.25, p)
          : 0;
      const beamReach =
        p < 0.23
          ? 0
          : p < 0.38
            ? Math.pow(smoothstep(0.23, 0.38, p), 0.65)
            : 1.0;
      const beamAlpha =
        p < 0.23
          ? 0
          : p < 0.3
            ? smoothstep(0.23, 0.3, p)
            : p < 0.78
              ? 0.96 + 0.04 * Math.sin(continuousTime * 48.0)
              : 1.0 - smoothstep(0.78, 0.97, p);

      // Measure & scale Pokémon artwork cleanly for any viewport aspect ratio
      const minDim = Math.min(width, height);
      const metrics = spriteRef.current;
      const targetVisH = clamp(minDim * 0.28, 72, 240);
      let drawW = targetVisH;
      let drawH = targetVisH;
      let visW = targetVisH;
      let visH = targetVisH;

      if (metrics) {
        const asp = metrics.naturalW / metrics.naturalH;
        drawH = targetVisH / metrics.visHeightFrac;
        drawW = drawH * asp;
        const maxVisW = Math.min(width * 0.38, targetVisH * 1.9);
        if (drawW * metrics.visWidthFrac > maxVisW) {
          const k = maxVisW / (drawW * metrics.visWidthFrac);
          drawW *= k;
          drawH *= k;
        }
        visW = drawW * metrics.visWidthFrac;
        visH = drawH * metrics.visHeightFrac;
      }

      const pokeScale = clamp((visW + visH) * 0.5, 60, 260);
      const padX = clamp(visW * 0.54, 36, width * 0.26);
      const padY = clamp(visH * 0.46, 28, height * 0.22);
      const pokeX = clamp(endpoints.srcNormX * width, padX, width - padX);
      const pokeY = clamp(endpoints.srcNormY * height, padY, height * 0.32);
      const destX = clamp(endpoints.destNormX * width, width * 0.18, width * 0.82);
      const destY = Math.max(pokeY + height * 0.55, endpoints.destNormY * height);

      const roughDx = destX - pokeX;
      const roughDy = destY - pokeY;
      const roughLen = Math.max(1, Math.hypot(roughDx, roughDy));
      const roughUx = roughDx / roughLen;
      const roughUy = roughDy / roughLen;
      const facingRight = roughUx >= 0;
      const flipX = facingRight ? -1 : 1;

      const shakeAmp = (igniteFlash * 9.0 + beamAlpha * 2.2) * (pokeScale / 135);
      const shakeX = Math.sin(continuousTime * 79.0) * shakeAmp;
      const shakeY = Math.cos(continuousTime * 91.0) * shakeAmp;
      const recoil = (igniteFlash * 0.08 + beamAlpha * 0.03) * pokeScale;
      const pokeDrawX = pokeX - roughUx * recoil + shakeX * 0.5;
      const pokeDrawY = Math.max(padY * 0.82, pokeY - roughUy * recoil + shakeY * 0.5);

      // Subtle nose-down tilt so the Pokémon visually aims down at the bottom enemy
      const leanAngle = facingRight ? 0.3 : -0.3;
      const breathe = 1.0 + Math.sin(continuousTime * 16.0) * 0.018 + igniteFlash * 0.05;

      // Exact transformed mouth anchor locked to Pokémon sprite
      const localMouthX = (metrics ? metrics.mouthOffsetXNorm : -0.32) * visW;
      const localMouthY = (metrics ? metrics.mouthOffsetYNorm : -0.18) * visH;
      const smx = localMouthX * flipX * breathe;
      const smy = localMouthY * breathe;
      const cosL = Math.cos(leanAngle);
      const sinL = Math.sin(leanAngle);
      const mouthX = pokeDrawX + smx * cosL - smy * sinL;
      const mouthY = pokeDrawY + smx * sinL + smy * cosL;

      const rayDx = destX - mouthX;
      const rayDy = destY - mouthY;
      const rayLen = Math.max(1, Math.hypot(rayDx, rayDy));
      const ux = rayDx / rayLen;
      const uy = rayDy / rayLen;
      const beamAngle = Math.atan2(uy, ux);

      const ox = mouthX + ux * (pokeScale * 0.06);
      const oy = mouthY + uy * (pokeScale * 0.06);

      const beamMaxLen = Math.max(rayLen, height - oy) + 140;
      const beamEndLen = beamMaxLen * beamReach;

      const nearOuterR = pokeScale * 0.16 * (0.65 + 0.35 * beamAlpha);
      const farOuterR =
        nearOuterR +
        Math.max(pokeScale * 1.15, Math.min(width * 0.44, beamMaxLen * 0.3)) *
          (0.62 + 0.38 * beamAlpha);

      // 1. Subtle electric-blue aura behind Pokémon
      if (pokeAlpha > 0.01) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const auraR = pokeScale * (0.78 + chargeOrb * 0.42 + igniteFlash * 0.35);
        ctx.globalAlpha = (0.22 + chargeOrb * 0.36) * pokeAlpha;
        ctx.drawImage(sprites.electricPuff, pokeDrawX - auraR, pokeDrawY - auraR, auraR * 2, auraR * 2);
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

      // 3. Straight radial inward cyan/cobalt sparks during mouth ignition (0..0.28s)
      if (gatherAlpha > 0.01) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const pullSpan = pokeScale * 1.85;
        for (let i = 0; i < INWARD_COUNT; i++) {
          const sp = inwardSparks[i];
          sp.dist -= sp.speed * dt * (1.2 + (1.0 - sp.dist) * 2.5);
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

          const tail = Math.min(r * 0.35, (10 + (1.0 - sp.dist) * 20) * (pokeScale / 135));
          ctx.beginPath();
          ctx.moveTo(sx + ca * tail, sy + sa * tail);
          ctx.lineTo(sx, sy);
          ctx.strokeStyle =
            sp.tone === 0
              ? `rgba(42, 224, 255, ${a * 0.75})`
              : `rgba(220, 248, 255, ${a * 0.85})`;
          ctx.lineWidth = Math.max(1.1, sp.size * 0.35 * (pokeScale / 135));
          ctx.lineCap = 'round';
          ctx.stroke();

          const gr = sp.size * 1.9 * (pokeScale / 135);
          ctx.globalAlpha = a;
          ctx.drawImage(
            sp.tone === 0 ? sprites.cyanGlow : sprites.whiteGlow,
            sx - gr,
            sy - gr,
            gr * 2,
            gr * 2
          );
        }
        ctx.restore();
      }

      // 4. Mega Charizard X twin signature cyan jaw-flame wisps licking backward from the mouth
      if (chargeOrb > 0.04 && pokeAlpha > 0.02) {
        ctx.save();
        ctx.translate(ox, oy);
        ctx.rotate(beamAngle + Math.PI); // lick backward behind the jaws
        const wispLen = pokeScale * (0.48 + chargeOrb * 0.28 + beamAlpha * 0.14);
        const wispH = pokeScale * 0.14 * chargeOrb;

        for (const side of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(0, side * pokeScale * 0.04);
          const wave1 = Math.sin(continuousTime * 38.0 + side * 2.1) * wispH * 0.85;
          const wave2 = Math.cos(continuousTime * 51.0 - side * 1.4) * wispH * 0.7;
          ctx.bezierCurveTo(
            wispLen * 0.35,
            side * wispH * 1.15 + wave1,
            wispLen * 0.7,
            side * wispH * 0.55 + wave2,
            wispLen,
            side * wispH * 0.25 + wave1 * 0.7
          );
          ctx.bezierCurveTo(
            wispLen * 0.65,
            side * wispH * 0.12 + wave2 * 0.5,
            wispLen * 0.3,
            side * wispH * 0.22 + wave1 * 0.4,
            0,
            0
          );
          ctx.closePath();

          const wg = ctx.createLinearGradient(0, 0, wispLen, 0);
          wg.addColorStop(0, `rgba(210, 252, 255, ${0.88 * chargeOrb * pokeAlpha})`);
          wg.addColorStop(0.42, `rgba(24, 224, 255, ${0.72 * chargeOrb * pokeAlpha})`);
          wg.addColorStop(1, 'rgba(0, 110, 255, 0)');
          ctx.globalCompositeOperation = 'lighter';
          ctx.fillStyle = wg;
          ctx.fill();
        }
        ctx.restore();
      }

      // 5. Roaring Blue Flamethrower Conical Jet (anchored at ox, oy along beamAngle)
      if (beamAlpha > 0.01 && beamReach > 0.02) {
        ctx.save();
        ctx.translate(ox, oy);
        ctx.rotate(beamAngle);

        // 5a. Outer soft cyan-blue atmospheric glow (additive)
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.42 * beamAlpha;
        traceTurbulentFlameCone(
          ctx,
          beamEndLen,
          beamMaxLen,
          nearOuterR * 1.35,
          farOuterR * 1.24,
          0.34,
          continuousTime * 1.05,
          0.7,
          36
        );
        const haloGrad = ctx.createLinearGradient(0, -farOuterR * 1.2, 0, farOuterR * 1.2);
        haloGrad.addColorStop(0, 'rgba(0, 196, 255, 0)');
        haloGrad.addColorStop(0.25, 'rgba(0, 174, 255, 0.55)');
        haloGrad.addColorStop(0.5, 'rgba(18, 112, 255, 0.72)');
        haloGrad.addColorStop(0.75, 'rgba(0, 174, 255, 0.55)');
        haloGrad.addColorStop(1, 'rgba(0, 196, 255, 0)');
        ctx.fillStyle = haloGrad;
        ctx.fill();
        ctx.restore();

        // 5b. Bold anime cobalt-blue flame silhouette (source-over keeps deep saturated royal blue!)
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 0.94 * beamAlpha;
        traceTurbulentFlameCone(
          ctx,
          beamEndLen,
          beamMaxLen,
          nearOuterR,
          farOuterR,
          0.32,
          continuousTime,
          1.3,
          48
        );
        const cobaltGrad = ctx.createLinearGradient(0, 0, Math.max(80, beamEndLen), 0);
        cobaltGrad.addColorStop(0.0, '#10a8ff');
        cobaltGrad.addColorStop(0.14, '#0056ff');
        cobaltGrad.addColorStop(0.55, '#0035e6');
        cobaltGrad.addColorStop(1.0, '#0026cc');
        ctx.fillStyle = cobaltGrad;
        ctx.fill();
        ctx.restore();

        // 5c. Rolling internal cobalt & electric-blue fire billows churning forward
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        for (let i = 0; i < BILLOW_COUNT; i++) {
          const b = billows[i];
          b.u += b.speed * dt;
          if (b.u > 1.05) {
            b.u = Math.random() * 0.08;
            b.lane = (Math.random() - 0.5) * 1.45;
          }
          if (b.u > beamReach) continue;
          const bx = b.u * beamMaxLen;
          const localR = lerp(nearOuterR, farOuterR, Math.pow(b.u, 0.88));
          const by =
            b.lane * localR * 0.72 +
            Math.sin(b.u * 14.0 - continuousTime * 32.0 + b.phase) * localR * 0.18;
          const pr = localR * b.radiusMult;
          const fade = smoothstep(0.0, 0.08, b.u) * beamAlpha;
          ctx.globalAlpha = fade * (b.tone === 2 ? 0.42 : 0.62);
          const tex =
            b.tone === 0
              ? sprites.cobaltPuff
              : b.tone === 1
                ? sprites.electricPuff
                : sprites.cyanGlow;
          ctx.drawImage(tex, bx - pr, by - pr, pr * 2, pr * 2);
        }
        ctx.restore();

        // 5d. Bright electric-cyan inner flame edge sheath
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.85 * beamAlpha;
        traceTurbulentFlameCone(
          ctx,
          beamEndLen,
          beamMaxLen,
          nearOuterR * 0.68,
          farOuterR * 0.56,
          0.38,
          continuousTime * 1.22,
          4.1,
          46
        );
        const cyanGrad = ctx.createLinearGradient(0, 0, Math.max(80, beamEndLen), 0);
        cyanGrad.addColorStop(0.0, 'rgba(180, 252, 255, 0.95)');
        cyanGrad.addColorStop(0.25, 'rgba(34, 218, 255, 0.88)');
        cyanGrad.addColorStop(1.0, 'rgba(8, 175, 255, 0.78)');
        ctx.fillStyle = cyanGrad;
        ctx.fill();
        ctx.restore();

        // 5e. Searing pure-white jagged flame core (iconic Mega Charizard X high-contrast white spine)
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 0.98 * beamAlpha;
        traceTurbulentFlameCone(
          ctx,
          beamEndLen,
          beamMaxLen,
          nearOuterR * 0.48,
          farOuterR * 0.42,
          0.42,
          continuousTime * 1.38,
          8.6,
          48
        );
        const coreGrad = ctx.createLinearGradient(0, 0, Math.max(80, beamEndLen), 0);
        coreGrad.addColorStop(0.0, '#ffffff');
        coreGrad.addColorStop(0.65, '#f2fcff');
        coreGrad.addColorStop(1.0, '#dff8ff');
        ctx.fillStyle = coreGrad;
        ctx.fill();
        ctx.restore();

        // 5f. Secondary crackling white-cyan diagonal flame streaks racing outward along the core
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < EMBER_COUNT; i++) {
          const e = embers[i];
          e.u += e.speed * dt;
          e.lane += e.drift * dt * 0.65;
          if (e.u > 1.06) {
            e.u = Math.random() * 0.06;
            e.lane = (Math.random() - 0.5) * 1.9;
          }
          if (e.u > beamReach) continue;

          const ex = e.u * beamMaxLen;
          const localR = lerp(nearOuterR, farOuterR, Math.pow(e.u, 0.88));
          const ey =
            e.lane * localR +
            Math.sin(e.u * 20.0 - continuousTime * 42.0 + e.phase) * localR * 0.14;
          const sz = e.size * (0.65 + e.u * 0.85) * (pokeScale / 135);
          const fade = smoothstep(0.0, 0.06, e.u) * beamAlpha;

          // Elongated high-speed flame spark dart
          const streakL = sz * (3.2 + e.u * 2.4);
          ctx.beginPath();
          ctx.moveTo(ex - streakL, ey);
          ctx.lineTo(ex + sz * 0.8, ey);
          ctx.strokeStyle =
            e.tone === 0
              ? `rgba(26, 130, 255, ${fade * 0.82})`
              : e.tone === 1
                ? `rgba(38, 234, 255, ${fade * 0.9})`
                : `rgba(255, 255, 255, ${fade * 0.95})`;
          ctx.lineWidth = Math.max(1.2, sz * 0.42);
          ctx.lineCap = 'round';
          ctx.stroke();

          ctx.globalAlpha = fade * 0.85;
          const spr = e.tone === 2 ? sprites.whiteGlow : sprites.cyanGlow;
          ctx.drawImage(spr, ex - sz, ey - sz, sz * 2, sz * 2);
        }
        ctx.restore();

        ctx.restore();

        // 5g. Bottom enemy impact bloom as the flame torrent slams into the lower edge
        const hitAmt = smoothstep(0.66, 0.92, beamReach) * beamAlpha;
        if (hitAmt > 0.02) {
          const hitX = ox + (ux / Math.max(0.25, uy)) * (height - oy);
          const impactW = farOuterR * (1.55 + 0.14 * Math.sin(continuousTime * 44.0));
          const impactH = farOuterR * 0.62;
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = 0.62 * hitAmt;
          ctx.drawImage(
            sprites.electricPuff,
            hitX - impactW,
            height - impactH,
            impactW * 2,
            impactH * 2
          );
          ctx.globalAlpha = 0.58 * hitAmt;
          ctx.drawImage(
            sprites.cyanGlow,
            hitX - impactW * 0.62,
            height - impactH * 0.72,
            impactW * 1.24,
            impactH * 1.44
          );
          ctx.restore();
        }
      }

      // 6. Mouth Ignition Blue Fireball (jagged cobalt ring + cyan rim + blinding white center)
      if (chargeOrb > 0.02) {
        const pulse = 1.0 + 0.11 * Math.sin(continuousTime * 46.0);
        const shrinkOnFire = 1.0 - beamAlpha * 0.24;
        const orbR =
          pokeScale * (0.14 + 0.19 * chargeOrb + igniteFlash * 0.14) * pulse * shrinkOnFire;

        // Jagged cobalt outer flame ring (matching close-up reference image 2!)
        ctx.save();
        ctx.translate(ox, oy);
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 0.9 * chargeOrb;
        const ringPts = 28;
        ctx.beginPath();
        for (let i = 0; i <= ringPts; i++) {
          const a = (i / ringPts) * Math.PI * 2;
          const jag =
            1.0 +
            0.22 * Math.sin(a * 7.0 + continuousTime * 36.0) +
            0.14 * Math.cos(a * 13.0 - continuousTime * 52.0);
          const rr = orbR * 1.18 * jag;
          const px = Math.cos(a) * rr;
          const py = Math.sin(a) * rr;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        const ringGrad = ctx.createRadialGradient(0, 0, orbR * 0.2, 0, 0, orbR * 1.45);
        ringGrad.addColorStop(0.0, '#ffffff');
        ringGrad.addColorStop(0.45, '#38e8ff');
        ringGrad.addColorStop(0.75, '#0055ff');
        ringGrad.addColorStop(1.0, 'rgba(0, 42, 220, 0)');
        ctx.fillStyle = ringGrad;
        ctx.fill();

        // Luminous additive cyan + pure white-hot core
        ctx.globalCompositeOperation = 'lighter';
        const glowR = orbR * (2.5 + igniteFlash * 1.8);
        ctx.globalAlpha = 0.72 * chargeOrb;
        ctx.drawImage(sprites.cyanGlow, -glowR, -glowR, glowR * 2, glowR * 2);

        const coreR = orbR * 0.95;
        ctx.globalAlpha = chargeOrb;
        ctx.drawImage(sprites.whiteGlow, -coreR, -coreR, coreR * 2, coreR * 2);
        ctx.restore();
      }

      // 7. Subtle cyan-white flash on ignition launch
      if (igniteFlash > 0.02) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = igniteFlash * 0.14;
        ctx.fillStyle = '#bfefff';
        ctx.fillRect(0, 0, width, height);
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

export default FlamethrowerCanvasOverlay;
