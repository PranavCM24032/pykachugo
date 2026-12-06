import React, { useEffect, useRef } from 'react';
import { getPokemonArtworkUrl } from '../services/gameBackend';
import { getCachedPreloadedImage, preloadSingleImageAsync } from '../services/assetPreloader';
import { UNIFIED_ATTACK_DURATION } from './AttackClock';
import { resolveEffectivePokemonId } from './pokemonSpriteTexture';

/**
 * Smokescreen (#27 Normal) — Full-Screen Billowing Smoke Release
 * - Transparent 2D canvas overlay (`alpha: true`), unified 1.0s duration.
 * - Pokémon pops in near the top, releases a pressurized burst of smoke, and huge
 *   layered multi-tone charcoal/slate/ash smoke clouds rapidly engulf the entire
 *   screen before lifting cleanly back to transparent.
 */
export const KOFFING_ID = 109;
const SMOKE_FALLBACK_ID = 92; // Gastly fallback

const LAUNCH_PUFF_COUNT = 18;
const SCREEN_CLOUD_COUNT = 46;
const SOOT_SPECK_COUNT = 20;

export function prewarmSmokescreenAssets(pokemonId?: number): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  const primaryId =
    pokemonId && Number(pokemonId) > 0
      ? resolveEffectivePokemonId(pokemonId)
      : KOFFING_ID;
  getSmokePuffSprites();
  return preloadSingleImageAsync(getPokemonArtworkUrl(primaryId), 2200).then((img) => {
    if (!img && primaryId !== KOFFING_ID) {
      return preloadSingleImageAsync(getPokemonArtworkUrl(KOFFING_ID), 1800).then(() => undefined);
    }
    return undefined;
  });
}

export interface SmokescreenCanvasOverlayProps {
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

interface ScreenCloud {
  targetX: number; // 0..1 viewport X (with slight overscan)
  targetY: number; // 0..1 viewport Y (with slight overscan)
  delay: number;
  expandDur: number;
  sizeMul: number;
  rot0: number;
  rotSpeed: number;
  toneIdx: number; // 0: deep charcoal, 1: mid slate, 2: light ash crown
  driftX: number;
  driftY: number;
  alpha: number;
}

interface LaunchPuff {
  angle: number;
  speed: number;
  delay: number;
  sizeMul: number;
  rot0: number;
  rotSpeed: number;
  toneIdx: number;
}

interface SootSpeck {
  x0: number;
  y0: number;
  vx: number;
  vy: number;
  size: number;
  delay: number;
  isAsh: boolean;
}

const spriteMetricsCache = new WeakMap<HTMLImageElement, SpriteMetrics>();
let cachedPuffSprites: HTMLCanvasElement[] | null = null;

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

/**
 * Pre-bakes 3 volumetric multi-lobe anime smoke puff sprites (deep charcoal, mid slate,
 * lit smoky-ash highlight) so filling the whole screen stays locked at 60fps.
 */
function getSmokePuffSprites(): HTMLCanvasElement[] {
  if (typeof document === 'undefined') return [];
  if (cachedPuffSprites) return cachedPuffSprites;

  const palettes = [
    // 0: Deep obsidian-charcoal
    {
      hi: 'rgba(72, 68, 88, 0.96)',
      mid: 'rgba(28, 25, 38, 0.97)',
      dark: 'rgba(11, 10, 16, 0.95)',
      rim: 'rgba(128, 122, 148, 0.28)',
    },
    // 1: Rich mid slate-grey
    {
      hi: 'rgba(126, 122, 142, 0.94)',
      mid: 'rgba(60, 56, 74, 0.95)',
      dark: 'rgba(25, 22, 34, 0.90)',
      rim: 'rgba(182, 178, 200, 0.32)',
    },
    // 2: Billowing pale ash-grey crown (gives strong 3D cloud separation)
    {
      hi: 'rgba(196, 194, 210, 0.88)',
      mid: 'rgba(118, 114, 136, 0.84)',
      dark: 'rgba(52, 48, 66, 0.62)',
      rim: 'rgba(238, 236, 246, 0.38)',
    },
  ];

  const lobes = [
    { x: 0.0, y: 0.0, r: 0.34 },
    { x: -0.18, y: -0.10, r: 0.25 },
    { x: 0.17, y: -0.12, r: 0.24 },
    { x: -0.16, y: 0.14, r: 0.24 },
    { x: 0.18, y: 0.12, r: 0.25 },
    { x: 0.0, y: -0.20, r: 0.22 },
    { x: -0.24, y: 0.02, r: 0.19 },
    { x: 0.24, y: -0.01, r: 0.19 },
  ];

  cachedPuffSprites = palettes.map((pal) => {
    const size = 160;
    const half = size * 0.5;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');
    if (!ctx) return c;

    const outer = ctx.createRadialGradient(half, half, size * 0.12, half, half, half);
    outer.addColorStop(0, pal.mid);
    outer.addColorStop(0.68, pal.dark.replace(/0\.\d+\)$/, '0.36)'));
    outer.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = outer;
    ctx.beginPath();
    ctx.arc(half, half, half, 0, Math.PI * 2);
    ctx.fill();

    for (let i = 0; i < lobes.length; i++) {
      const l = lobes[i];
      const lx = half + l.x * size;
      const ly = half + l.y * size;
      const lr = l.r * size;
      const g = ctx.createRadialGradient(
        lx - lr * 0.32,
        ly - lr * 0.32,
        lr * 0.08,
        lx + lr * 0.1,
        ly + lr * 0.14,
        lr
      );
      g.addColorStop(0, pal.hi);
      g.addColorStop(0.55, pal.mid);
      g.addColorStop(0.88, pal.dark);
      g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(lx, ly, lr, 0, Math.PI * 2);
      ctx.fill();
    }

    const rimGrad = ctx.createRadialGradient(
      half - size * 0.14,
      half - size * 0.16,
      size * 0.02,
      half - size * 0.1,
      half - size * 0.1,
      size * 0.3
    );
    rimGrad.addColorStop(0, pal.rim);
    rimGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = rimGrad;
    ctx.beginPath();
    ctx.arc(half - size * 0.1, half - size * 0.1, size * 0.3, 0, Math.PI * 2);
    ctx.fill();

    return c;
  });

  return cachedPuffSprites;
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
  let mouthOffsetXNorm = -0.3;
  let mouthOffsetYNorm = -0.04;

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

        const y0 = Math.floor(minY + bh * 0.28);
        const y1 = Math.floor(minY + bh * 0.62);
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
          mouthOffsetXNorm = clamp((sumX / count - cx) / bw, -0.44, -0.18);
          mouthOffsetYNorm = clamp((sumY / count - cy) / bh, -0.24, 0.12);
        }
      }
    }
  } catch {
    // Keep defaults
  }

  const res: SpriteMetrics = {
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
  spriteMetricsCache.set(img, res);
  return res;
}

/**
 * Generates a jittered full-viewport cloud lattice (with edge overscan) whose delays ripple
 * outward from the Pokémon's release origin so the entire screen rapidly fills with smoke.
 */
function buildScreenClouds(originNormX: number, originNormY: number): ScreenCloud[] {
  const clouds: ScreenCloud[] = [];
  const cols = 7;
  const rows = 6;

  // Base 7x6 full-screen coverage grid with slight overscan (-0.06..1.06)
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const tx = -0.06 + (c / (cols - 1)) * 1.12 + (Math.random() - 0.5) * 0.11;
      const ty = -0.06 + (r / (rows - 1)) * 1.12 + (Math.random() - 0.5) * 0.11;
      const dist = Math.hypot(tx - originNormX, ty - originNormY);
      const toneRoll = Math.random();
      clouds.push({
        targetX: tx,
        targetY: ty,
        delay: 0.04 + clamp(dist * 0.22, 0, 0.28) + Math.random() * 0.04,
        expandDur: 0.24 + Math.random() * 0.10,
        sizeMul: 0.92 + Math.random() * 0.52,
        rot0: Math.random() * Math.PI * 2,
        rotSpeed: (Math.random() < 0.5 ? -1 : 1) * (0.35 + Math.random() * 0.75),
        toneIdx: toneRoll < 0.36 ? 0 : toneRoll < 0.74 ? 1 : 2,
        driftX: (tx - originNormX) * (0.04 + Math.random() * 0.05),
        driftY: (ty - originNormY) * (0.03 + Math.random() * 0.04) - 0.025,
        alpha: 0.86 + Math.random() * 0.14,
      });
    }
  }

  // Extra lush foreground highlight clouds for rich billowing depth
  const extras = Math.max(0, SCREEN_CLOUD_COUNT - clouds.length);
  for (let i = 0; i < extras; i++) {
    const tx = 0.12 + Math.random() * 0.76;
    const ty = 0.18 + Math.random() * 0.72;
    const dist = Math.hypot(tx - originNormX, ty - originNormY);
    clouds.push({
      targetX: tx,
      targetY: ty,
      delay: 0.12 + clamp(dist * 0.2, 0, 0.24),
      expandDur: 0.26,
      sizeMul: 1.15 + Math.random() * 0.45,
      rot0: Math.random() * Math.PI * 2,
      rotSpeed: (i % 2 === 0 ? 1 : -1) * (0.45 + Math.random() * 0.6),
      toneIdx: 2,
      driftX: (Math.random() - 0.5) * 0.08,
      driftY: -0.04 - Math.random() * 0.04,
      alpha: 0.72 + Math.random() * 0.2,
    });
  }

  // Sort dark/back clouds first, lighter highlight billows last
  clouds.sort((a, b) => a.toneIdx - b.toneIdx || a.delay - b.delay);
  return clouds;
}

function buildLaunchPuffs(): LaunchPuff[] {
  const arr: LaunchPuff[] = [];
  for (let i = 0; i < LAUNCH_PUFF_COUNT; i++) {
    arr.push({
      angle: (i / LAUNCH_PUFF_COUNT) * Math.PI * 2 + (Math.random() - 0.5) * 0.28,
      speed: 0.55 + Math.random() * 0.95,
      delay: 0.02 + Math.random() * 0.09,
      sizeMul: 0.75 + Math.random() * 0.55,
      rot0: Math.random() * Math.PI * 2,
      rotSpeed: (Math.random() < 0.5 ? -1 : 1) * (1.2 + Math.random() * 1.6),
      toneIdx: i % 3,
    });
  }
  return arr;
}

function buildSootSpecks(): SootSpeck[] {
  const arr: SootSpeck[] = [];
  for (let i = 0; i < SOOT_SPECK_COUNT; i++) {
    arr.push({
      x0: Math.random(),
      y0: Math.random(),
      vx: (Math.random() - 0.5) * 0.14,
      vy: 0.06 + Math.random() * 0.12,
      size: 0.7 + Math.random() * 1.1,
      delay: 0.08 + Math.random() * 0.25,
      isAsh: i % 2 === 0,
    });
  }
  return arr;
}

export const SmokescreenCanvasOverlay: React.FC<SmokescreenCanvasOverlayProps> = ({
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

  useEffect(() => {
    let cancelled = false;
    const applyImg = (img: HTMLImageElement) => {
      if (cancelled) return;
      spriteRef.current = measurePokemonSprite(img);
    };

    const resolvedId =
      pokemonId && Number(pokemonId) > 0
        ? resolveEffectivePokemonId(pokemonId)
        : KOFFING_ID;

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
        const firstFallbackId = resolvedId !== KOFFING_ID ? KOFFING_ID : SMOKE_FALLBACK_ID;
        void preloadSingleImageAsync(getPokemonArtworkUrl(firstFallbackId), 3000).then((fb) => {
          if (fb) {
            applyImg(fb);
          } else if (!cancelled && firstFallbackId !== SMOKE_FALLBACK_ID) {
            void preloadSingleImageAsync(getPokemonArtworkUrl(SMOKE_FALLBACK_ID), 2500).then(
              (fb2) => {
                if (fb2) applyImg(fb2);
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
      resetRef.current?.();
    }
  }, [trigger]);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    const puffSprites = getSmokePuffSprites();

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
    let originNormX = 0.5;
    let originNormY = 0.22;
    let facingRight = false;
    let screenClouds = buildScreenClouds(originNormX, originNormY);
    let launchPuffs = buildLaunchPuffs();
    let sootSpecks = buildSootSpecks();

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
      const maxDim = Math.max(width, height);

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const srcX = originNormX * width;
      const srcY = originNormY * height;
      const flipX = facingRight ? -1 : 1;

      const metrics = spriteRef.current;
      const targetVisSize = clamp(minDim * 0.25, 84, 200);
      let mouthX = srcX;
      let mouthY = srcY + minDim * 0.04;

      // Pokémon peeks in at the top to release the smoke, then disappears into the thick cloud
      const spriteAlpha = smoothstep(0.0, 0.05, t) * (1 - smoothstep(0.30, 0.54, t));
      if (metrics && spriteAlpha > 0.01) {
        const aspect = metrics.naturalW / metrics.naturalH;
        let drawW = targetVisSize / metrics.visWidthFrac;
        let drawH = drawW / aspect;
        if (drawH * metrics.visHeightFrac > targetVisSize * 1.15) {
          drawH = (targetVisSize * 1.15) / metrics.visHeightFrac;
          drawW = drawH * aspect;
        }
        const visW = drawW * metrics.visWidthFrac;
        const visH = drawH * metrics.visHeightFrac;
        const puffKick = Math.sin(clamp01(t / 0.18) * Math.PI) * 0.08;
        const scale = lerp(0.84, 1.0, smoothstep(0.0, 0.07, t)) + puffKick;

        mouthX = srcX + flipX * metrics.mouthOffsetXNorm * visW * scale;
        mouthY = srcY + metrics.mouthOffsetYNorm * visH * scale;

        ctx.save();
        ctx.globalAlpha = spriteAlpha;
        ctx.translate(srcX, srcY);
        ctx.scale(flipX * scale, scale);
        ctx.drawImage(
          metrics.img,
          -metrics.visCenterXFrac * drawW,
          -metrics.visCenterYFrac * drawH,
          drawW,
          drawH
        );
        ctx.restore();
      }

      // Master full-screen dissolve envelope (holds thick smoke cleanly from 0.28 -> 0.68, then clears)
      const clearFade = 1 - smoothstep(0.66, 0.995, t);

      // 1. Expanding pressurized smoke veil backing the billowing clouds so ZERO gaps show through
      const veilIn = smoothstep(0.08, 0.34, t);
      const veilAlpha = veilIn * clearFade * 0.88;
      if (veilAlpha > 0.01) {
        const veilR = lerp(minDim * 0.14, maxDim * 1.38, smoothstep(0.04, 0.38, t));
        const vg = ctx.createRadialGradient(mouthX, mouthY, 0, mouthX, mouthY, veilR);
        vg.addColorStop(0, `rgba(26, 24, 34, ${veilAlpha.toFixed(3)})`);
        vg.addColorStop(0.58, `rgba(38, 35, 48, ${(veilAlpha * 0.95).toFixed(3)})`);
        vg.addColorStop(0.88, `rgba(22, 20, 30, ${(veilAlpha * 0.85).toFixed(3)})`);
        vg.addColorStop(1, 'rgba(20, 18, 28, 0)');
        ctx.fillStyle = vg;
        ctx.fillRect(0, 0, width, height);
      }

      // 2. Pressurized whistle-release ring pulsing rapidly from the Pokémon's mouth (0.02–0.28s)
      if (t < 0.34) {
        for (let k = 0; k < 2; k++) {
          const ru = clamp01((t - (0.02 + k * 0.07)) / 0.24);
          if (ru <= 0 || ru >= 1) continue;
          const rr = lerp(minDim * 0.04, maxDim * 0.42, 1 - Math.pow(1 - ru, 2.2));
          const ra = (1 - ru) * 0.55;
          ctx.strokeStyle = `rgba(214, 210, 228, ${ra.toFixed(3)})`;
          ctx.lineWidth = Math.max(2, minDim * 0.016 * (1 - ru * 0.6));
          ctx.beginPath();
          ctx.arc(mouthX, mouthY, rr, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      if (puffSprites.length >= 3) {
        // 3. Initial rapid outward radial blast puffs from mouth during the whistle release
        if (t < 0.55) {
          for (let i = 0; i < launchPuffs.length; i++) {
            const lp = launchPuffs[i];
            const lu = clamp01((t - lp.delay) / 0.34);
            if (lu <= 0 || lu >= 1) continue;
            const ease = 1 - Math.pow(1 - lu, 2.0);
            const dist = maxDim * 0.45 * lp.speed * ease;
            const lx = mouthX + Math.cos(lp.angle) * dist;
            const ly = mouthY + Math.sin(lp.angle) * dist;
            const diam = lerp(minDim * 0.09, maxDim * 0.46, ease) * lp.sizeMul;
            const la = smoothstep(0.0, 0.14, lu) * (1 - smoothstep(0.55, 1.0, lu)) * 0.88;
            const sp = puffSprites[lp.toneIdx] || puffSprites[1];
            ctx.save();
            ctx.globalAlpha = la;
            ctx.translate(lx, ly);
            ctx.rotate(lp.rot0 + lu * lp.rotSpeed);
            ctx.drawImage(sp, -diam * 0.5, -diam * 0.5, diam, diam);
            ctx.restore();
          }
        }

        // 4. Full-screen thick rolling billowing smoke clouds engulfing every edge & corner
        const baseCellSize = Math.max(width / 3.4, height / 3.2);
        for (let i = 0; i < screenClouds.length; i++) {
          const cl = screenClouds[i];
          const cu = clamp01((t - cl.delay) / cl.expandDur);
          if (cu <= 0) continue;

          const swell = 1 - Math.pow(1 - cu, 2.3);
          const settleT = clamp01((t - cl.delay) / (1 - cl.delay));

          // Rush out from near the mouth toward final full-screen tile position
          const cx = lerp(mouthX, cl.targetX * width, Math.pow(swell, 0.72)) + cl.driftX * width * settleT;
          const cy = lerp(mouthY, cl.targetY * height, Math.pow(swell, 0.72)) + cl.driftY * height * settleT;
          const diam = baseCellSize * (0.35 + 1.08 * swell + 0.18 * settleT) * cl.sizeMul;

          // Stagger fade-out slightly by tone so light wisps linger softly as smoke clears
          const fadeStart = cl.toneIdx === 2 ? 0.68 : 0.62;
          const localFade = 1 - smoothstep(fadeStart, 0.995, t);
          const alpha = smoothstep(0.0, 0.22, cu) * localFade * cl.alpha;
          if (alpha <= 0.01) continue;

          const sp = puffSprites[cl.toneIdx] || puffSprites[0];
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.translate(cx, cy);
          ctx.rotate(cl.rot0 + settleT * cl.rotSpeed);
          ctx.drawImage(sp, -diam * 0.5, -diam * 0.5, diam, diam);
          ctx.restore();
        }
      }

      // 5. Subtle drifting ash & dark soot specks suspended inside the smoke
      for (let i = 0; i < sootSpecks.length; i++) {
        const sp = sootSpecks[i];
        const su = clamp01((t - sp.delay) / 0.78);
        if (su <= 0 || su >= 1) continue;
        const sx = (sp.x0 + sp.vx * su) * width;
        const sy = (sp.y0 + sp.vy * su) * height;
        const sr = clamp(minDim * 0.006 * sp.size, 1.5, 5);
        const sa = smoothstep(0.0, 0.18, su) * (1 - smoothstep(0.55, 1.0, su)) * clearFade;
        ctx.fillStyle = sp.isAsh
          ? `rgba(222, 218, 236, ${(sa * 0.55).toFixed(3)})`
          : `rgba(14, 12, 20, ${(sa * 0.65).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sx, sy, sr, 0, Math.PI * 2);
        ctx.fill();
      }

      rafId = window.requestAnimationFrame(renderFrame);
    };

    const startBurst = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      finished = false;
      const fromLeft = Math.random() < 0.5;
      originNormX = fromLeft ? 0.34 + Math.random() * 0.12 : 0.54 + Math.random() * 0.12;
      originNormY = 0.18 + Math.random() * 0.06;
      facingRight = fromLeft;
      screenClouds = buildScreenClouds(originNormX, originNormY);
      launchPuffs = buildLaunchPuffs();
      sootSpecks = buildSootSpecks();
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

export default SmokescreenCanvasOverlay;
