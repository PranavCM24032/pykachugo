import React, { useEffect, useRef } from 'react';
import { getPokemonArtworkUrl } from '../services/gameBackend';
import { getCachedPreloadedImage, preloadSingleImageAsync } from '../services/assetPreloader';
import { UNIFIED_ATTACK_DURATION } from './AttackClock';
import { resolveEffectivePokemonId } from './pokemonSpriteTexture';

export const DEWGONG_ID = 87;
const AURORA_FALLBACK_ID = 873; // Frosmoth fallback

export function prewarmAuroraBeamAssets(pokemonId?: number): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  const primaryId =
    pokemonId && Number(pokemonId) > 0
      ? resolveEffectivePokemonId(pokemonId)
      : DEWGONG_ID;
  return preloadSingleImageAsync(getPokemonArtworkUrl(primaryId), 2200).then((img) => {
    if (!img && primaryId !== DEWGONG_ID) {
      return preloadSingleImageAsync(getPokemonArtworkUrl(DEWGONG_ID), 1800).then(() => undefined);
    }
    return undefined;
  });
}

export interface AuroraBeamCanvasOverlayProps {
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

interface ChargePoint {
  angle: number;
  dist: number;
  speed: number;
  size: number;
  hueIdx: number;
}

interface AuroraStreak {
  lane: number; // -0.9..0.9 across beam
  widthFrac: number;
  color: string;
  speed: number;
  phase: number;
  alpha: number;
}

interface PrismSparkle {
  u: number;
  lane: number;
  speed: number;
  size: number;
  color: string;
  phase: number;
  isStar: boolean;
}

interface ImpactMote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  life: number;
  maxLife: number;
  isStar: boolean;
}

const PRISM_COLORS = [
  '#4dff9a', // aurora emerald green
  '#38e4ff', // electric ice cyan
  '#7c62ff', // luminous violet
  '#f462ff', // bright magenta-pink
  '#fff066', // soft prism gold
  '#448cff', // clear sky-cobalt
];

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

function measurePokemonSprite(img: HTMLImageElement): SpriteMetrics {
  const naturalW = Math.max(1, img.naturalWidth || 256);
  const naturalH = Math.max(1, img.naturalHeight || 256);
  let visWidthFrac = 0.8;
  let visHeightFrac = 0.8;
  let visCenterXFrac = 0.5;
  let visCenterYFrac = 0.5;
  let mouthOffsetXNorm = -0.3;
  let mouthOffsetYNorm = -0.14;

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

        // Locate front face/mouth band (20%–48% from top)
        const bandTop = Math.max(minY, Math.floor(minY + boxH * 0.2));
        const bandBot = Math.min(maxY, Math.ceil(minY + boxH * 0.48));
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
          mouthOffsetXNorm = clamp((sumFrontX / count - centerX) / boxW, -0.44, -0.14);
          mouthOffsetYNorm = clamp((sumFrontY / count - centerY) / boxH, -0.26, 0.04);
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

function createSoftGlow(stops: Array<[number, string]>, size = 64): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const gctx = c.getContext('2d');
  if (!gctx) return c;
  const h = size * 0.5;
  const g = gctx.createRadialGradient(h, h, 0, h, h, h);
  for (const [offset, color] of stops) {
    g.addColorStop(offset, color);
  }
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
  // Dramatic sweeping top-to-bottom diagonal Aurora Beam hitting the bottom enemy
  const fromLeft = Math.random() < 0.55;
  const srcNormX = fromLeft ? 0.18 + Math.random() * 0.1 : 0.72 + Math.random() * 0.1;
  const srcNormY = 0.2 + Math.random() * 0.09;
  const destNormX = fromLeft ? 0.78 + Math.random() * 0.14 : 0.08 + Math.random() * 0.14;
  const destNormY = 0.88 + Math.random() * 0.09;
  return { srcNormX, srcNormY, destNormX, destNormY };
}

/** Smooth parabolic/rounded beam radius flare (Dewgong anime dome shape!) */
function beamRadiusAt(u: number, nearR: number, farR: number): number {
  return lerp(nearR, farR, Math.pow(clamp01(u), 0.76));
}

/**
 * Traces the smooth rounded-dome Aurora Beam envelope with a clean semicircular origin cap
 * right at x = 0 (zero flat vertical edge at the Pokémon's mouth!).
 */
function traceAuroraEnvelope(
  ctx: CanvasRenderingContext2D,
  beamEndLen: number,
  beamMaxLen: number,
  nearR: number,
  farR: number,
  time: number,
  steps = 40
): void {
  const len = Math.max(nearR * 1.4, beamEndLen);
  const xs: number[] = [];
  const rs: number[] = [];

  for (let i = 0; i <= steps; i++) {
    const s = i / steps;
    const x = s * len;
    const u = x / Math.max(1, beamMaxLen);
    const shimmer = 1.0 + 0.032 * Math.sin(u * 14.0 - time * 30.0) * smoothstep(0.0, 0.15, s);
    const tipPinch = beamEndLen < beamMaxLen * 0.96 ? 1.0 - smoothstep(0.84, 1.0, s) * 0.42 : 1.0;
    xs.push(x);
    rs.push(beamRadiusAt(u, nearR, farR) * shimmer * tipPinch);
  }

  ctx.beginPath();
  // Smooth semicircular cap at the Pokémon's mouth
  ctx.arc(0, 0, Math.max(3, nearR), Math.PI * 0.5, Math.PI * 1.5, false);
  for (let i = 0; i <= steps; i++) {
    ctx.lineTo(xs[i], -rs[i]);
  }
  const endR = rs[steps];
  ctx.quadraticCurveTo(len + endR * 0.52, 0, xs[steps], endR);
  for (let i = steps; i >= 0; i--) {
    ctx.lineTo(xs[i], rs[i]);
  }
  ctx.closePath();
}

/** Crisp 4-point prismatic diamond sparkle star */
function drawPrismStar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  color: string,
  alpha: number
): void {
  if (alpha <= 0.03 || r < 1.2) return;
  const inner = r * 0.2;
  ctx.save();
  ctx.translate(x, y);
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.quadraticCurveTo(inner * 0.4, -inner * 0.4, r, 0);
  ctx.quadraticCurveTo(inner * 0.4, inner * 0.4, 0, r);
  ctx.quadraticCurveTo(-inner * 0.4, inner * 0.4, -r, 0);
  ctx.quadraticCurveTo(-inner * 0.4, -inner * 0.4, 0, -r);
  ctx.closePath();
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = color;
  ctx.shadowBlur = Math.max(5, r * 0.85);
  ctx.fill();
  ctx.restore();
}

export const AuroraBeamCanvasOverlay: React.FC<AuroraBeamCanvasOverlayProps> = ({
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

  // Load puzzle Pokémon artwork (defaulting to Dewgong #87, fallback Frosmoth #873)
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
        : DEWGONG_ID;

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
          resolvedId !== DEWGONG_ID ? DEWGONG_ID : AURORA_FALLBACK_ID;
        void preloadSingleImageAsync(getPokemonArtworkUrl(firstFallbackId), 3000).then((fb) => {
          if (fb) {
            applyImg(fb, false);
          } else if (!cancelled && firstFallbackId !== AURORA_FALLBACK_ID) {
            void preloadSingleImageAsync(getPokemonArtworkUrl(AURORA_FALLBACK_ID), 2500).then(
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
      emeraldGlow: createSoftGlow(
        [
          [0.0, 'rgba(235, 255, 245, 0.96)'],
          [0.35, 'rgba(72, 255, 158, 0.68)'],
          [0.72, 'rgba(28, 210, 145, 0.16)'],
          [1.0, 'rgba(0, 0, 0, 0)'],
        ],
        84
      ),
      violetGlow: createSoftGlow(
        [
          [0.0, 'rgba(255, 240, 255, 0.96)'],
          [0.35, 'rgba(210, 96, 255, 0.66)'],
          [0.72, 'rgba(98, 74, 255, 0.16)'],
          [1.0, 'rgba(0, 0, 0, 0)'],
        ],
        84
      ),
      whiteCore: createSoftGlow(
        [
          [0.0, 'rgba(255, 255, 255, 1)'],
          [0.45, 'rgba(240, 252, 255, 0.92)'],
          [0.78, 'rgba(130, 248, 255, 0.22)'],
          [1.0, 'rgba(0, 0, 0, 0)'],
        ],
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

    const CHARGE_COUNT = 30;
    const STREAK_COUNT = 16;
    const SPARKLE_COUNT = 34;

    const chargePoints: ChargePoint[] = Array.from({ length: CHARGE_COUNT }, (_, i) => ({
      angle: (i / CHARGE_COUNT) * Math.PI * 2 + Math.random() * 0.2,
      dist: 0.22 + Math.random() * 0.85,
      speed: 2.3 + Math.random() * 1.6,
      size: 2.2 + Math.random() * 3.0,
      hueIdx: i % PRISM_COLORS.length,
    }));

    // Iridescent longitudinal streaks inside the Dewgong-style flaring beam
    const streaks: AuroraStreak[] = Array.from({ length: STREAK_COUNT }, (_, i) => {
      const frac = i / (STREAK_COUNT - 1);
      const lane = (frac - 0.5) * 1.72;
      const palette = ['#7b5cff', '#38d8ff', '#e85dff', '#3c80ff', '#4dff9a', '#b678ff'];
      return {
        lane,
        widthFrac: 0.16 + (i % 4) * 0.055,
        color: palette[i % palette.length],
        speed: 14 + (i % 5) * 5,
        phase: i * 1.38,
        alpha: 0.62 + (i % 3) * 0.12,
      };
    });

    // 5 Frosmoth-style braided rainbow helical strands weaving along the beam axis
    const helixStrands = [
      { color: '#4dff88', phase: 0.0, amp: 0.72, freq: 11.5, width: 0.13 },
      { color: '#fff05c', phase: 1.25, amp: 0.62, freq: 12.2, width: 0.11 },
      { color: '#ff5cd6', phase: 2.51, amp: 0.74, freq: 10.8, width: 0.13 },
      { color: '#38e8ff', phase: 3.77, amp: 0.68, freq: 12.8, width: 0.12 },
      { color: '#8e68ff', phase: 5.02, amp: 0.76, freq: 11.2, width: 0.13 },
    ];

    const sparkles: PrismSparkle[] = Array.from({ length: SPARKLE_COUNT }, (_, i) => ({
      u: Math.random(),
      lane: (Math.random() - 0.5) * 2.5,
      speed: 1.1 + Math.random() * 1.6,
      size: 4 + Math.random() * 8.5,
      color: PRISM_COLORS[i % PRISM_COLORS.length],
      phase: Math.random() * Math.PI * 2,
      isStar: i % 2 === 0,
    }));

    const impactMotes: ImpactMote[] = [];
    const spawnImpactMote = (hx: number, hy: number, scale: number) => {
      if (impactMotes.length >= 64) impactMotes.shift();
      const ang = Math.random() * Math.PI * 2;
      const spd = (90 + Math.random() * 290) * (scale / 135);
      impactMotes.push({
        x: hx + (Math.random() - 0.5) * 24,
        y: hy + (Math.random() - 0.5) * 24,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        size: (3.5 + Math.random() * 7.5) * (scale / 135),
        color: PRISM_COLORS[Math.floor(Math.random() * PRISM_COLORS.length)],
        life: 0,
        maxLife: 0.22 + Math.random() * 0.26,
        isStar: Math.random() < 0.55,
      });
    };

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
      impactMotes.length = 0;
      for (let i = 0; i < CHARGE_COUNT; i++) {
        chargePoints[i].angle = Math.random() * Math.PI * 2;
        chargePoints[i].dist = 0.22 + Math.random() * 0.88;
      }
      for (let i = 0; i < SPARKLE_COUNT; i++) {
        sparkles[i].u = Math.random() * 0.85;
      }
      if (playingRef.current && rafId === 0) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };
    resetFnRef.current = reset;

    const drawFrame = (nowMs: number) => {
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

      // Snappy 1.0s Aurora Beam timeline
      const pokeAlpha = smoothstep(0.0, 0.07, p) * (1.0 - smoothstep(0.86, 1.0, p));
      const gatherAlpha = p < 0.2 ? smoothstep(0.0, 0.05, p) * (1.0 - smoothstep(0.12, 0.2, p)) : 0;
      const orbAlpha =
        p < 0.18
          ? smoothstep(0.02, 0.17, p)
          : p < 0.8
            ? 0.94 + 0.06 * Math.sin(continuousTime * 44.0)
            : 1.0 - smoothstep(0.8, 0.97, p);
      const fireFlash =
        p >= 0.16 && p < 0.32 ? Math.exp(-(p - 0.16) * 18.0) * smoothstep(0.16, 0.19, p) : 0;
      const beamReach =
        p < 0.17
          ? 0
          : p < 0.34
            ? Math.pow(smoothstep(0.17, 0.34, p), 0.58)
            : 1.0;
      const beamAlpha =
        p < 0.17
          ? 0
          : p < 0.24
            ? smoothstep(0.17, 0.24, p)
            : p < 0.8
              ? 0.96 + 0.04 * Math.sin(continuousTime * 46.0)
              : 1.0 - smoothstep(0.8, 0.97, p);

      // Measure & scale Pokémon artwork cleanly across mobile & desktop
      const minDim = Math.min(width, height);
      const metrics = spriteRef.current;
      const targetVisH = clamp(minDim * 0.28, 70, 236);
      let drawW = targetVisH;
      let drawH = targetVisH;
      let visW = targetVisH;
      let visH = targetVisH;

      if (metrics) {
        const asp = metrics.naturalW / metrics.naturalH;
        drawH = targetVisH / metrics.visHeightFrac;
        drawW = drawH * asp;
        const maxVisW = Math.min(width * 0.36, targetVisH * 1.9);
        if (drawW * metrics.visWidthFrac > maxVisW) {
          const k = maxVisW / (drawW * metrics.visWidthFrac);
          drawW *= k;
          drawH *= k;
        }
        visW = drawW * metrics.visWidthFrac;
        visH = drawH * metrics.visHeightFrac;
      }

      const pokeScale = clamp((visW + visH) * 0.5, 62, 248);
      const padX = clamp(visW * 0.52, 32, width * 0.24);
      const padY = clamp(visH * 0.46, 28, height * 0.24);
      const pokeX = clamp(endpoints.srcNormX * width, padX, width - padX);
      const pokeY = clamp(endpoints.srcNormY * height, padY, height * 0.36);
      const destX = endpoints.destNormX * width;
      const destY = endpoints.destNormY * height;

      const roughDx = destX - pokeX;
      const roughDy = destY - pokeY;
      const roughLen = Math.max(1, Math.hypot(roughDx, roughDy));
      const roughUx = roughDx / roughLen;
      const roughUy = roughDy / roughLen;
      // PokeAPI artwork faces LEFT natively -> flipX = -1 mirrors it to face RIGHT toward destination
      const facingRight = roughUx >= 0;
      const flipX = facingRight ? -1 : 1;

      const recoil = (fireFlash * 0.065 + beamAlpha * 0.025) * pokeScale;
      const pokeDrawX = pokeX - roughUx * recoil;
      const pokeDrawY = Math.max(padY * 0.8, pokeY - roughUy * recoil);
      const leanAngle = facingRight ? 0.2 : -0.2;
      const breathe = 1.0 + Math.sin(continuousTime * 16.0) * 0.016 + fireFlash * 0.04;

      // Exact transformed mouth anchor locked directly to the Pokémon sprite
      const localMouthX = (metrics ? metrics.mouthOffsetXNorm : -0.3) * visW;
      const localMouthY = (metrics ? metrics.mouthOffsetYNorm : -0.14) * visH;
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

      const ox = mouthX + ux * (pokeScale * 0.05);
      const oy = mouthY + uy * (pokeScale * 0.05);

      const beamMaxLen = rayLen + pokeScale * 0.2;
      const beamEndLen = beamMaxLen * beamReach;

      // Iconic rounded-dome Dewgong flare mixed with sleek prismatic visibility
      const nearR = pokeScale * 0.14 * (0.72 + 0.28 * beamAlpha);
      const farR =
        nearR +
        Math.max(pokeScale * 0.85, Math.min(minDim * 0.26, beamMaxLen * 0.19)) *
          (0.72 + 0.28 * beamAlpha);

      // 1. Soft dual emerald + violet aurora aura behind Pokémon
      if (pokeAlpha > 0.01) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const auraR = pokeScale * (0.86 + orbAlpha * 0.34 + fireFlash * 0.28);
        ctx.globalAlpha = (0.2 + orbAlpha * 0.22) * pokeAlpha;
        ctx.drawImage(
          sprites.emeraldGlow,
          pokeDrawX - auraR * 1.06,
          pokeDrawY - auraR,
          auraR * 2,
          auraR * 2
        );
        ctx.globalAlpha = (0.16 + orbAlpha * 0.2) * pokeAlpha;
        ctx.drawImage(
          sprites.violetGlow,
          pokeDrawX - auraR * 0.94,
          pokeDrawY - auraR * 0.96,
          auraR * 1.9,
          auraR * 1.9
        );
        ctx.restore();
      }

      // 2. Render Pokémon sprite (always facing the attack destination!)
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

      // 3. Straight radial inward prismatic light points during charge (0..0.20s, zero spiral!)
      if (gatherAlpha > 0.01) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const pullSpan = pokeScale * 1.45;
        for (let i = 0; i < CHARGE_COUNT; i++) {
          const cp = chargePoints[i];
          cp.dist -= cp.speed * dt * (1.28 + (1.0 - cp.dist) * 2.4);
          if (cp.dist <= 0.04) {
            cp.dist = 0.72 + Math.random() * 0.38;
            cp.angle = Math.random() * Math.PI * 2;
          }
          const ca = Math.cos(cp.angle);
          const sa = Math.sin(cp.angle);
          const r = cp.dist * pullSpan;
          const sx = ox + ca * r;
          const sy = oy + sa * r;
          const a =
            gatherAlpha *
            smoothstep(0.04, 0.22, cp.dist) *
            (1.0 - smoothstep(0.8, 1.08, cp.dist));
          if (a <= 0.02) continue;

          const col = PRISM_COLORS[cp.hueIdx];
          const tail = Math.min(r * 0.32, (8 + (1.0 - cp.dist) * 14) * (pokeScale / 135));
          ctx.beginPath();
          ctx.moveTo(sx + ca * tail, sy + sa * tail);
          ctx.lineTo(sx, sy);
          ctx.strokeStyle = col;
          ctx.globalAlpha = a * 0.78;
          ctx.lineWidth = Math.max(1.2, cp.size * 0.38 * (pokeScale / 135));
          ctx.lineCap = 'round';
          ctx.stroke();

          ctx.globalAlpha = a;
          ctx.beginPath();
          ctx.arc(sx, sy, Math.max(1.6, cp.size * 0.62 * (pokeScale / 135)), 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff';
          ctx.fill();
        }
        ctx.restore();
      }

      // 4. AURORA BEAM (Dewgong anime emerald-rimmed flaring dome + Frosmoth braided rainbow helix!)
      if (beamAlpha > 0.01 && beamReach > 0.02) {
        ctx.save();
        ctx.translate(ox, oy);
        ctx.rotate(beamAngle);

        // 4a. Sweeping translucent white wind-shock ribbons peeling off the beam (Dewgong ref!)
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (const side of [-1, 1] as const) {
          const wave = Math.sin(continuousTime * 18.0 + side * 1.4) * farR * 0.14;
          ctx.beginPath();
          ctx.moveTo(nearR * 0.6, side * nearR * 0.9);
          ctx.bezierCurveTo(
            beamEndLen * 0.22,
            side * farR * 0.95 + wave,
            beamEndLen * 0.56,
            side * farR * 1.55 - wave * 0.6,
            beamEndLen * 0.94,
            side * farR * 1.95
          );
          ctx.strokeStyle = `rgba(240, 255, 252, ${0.42 * beamAlpha})`;
          ctx.lineWidth = Math.max(2.5, pokeScale * 0.045);
          ctx.lineCap = 'round';
          ctx.shadowColor = 'rgba(120, 255, 200, 0.65)';
          ctx.shadowBlur = 10;
          ctx.stroke();
        }
        ctx.restore();

        // 4b. Signature luminous AURORA EMERALD-GREEN outer rim envelope (exact Dewgong ref!)
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 0.72 * beamAlpha;
        traceAuroraEnvelope(
          ctx,
          beamEndLen,
          beamMaxLen,
          nearR * 1.18,
          farR * 1.14,
          continuousTime,
          40
        );
        const outerGrad = ctx.createLinearGradient(0, -farR * 1.15, 0, farR * 1.15);
        outerGrad.addColorStop(0.0, 'rgba(66, 255, 148, 0.95)');
        outerGrad.addColorStop(0.22, 'rgba(110, 245, 255, 0.75)');
        outerGrad.addColorStop(0.5, 'rgba(235, 245, 255, 0.85)');
        outerGrad.addColorStop(0.78, 'rgba(110, 245, 255, 0.75)');
        outerGrad.addColorStop(1.0, 'rgba(66, 255, 148, 0.95)');
        ctx.fillStyle = outerGrad;
        ctx.shadowColor = 'rgba(56, 255, 145, 0.95)';
        ctx.shadowBlur = Math.max(14, pokeScale * 0.22);
        ctx.fill();
        ctx.restore();

        // 4c. Soft white-lilac main beam body clipped for rich iridescent aurora interior streaks
        ctx.save();
        traceAuroraEnvelope(
          ctx,
          beamEndLen,
          beamMaxLen,
          nearR * 1.0,
          farR * 1.0,
          continuousTime,
          44
        );
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 0.92 * beamAlpha;
        const bodyGrad = ctx.createLinearGradient(0, -farR, 0, farR);
        bodyGrad.addColorStop(0.0, '#b8ffe0');
        bodyGrad.addColorStop(0.2, '#b0c8ff');
        bodyGrad.addColorStop(0.5, '#ffffff');
        bodyGrad.addColorStop(0.8, '#e8b8ff');
        bodyGrad.addColorStop(1.0, '#b8ffe0');
        ctx.fillStyle = bodyGrad;
        ctx.fill();

        ctx.clip();

        // Iridescent racing longitudinal violet, magenta, cyan, blue & emerald ribbons (Dewgong ref!)
        for (let i = 0; i < STREAK_COUNT; i++) {
          const st = streaks[i];
          const shimmer = 0.65 + 0.35 * Math.sin(continuousTime * st.speed + st.phase);
          const nY = st.lane * nearR * 0.92;
          const fY = st.lane * farR * 0.95;
          const sway = Math.sin(continuousTime * 18.0 + st.phase) * farR * 0.08;
          const nHW = Math.max(1.5, nearR * st.widthFrac * 0.55);
          const fHW = farR * st.widthFrac * (0.75 + 0.3 * shimmer);

          ctx.beginPath();
          ctx.moveTo(0, nY - nHW);
          ctx.quadraticCurveTo(
            beamEndLen * 0.48,
            lerp(nY, fY, 0.48) + sway - lerp(nHW, fHW, 0.48),
            beamEndLen * 1.04,
            fY - fHW
          );
          ctx.lineTo(beamEndLen * 1.04, fY + fHW);
          ctx.quadraticCurveTo(
            beamEndLen * 0.48,
            lerp(nY, fY, 0.48) + sway + lerp(nHW, fHW, 0.48),
            0,
            nY + nHW
          );
          ctx.closePath();

          ctx.globalCompositeOperation = 'source-over';
          ctx.globalAlpha = st.alpha * shimmer * beamAlpha * 0.72;
          ctx.fillStyle = st.color;
          ctx.fill();
        }

        // 4d. 5 Intertwined braided rainbow helical strands (Frosmoth Scarlet/Violet ref!)
        const hSteps = 44;
        for (let h = 0; h < helixStrands.length; h++) {
          const hs = helixStrands[h];
          const strokeStrand = (col: string, wMul: number, alphaMul: number, blur: number) => {
            ctx.beginPath();
            for (let i = 0; i <= hSteps; i++) {
              const s = i / hSteps;
              const rx = s * beamEndLen;
              const u = rx / Math.max(1, beamMaxLen);
              const lr = beamRadiusAt(u, nearR, farR);
              const ry =
                Math.sin(u * hs.freq - continuousTime * 28.0 + hs.phase) * lr * hs.amp;
              if (i === 0) ctx.moveTo(rx, ry);
              else ctx.lineTo(rx, ry);
            }
            ctx.strokeStyle = col;
            ctx.globalAlpha = alphaMul * beamAlpha;
            ctx.lineWidth = Math.max(2.0, lerp(nearR, farR, 0.45) * hs.width * wMul);
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.shadowColor = hs.color;
            ctx.shadowBlur = blur;
            ctx.stroke();
          };

          ctx.globalCompositeOperation = 'source-over';
          strokeStrand(hs.color, 1.35, 0.82, 8);
          ctx.globalCompositeOperation = 'lighter';
          strokeStrand('#ffffff', 0.48, 0.78, 4);
        }

        // 4e. Blazing pure-white central energy core spine
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.88 * beamAlpha;
        traceAuroraEnvelope(
          ctx,
          beamEndLen,
          beamMaxLen,
          nearR * 0.44,
          farR * 0.36,
          continuousTime * 1.2,
          36
        );
        ctx.fillStyle = '#ffffff';
        ctx.shadowColor = 'rgba(215, 245, 255, 0.95)';
        ctx.shadowBlur = Math.max(10, pokeScale * 0.14);
        ctx.fill();

        ctx.restore(); // end clip

        // 4f. Crisp glowing white-emerald rim highlight wrapping the rounded dome outline
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.78 * beamAlpha;
        traceAuroraEnvelope(
          ctx,
          beamEndLen,
          beamMaxLen,
          nearR * 1.02,
          farR * 1.02,
          continuousTime,
          40
        );
        ctx.strokeStyle = '#9effd0';
        ctx.lineWidth = Math.max(2.0, nearR * 0.18);
        ctx.shadowColor = '#3eff98';
        ctx.shadowBlur = 12;
        ctx.stroke();
        ctx.restore();

        // 4g. Floating rainbow prism sparkles & diamond stars streaming along the beam
        for (let i = 0; i < SPARKLE_COUNT; i++) {
          const sp = sparkles[i];
          sp.u += sp.speed * dt;
          if (sp.u > 1.02) {
            sp.u = 0.04 + Math.random() * 0.14;
            sp.lane = (Math.random() - 0.5) * 2.5;
          }
          if (sp.u > beamReach) continue;

          const sx = sp.u * beamMaxLen;
          const lr = beamRadiusAt(sp.u, nearR, farR);
          const sy =
            sp.lane * lr + Math.sin(continuousTime * 12.0 + sp.phase) * lr * 0.08;
          const twinkle = 0.35 + 0.65 * Math.pow(Math.sin(continuousTime * 20.0 + sp.phase) * 0.5 + 0.5, 2);
          const sz = sp.size * (0.6 + sp.u * 0.65) * (pokeScale / 135);
          const fade = smoothstep(0.03, 0.14, sp.u) * beamAlpha * twinkle;

          if (sp.isStar) {
            drawPrismStar(ctx, sx, sy, sz, sp.color, fade);
          } else {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.globalAlpha = fade * 0.9;
            ctx.beginPath();
            ctx.arc(sx, sy, Math.max(1.5, sz * 0.38), 0, Math.PI * 2);
            ctx.fillStyle = sp.color;
            ctx.shadowColor = sp.color;
            ctx.shadowBlur = 6;
            ctx.fill();
            ctx.restore();
          }
        }

        ctx.restore(); // end beam transform
      }

      // 5. Prismatic emerald-violet-white crystalline burst at the mouth source (ox, oy)
      if (orbAlpha > 0.02) {
        const pulse = 1.0 + 0.09 * Math.sin(continuousTime * 46.0);
        const orbR = pokeScale * (0.14 + 0.14 * orbAlpha + fireFlash * 0.14) * pulse;

        ctx.save();
        ctx.translate(ox, oy);
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.7 * orbAlpha;
        ctx.drawImage(sprites.emeraldGlow, -orbR * 2.1, -orbR * 2.1, orbR * 4.2, orbR * 4.2);
        ctx.globalAlpha = 0.52 * orbAlpha;
        ctx.drawImage(sprites.violetGlow, -orbR * 1.6, -orbR * 1.6, orbR * 3.2, orbR * 3.2);
        ctx.globalAlpha = Math.min(1, orbAlpha);
        ctx.drawImage(sprites.whiteCore, -orbR * 1.15, -orbR * 1.15, orbR * 2.3, orbR * 2.3);
        ctx.restore();

        // Crisp mini rainbow diamond sparkles around the source orb (Frosmoth ref!)
        for (let k = 0; k < 6; k++) {
          const a = continuousTime * 3.8 + (k * Math.PI * 2) / 6;
          const rr = orbR * (1.15 + 0.25 * Math.sin(continuousTime * 22.0 + k * 2.1));
          drawPrismStar(
            ctx,
            ox + Math.cos(a) * rr,
            oy + Math.sin(a) * rr,
            orbR * 0.42,
            PRISM_COLORS[k],
            orbAlpha * 0.85
          );
        }
      }

      // 6. Glittering multicolored rainbow impact burst at the bottom enemy destination!
      const hitAmt = smoothstep(0.68, 0.94, beamReach) * beamAlpha;
      if (hitAmt > 0.02) {
        if (dt > 0 && p < 0.82) {
          const count = Math.min(5, Math.max(1, Math.round(dt * 110)));
          for (let i = 0; i < count; i++) {
            spawnImpactMote(destX, destY, pokeScale);
          }
        }
        const impR = farR * (1.55 + 0.14 * Math.sin(continuousTime * 40.0));
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.62 * hitAmt;
        ctx.drawImage(sprites.violetGlow, destX - impR, destY - impR, impR * 2, impR * 2);
        ctx.globalAlpha = 0.55 * hitAmt;
        ctx.drawImage(sprites.emeraldGlow, destX - impR * 0.82, destY - impR * 0.82, impR * 1.64, impR * 1.64);
        ctx.globalAlpha = 0.85 * hitAmt;
        ctx.drawImage(sprites.whiteCore, destX - impR * 0.52, destY - impR * 0.52, impR * 1.04, impR * 1.04);
        ctx.restore();
      }

      // 7. Update & draw flying rainbow impact prism motes
      if (impactMotes.length > 0) {
        for (let i = impactMotes.length - 1; i >= 0; i--) {
          const m = impactMotes[i];
          m.life += dt;
          if (m.life >= m.maxLife) {
            impactMotes.splice(i, 1);
            continue;
          }
          const mu = m.life / m.maxLife;
          m.x += m.vx * dt;
          m.y += m.vy * dt;
          m.vx *= Math.pow(0.28, dt);
          m.vy *= Math.pow(0.28, dt);
          const fade = (1.0 - smoothstep(0.35, 1.0, mu)) * (1.0 - smoothstep(0.86, 1.0, p));
          if (fade <= 0.02) continue;

          if (m.isStar) {
            drawPrismStar(ctx, m.x, m.y, m.size * (1 - mu * 0.3), m.color, fade);
          } else {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.globalAlpha = fade;
            ctx.beginPath();
            ctx.arc(m.x, m.y, Math.max(1.5, m.size * 0.42), 0, Math.PI * 2);
            ctx.fillStyle = m.color;
            ctx.fill();
            ctx.restore();
          }
        }
      }

      // 8. Subtle iridescent mint-white launch flash
      if (fireFlash > 0.02) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = fireFlash * 0.13;
        ctx.fillStyle = '#e0fff6';
        ctx.fillRect(0, 0, width, height);
        ctx.restore();
      }

      ctx.restore();
      rafId = window.requestAnimationFrame(drawFrame);
    };

    if (playingRef.current) {
      lastMs = performance.now();
      rafId = window.requestAnimationFrame(drawFrame);
    }

    return () => {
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

export default AuroraBeamCanvasOverlay;
