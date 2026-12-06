import React, { useEffect, useRef } from 'react';
import { getPokemonArtworkUrl } from '../services/gameBackend';
import { getCachedPreloadedImage, preloadSingleImageAsync } from '../services/assetPreloader';
import { UNIFIED_ATTACK_DURATION } from './AttackClock';
import { resolveEffectivePokemonId } from './pokemonSpriteTexture';

/**
 * Shared 2D Canvas Conical Storm Vortex renderer used by the separate elemental
 * storm attack components (`HurricaneAttack`, `FairyStormAttack`, `FireStormAttack`,
 * `IceStormAttack`, `LeafStormAttack`, `WaterStormAttack`).
 */
export interface StormMistPalette {
  hi: string;
  mid: string;
  edge: string;
}

export type StormDebrisShape =
  | 'leaf'
  | 'sparkle'
  | 'ember'
  | 'crystal'
  | 'dense_leaf'
  | 'droplet';

export interface ConicalStormTheme {
  cacheKey: string;
  defaultPokemonId: number;
  fallbackPokemonId: number;
  mistPalettes: [StormMistPalette, StormMistPalette, StormMistPalette];
  bodyStops: [string, string, string, string];
  bodyAlphas: [number, number, number, number];
  frontBrightRibbon: string;
  frontSoftRibbon: string;
  backRibbon: string;
  additiveFront: boolean;
  haloStops: [string, string, string];
  collarStops: [string, string, string];
  shearRing: string;
  debrisShape: StormDebrisShape;
  debrisCount: number;
  debrisColors: string[];
  spinBoost: number;
}

export interface StormOverlayProps {
  trigger: number;
  playing: boolean;
  onDone: () => void;
  pokemonId?: number;
}

interface ConicalStormBaseProps extends StormOverlayProps {
  theme: ConicalStormTheme;
}

interface SpriteMetrics {
  img: HTMLImageElement;
  naturalW: number;
  naturalH: number;
  visWidthFrac: number;
  visHeightFrac: number;
  visCenterXFrac: number;
  visCenterYFrac: number;
}

interface FunnelSlice {
  s: number;
  phase: number;
  rotSpeed: number;
  wobble: number;
  sizeMul: number;
  toneIdx: number;
  alpha: number;
}

interface WindBand {
  s0: number;
  sRise: number;
  turns: number;
  theta0: number;
  speed: number;
  radiusOffset: number;
  widthFrac: number;
  alpha: number;
  isBright: boolean;
}

interface CrownPuff {
  angle: number;
  distFrac: number;
  yOffset: number;
  sizeMul: number;
  rot0: number;
  rotSpeed: number;
  toneIdx: number;
}

interface WindDebris {
  s0: number;
  theta0: number;
  speedMul: number;
  radiusMul: number;
  size: number;
  subKind: number;
  tint: string;
}

const FUNNEL_SLICE_COUNT = 34;
const WIND_BAND_COUNT = 22;
const CROWN_PUFF_COUNT = 14;

interface StormAssetCacheEntry {
  mistSprites: HTMLCanvasElement[];
  haloSprite: HTMLCanvasElement;
  collarSprite: HTMLCanvasElement;
}

const spriteMetricsCache = new WeakMap<HTMLImageElement, SpriteMetrics>();
const stormAssetsCache = new Map<string, StormAssetCacheEntry>();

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

function buildRadialSprite(
  size: number,
  stops: Array<[number, string]>
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const gctx = c.getContext('2d');
  if (!gctx) return c;
  const h = size * 0.5;
  const g = gctx.createRadialGradient(h, h, h * 0.08, h, h, h);
  for (let i = 0; i < stops.length; i++) {
    g.addColorStop(stops[i][0], stops[i][1]);
  }
  gctx.fillStyle = g;
  gctx.fillRect(0, 0, size, size);
  return c;
}

function getStormAssets(theme: ConicalStormTheme): StormAssetCacheEntry | null {
  if (typeof document === 'undefined') return null;
  const existing = stormAssetsCache.get(theme.cacheKey);
  if (existing) return existing;

  const puffs = [
    { x: 0.0, y: 0.0, rx: 0.44, ry: 0.28 },
    { x: -0.19, y: -0.04, rx: 0.28, ry: 0.20 },
    { x: 0.20, y: 0.03, rx: 0.27, ry: 0.19 },
    { x: -0.08, y: 0.08, rx: 0.26, ry: 0.17 },
    { x: 0.10, y: -0.07, rx: 0.25, ry: 0.16 },
  ];

  const mistSprites = theme.mistPalettes.map((pal) => {
    const w = 180;
    const h = 110;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    if (!ctx) return c;

    for (let i = 0; i < puffs.length; i++) {
      const p = puffs[i];
      ctx.save();
      ctx.translate(cx + p.x * w, cy + p.y * h);
      ctx.scale(1, p.ry / p.rx);
      const r = p.rx * w;
      const g = ctx.createRadialGradient(-r * 0.22, -r * 0.18, r * 0.05, 0, 0, r);
      g.addColorStop(0, pal.hi);
      g.addColorStop(0.55, pal.mid);
      g.addColorStop(1, pal.edge);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    return c;
  });

  const haloSprite = buildRadialSprite(128, [
    [0, `${theme.haloStops[0]}1)`],
    [0.55, `${theme.haloStops[1]}0.455)`],
    [1, theme.haloStops[2]],
  ]);

  const collarSprite = buildRadialSprite(128, [
    [0, `${theme.collarStops[0]}1)`],
    [0.5, `${theme.collarStops[1]}0.55)`],
    [1, theme.collarStops[2]],
  ]);

  const entry: StormAssetCacheEntry = { mistSprites, haloSprite, collarSprite };
  stormAssetsCache.set(theme.cacheKey, entry);
  return entry;
}

export function prewarmConicalStormAssets(
  theme: ConicalStormTheme,
  pokemonId?: number
): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  const primaryId =
    pokemonId && Number(pokemonId) > 0
      ? resolveEffectivePokemonId(pokemonId)
      : theme.defaultPokemonId;
  getStormAssets(theme);
  return preloadSingleImageAsync(getPokemonArtworkUrl(primaryId), 2200).then((img) => {
    if (!img && primaryId !== theme.defaultPokemonId) {
      return preloadSingleImageAsync(getPokemonArtworkUrl(theme.defaultPokemonId), 1800).then(
        () => undefined
      );
    }
    return undefined;
  });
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
        visWidthFrac = clamp((maxX - minX + 1) / probe, 0.35, 1);
        visHeightFrac = clamp((maxY - minY + 1) / probe, 0.35, 1);
        visCenterXFrac = ((minX + maxX) * 0.5) / probe;
        visCenterYFrac = ((minY + maxY) * 0.5) / probe;
      }
    }
  } catch {
    // Keep default bounds
  }

  const res: SpriteMetrics = {
    img,
    naturalW,
    naturalH,
    visWidthFrac,
    visHeightFrac,
    visCenterXFrac,
    visCenterYFrac,
  };
  spriteMetricsCache.set(img, res);
  return res;
}

function buildFunnelSlices(spinBoost: number): FunnelSlice[] {
  const arr: FunnelSlice[] = [];
  for (let i = 0; i < FUNNEL_SLICE_COUNT; i++) {
    const s = i / (FUNNEL_SLICE_COUNT - 1);
    arr.push({
      s,
      phase: i * 0.85 + Math.random() * 1.4,
      rotSpeed: lerp(14, 5.5, s) * spinBoost * (0.9 + Math.random() * 0.2),
      wobble: 0.08 + (1 - s) * 0.1 + Math.random() * 0.08,
      sizeMul: 0.88 + Math.random() * 0.34,
      toneIdx: i % 3,
      alpha: lerp(0.58, 0.82, Math.pow(s, 0.55)),
    });
  }
  return arr;
}

function buildWindBands(spinBoost: number): WindBand[] {
  const arr: WindBand[] = [];
  for (let i = 0; i < WIND_BAND_COUNT; i++) {
    const isOuter = i >= 14;
    arr.push({
      s0: (i / WIND_BAND_COUNT) * 0.92 + Math.random() * 0.08,
      sRise: 0.28 + Math.random() * 0.36,
      turns: 0.65 + Math.random() * 0.55,
      theta0: (i / WIND_BAND_COUNT) * Math.PI * 2 + Math.random() * 0.9,
      speed: ((isOuter ? 6.8 : 10.5) + Math.random() * 4.5) * spinBoost,
      radiusOffset: isOuter ? 1.08 + Math.random() * 0.26 : 0.88 + Math.random() * 0.2,
      widthFrac: isOuter ? 0.0045 + Math.random() * 0.004 : 0.006 + Math.random() * 0.006,
      alpha: isOuter ? 0.36 + Math.random() * 0.26 : 0.50 + Math.random() * 0.34,
      isBright: i % 2 === 0,
    });
  }
  return arr;
}

function buildCrownPuffs(): CrownPuff[] {
  const arr: CrownPuff[] = [];
  for (let i = 0; i < CROWN_PUFF_COUNT; i++) {
    arr.push({
      angle: (i / CROWN_PUFF_COUNT) * Math.PI * 2 + Math.random() * 0.35,
      distFrac: 0.32 + Math.random() * 0.68,
      yOffset: (Math.random() - 0.45) * 0.09,
      sizeMul: 0.72 + Math.random() * 0.52,
      rot0: Math.random() * Math.PI * 2,
      rotSpeed: (i % 2 === 0 ? 1 : -1) * (0.45 + Math.random() * 0.65),
      toneIdx: i % 3,
    });
  }
  return arr;
}

function buildDebris(theme: ConicalStormTheme): WindDebris[] {
  const arr: WindDebris[] = [];
  for (let i = 0; i < theme.debrisCount; i++) {
    arr.push({
      s0: Math.random(),
      theta0: Math.random() * Math.PI * 2,
      speedMul: 0.8 + Math.random() * 0.65,
      radiusMul:
        theme.debrisShape === 'dense_leaf'
          ? 0.92 + Math.random() * 0.55
          : 1.0 + Math.random() * 0.44,
      size: 0.68 + Math.random() * 1.15,
      subKind: i % 3,
      tint: theme.debrisColors[i % theme.debrisColors.length],
    });
  }
  return arr;
}

function evalConicalFunnel(
  s: number,
  baseX: number,
  topX: number,
  bottomY: number,
  topY: number,
  minDim: number,
  t: number,
  swayPhase: number,
  widthScale: number
): { cx: number; cy: number; rx: number; ry: number } {
  const cy = lerp(bottomY, topY, s);
  const curveLean = lerp(baseX, topX, Math.pow(s, 0.85));
  const sway =
    Math.sin(s * 4.4 - t * 9.5 + swayPhase) * minDim * 0.045 * Math.sin(s * Math.PI) +
    Math.cos(s * 2.6 - t * 5.2 + swayPhase * 0.7) * minDim * 0.022 * (1 - s * 0.4);
  const cx = curveLean + sway;

  const coneTaper = Math.pow(s, 1.48);
  const crownFlare = Math.pow(smoothstep(0.68, 1.0, s), 1.8) * 0.16;
  const rx = minDim * (0.044 + coneTaper * 0.30 + crownFlare) * widthScale;
  const ry = rx * lerp(0.30, 0.24, s);

  return { cx, cy, rx, ry };
}

function drawDebrisParticle(
  ctx: CanvasRenderingContext2D,
  shape: StormDebrisShape,
  d: WindDebris,
  minDim: number,
  t: number
): void {
  ctx.fillStyle = d.tint;
  if (shape === 'sparkle') {
    if (d.subKind === 0) {
      const r = clamp(minDim * 0.015 * d.size, 4, 13);
      const pulse = 0.78 + 0.28 * Math.sin(t * 28 + d.theta0 * 3);
      const rr = r * pulse;
      const inner = rr * 0.28;
      ctx.beginPath();
      for (let p = 0; p < 8; p++) {
        const ang = (p * Math.PI) / 4;
        const rad = p % 2 === 0 ? rr : inner;
        if (p === 0) ctx.moveTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
        else ctx.lineTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
      }
      ctx.closePath();
      ctx.fill();
    } else if (d.subKind === 1) {
      const len = clamp(minDim * 0.014 * d.size, 4, 12);
      ctx.beginPath();
      ctx.ellipse(0, 0, len, len * 0.48, 0, 0, Math.PI * 2);
      ctx.fill();
    } else {
      const r = clamp(minDim * 0.0055 * d.size, 1.8, 5);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  if (shape === 'ember') {
    const len = clamp(minDim * (d.subKind === 0 ? 0.018 : 0.011) * d.size, 3.5, 14);
    ctx.beginPath();
    ctx.ellipse(0, 0, len, len * 0.34, 0, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (shape === 'crystal') {
    if (d.subKind === 0) {
      const len = clamp(minDim * 0.017 * d.size, 4.5, 14);
      const w = len * 0.42;
      ctx.beginPath();
      ctx.moveTo(len, 0);
      ctx.lineTo(0, w);
      ctx.lineTo(-len, 0);
      ctx.lineTo(0, -w);
      ctx.closePath();
      ctx.fill();
    } else if (d.subKind === 1) {
      const r = clamp(minDim * 0.012 * d.size, 3.5, 10);
      ctx.strokeStyle = d.tint;
      ctx.lineWidth = Math.max(1.1, r * 0.22);
      ctx.beginPath();
      for (let k = 0; k < 3; k++) {
        const ang = (k * Math.PI) / 3;
        ctx.moveTo(-Math.cos(ang) * r, -Math.sin(ang) * r);
        ctx.lineTo(Math.cos(ang) * r, Math.sin(ang) * r);
      }
      ctx.stroke();
    } else {
      const r = clamp(minDim * 0.005 * d.size, 1.6, 4.5);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  if (shape === 'dense_leaf') {
    const len = clamp(minDim * 0.021 * d.size, 6, 18);
    const w = len * 0.42;
    ctx.beginPath();
    ctx.moveTo(len, 0);
    ctx.quadraticCurveTo(0, w, -len, 0);
    ctx.quadraticCurveTo(0, -w, len, 0);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(235, 255, 210, 0.55)';
    ctx.lineWidth = Math.max(0.8, len * 0.09);
    ctx.beginPath();
    ctx.moveTo(-len * 0.72, 0);
    ctx.lineTo(len * 0.72, 0);
    ctx.stroke();
    return;
  }

  if (shape === 'droplet') {
    if (d.subKind === 0) {
      const r = clamp(minDim * 0.011 * d.size, 3.2, 9.5);
      ctx.fillStyle = 'rgba(148, 230, 255, 0.34)';
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = d.tint;
      ctx.lineWidth = Math.max(1.0, r * 0.2);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.beginPath();
      ctx.arc(-r * 0.32, -r * 0.32, r * 0.24, 0, Math.PI * 2);
      ctx.fill();
    } else if (d.subKind === 1) {
      const len = clamp(minDim * 0.015 * d.size, 4, 12);
      ctx.beginPath();
      ctx.moveTo(len, 0);
      ctx.quadraticCurveTo(0, len * 0.45, -len * 0.55, 0);
      ctx.quadraticCurveTo(0, -len * 0.45, len, 0);
      ctx.closePath();
      ctx.fill();
    } else {
      const r = clamp(minDim * 0.005 * d.size, 1.6, 4.5);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  if (d.subKind === 0) {
    const len = clamp(minDim * 0.014 * d.size, 4, 12);
    ctx.beginPath();
    ctx.ellipse(0, 0, len, len * 0.38, 0, 0, Math.PI * 2);
    ctx.fill();
  } else {
    const r = clamp(minDim * 0.0045 * d.size, 1.4, 4.2);
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
  }
}

export const ConicalStormBase: React.FC<ConicalStormBaseProps> = ({
  trigger,
  playing,
  onDone,
  pokemonId,
  theme,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const spriteRef = useRef<SpriteMetrics | null>(null);
  const playingRef = useRef(playing);
  const onDoneRef = useRef(onDone);
  const themeRef = useRef(theme);
  const resetRef = useRef<(() => void) | null>(null);

  playingRef.current = playing;
  onDoneRef.current = onDone;
  themeRef.current = theme;

  useEffect(() => {
    let cancelled = false;
    const applyImg = (img: HTMLImageElement) => {
      if (cancelled) return;
      spriteRef.current = measurePokemonSprite(img);
    };

    const resolvedId =
      pokemonId && Number(pokemonId) > 0
        ? resolveEffectivePokemonId(pokemonId)
        : theme.defaultPokemonId;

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
          resolvedId !== theme.defaultPokemonId ? theme.defaultPokemonId : theme.fallbackPokemonId;
        void preloadSingleImageAsync(getPokemonArtworkUrl(firstFallbackId), 3000).then((fb) => {
          if (fb) {
            applyImg(fb);
          } else if (!cancelled && firstFallbackId !== theme.fallbackPokemonId) {
            void preloadSingleImageAsync(
              getPokemonArtworkUrl(theme.fallbackPokemonId),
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
  }, [pokemonId, theme]);

  useEffect(() => {
    if (trigger > 0) {
      resetRef.current?.();
    }
  }, [trigger, theme]);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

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
    let hiddenStartedAt = 0;
    let finished = false;
    let fromLeft = true;
    let swayPhase = 0;
    let activeTheme = themeRef.current;
    let stormAssets = getStormAssets(activeTheme);
    let mistSprites = stormAssets ? stormAssets.mistSprites : [];
    let slices = buildFunnelSlices(activeTheme.spinBoost);
    let windBands = buildWindBands(activeTheme.spinBoost);
    let crownPuffs = buildCrownPuffs();
    let debris = buildDebris(activeTheme);

    const FUNNEL_STEPS = 22;
    const leftPtsX = new Float64Array(FUNNEL_STEPS + 1);
    const leftPtsY = new Float64Array(FUNNEL_STEPS + 1);
    const rightPtsX = new Float64Array(FUNNEL_STEPS + 1);
    const rightPtsY = new Float64Array(FUNNEL_STEPS + 1);

    const clearCanvas = () => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };

    const drawHelicalWindBands = (
      pass: 'back' | 'front',
      baseX: number,
      topX: number,
      bottomY: number,
      topY: number,
      minDim: number,
      t: number,
      dropProgress: number,
      widthScale: number,
      masterAlpha: number
    ) => {
      const steps = 18;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (pass === 'front' && activeTheme.additiveFront) {
        ctx.globalCompositeOperation = 'lighter';
      }

      const minVisibleS = 1 - dropProgress;
      for (let i = 0; i < windBands.length; i++) {
        const b = windBands[i];
        const sStart = ((b.s0 + t * b.sRise) % 1.02) - 0.04;
        const sSpan = 0.22;
        if (sStart + sSpan < minVisibleS) continue;

        let drawing = false;
        ctx.beginPath();

        for (let k = 0; k <= steps; k++) {
          const f = k / steps;
          const s = sStart + f * sSpan;
          if (s < minVisibleS || s > 1.02) {
            if (drawing) {
              ctx.stroke();
              ctx.beginPath();
              drawing = false;
            }
            continue;
          }

          const sc = clamp01(s);
          const fn = evalConicalFunnel(
            sc,
            baseX,
            topX,
            bottomY,
            topY,
            minDim,
            t,
            swayPhase,
            widthScale
          );
          const angBoost = lerp(1.55, 0.85, sc);
          const theta = b.theta0 + t * b.speed * angBoost + f * b.turns * Math.PI * 2;
          const sinT = Math.sin(theta);

          if ((pass === 'front') !== (sinT >= 0)) {
            if (drawing) {
              ctx.stroke();
              ctx.beginPath();
              drawing = false;
            }
            continue;
          }

          const x = fn.cx + Math.cos(theta) * fn.rx * b.radiusOffset;
          const y = fn.cy + sinT * fn.ry * b.radiusOffset;
          if (!drawing) {
            ctx.moveTo(x, y);
            drawing = true;
          } else {
            ctx.lineTo(x, y);
          }
        }

        if (drawing) {
          const midS = clamp01(sStart + sSpan * 0.5);
          const endEnv = smoothstep(0.0, 0.14, midS) * (1 - smoothstep(0.86, 1.0, midS));
          const passMul = pass === 'front' ? 1.0 : 0.36;
          const a = b.alpha * endEnv * passMul * masterAlpha;
          if (a > 0.01) {
            ctx.lineWidth = clamp(minDim * b.widthFrac * lerp(0.75, 1.55, midS), 1.1, 9.5);
            ctx.strokeStyle =
              pass === 'front'
                ? b.isBright
                  ? `${activeTheme.frontBrightRibbon}${a.toFixed(3)})`
                  : `${activeTheme.frontSoftRibbon}${(a * 0.9).toFixed(3)})`
                : `${activeTheme.backRibbon}${a.toFixed(3)})`;
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    };

    const renderFrame = (nowMs: number) => {
      rafId = null;
      if (!playingRef.current) {
        clearCanvas();
        return;
      }
      if (typeof document !== 'undefined' && document.hidden) {
        if (!hiddenStartedAt) hiddenStartedAt = nowMs;
        return;
      }

      const elapsed = (nowMs - startMs) * 0.001;
      if (elapsed >= UNIFIED_ATTACK_DURATION) {
        clearCanvas();
        if (!finished) {
          finished = true;
          onDoneRef.current();
        }
        return;
      }

      const t = clamp01(elapsed / UNIFIED_ATTACK_DURATION);
      const minDim = Math.min(width, height);

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const dropProgress = smoothstep(0.02, 0.28, t);
      const masterAlpha = smoothstep(0.0, 0.09, t) * (1 - smoothstep(0.76, 0.99, t));
      const widthScale =
        lerp(0.68, 1.04, smoothstep(0.04, 0.38, t)) *
        (1 + smoothstep(0.76, 0.99, t) * 0.16);

      const sweepDir = fromLeft ? 1 : -1;
      const topX = width * (0.5 + sweepDir * lerp(-0.08, 0.06, t));
      const baseX = width * (0.5 + sweepDir * lerp(-0.04, 0.09, t));
      const topY = height * 0.07;
      const bottomY = height * 0.96;
      const minVisibleS = 1 - dropProgress;

      // 1. Back helical wind ribbons
      drawHelicalWindBands('back', baseX, topX, bottomY, topY, minDim, t, dropProgress, widthScale, masterAlpha);

      // 2. Tapered cylindrical-lit funnel core silhouette
      if (dropProgress > 0.04) {
        for (let i = 0; i <= FUNNEL_STEPS; i++) {
          const s = lerp(minVisibleS, 1.0, i / FUNNEL_STEPS);
          const fn = evalConicalFunnel(s, baseX, topX, bottomY, topY, minDim, t, swayPhase, widthScale);
          leftPtsX[i] = fn.cx - fn.rx * 0.88;
          leftPtsY[i] = fn.cy;
          rightPtsX[i] = fn.cx + fn.rx * 0.88;
          rightPtsY[i] = fn.cy;
        }
        ctx.save();
        ctx.beginPath();
        for (let i = 0; i <= FUNNEL_STEPS; i++) {
          if (i === 0) ctx.moveTo(leftPtsX[i], leftPtsY[i]);
          else ctx.lineTo(leftPtsX[i], leftPtsY[i]);
        }
        for (let i = FUNNEL_STEPS; i >= 0; i--) {
          ctx.lineTo(rightPtsX[i], rightPtsY[i]);
        }
        ctx.closePath();

        const midFn = evalConicalFunnel(0.55, baseX, topX, bottomY, topY, minDim, t, swayPhase, widthScale);
        const bodyGrad = ctx.createLinearGradient(midFn.cx - midFn.rx * 1.15, 0, midFn.cx + midFn.rx * 1.15, 0);
        bodyGrad.addColorStop(0, `${activeTheme.bodyStops[0]}${(activeTheme.bodyAlphas[0] * masterAlpha).toFixed(3)})`);
        bodyGrad.addColorStop(0.28, `${activeTheme.bodyStops[1]}${(activeTheme.bodyAlphas[1] * masterAlpha).toFixed(3)})`);
        bodyGrad.addColorStop(0.62, `${activeTheme.bodyStops[2]}${(activeTheme.bodyAlphas[2] * masterAlpha).toFixed(3)})`);
        bodyGrad.addColorStop(1, `${activeTheme.bodyStops[3]}${(activeTheme.bodyAlphas[3] * masterAlpha).toFixed(3)})`);
        ctx.fillStyle = bodyGrad;
        ctx.fill();
        ctx.restore();
      }

      // 3. Back volumetric mist slices
      if (mistSprites.length >= 3) {
        for (let i = 0; i < slices.length; i++) {
          const sl = slices[i];
          if (sl.toneIdx === 2 || sl.s < minVisibleS) continue;
          const fn = evalConicalFunnel(sl.s, baseX, topX, bottomY, topY, minDim, t, swayPhase, widthScale);
          const jitterX = Math.sin(t * sl.rotSpeed + sl.phase) * fn.rx * sl.wobble;
          const jitterY = Math.cos(t * sl.rotSpeed * 0.7 + sl.phase) * fn.ry * 0.25;
          const drawW = fn.rx * 2.42 * sl.sizeMul;
          const drawH = Math.max(minDim * 0.055, fn.rx * 0.88 * sl.sizeMul);
          const a = sl.alpha * smoothstep(minVisibleS, minVisibleS + 0.08, sl.s) * masterAlpha * 0.66;
          if (a <= 0.01) continue;

          ctx.save();
          ctx.globalAlpha = a;
          ctx.translate(fn.cx + jitterX, fn.cy + jitterY);
          ctx.rotate(Math.sin(t * 4 + sl.phase) * 0.14);
          ctx.drawImage(mistSprites[sl.toneIdx], -drawW * 0.5, -drawH * 0.5, drawW, drawH);
          ctx.restore();
        }
      }

      // 4. Pokémon suspended in the middle eye of the vortex
      const spriteAlpha = smoothstep(0.0, 0.10, t) * (1 - smoothstep(0.78, 0.98, t));
      const metrics = spriteRef.current;
      if (metrics && spriteAlpha > 0.01) {
        const eyeFn = evalConicalFunnel(0.56, baseX, topX, bottomY, topY, minDim, t, swayPhase, widthScale);
        const targetVisSize = clamp(minDim * 0.28, 92, 225);
        const aspect = metrics.naturalW / metrics.naturalH;
        let drawW = targetVisSize / metrics.visWidthFrac;
        let drawH = drawW / aspect;
        if (drawH * metrics.visHeightFrac > targetVisSize * 1.15) {
          drawH = (targetVisSize * 1.15) / metrics.visHeightFrac;
          drawW = drawH * aspect;
        }
        const px = eyeFn.cx + Math.cos(t * 12 + swayPhase) * minDim * 0.012;
        const py = eyeFn.cy + Math.sin(t * 18) * minDim * 0.016;
        const tilt = Math.sin(t * 10 + swayPhase) * 0.085;
        const sc = lerp(0.82, 1.0, smoothstep(0.0, 0.14, t));
        const flipX = sweepDir > 0 ? -1 : 1;

        const haloR = targetVisSize * 0.74;
        if (stormAssets?.haloSprite) {
          ctx.save();
          ctx.globalAlpha = 0.44 * spriteAlpha;
          ctx.drawImage(stormAssets.haloSprite, px - haloR, py - haloR, haloR * 2, haloR * 2);
          ctx.restore();
        }

        ctx.save();
        ctx.globalAlpha = spriteAlpha;
        ctx.translate(px, py);
        ctx.rotate(tilt);
        ctx.scale(flipX * sc, sc);
        ctx.drawImage(
          metrics.img,
          -metrics.visCenterXFrac * drawW,
          -metrics.visCenterYFrac * drawH,
          drawW,
          drawH
        );
        ctx.restore();
      }

      // 5. Front translucent mist wisps + wide top anvil crown
      if (mistSprites.length >= 3) {
        for (let i = 0; i < slices.length; i++) {
          const sl = slices[i];
          if (sl.toneIdx !== 2 || sl.s < minVisibleS) continue;
          const fn = evalConicalFunnel(sl.s, baseX, topX, bottomY, topY, minDim, t, swayPhase, widthScale);
          const jitterX = Math.sin(t * sl.rotSpeed + sl.phase) * fn.rx * sl.wobble;
          const jitterY = Math.cos(t * sl.rotSpeed * 0.7 + sl.phase) * fn.ry * 0.25;
          const drawW = fn.rx * 2.35 * sl.sizeMul;
          const drawH = Math.max(minDim * 0.048, fn.rx * 0.76 * sl.sizeMul);
          const eyeClear = lerp(0.38, 1.0, smoothstep(0.06, 0.24, Math.abs(sl.s - 0.56)));
          const a = sl.alpha * smoothstep(minVisibleS, minVisibleS + 0.08, sl.s) * masterAlpha * 0.52 * eyeClear;
          if (a <= 0.01) continue;

          ctx.save();
          if (activeTheme.additiveFront) ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = a;
          ctx.translate(fn.cx + jitterX, fn.cy + jitterY);
          ctx.rotate(Math.sin(t * 4 + sl.phase) * 0.14);
          ctx.drawImage(mistSprites[2], -drawW * 0.5, -drawH * 0.5, drawW, drawH);
          ctx.restore();
        }

        const crownFn = evalConicalFunnel(1.0, baseX, topX, bottomY, topY, minDim, t, swayPhase, widthScale);
        for (let i = 0; i < crownPuffs.length; i++) {
          const cp = crownPuffs[i];
          const ang = cp.angle + t * 2.2 * activeTheme.spinBoost;
          const cx = crownFn.cx + Math.cos(ang) * crownFn.rx * cp.distFrac * 1.12;
          const cy = crownFn.cy + Math.sin(ang) * crownFn.ry * cp.distFrac * 0.85 + cp.yOffset * height;
          const dw = crownFn.rx * 1.15 * cp.sizeMul;
          const dh = dw * 0.52;
          ctx.save();
          ctx.globalAlpha = masterAlpha * 0.62;
          ctx.translate(cx, cy);
          ctx.rotate(cp.rot0 + t * cp.rotSpeed);
          ctx.drawImage(mistSprites[cp.toneIdx], -dw * 0.5, -dh * 0.5, dw, dh);
          ctx.restore();
        }
      }

      // 6. Front helical wind ribbons wrapping across the funnel & Pokémon
      drawHelicalWindBands('front', baseX, topX, bottomY, topY, minDim, t, dropProgress, widthScale, masterAlpha);

      // 7. Ground mist collar & expanding wind-shear rings
      const groundEnv = smoothstep(0.22, 0.36, t) * (1 - smoothstep(0.76, 0.99, t));
      if (groundEnv > 0.01) {
        const tipFn = evalConicalFunnel(0.0, baseX, topX, bottomY, topY, minDim, t, swayPhase, widthScale);
        const collarR = minDim * (0.24 + 0.04 * Math.sin(t * 28));
        if (stormAssets?.collarSprite) {
          ctx.save();
          ctx.globalAlpha = 0.58 * groundEnv;
          ctx.translate(tipFn.cx, tipFn.cy);
          ctx.scale(1, 0.36);
          ctx.drawImage(stormAssets.collarSprite, -collarR, -collarR, collarR * 2, collarR * 2);
          ctx.restore();
        }

        for (let k = 0; k < 2; k++) {
          const ru = (t * 2.8 + k * 0.5) % 1;
          const rr = lerp(minDim * 0.05, minDim * 0.34, ru);
          ctx.strokeStyle = `${activeTheme.shearRing}${((1 - ru) * 0.58 * groundEnv).toFixed(3)})`;
          ctx.lineWidth = Math.max(1.2, minDim * 0.008 * (1 - ru * 0.5));
          ctx.beginPath();
          ctx.ellipse(tipFn.cx, tipFn.cy, rr, rr * 0.28, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      // 8. Theme-specific spiraling debris
      ctx.save();
      if (activeTheme.additiveFront) ctx.globalCompositeOperation = 'lighter';
      const climbRate = activeTheme.debrisShape === 'ember' ? 0.75 : 0.55;
      const rotRate = activeTheme.debrisShape === 'dense_leaf' ? 9 : 6;
      for (let i = 0; i < debris.length; i++) {
        const d = debris[i];
        const s = (d.s0 + t * climbRate) % 1;
        if (s < minVisibleS) continue;
        const fn = evalConicalFunnel(s, baseX, topX, bottomY, topY, minDim, t, swayPhase, widthScale);
        const theta = d.theta0 + t * 11.5 * activeTheme.spinBoost * d.speedMul * lerp(1.5, 0.85, s);
        const da = masterAlpha * (Math.sin(theta) >= 0 ? 1.0 : 0.4) * smoothstep(minVisibleS, minVisibleS + 0.1, s);
        if (da <= 0.02) continue;

        ctx.save();
        ctx.globalAlpha = da;
        ctx.translate(fn.cx + Math.cos(theta) * fn.rx * d.radiusMul, fn.cy + Math.sin(theta) * fn.ry * d.radiusMul);
        ctx.rotate(theta + t * rotRate);
        drawDebrisParticle(ctx, activeTheme.debrisShape, d, minDim, t);
        ctx.restore();
      }
      ctx.restore();

      rafId = window.requestAnimationFrame(renderFrame);
    };

    const startBurst = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      finished = false;
      hiddenStartedAt = 0;
      fromLeft = Math.random() < 0.5;
      swayPhase = Math.random() * Math.PI * 2;
      activeTheme = themeRef.current;
      stormAssets = getStormAssets(activeTheme);
      mistSprites = stormAssets ? stormAssets.mistSprites : [];
      slices = buildFunnelSlices(activeTheme.spinBoost);
      windBands = buildWindBands(activeTheme.spinBoost);
      crownPuffs = buildCrownPuffs();
      debris = buildDebris(activeTheme);
      startMs = performance.now();
      if (typeof document === 'undefined' || !document.hidden) {
        rafId = window.requestAnimationFrame(renderFrame);
      } else {
        hiddenStartedAt = startMs;
      }
    };

    const handleVisibility = () => {
      if (typeof document === 'undefined') return;
      const now = performance.now();
      if (document.hidden) {
        if (!hiddenStartedAt) hiddenStartedAt = now;
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        return;
      }
      if (hiddenStartedAt > 0) {
        startMs += Math.max(0, now - hiddenStartedAt);
        hiddenStartedAt = 0;
      }
      if (playingRef.current && !finished && rafId === null) {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    resetRef.current = startBurst;
    if (playingRef.current) startBurst();
    else clearCanvas();

    return () => {
      resetRef.current = null;
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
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
