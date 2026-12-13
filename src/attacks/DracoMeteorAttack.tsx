import React, { useEffect, useRef } from 'react';
import { UNIFIED_ATTACK_DURATION } from './AttackClock';
import { getPokemonArtworkUrl } from '../services/gameBackend';
import { getCachedPreloadedImage, preloadSingleImageAsync } from '../services/assetPreloader';
import {
  analyzePokemonArtwork,
  computePokemonFlipX,
  KNOWN_RIGHT_FACING_POKEMON_IDS,
  type PokemonSpriteMetrics,
} from './pokemonSpriteTexture';

const DURATION = UNIFIED_ATTACK_DURATION; // 1.05s unified timing across all attacks
const DEFAULT_DRAGON_POKEMON_ID = 445; // Garchomp
const METEOR_COUNT = 8;

const clamp01 = (x: number) => Math.min(Math.max(x, 0), 1);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smoothstep = (a: number, b: number, x: number) => {
  const u = clamp01((x - a) / Math.max(0.0001, b - a));
  return u * u * (3 - 2 * u);
};

/* ---------------- Cached 2D Pokémon Image Loader ---------------- */
const dracoSpriteCache = new Map<number, HTMLImageElement>();
const dracoMetricsCache = new Map<number, PokemonSpriteMetrics>();
const dracoSpritePromises = new Map<number, Promise<void>>();

function resolveDragonPokemonId(pokemonId?: number): number {
  const n = Math.floor(Number(pokemonId || 0));
  return n > 0 ? n : DEFAULT_DRAGON_POKEMON_ID;
}

export function prewarmDracoMeteorAssets(pokemonId?: number): Promise<void> {
  const effectiveId = resolveDragonPokemonId(pokemonId);
  if (typeof Image === 'undefined' || dracoSpriteCache.has(effectiveId)) {
    return Promise.resolve();
  }
  const url = getPokemonArtworkUrl(effectiveId);
  const preloaded = getCachedPreloadedImage(url);
  if (preloaded) {
    dracoSpriteCache.set(effectiveId, preloaded);
    dracoMetricsCache.set(effectiveId, analyzePokemonArtwork(preloaded, effectiveId));
    return Promise.resolve();
  }
  const existing = dracoSpritePromises.get(effectiveId);
  if (existing) return existing;

  const p = preloadSingleImageAsync(url, 3200)
    .then((img) => {
      if (img && img.naturalWidth > 0) {
        dracoSpriteCache.set(effectiveId, img);
        dracoMetricsCache.set(effectiveId, analyzePokemonArtwork(img, effectiveId));
      }
    })
    .finally(() => {
      dracoSpritePromises.delete(effectiveId);
    });

  dracoSpritePromises.set(effectiveId, p);
  return p;
}

/* ---------------- Procedural Meteor & Particle Types ---------------- */
interface MeteorSpec {
  id: number;
  side: -1 | 1;
  startT: number;
  impactT: number;
  targetNormX: number;
  targetNormY: number;
  gravityScale: number;
  bowX: number;
  sizeMul: number;
  spinRate: number;
  phase: number;
}

interface DustPuff {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r0: number;
  r1: number;
  birth: number;
  life: number;
  kind: 'smoke' | 'dust';
  warmth: number;
}

interface EmberParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  birth: number;
  life: number;
  hue: 'orange' | 'magenta' | 'gold' | 'rock';
  rot: number;
  vRot: number;
}

interface ChargeSpark {
  ang: number;
  rStart: number;
  delay: number;
  dur: number;
  color: string;
  width: number;
}

interface DracoSceneData {
  meteors: MeteorSpec[];
  chargeSparks: ChargeSpark[];
  dustPuffs: DustPuff[];
  embers: EmberParticle[];
}

function buildMeteorSpecs(seed: number): MeteorSpec[] {
  const specs: MeteorSpec[] = [];
  // Interleave left & right meteors dividing symmetrically outward from centre top inside safe viewport margins
  const pairs: Array<{ side: -1 | 1; laneX: number; laneY: number }> = [
    { side: -1, laneX: 0.37, laneY: 0.77 },
    { side: 1, laneX: 0.63, laneY: 0.77 },
    { side: -1, laneX: 0.28, laneY: 0.81 },
    { side: 1, laneX: 0.72, laneY: 0.81 },
    { side: -1, laneX: 0.20, laneY: 0.84 },
    { side: 1, laneX: 0.80, laneY: 0.84 },
    { side: -1, laneX: 0.13, laneY: 0.79 },
    { side: 1, laneX: 0.87, laneY: 0.79 },
  ];

  for (let i = 0; i < METEOR_COUNT; i++) {
    const pair = pairs[i];
    const jitterA = Math.sin(seed * 13.7 + i * 2.91) * 0.5;
    const jitterB = Math.cos(seed * 9.3 + i * 4.17) * 0.5;
    const wave = Math.floor(i / 2);
    const startT = 0.42 + wave * 0.022 + (i % 2) * 0.008;
    const flightDur = 0.24 + (wave % 2) * 0.026 + Math.abs(jitterA) * 0.014;
    specs.push({
      id: i,
      side: pair.side,
      startT,
      impactT: startT + flightDur,
      targetNormX: clamp01(pair.laneX + jitterA * 0.024),
      targetNormY: pair.laneY + jitterB * 0.02,
      gravityScale: 2.55 + (wave % 3) * 0.26,
      bowX: pair.side * (0.018 + wave * 0.01),
      sizeMul: 0.88 + (wave % 3) * 0.14,
      spinRate: pair.side * (10 + (i % 4) * 2.2),
      phase: i * 1.37 + seed,
    });
  }
  return specs;
}

function buildChargeSparks(seed: number): ChargeSpark[] {
  const palette = ['#ff47e6', '#ff7b1c', '#ffd166', '#e879f9', '#ffffff'];
  const list: ChargeSpark[] = [];
  for (let i = 0; i < 20; i++) {
    list.push({
      ang: (i / 20) * Math.PI * 2 + Math.sin(seed + i * 2.1) * 0.25,
      rStart: 0.11 + (i % 5) * 0.04,
      delay: (i % 6) * 0.024,
      dur: 0.13 + (i % 3) * 0.028,
      color: palette[i % palette.length],
      width: 1.4 + (i % 3) * 0.85,
    });
  }
  return list;
}

function evalMeteorPosition(
  m: MeteorSpec,
  u: number,
  peakX: number,
  peakY: number,
  W: number,
  H: number,
  U: number
): { x: number; y: number; vx: number; vy: number } {
  const tx = m.targetNormX * W;
  const ty = m.targetNormY * H;
  const dx = tx - peakX;
  const dy = ty - peakY;

  // Umbrella parabolic arc from centre-top peak outward to left/right and down
  const g = dy * m.gravityScale + U * 0.48;
  const vy0 = dy - 0.5 * g;
  const bowAmp = m.bowX * W;

  const x = peakX + dx * u + Math.sin(u * Math.PI) * bowAmp;
  const y = peakY + vy0 * u + 0.5 * g * u * u;
  const vx = dx + Math.cos(u * Math.PI) * Math.PI * bowAmp;
  const vy = vy0 + g * u;
  return { x, y, vx, vy };
}

function drawDragonSilhouetteFallback(
  ctx: CanvasRenderingContext2D,
  cx: number,
  centerY: number,
  size: number
): void {
  ctx.save();
  ctx.translate(cx, centerY + size * 0.44);

  ctx.fillStyle = '#181e34';
  ctx.strokeStyle = '#d946ef';
  ctx.lineWidth = Math.max(1.5, size * 0.015);

  ctx.beginPath();
  ctx.moveTo(-size * 0.22, -size * 0.04);
  ctx.quadraticCurveTo(-size * 0.14, -size * 0.45, 0, -size * 0.78);
  ctx.quadraticCurveTo(size * 0.14, -size * 0.45, size * 0.22, -size * 0.04);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#ea580c';
  ctx.beginPath();
  ctx.moveTo(-size * 0.12, -size * 0.46);
  ctx.lineTo(-size * 0.34, -size * 0.26);
  ctx.lineTo(-size * 0.10, -size * 0.28);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(size * 0.12, -size * 0.46);
  ctx.lineTo(size * 0.34, -size * 0.26);
  ctx.lineTo(size * 0.10, -size * 0.28);
  ctx.closePath();
  ctx.fill();

  ctx.restore();
}

/* ---------------- Pre-baked Radial Sprites (Zero Per-Frame Gradient Alloc) ---------------- */
interface DracoSprites {
  sphereOuter: HTMLCanvasElement;
  sphereCore: HTMLCanvasElement;
  flashGlow: HTMLCanvasElement;
  meteorHead: HTMLCanvasElement;
  explosionDome: HTMLCanvasElement;
  smokeCool: HTMLCanvasElement;
  smokeWarm: HTMLCanvasElement;
  dustCool: HTMLCanvasElement;
  dustWarm: HTMLCanvasElement;
}

let cachedDracoSprites: DracoSprites | null = null;

function makeDracoRadial(size: number, stops: Array<[number, string]>): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  if (g) {
    const h = size / 2;
    const grad = g.createRadialGradient(h, h, 0, h, h, h);
    for (let i = 0; i < stops.length; i++) grad.addColorStop(stops[i][0], stops[i][1]);
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
  }
  return c;
}

function getDracoSprites(): DracoSprites {
  if (cachedDracoSprites) return cachedDracoSprites;
  cachedDracoSprites = {
    sphereOuter: makeDracoRadial(128, [
      [0, 'rgba(255, 255, 255, 0.95)'],
      [0.24, 'rgba(255, 138, 60, 0.92)'],
      [0.5, 'rgba(232, 56, 255, 0.84)'],
      [0.78, 'rgba(147, 51, 234, 0.38)'],
      [1, 'rgba(88, 28, 135, 0)'],
    ]),
    sphereCore: makeDracoRadial(96, [
      [0, 'rgba(255, 255, 255, 1)'],
      [0.55, 'rgba(255, 232, 250, 0.92)'],
      [0.85, 'rgba(255, 145, 72, 0.65)'],
      [1, 'rgba(232, 56, 255, 0)'],
    ]),
    flashGlow: makeDracoRadial(128, [
      [0, 'rgba(255, 255, 255, 0.96)'],
      [0.32, 'rgba(255, 130, 62, 0.72)'],
      [0.68, 'rgba(217, 70, 239, 0.42)'],
      [1, 'rgba(217, 70, 239, 0)'],
    ]),
    meteorHead: makeDracoRadial(96, [
      [0, 'rgba(255, 255, 255, 0.98)'],
      [0.32, 'rgba(255, 138, 42, 0.92)'],
      [0.65, 'rgba(232, 56, 255, 0.62)'],
      [1, 'rgba(168, 85, 247, 0)'],
    ]),
    explosionDome: makeDracoRadial(128, [
      [0, 'rgba(255, 255, 240, 0.98)'],
      [0.28, 'rgba(255, 196, 68, 0.92)'],
      [0.58, 'rgba(255, 86, 36, 0.78)'],
      [0.84, 'rgba(217, 46, 185, 0.42)'],
      [1, 'rgba(136, 19, 55, 0)'],
    ]),
    smokeCool: makeDracoRadial(64, [
      [0, 'rgba(52, 30, 58, 0.58)'],
      [0.65, 'rgba(34, 24, 44, 0.32)'],
      [1, 'rgba(18, 12, 26, 0)'],
    ]),
    smokeWarm: makeDracoRadial(64, [
      [0, 'rgba(185, 86, 98, 0.58)'],
      [0.65, 'rgba(68, 34, 58, 0.32)'],
      [1, 'rgba(18, 12, 26, 0)'],
    ]),
    dustCool: makeDracoRadial(64, [
      [0, 'rgba(115, 92, 88, 0.62)'],
      [0.7, 'rgba(74, 62, 72, 0.30)'],
      [1, 'rgba(35, 28, 38, 0)'],
    ]),
    dustWarm: makeDracoRadial(64, [
      [0, 'rgba(215, 136, 108, 0.62)'],
      [0.7, 'rgba(112, 72, 76, 0.30)'],
      [1, 'rgba(35, 28, 38, 0)'],
    ]),
  };
  return cachedDracoSprites;
}

function drawGlowingEnergySphere(
  ctx: CanvasRenderingContext2D,
  sprites: DracoSprites,
  x: number,
  y: number,
  r: number,
  t: number,
  intensity = 1
): void {
  if (r <= 0.5) return;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';

  const outerR = r * 2.55;
  ctx.globalAlpha = Math.min(1, intensity);
  ctx.drawImage(sprites.sphereOuter, x - outerR, y - outerR, outerR * 2, outerR * 2);

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(t * 9.5);
  ctx.strokeStyle = `rgba(255, 190, 92, ${0.68 * intensity})`;
  ctx.lineWidth = Math.max(1.5, r * 0.14);
  ctx.beginPath();
  ctx.ellipse(0, 0, r * 0.84, r * 0.48, 0.3, 0, Math.PI * 1.65);
  ctx.stroke();

  ctx.rotate(-t * 15.0);
  ctx.strokeStyle = `rgba(244, 114, 255, ${0.72 * intensity})`;
  ctx.lineWidth = Math.max(1.2, r * 0.11);
  ctx.beginPath();
  ctx.ellipse(0, 0, r * 0.72, r * 0.4, -0.5, 0.4, Math.PI * 1.85);
  ctx.stroke();
  ctx.restore();

  const coreR = r * 0.76;
  ctx.globalAlpha = Math.min(1, intensity);
  ctx.drawImage(sprites.sphereCore, x - coreR, y - coreR, coreR * 2, coreR * 2);

  ctx.restore();
}

export interface DracoMeteorAttackProps {
  trigger?: number;
  playing?: boolean;
  pokemonId?: number;
  onDone?: () => void;
}

export const DracoMeteorAttack: React.FC<DracoMeteorAttackProps> = ({
  trigger = 0,
  playing = true,
  pokemonId,
  onDone,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  const effectivePokemonId = resolveDragonPokemonId(pokemonId);

  useEffect(() => {
    void prewarmDracoMeteorAssets(effectivePokemonId);
  }, [effectivePokemonId]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (!playing || trigger <= 0) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) {
      onDoneRef.current?.();
      return;
    }

    void prewarmDracoMeteorAssets(effectivePokemonId);

    const seed = ((trigger * 1.6180339) % 10) + 1.25;
    const meteors = buildMeteorSpecs(seed);
    const chargeSparks = buildChargeSparks(seed);
    const sceneData: DracoSceneData = {
      meteors,
      chargeSparks,
      dustPuffs: [],
      embers: [],
    };

    const sprites = getDracoSprites();
    const spawnedImpactSet = new Set<number>();
    const trailPts = Array.from({ length: 12 }, () => ({ x: 0, y: 0 }));
    let lastTrailSpawnT = -1;
    let startMs: number | null = null;
    let hiddenStartedAt = 0;
    let rafId = 0;
    let doneSent = false;

    const ensureImpactParticles = (W: number, H: number, U: number, t: number) => {
      for (let i = 0; i < meteors.length; i++) {
        const m = meteors[i];
        if (t >= m.impactT && !spawnedImpactSet.has(m.id)) {
          spawnedImpactSet.add(m.id);
          const ix = m.targetNormX * W;
          const iy = m.targetNormY * H;

          for (let d = 0; d < 6; d++) {
            const ang = -Math.PI * (0.1 + (d / 5) * 0.8) + (Math.random() - 0.5) * 0.25;
            const spd = U * (0.16 + Math.random() * 0.30);
            sceneData.dustPuffs.push({
              x: ix + (Math.random() - 0.5) * U * 0.04,
              y: iy + (Math.random() - 0.5) * U * 0.02,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd * 0.65 - U * 0.05,
              r0: U * (0.016 + Math.random() * 0.012),
              r1: U * (0.058 + Math.random() * 0.042),
              birth: m.impactT,
              life: 0.24 + Math.random() * 0.13,
              kind: 'dust',
              warmth: d < 3 ? 0.88 : 0.4,
            });
          }

          for (let e = 0; e < 11; e++) {
            const isRock = e >= 9;
            const ang = -Math.PI * (0.08 + Math.random() * 0.84);
            const spd = U * (isRock ? 0.32 + Math.random() * 0.38 : 0.26 + Math.random() * 0.52);
            const huePick: EmberParticle['hue'] = isRock
              ? 'rock'
              : e % 3 === 0
                ? 'gold'
                : e % 3 === 1
                  ? 'orange'
                  : 'magenta';
            sceneData.embers.push({
              x: ix + (Math.random() - 0.5) * U * 0.03,
              y: iy - U * 0.01,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd - U * 0.07,
              size: U * (isRock ? 0.01 + Math.random() * 0.008 : 0.005 + Math.random() * 0.006),
              birth: m.impactT,
              life: 0.24 + Math.random() * 0.14,
              hue: huePick,
              rot: Math.random() * Math.PI * 2,
              vRot: (Math.random() - 0.5) * 14,
            });
          }
        }
      }
    };

    const spawnMeteorWakeSmoke = (
      t: number,
      peakX: number,
      peakY: number,
      W: number,
      H: number,
      U: number
    ) => {
      if (t - lastTrailSpawnT < 0.014) return;
      lastTrailSpawnT = t;
      for (let i = 0; i < meteors.length; i++) {
        const m = meteors[i];
        if (t < m.startT || t > m.impactT) continue;
        const u = clamp01((t - m.startT) / (m.impactT - m.startT));
        const pos = evalMeteorPosition(m, u, peakX, peakY, W, H, U);
        sceneData.dustPuffs.push({
          x: pos.x + (Math.random() - 0.5) * U * 0.01,
          y: pos.y + (Math.random() - 0.5) * U * 0.01,
          vx: -pos.vx * 0.06 + (Math.random() - 0.5) * U * 0.035,
          vy: -U * (0.04 + Math.random() * 0.045),
          r0: U * 0.009 * m.sizeMul,
          r1: U * 0.032 * m.sizeMul,
          birth: t,
          life: 0.2 + Math.random() * 0.08,
          kind: 'smoke',
          warmth: 0.68 * (1 - u * 0.35),
        });
      }
    };

    const renderFrame = (nowMs: number) => {
      if (document.hidden) {
        rafId = 0;
        return;
      }
      if (startMs === null) startMs = nowMs;
      const elapsedSec = Math.max(0, (nowMs - startMs) / 1000);
      const t = Math.min(DURATION, elapsedSec);

      const rect = canvas.getBoundingClientRect();
      const cssW = Math.max(200, Math.round(rect.width || canvas.parentElement?.clientWidth || 640));
      const cssH = Math.max(160, Math.round(rect.height || canvas.parentElement?.clientHeight || 420));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.round(cssW * dpr);
      const targetH = Math.round(cssH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const W = cssW;
      const H = cssH;
      const U = Math.min(W, H);

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      const fadeIn = smoothstep(0.0, 0.07, t);
      const fadeOut = 1 - smoothstep(0.92, DURATION, t);
      const masterAlpha = fadeIn * fadeOut;

      if (masterAlpha <= 0.002) {
        ctx.restore();
        if (elapsedSec >= DURATION && !doneSent) {
          doneSent = true;
          onDoneRef.current?.();
          return;
        }
        rafId = window.requestAnimationFrame(renderFrame);
        return;
      }

      ctx.globalAlpha = masterAlpha;

      // Centered Pokémon in the middle of the transparent viewport, orb launching straight up from mouth toward centre top
      const spriteImg = dracoSpriteCache.get(effectivePokemonId);
      let metrics = dracoMetricsCache.get(effectivePokemonId) ?? null;
      if (!metrics && spriteImg && spriteImg.complete && spriteImg.naturalWidth > 0) {
        metrics = analyzePokemonArtwork(spriteImg, effectivePokemonId);
        dracoMetricsCache.set(effectivePokemonId, metrics);
      }
      const sourceFacesRight =
        metrics?.sourceFacesRight ?? KNOWN_RIGHT_FACING_POKEMON_IDS.has(effectivePokemonId);
      const facingRight = seed % 2 >= 1;
      const flipX = computePokemonFlipX(facingRight, sourceFacesRight);

      const casterX = W * 0.5;
      const casterCenterY = H * 0.55;
      const spriteSize = Math.max(58, Math.min(W * 0.28, H * 0.32, U * 0.35));
      const peakX = W * 0.5;
      const peakY = Math.max(U * 0.09, H * 0.115);

      const aspect =
        metrics && metrics.naturalH > 0
          ? metrics.naturalW / metrics.naturalH
          : spriteImg && spriteImg.naturalHeight > 0
            ? spriteImg.naturalWidth / spriteImg.naturalHeight
            : 1;
      const drawH = spriteSize;
      const drawW = spriteSize * aspect;
      const visW = drawW * (metrics?.visWidthFrac ?? 0.78);
      const visH = drawH * (metrics?.visHeightFrac ?? 0.78);

      const pokeIn = 1 - Math.pow(1 - clamp01(t / 0.085), 3);
      const pokeOut = 1 - smoothstep(0.68, 0.94, t);
      const pokeAlpha = clamp01(pokeIn * pokeOut) * 0.96 * masterAlpha;
      const chargeProg = clamp01(t / 0.22);
      const fireKick =
        t >= 0.215 && t < 0.35 ? Math.sin(((t - 0.215) / 0.135) * Math.PI) : 0;
      const scalePulse = 0.8 + 0.2 * pokeIn + 0.05 * fireKick;
      const spriteScaleX = scalePulse * (1 + chargeProg * 0.025 - fireKick * 0.035);
      const spriteScaleY = scalePulse * (1 - chargeProg * 0.035 + fireKick * 0.055);
      const offsetY =
        chargeProg * U * 0.01 * (1 - clamp01((t - 0.22) / 0.08)) - fireKick * U * 0.024;
      // Subtle upward sky-roar tilt facing the launched Draco orb
      const headRaiseTilt = (facingRight ? -1 : 1) * (0.06 + 0.12 * fireKick);

      const localMouthX =
        (metrics ? metrics.mouthOffsetXNorm : sourceFacesRight ? 0.28 : -0.28) * visW * 0.75;
      const localMouthY =
        ((metrics ? metrics.mouthOffsetYNorm : -0.18) - 0.14) * visH;
      const smx = localMouthX * flipX * spriteScaleX;
      const smy = localMouthY * spriteScaleY;
      const cosT = Math.cos(headRaiseTilt);
      const sinT = Math.sin(headRaiseTilt);
      const orbChargeX = casterX + (smx * cosT - smy * sinT);
      const orbChargeY = casterCenterY + offsetY + (smx * sinT + smy * cosT);

      spawnMeteorWakeSmoke(t, peakX, peakY, W, H, U);
      ensureImpactParticles(W, H, U, t);

      // Screen shake synced to launch, centre-top split, and left/right impacts
      let shakeX = 0;
      let shakeY = 0;
      let shakeRot = 0;

      if (t >= 0.22 && t < 0.35) {
        const lAge = t - 0.22;
        const amp = Math.exp(-lAge * 18) * U * 0.01;
        shakeX += Math.sin(lAge * 85) * amp;
        shakeY += Math.cos(lAge * 72) * amp;
      }

      if (t >= 0.415 && t < 0.54) {
        const sAge = t - 0.415;
        const amp = Math.exp(-sAge * 16) * U * 0.015;
        shakeX += Math.sin(sAge * 90) * amp;
        shakeY += Math.cos(sAge * 78) * amp;
      }

      for (let i = 0; i < meteors.length; i++) {
        const age = t - meteors[i].impactT;
        if (age >= 0 && age < 0.2) {
          const amp = Math.exp(-age * 16) * U * 0.02;
          const dir = meteors[i].side;
          shakeX += Math.sin(age * 92 + i) * amp * dir;
          shakeY += Math.cos(age * 84 + i * 1.4) * amp * 1.1;
          shakeRot += Math.sin(age * 68 + i) * 0.0075 * Math.exp(-age * 16) * dir;
        }
      }

      ctx.translate(W * 0.5 + shakeX, H * 0.5 + shakeY);
      ctx.rotate(shakeRot);
      ctx.translate(-W * 0.5, -H * 0.5);

      /* -------- 1. Centered Pokémon Sprite (Tilted Skyward with Facing Sync) -------- */
      if (pokeAlpha > 0.004) {
        ctx.save();
        ctx.globalAlpha = pokeAlpha;
        ctx.translate(casterX, casterCenterY + offsetY);
        ctx.rotate(headRaiseTilt);
        ctx.scale(flipX * spriteScaleX, spriteScaleY);
        if (spriteImg && spriteImg.complete && spriteImg.naturalWidth > 0) {
          const shiftX = metrics ? (0.5 - metrics.visCenterXFrac) * drawW : 0;
          const shiftY = metrics ? (0.5 - metrics.visCenterYFrac) * drawH : 0;
          ctx.drawImage(spriteImg, -drawW * 0.5 + shiftX, -drawH * 0.5 + shiftY, drawW, drawH);
        } else {
          drawDragonSilhouetteFallback(ctx, 0, 0, spriteSize);
        }
        ctx.restore();
      }

      ctx.globalAlpha = masterAlpha;

      /* -------- 2. Phase 1 & 2: Charge Orb in Middle -> Shoot Straight Up to Centre Top -------- */
      if (t <= 0.435) {
        if (t < 0.22) {
          const chU = clamp01(t / 0.22);
          const chEase = 1 - Math.pow(1 - chU, 1.8);
          const orbR = U * (0.018 + 0.068 * chEase) * (1 + 0.08 * Math.sin(t * 48));

          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          for (let s = 0; s < sceneData.chargeSparks.length; s++) {
            const sp = sceneData.chargeSparks[s];
            const cycle = ((t - sp.delay + 1) % sp.dur) / sp.dur;
            const pull = 1 - cycle;
            const dist = U * sp.rStart * pull + orbR * 0.45;
            const sx0 = orbChargeX + Math.cos(sp.ang + t * 2.5) * dist;
            const sy0 = orbChargeY + Math.sin(sp.ang + t * 2.5) * dist;
            const sx1 = orbChargeX + Math.cos(sp.ang + t * 2.5) * Math.max(orbR * 0.3, dist - U * 0.042);
            const sy1 = orbChargeY + Math.sin(sp.ang + t * 2.5) * Math.max(orbR * 0.3, dist - U * 0.042);

            ctx.strokeStyle = sp.color;
            ctx.globalAlpha = masterAlpha * Math.sin(cycle * Math.PI) * 0.9;
            ctx.lineWidth = sp.width;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(sx0, sy0);
            ctx.lineTo(sx1, sy1);
            ctx.stroke();
          }
          ctx.restore();

          drawGlowingEnergySphere(ctx, sprites, orbChargeX, orbChargeY, orbR, t, 0.9 + 0.22 * chEase);
        } else {
          const upU = clamp01((t - 0.22) / 0.195);
          const upEase = 1 - Math.pow(1 - upU, 2.05);
          const orbX = lerp(orbChargeX, peakX, upEase);
          const orbY = lerp(orbChargeY, peakY, upEase);
          const orbR = U * lerp(0.078, 0.054, upEase);

          const tailX = lerp(orbChargeX, orbX, clamp01((upU - 0.22) / 0.78));
          const tailY = lerp(orbChargeY, orbY, clamp01((upU - 0.22) / 0.78));
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          const beamGrad = ctx.createLinearGradient(tailX, tailY, orbX, orbY);
          beamGrad.addColorStop(0, 'rgba(147, 51, 234, 0)');
          beamGrad.addColorStop(0.35, 'rgba(232, 56, 255, 0.75)');
          beamGrad.addColorStop(0.75, 'rgba(255, 118, 42, 0.9)');
          beamGrad.addColorStop(1, 'rgba(255, 255, 255, 0.96)');
          ctx.strokeStyle = beamGrad;
          ctx.lineWidth = orbR * 1.45;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(tailX, tailY);
          ctx.lineTo(orbX, orbY);
          ctx.stroke();

          ctx.strokeStyle = 'rgba(255, 245, 255, 0.94)';
          ctx.lineWidth = orbR * 0.48;
          ctx.beginPath();
          ctx.moveTo(lerp(tailX, orbX, 0.4), lerp(tailY, orbY, 0.4));
          ctx.lineTo(orbX, orbY);
          ctx.stroke();
          ctx.restore();

          drawGlowingEnergySphere(ctx, sprites, orbX, orbY, orbR, t, 1.15);
        }
      }

      /* -------- 3. Phase 3: Centre-Top Brilliant Flash & Split to Both Sides -------- */
      if (t >= 0.415 && t <= 0.545) {
        const fU = clamp01((t - 0.415) / 0.13);
        const burstFade = Math.pow(1 - fU, 1.45);
        const ringR = U * (0.04 + fU * 0.32);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        ctx.strokeStyle = `rgba(255, 148, 86, ${0.88 * burstFade})`;
        ctx.lineWidth = Math.max(1.5, U * 0.015 * (1 - fU * 0.6));
        ctx.beginPath();
        ctx.arc(peakX, peakY, ringR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = `rgba(240, 82, 255, ${0.72 * burstFade})`;
        ctx.lineWidth = Math.max(1, U * 0.01 * (1 - fU * 0.5));
        ctx.beginPath();
        ctx.arc(peakX, peakY, ringR * 1.24, 0, Math.PI * 2);
        ctx.stroke();

        const spikeR = U * (0.26 + Math.sin(fU * Math.PI) * 0.15) * (1 - fU * 0.45);
        const spikeThin = U * 0.018 * burstFade;
        ctx.fillStyle = `rgba(255, 244, 255, ${0.95 * burstFade})`;
        ctx.beginPath();
        ctx.moveTo(peakX - spikeR, peakY);
        ctx.lineTo(peakX - spikeThin, peakY - spikeThin);
        ctx.lineTo(peakX, peakY - spikeR * 0.88);
        ctx.lineTo(peakX + spikeThin, peakY - spikeThin);
        ctx.lineTo(peakX + spikeR, peakY);
        ctx.lineTo(peakX + spikeThin, peakY + spikeThin);
        ctx.lineTo(peakX, peakY + spikeR * 0.88);
        ctx.lineTo(peakX - spikeThin, peakY + spikeThin);
        ctx.closePath();
        ctx.fill();

        const fgR = U * 0.25;
        ctx.globalAlpha = Math.min(1, burstFade) * masterAlpha;
        ctx.drawImage(sprites.flashGlow, peakX - fgR, peakY - fgR, fgR * 2, fgR * 2);

        ctx.restore();
      }

      /* -------- 4. Smoke Streaks & Impact Dust Plumes (Pre-baked Sprites) -------- */
      ctx.save();
      for (let i = 0; i < sceneData.dustPuffs.length; i++) {
        const dp = sceneData.dustPuffs[i];
        const age = t - dp.birth;
        if (age < 0 || age > dp.life) continue;
        const k = age / dp.life;
        const alpha = Math.sin(Math.min(1, k * 4.5) * Math.PI * 0.5) * Math.pow(1 - k, 1.35);
        if (alpha <= 0.01) continue;

        const drag = (1 - Math.exp(-3.2 * age)) / 3.2;
        const px = dp.x + dp.vx * drag;
        const py = dp.y + dp.vy * drag;
        const pr = lerp(dp.r0, dp.r1, 1 - Math.pow(1 - k, 1.6));

        const warm = dp.warmth * (1 - k);
        const tex =
          dp.kind === 'smoke'
            ? warm > 0.32
              ? sprites.smokeWarm
              : sprites.smokeCool
            : warm > 0.32
              ? sprites.dustWarm
              : sprites.dustCool;
        ctx.globalAlpha = alpha * masterAlpha;
        ctx.drawImage(tex, px - pr, py - pr, pr * 2, pr * 2);
      }
      ctx.restore();

      /* -------- 5. Phase 4: Meteors Dividing Left & Right Along Parabolic Paths -------- */
      for (let i = 0; i < meteors.length; i++) {
        const m = meteors[i];
        if (t < m.startT || t > m.impactT) continue;

        const mDur = m.impactT - m.startT;
        const u = clamp01((t - m.startT) / mDur);
        const cur = evalMeteorPosition(m, u, peakX, peakY, W, H, U);

        const steps = 11;
        const trailSpan = 0.34;
        for (let s = 0; s <= steps; s++) {
          const su = Math.max(0, u - (s / steps) * trailSpan);
          const sp = evalMeteorPosition(m, su, peakX, peakY, W, H, U);
          trailPts[s].x = sp.x;
          trailPts[s].y = sp.y;
        }

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let s = 0; s < steps; s++) {
          const frac = s / steps;
          const taper = Math.pow(1 - frac, 1.35);
          const segAlpha = taper * 0.88;
          if (segAlpha <= 0.02) continue;

          ctx.strokeStyle =
            frac < 0.45
              ? `rgba(255, 118, 36, ${segAlpha})`
              : `rgba(225, 48, 245, ${segAlpha * 0.86})`;
          ctx.lineWidth = Math.max(1.5, U * 0.034 * m.sizeMul * taper);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(trailPts[s].x, trailPts[s].y);
          ctx.lineTo(trailPts[s + 1].x, trailPts[s + 1].y);
          ctx.stroke();

          if (frac < 0.65) {
            ctx.strokeStyle = `rgba(255, 242, 198, ${segAlpha * 0.94})`;
            ctx.lineWidth = Math.max(1, U * 0.014 * m.sizeMul * taper);
            ctx.beginPath();
            ctx.moveTo(trailPts[s].x, trailPts[s].y);
            ctx.lineTo(trailPts[s + 1].x, trailPts[s + 1].y);
            ctx.stroke();
          }
        }

        const mr = U * 0.025 * m.sizeMul;
        const headR = mr * 2.4;
        ctx.globalAlpha = masterAlpha;
        ctx.drawImage(sprites.meteorHead, cur.x - headR, cur.y - headR, headR * 2, headR * 2);
        ctx.restore();

        ctx.save();
        ctx.translate(cur.x, cur.y);
        ctx.rotate(m.phase + t * m.spinRate);
        ctx.fillStyle = '#3b153c';
        ctx.strokeStyle = '#ff9f43';
        ctx.lineWidth = Math.max(1.2, U * 0.004);
        ctx.beginPath();
        for (let v = 0; v < 7; v++) {
          const va = (v / 7) * Math.PI * 2;
          const vr = mr * (0.74 + 0.3 * Math.sin(v * 2.3 + m.phase));
          const vx = Math.cos(va) * vr;
          const vy = Math.sin(va) * vr;
          if (v === 0) ctx.moveTo(vx, vy);
          else ctx.lineTo(vx, vy);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#fff3c4';
        ctx.beginPath();
        ctx.arc(0, 0, mr * 0.42, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      /* -------- 6. Phase 5: Fiery Shockwave Explosions on Both Sides -------- */
      for (let i = 0; i < meteors.length; i++) {
        const m = meteors[i];
        const age = t - m.impactT;
        if (age < 0 || age > 0.27) continue;

        const k = age / 0.27;
        const ix = m.targetNormX * W;
        const iy = m.targetNormY * H;
        const expFade = Math.pow(1 - k, 1.35);
        const expand = 1 - Math.pow(1 - k, 2.6);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        const shockRx = U * (0.038 + expand * 0.155) * m.sizeMul;
        const shockRy = shockRx * 0.34;
        ctx.strokeStyle = `rgba(255, 166, 72, ${0.9 * expFade})`;
        ctx.lineWidth = Math.max(1.5, U * 0.011 * (1 - k * 0.7));
        ctx.beginPath();
        ctx.ellipse(ix, iy + U * 0.006, shockRx, shockRy, 0, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = `rgba(232, 56, 255, ${0.66 * expFade})`;
        ctx.lineWidth = Math.max(1, U * 0.0075 * (1 - k * 0.7));
        ctx.beginPath();
        ctx.ellipse(ix, iy + U * 0.006, shockRx * 1.28, shockRy * 1.28, 0, 0, Math.PI * 2);
        ctx.stroke();

        const domeR = U * (0.028 + expand * 0.11) * m.sizeMul;
        const domeY = iy - domeR * 0.42;
        ctx.globalAlpha = Math.min(1, expFade) * masterAlpha;
        ctx.drawImage(sprites.explosionDome, ix - domeR, domeY - domeR, domeR * 2, domeR * 2);
        ctx.globalAlpha = masterAlpha;

        if (k < 0.45) {
          const pFade = (1 - k / 0.45) * expFade;
          const pillarW = U * 0.044 * m.sizeMul;
          const pillarH = U * (0.13 + expand * 0.11) * m.sizeMul;
          const pGrad = ctx.createLinearGradient(ix, iy, ix, iy - pillarH);
          pGrad.addColorStop(0, `rgba(255, 250, 220, ${0.9 * pFade})`);
          pGrad.addColorStop(0.5, `rgba(255, 118, 42, ${0.68 * pFade})`);
          pGrad.addColorStop(1, 'rgba(232, 56, 255, 0)');
          ctx.fillStyle = pGrad;
          ctx.beginPath();
          ctx.ellipse(ix, iy - pillarH * 0.45, pillarW, pillarH * 0.55, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      /* -------- 7. Glowing Embers & Debris Chips -------- */
      for (let i = 0; i < sceneData.embers.length; i++) {
        const em = sceneData.embers[i];
        const age = t - em.birth;
        if (age < 0 || age > em.life) continue;
        const k = age / em.life;
        const alpha = Math.pow(1 - k, 1.2);
        if (alpha <= 0.02) continue;

        const gravity = em.hue === 'rock' ? U * 1.9 : U * 0.7;
        const ex = em.x + em.vx * age;
        const ey = em.y + em.vy * age + 0.5 * gravity * age * age;

        ctx.save();
        ctx.translate(ex, ey);
        ctx.rotate(em.rot + em.vRot * age);
        if (em.hue === 'rock') {
          ctx.fillStyle = `rgba(54, 46, 68, ${alpha * 0.92})`;
          ctx.strokeStyle = `rgba(255, 136, 72, ${alpha * 0.72})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(-em.size, -em.size * 0.6);
          ctx.lineTo(em.size * 0.9, -em.size * 0.8);
          ctx.lineTo(em.size * 0.7, em.size * 0.9);
          ctx.lineTo(-em.size * 0.8, em.size * 0.5);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        } else {
          ctx.globalCompositeOperation = 'lighter';
          ctx.fillStyle =
            em.hue === 'gold'
              ? `rgba(255, 224, 102, ${alpha})`
              : em.hue === 'orange'
                ? `rgba(255, 118, 38, ${alpha})`
                : `rgba(240, 82, 255, ${alpha})`;
          ctx.beginPath();
          ctx.arc(0, 0, em.size * (0.7 + 0.3 * (1 - k)), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      ctx.restore();

      if (elapsedSec >= DURATION && !doneSent) {
        doneSent = true;
        onDoneRef.current?.();
        return;
      }

      rafId = window.requestAnimationFrame(renderFrame);
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        hiddenStartedAt = performance.now();
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else {
        if (hiddenStartedAt > 0 && startMs !== null) {
          startMs += performance.now() - hiddenStartedAt;
        }
        hiddenStartedAt = 0;
        if (!doneSent && rafId === 0) {
          rafId = window.requestAnimationFrame(renderFrame);
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    if (!document.hidden) {
      rafId = window.requestAnimationFrame(renderFrame);
    } else {
      hiddenStartedAt = performance.now();
    }

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [trigger, playing, effectivePokemonId]);

  if (!playing || trigger <= 0) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="w-full h-full block pointer-events-none"
    />
  );
};

export interface DracoMeteorCanvasOverlayProps {
  trigger: number;
  playing: boolean;
  pokemonId?: number;
  onDone: () => void;
  onWebGLUnavailable?: () => void;
}

export const DracoMeteorCanvasOverlay: React.FC<DracoMeteorCanvasOverlayProps> = ({
  trigger,
  playing,
  pokemonId,
  onDone,
}) => {
  return (
    <div
      aria-hidden="true"
      className={`absolute inset-0 w-full h-full pointer-events-none [&_*]:!pointer-events-none z-[120] transition-opacity duration-150 ease-out ${
        playing ? 'opacity-100 visible' : 'opacity-0 invisible'
      }`}
    >
      <DracoMeteorAttack
        trigger={trigger}
        playing={playing}
        pokemonId={pokemonId}
        onDone={onDone}
      />
    </div>
  );
};

export default DracoMeteorAttack;
