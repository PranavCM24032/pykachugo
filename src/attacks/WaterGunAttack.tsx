import React, { useEffect, useRef } from 'react';
import { getPokemonArtworkUrl } from '../services/gameBackend';
import { getCachedPreloadedImage, preloadSingleImageAsync } from '../services/assetPreloader';
import { UNIFIED_ATTACK_DURATION } from './AttackClock';
import { resolveEffectivePokemonId } from './pokemonSpriteTexture';

export const AZUMARILL_ID = 184;
const WATER_FALLBACK_ID = 7; // Squirtle fallback

export function prewarmWaterGunAssets(pokemonId?: number): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  const primaryId =
    pokemonId && Number(pokemonId) > 0
      ? resolveEffectivePokemonId(pokemonId)
      : AZUMARILL_ID;
  return preloadSingleImageAsync(getPokemonArtworkUrl(primaryId), 2200).then((img) => {
    if (!img && primaryId !== AZUMARILL_ID) {
      return preloadSingleImageAsync(getPokemonArtworkUrl(AZUMARILL_ID), 1800).then(() => undefined);
    }
    return undefined;
  });
}

export interface WaterGunCanvasOverlayProps {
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

interface ChargeDrop {
  angle: number;
  dist: number;
  speed: number;
  size: number;
}

interface StreamRibbon {
  lane: number; // -0.95 .. +0.95 normalized radial position across cylinder
  widthFrac: number; // thickness fraction of local cone radius
  tone: number; // 0 = deep cobalt, 1 = royal blue, 2 = electric cyan, 3 = aqua-mint, 4 = pale ice-white
  speed: number;
  phase: number;
  alpha: number;
  dashOffset: number;
}

interface PressureRing {
  phase: number; // 0..1 continuous exponential perspective travel along cone
  seed: number;
  thicknessMult: number;
}

interface SpraySpeck {
  u: number;
  side: number; // -1 or +1
  offsetMult: number; // just outside cone rim
  speed: number;
  size: number;
  alpha: number;
  phase: number;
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

/** Organic wavy edge perturbation for turbulent frothy foam rings and cone edges */
function frothWave(x: number, t: number, seed: number): number {
  return (
    Math.sin(x * 7.4 - t * 34.0 + seed * 1.9) * 0.5 +
    Math.sin(x * 15.8 - t * 52.0 + seed * 4.1) * 0.32 +
    Math.cos(x * 27.0 - t * 70.0 - seed * 2.7) * 0.18
  );
}

function measurePokemonSprite(img: HTMLImageElement): SpriteMetrics {
  const naturalW = Math.max(1, img.naturalWidth || 256);
  const naturalH = Math.max(1, img.naturalHeight || 256);
  let visWidthFrac = 0.8;
  let visHeightFrac = 0.8;
  let visCenterXFrac = 0.5;
  let visCenterYFrac = 0.5;
  let mouthOffsetXNorm = -0.28;
  let mouthOffsetYNorm = -0.1;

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

        // Locate front face/mouth band (26%–52% from top)
        const bandTop = Math.max(minY, Math.floor(minY + boxH * 0.26));
        const bandBot = Math.min(maxY, Math.ceil(minY + boxH * 0.52));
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
          mouthOffsetXNorm = clamp((sumFrontX / count - centerX) / boxW, -0.4, -0.14);
          mouthOffsetYNorm = clamp((sumFrontY / count - centerY) / boxH, -0.22, 0.08);
        }
      }
    }
  } catch {
    // Fallback if pixel read is blocked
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
  stops: Array<[number, string]>,
  size = 64
): HTMLCanvasElement {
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
  // Iconic foreshortened upper-side stance blasting massively down-across toward the bottom enemy
  // (matches the exact Azumarill reference framing, randomly left->right or right->left)
  const fromLeft = Math.random() < 0.65;
  const srcNormX = fromLeft ? 0.19 + Math.random() * 0.08 : 0.73 + Math.random() * 0.08;
  const srcNormY = 0.28 + Math.random() * 0.1;
  const destNormX = fromLeft ? 0.94 + Math.random() * 0.06 : Math.random() * 0.06;
  const destNormY = 0.78 + Math.random() * 0.18;
  return { srcNormX, srcNormY, destNormX, destNormY };
}

/** Radius of the strongly perspective-flared cylindrical water cannon at normalized distance u (0..1) */
function coneRadiusAt(u: number, nearR: number, farR: number): number {
  // Smooth dramatic foreshortening flare: narrow mouth opening swelling into a huge foreground column
  return lerp(nearR, farR, Math.pow(clamp01(u), 0.92));
}

const MAX_CANNON_STEPS = 64;
const cannonXs = new Float64Array(MAX_CANNON_STEPS + 1);
const cannonTopY = new Float64Array(MAX_CANNON_STEPS + 1);
const cannonBotY = new Float64Array(MAX_CANNON_STEPS + 1);

/**
 * Traces the outer contour of the water cannon cylinder with a smooth semicircular cap at x = 0
 * (hugging the Pokémon's mouth with zero flat edge).
 */
function traceCannonCone(
  ctx: CanvasRenderingContext2D,
  beamEndLen: number,
  beamMaxLen: number,
  nearR: number,
  farR: number,
  roughness: number,
  time: number,
  seed: number,
  steps = 40
): void {
  const safeSteps = Math.min(steps, MAX_CANNON_STEPS);
  const len = Math.max(nearR * 1.4, beamEndLen);

  for (let i = 0; i <= safeSteps; i++) {
    const s = i / safeSteps;
    const x = s * len;
    const u = x / Math.max(1, beamMaxLen);
    const r = coneRadiusAt(u, nearR, farR);
    const ramp = smoothstep(0.0, 0.1, s);
    const tipPinch = beamEndLen < beamMaxLen * 0.97 ? 1.0 - smoothstep(0.86, 1.0, s) * 0.36 : 1.0;

    const nTop = frothWave(u * 4.0, time, seed) * r * roughness * ramp;
    const nBot = frothWave(u * 4.0 + 1.9, time * 1.04, seed + 5.1) * r * roughness * ramp;

    cannonXs[i] = x;
    cannonTopY[i] = -(r + nTop) * tipPinch;
    cannonBotY[i] = (r + nBot) * tipPinch;
  }

  ctx.beginPath();
  ctx.arc(0, 0, Math.max(2.5, nearR), Math.PI * 0.5, Math.PI * 1.5, false);
  for (let i = 0; i <= safeSteps; i++) {
    ctx.lineTo(cannonXs[i], cannonTopY[i]);
  }
  const endR = coneRadiusAt(len / Math.max(1, beamMaxLen), nearR, farR);
  ctx.quadraticCurveTo(len + endR * 0.3, 0, cannonXs[safeSteps], cannonBotY[safeSteps]);
  for (let i = safeSteps; i >= 0; i--) {
    ctx.lineTo(cannonXs[i], cannonBotY[i]);
  }
  ctx.closePath();
}

/**
 * Draws the iconic thick glowing 3D elliptical white-cyan foam pressure ring wrapping around
 * the water cannon cylinder (exactly like the 3 huge pulsing rings in the Azumarill frame!).
 * `half = 'back'` draws the far arc behind the water column; `half = 'front'` draws the bold foreground arc.
 */
function drawFoamPressureRing(
  ctx: CanvasRenderingContext2D,
  ringX: number,
  ringRY: number,
  ringRX: number,
  thickness: number,
  time: number,
  seed: number,
  alpha: number,
  half: 'back' | 'front'
): void {
  if (alpha <= 0.02 || ringRY < 3) return;
  const segs = 28;
  // In local beam space (+X forward toward camera/enemy, +/-Y vertical cylinder width):
  // The camera sees the front face curving toward -X (angles PI*0.5 .. PI*1.5) wrapping AROUND the cannon!
  const startA = half === 'front' ? Math.PI * 0.44 : -Math.PI * 0.52;
  const endA = half === 'front' ? Math.PI * 1.56 : Math.PI * 0.52;

  const traceArc = (rMul: number, tOff: number) => {
    ctx.beginPath();
    for (let i = 0; i <= segs; i++) {
      const f = i / segs;
      const a = lerp(startA, endA, f);
      const jag =
        1.0 +
        0.055 * Math.sin(a * 9.0 + time * 26.0 + seed + tOff) +
        0.032 * Math.cos(a * 17.0 - time * 40.0 + seed * 2.1);
      const px = ringX + Math.cos(a) * ringRX * rMul * jag;
      const py = Math.sin(a) * ringRY * rMul * jag;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
  };

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (half === 'back') {
    // Subtle luminous cyan back-rim peeking behind the cone edge
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = alpha * 0.34;
    traceArc(1.03, 0.4);
    ctx.strokeStyle = '#62f0ff';
    ctx.lineWidth = thickness * 1.15;
    ctx.stroke();
    ctx.restore();
    return;
  }

  // Front bold 3D ring wrapping tightly over the blue water column!
  // Layer 1: Wide soft electric-cyan outer halo
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = alpha * 0.36;
  traceArc(1.03, 0.2);
  ctx.strokeStyle = '#3eeeff';
  ctx.lineWidth = thickness * 2.35;
  ctx.stroke();

  // Layer 2: Crisp frothy ice-cyan outer body (source-over so it clearly pops over bright cyan water!)
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = alpha * 0.94;
  traceArc(1.02, 0.0);
  ctx.strokeStyle = '#b4fbff';
  ctx.lineWidth = thickness * 1.24;
  ctx.stroke();

  // Layer 3: Thick blazing pure-white frothy core ring
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = alpha * 0.98;
  traceArc(1.01, -0.15);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = thickness * 0.68;
  ctx.stroke();

  ctx.restore();
}

/**
 * Draws the spiky royal-blue & electric-cyan/white radial mouth blast starburst
 * hugging the Pokémon's face right where the water jet erupts (exact Azumarill mouth detail!).
 */
function drawMouthStarburst(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  beamAngle: number,
  baseR: number,
  time: number,
  alpha: number,
  cyanGlow: HTMLCanvasElement,
  whiteCore: HTMLCanvasElement
): void {
  if (alpha <= 0.02) return;
  ctx.save();
  ctx.translate(ox, oy);
  ctx.rotate(beamAngle);

  // Soft glowing cyan bloom around mouth
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = 0.72 * alpha;
  const gR = baseR * 2.9;
  ctx.drawImage(cyanGlow, -gR, -gR, gR * 2, gR * 2);

  // Sharp deep royal-blue splash spikes radiating backward around the cheeks (seen clearly on Azumarill!)
  const blueSpikes = [
    [-2.55, 2.25, 0.16],
    [-2.12, 1.85, 0.14],
    [-1.72, 2.05, 0.15],
    [1.68, 1.95, 0.14],
    [2.18, 2.15, 0.16],
    [2.62, 1.8, 0.13],
  ];
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 0.78 * alpha;
  for (let i = 0; i < blueSpikes.length; i++) {
    const [ang, lenM, wid] = blueSpikes[i];
    const pulse = 0.85 + 0.25 * Math.sin(time * 42.0 + i * 2.1);
    const tipR = baseR * lenM * pulse;
    ctx.beginPath();
    ctx.moveTo(Math.cos(ang - wid) * baseR * 0.35, Math.sin(ang - wid) * baseR * 0.35);
    ctx.lineTo(Math.cos(ang) * tipR, Math.sin(ang) * tipR);
    ctx.lineTo(Math.cos(ang + wid) * baseR * 0.35, Math.sin(ang + wid) * baseR * 0.35);
    ctx.closePath();
    const bg = ctx.createLinearGradient(0, 0, Math.cos(ang) * tipR, Math.sin(ang) * tipR);
    bg.addColorStop(0, '#62f2ff');
    bg.addColorStop(0.55, '#1268f0');
    bg.addColorStop(1, 'rgba(0, 62, 210, 0)');
    ctx.fillStyle = bg;
    ctx.fill();
  }

  // Bright icy-cyan & white starburst splash crown around mouth
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = 0.92 * alpha;
  const spikes = 10;
  ctx.beginPath();
  for (let i = 0; i < spikes * 2; i++) {
    const a = (i / (spikes * 2)) * Math.PI * 2 + Math.sin(time * 12.0) * 0.1;
    const isPeak = i % 2 === 0;
    const rr =
      baseR *
      (isPeak ? 1.7 + 0.48 * Math.sin(i * 2.7 + time * 44.0) : 0.65);
    const px = Math.cos(a) * rr;
    const py = Math.sin(a) * rr;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  const sg = ctx.createRadialGradient(0, 0, baseR * 0.15, 0, 0, baseR * 2.2);
  sg.addColorStop(0.0, '#ffffff');
  sg.addColorStop(0.45, '#b8fcff');
  sg.addColorStop(0.8, '#20dcff');
  sg.addColorStop(1.0, 'rgba(0, 160, 255, 0)');
  ctx.fillStyle = sg;
  ctx.fill();

  // Crisp glowing white mouth core
  ctx.globalAlpha = Math.min(1, alpha);
  const cR = baseR * 1.15;
  ctx.drawImage(whiteCore, -cR, -cR, cR * 2, cR * 2);

  // Clean small circular nozzle lip ring right at mouth exit (matches Azumarill's crisp origin arc!)
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 0.9 * alpha;
  ctx.beginPath();
  ctx.ellipse(baseR * 0.18, 0, baseR * 0.36, baseR * 0.92, 0, Math.PI * 0.45, Math.PI * 1.55);
  ctx.strokeStyle = '#e8feff';
  ctx.lineWidth = Math.max(2.0, baseR * 0.18);
  ctx.lineCap = 'round';
  ctx.stroke();

  ctx.restore();
}

export const WaterGunCanvasOverlay: React.FC<WaterGunCanvasOverlayProps> = ({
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

  // Load puzzle Pokémon artwork (defaulting to Azumarill #184 from the reference, fallback Squirtle #7)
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
        : AZUMARILL_ID;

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
          resolvedId !== AZUMARILL_ID ? AZUMARILL_ID : WATER_FALLBACK_ID;
        void preloadSingleImageAsync(getPokemonArtworkUrl(firstFallbackId), 3000).then((fb) => {
          if (fb) {
            applyImg(fb, false);
          } else if (!cancelled && firstFallbackId !== WATER_FALLBACK_ID) {
            void preloadSingleImageAsync(getPokemonArtworkUrl(WATER_FALLBACK_ID), 2500).then(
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
      cyanGlow: createSoftGlow(
        [
          [0.0, 'rgba(210, 254, 255, 0.98)'],
          [0.32, 'rgba(36, 224, 255, 0.72)'],
          [0.68, 'rgba(0, 118, 255, 0.22)'],
          [1.0, 'rgba(0, 0, 0, 0)'],
        ],
        80
      ),
      whiteCore: createSoftGlow(
        [
          [0.0, 'rgba(255, 255, 255, 1)'],
          [0.42, 'rgba(225, 253, 255, 0.94)'],
          [0.75, 'rgba(64, 234, 255, 0.24)'],
          [1.0, 'rgba(0, 0, 0, 0)'],
        ],
        64
      ),
      sprayDrop: createSoftGlow(
        [
          [0.0, 'rgba(255, 255, 255, 1)'],
          [0.32, 'rgba(220, 252, 255, 0.9)'],
          [0.65, 'rgba(110, 232, 255, 0.35)'],
          [1.0, 'rgba(0, 0, 0, 0)'],
        ],
        40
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

    const CHARGE_COUNT = 24;
    const RIBBON_COUNT = 22; // Perspective-diverging cobalt/cyan/white water jet streaks
    const RING_COUNT = 4; // 3–4 huge glowing 3D white-cyan foam rings traveling down the cone!
    const SPECK_COUNT = 26; // Soft white motion-blurred spray droplets outside the cone edges

    const chargeDrops: ChargeDrop[] = Array.from({ length: CHARGE_COUNT }, (_, i) => ({
      angle: (i / CHARGE_COUNT) * Math.PI * 2 + Math.random() * 0.22,
      dist: 0.24 + Math.random() * 0.84,
      speed: 2.4 + Math.random() * 1.6,
      size: 2.0 + Math.random() * 2.8,
    }));

    const ribbons: StreamRibbon[] = Array.from({ length: RIBBON_COUNT }, (_, i) => {
      const frac = i / (RIBBON_COUNT - 1);
      const lane = (frac - 0.5) * 1.88;
      // Rich anime color distribution matching Azumarill shot: deep cobalt ribs + vivid cyan + bright white highlights + subtle aqua-mint near center
      const tone =
        i % 5 === 0
          ? 0 // deep cobalt
          : i % 5 === 1
            ? 2 // vivid electric cyan
            : i % 5 === 2
              ? 1 // royal blue
              : i % 5 === 3
                ? 4 // pale ice-white streak
                : 3; // bright aqua-mint
      return {
        lane,
        widthFrac: 0.14 + (i % 4) * 0.055,
        tone,
        speed: 18 + (i % 5) * 6,
        phase: i * 1.47,
        alpha: tone === 4 ? 0.62 : tone === 0 ? 0.72 : 0.78,
        dashOffset: Math.random() * Math.PI * 2,
      };
    });

    const rings: PressureRing[] = Array.from({ length: RING_COUNT }, (_, i) => ({
      phase: i / RING_COUNT,
      seed: i * 2.73 + 0.5,
      thicknessMult: 0.92 + (i % 2) * 0.18,
    }));

    const specks: SpraySpeck[] = Array.from({ length: SPECK_COUNT }, (_, i) => ({
      u: Math.random(),
      side: i % 2 === 0 ? -1 : 1,
      offsetMult: 1.08 + Math.random() * 0.52,
      speed: 1.5 + Math.random() * 1.8,
      size: 3.5 + Math.random() * 6.5,
      alpha: 0.55 + Math.random() * 0.42,
      phase: Math.random() * Math.PI * 2,
    }));

    const sortedRings: PressureRing[] = [...rings];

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
      for (let i = 0; i < RING_COUNT; i++) {
        // Pre-stagger rings so 3 bold rings are immediately visible along the expanding cannon!
        rings[i].phase = i / RING_COUNT;
      }
      for (let i = 0; i < SPECK_COUNT; i++) {
        specks[i].u = Math.random() * 0.85;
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

      // 1.0s high-impact anime Water Gun timeline
      const pokeAlpha = smoothstep(0.0, 0.07, p) * (1.0 - smoothstep(0.86, 1.0, p));
      const gatherAlpha = p < 0.16 ? smoothstep(0.0, 0.05, p) * (1.0 - smoothstep(0.1, 0.16, p)) : 0;
      const nozzleAlpha =
        p < 0.15
          ? smoothstep(0.01, 0.14, p)
          : p < 0.82
            ? 0.94 + 0.06 * Math.sin(continuousTime * 48.0)
            : 1.0 - smoothstep(0.82, 0.97, p);
      const fireFlash =
        p >= 0.13 && p < 0.28 ? Math.exp(-(p - 0.13) * 18.0) * smoothstep(0.13, 0.16, p) : 0;
      const beamReach =
        p < 0.14
          ? 0
          : p < 0.29
            ? Math.pow(smoothstep(0.14, 0.29, p), 0.56)
            : 1.0;
      const beamAlpha =
        p < 0.14
          ? 0
          : p < 0.2
            ? smoothstep(0.14, 0.2, p)
            : p < 0.82
              ? 0.97 + 0.03 * Math.sin(continuousTime * 52.0)
              : 1.0 - smoothstep(0.82, 0.97, p);

      // Measure & scale Pokémon artwork cleanly across any viewport
      const minDim = Math.min(width, height);
      const metrics = spriteRef.current;
      const targetVisH = clamp(minDim * 0.34, 78, 270);
      let drawW = targetVisH;
      let drawH = targetVisH;
      let visW = targetVisH;
      let visH = targetVisH;

      if (metrics) {
        const asp = metrics.naturalW / metrics.naturalH;
        drawH = targetVisH / metrics.visHeightFrac;
        drawW = drawH * asp;
        const maxVisW = Math.min(width * 0.38, targetVisH * 1.85);
        if (drawW * metrics.visWidthFrac > maxVisW) {
          const k = maxVisW / (drawW * metrics.visWidthFrac);
          drawW *= k;
          drawH *= k;
        }
        visW = drawW * metrics.visWidthFrac;
        visH = drawH * metrics.visHeightFrac;
      }

      const pokeScale = clamp((visW + visH) * 0.5, 68, 265);
      const padX = clamp(visW * 0.5, 32, width * 0.24);
      const padY = clamp(visH * 0.48, 28, height * 0.26);
      const pokeX = clamp(endpoints.srcNormX * width, padX, width - padX);
      const pokeY = clamp(endpoints.srcNormY * height, padY, height * 0.46);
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

      const shakeAmp = (fireFlash * 7.5 + beamAlpha * 2.2) * (pokeScale / 150);
      const shakeX = Math.sin(continuousTime * 86.0) * shakeAmp;
      const shakeY = Math.cos(continuousTime * 98.0) * shakeAmp;
      const recoil = (fireFlash * 0.08 + beamAlpha * 0.03) * pokeScale;
      const pokeDrawX = pokeX - roughUx * recoil + shakeX * 0.42;
      const pokeDrawY = Math.max(padY * 0.78, pokeY - roughUy * recoil + shakeY * 0.42);

      const leanAngle = facingRight ? 0.14 : -0.14;
      const breathe = 1.0 + Math.sin(continuousTime * 18.0) * 0.018 + fireFlash * 0.05;

      // Exact transformed mouth anchor locked directly to the Pokémon sprite
      const localMouthX = (metrics ? metrics.mouthOffsetXNorm : -0.28) * visW;
      const localMouthY = (metrics ? metrics.mouthOffsetYNorm : -0.1) * visH;
      const smx = localMouthX * flipX * breathe;
      const smy = localMouthY * breathe;
      const cosL = Math.cos(leanAngle);
      const sinL = Math.sin(leanAngle);
      const ox = pokeDrawX + smx * cosL - smy * sinL;
      const oy = pokeDrawY + smx * sinL + smy * cosL;

      const rayDx = destX - ox;
      const rayDy = destY - oy;
      const rayLen = Math.max(1, Math.hypot(rayDx, rayDy));
      const ux = rayDx / rayLen;
      const uy = rayDy / rayLen;
      const beamAngle = Math.atan2(uy, ux);

      const diag = Math.hypot(width, height);
      const beamMaxLen = Math.max(rayLen, diag * 0.96) + 160;
      const beamEndLen = beamMaxLen * beamReach;

      // Dramatic anime foreshortening flare matching Azumarill shot!
      const nearR = pokeScale * 0.125 * (0.72 + 0.28 * beamAlpha);
      const farR =
        nearR +
        Math.max(pokeScale * 1.55, Math.min(minDim * 0.56, beamMaxLen * 0.36)) *
          (0.75 + 0.25 * beamAlpha);

      // Advance the traveling 3D white-cyan foam pressure rings along the cone
      if (beamAlpha > 0.01) {
        const ringSpeed = 1.95; // crisp fast pumping pulses rushing from mouth toward foreground!
        for (let i = 0; i < RING_COUNT; i++) {
          rings[i].phase = (rings[i].phase + dt * ringSpeed) % 1.0;
        }
      }

      // 1. Render Pokémon sprite (always facing the attack destination!)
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

      // 2. Quick straight radial inward water-light droplets during mouth charge (0..0.16s)
      if (gatherAlpha > 0.01) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const pullSpan = pokeScale * 1.25;
        for (let i = 0; i < CHARGE_COUNT; i++) {
          const d = chargeDrops[i];
          d.dist -= d.speed * dt * (1.3 + (1.0 - d.dist) * 2.5);
          if (d.dist <= 0.05) {
            d.dist = 0.72 + Math.random() * 0.35;
            d.angle = Math.random() * Math.PI * 2;
          }
          const ca = Math.cos(d.angle);
          const sa = Math.sin(d.angle);
          const r = d.dist * pullSpan;
          const sx = ox + ca * r;
          const sy = oy + sa * r;
          const a =
            gatherAlpha *
            smoothstep(0.05, 0.22, d.dist) *
            (1.0 - smoothstep(0.8, 1.06, d.dist));
          if (a <= 0.02) continue;

          const gr = d.size * 2.1 * (pokeScale / 145);
          ctx.globalAlpha = a;
          ctx.drawImage(sprites.sprayDrop, sx - gr, sy - gr, gr * 2, gr * 2);
        }
        ctx.restore();
      }

      // 3. MASSIVE PERSPECTIVE-FLARED 3D WATER CANNON WITH PULSING WHITE-CYAN FOAM RINGS!
      if (beamAlpha > 0.01 && beamReach > 0.02) {
        ctx.save();
        ctx.translate(ox, oy);
        ctx.rotate(beamAngle);

        // 3a. Back halves of the 3D foam rings (peeking softly behind the water column)
        for (let i = 0; i < RING_COUNT; i++) {
          const rg = rings[i];
          // Perspective acceleration: rings look bunched near mouth & explode rapidly toward foreground!
          const u = Math.pow(rg.phase, 1.55) * 0.96;
          if (u > beamReach || u < 0.02) continue;
          const rxPos = u * beamMaxLen;
          const localR = coneRadiusAt(u, nearR, farR);
          const ringRY = localR * 1.08;
          const ringRX = ringRY * lerp(0.32, 0.44, u);
          const thickness = clamp(localR * 0.19 * rg.thicknessMult, 2.5, 42);
          const rAlpha =
            beamAlpha *
            smoothstep(0.01, 0.08, u) *
            (1.0 - smoothstep(0.9, 1.0, u));
          drawFoamPressureRing(
            ctx,
            rxPos,
            ringRY,
            ringRX,
            thickness,
            continuousTime,
            rg.seed,
            rAlpha,
            'back'
          );
        }

        // 3b. Soft outer electric-cyan atmospheric bloom around the entire flared cannon
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.5 * beamAlpha;
        traceCannonCone(
          ctx,
          beamEndLen,
          beamMaxLen,
          nearR * 1.28,
          farR * 1.18,
          0.08,
          continuousTime,
          0.6,
          32
        );
        ctx.fillStyle = 'rgba(24, 212, 255, 0.48)';
        ctx.fill();
        ctx.restore();

        // 3c. Rich cobalt-to-electric-cyan 3D cylindrical water column base (source-over for deep anime color!)
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 0.94 * beamAlpha;
        traceCannonCone(
          ctx,
          beamEndLen,
          beamMaxLen,
          nearR,
          farR,
          0.06,
          continuousTime,
          1.3,
          44
        );
        // Cylindrical cross-shading: bright cyan top/mid, deeper cobalt-blue underside & rims
        const cylGrad = ctx.createLinearGradient(0, -farR, 0, farR);
        cylGrad.addColorStop(0.0, '#18b6ff');
        cylGrad.addColorStop(0.18, '#00dcff');
        cylGrad.addColorStop(0.42, '#08c4ff');
        cylGrad.addColorStop(0.68, '#0070f5');
        cylGrad.addColorStop(0.88, '#0048d8');
        cylGrad.addColorStop(1.0, '#10a4ff');
        ctx.fillStyle = cylGrad;
        ctx.fill();

        // 3d. Clip inside the cylinder and paint high-speed perspective-diverging water ribbons!
        ctx.clip();

        // Subtle emerald-aqua luminous tint right near the throat/mouth (direct from the Azumarill shot!)
        const throatLen = Math.min(beamEndLen, beamMaxLen * 0.34);
        const throatGrad = ctx.createRadialGradient(
          throatLen * 0.28,
          0,
          nearR * 0.2,
          throatLen * 0.32,
          0,
          throatLen * 0.95
        );
        throatGrad.addColorStop(0.0, 'rgba(185, 255, 248, 0.85)');
        throatGrad.addColorStop(0.42, 'rgba(36, 240, 214, 0.58)');
        throatGrad.addColorStop(1.0, 'rgba(0, 180, 255, 0)');
        ctx.fillStyle = throatGrad;
        ctx.fillRect(0, -farR, throatLen * 1.2, farR * 2);

        // Longitudinal rushing blue / electric-cyan / ice-white streaks fanning outward from (0,0)
        for (let i = 0; i < RIBBON_COUNT; i++) {
          const rb = ribbons[i];
          const shimmer = 0.72 + 0.28 * Math.sin(continuousTime * rb.speed + rb.phase);
          const nearY = rb.lane * nearR * 0.92;
          const farY = rb.lane * farR * 0.96;
          const wobble = Math.sin(continuousTime * 22.0 + rb.dashOffset) * farR * 0.045;
          const nearHW = Math.max(1.2, nearR * rb.widthFrac * 0.65);
          const farHW = farR * rb.widthFrac * (0.85 + 0.3 * shimmer);

          ctx.beginPath();
          ctx.moveTo(0, nearY - nearHW);
          ctx.quadraticCurveTo(
            beamEndLen * 0.5,
            lerp(nearY, farY, 0.5) + wobble - lerp(nearHW, farHW, 0.5),
            beamEndLen * 1.02,
            farY - farHW
          );
          ctx.lineTo(beamEndLen * 1.02, farY + farHW);
          ctx.quadraticCurveTo(
            beamEndLen * 0.5,
            lerp(nearY, farY, 0.5) + wobble + lerp(nearHW, farHW, 0.5),
            0,
            nearY + nearHW
          );
          ctx.closePath();

          ctx.globalCompositeOperation = rb.tone === 4 ? 'lighter' : 'source-over';
          ctx.globalAlpha = rb.alpha * shimmer * beamAlpha;

          if (rb.tone === 0) {
            ctx.fillStyle = '#0042cc';
          } else if (rb.tone === 1) {
            ctx.fillStyle = '#0a7aff';
          } else if (rb.tone === 2) {
            ctx.fillStyle = '#08e4ff';
          } else if (rb.tone === 3) {
            ctx.fillStyle = '#28f0df';
          } else {
            ctx.fillStyle = 'rgba(220, 254, 255, 0.85)';
          }
          ctx.fill();
        }

        // Fast racing bright-cyan/white velocity highlights surging longitudinally through the column
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 8; i++) {
          const rushU = ((continuousTime * (2.6 + (i % 3) * 0.7) + i * 0.31) % 1.15) - 0.1;
          if (rushU > beamReach) continue;
          const lane = ((i / 7) - 0.5) * 1.45;
          const x0 = Math.max(0, rushU * beamMaxLen);
          const x1 = Math.min(beamEndLen, (rushU + 0.26) * beamMaxLen);
          if (x1 <= x0 + 4) continue;
          const r0 = coneRadiusAt(x0 / beamMaxLen, nearR, farR);
          const r1 = coneRadiusAt(x1 / beamMaxLen, nearR, farR);
          ctx.beginPath();
          ctx.moveTo(x0, lane * r0);
          ctx.lineTo(x1, lane * r1);
          const lg = ctx.createLinearGradient(x0, lane * r0, x1, lane * r1);
          lg.addColorStop(0, 'rgba(180, 252, 255, 0)');
          lg.addColorStop(0.5, `rgba(215, 254, 255, ${0.58 * beamAlpha})`);
          lg.addColorStop(1, 'rgba(180, 252, 255, 0)');
          ctx.strokeStyle = lg;
          ctx.lineWidth = Math.max(2.5, r1 * 0.12);
          ctx.lineCap = 'round';
          ctx.stroke();
        }

        ctx.restore(); // end clip & cone

        // 3e. Front BOLD 3D glowing white-cyan foam pressure rings wrapping OVER the water column!
        // Sort near-to-far so huge foreground ring cleanly overlaps on top
        sortedRings.sort((a, b) => a.phase - b.phase);
        for (let i = 0; i < sortedRings.length; i++) {
          const rg = sortedRings[i];
          const u = Math.pow(rg.phase, 1.55) * 0.96;
          if (u > beamReach || u < 0.02) continue;
          const rxPos = u * beamMaxLen;
          const localR = coneRadiusAt(u, nearR, farR);
          const ringRY = localR * 1.07;
          const ringRX = ringRY * lerp(0.32, 0.44, u);
          const thickness = clamp(localR * 0.2 * rg.thicknessMult, 2.8, 46);
          const rAlpha =
            beamAlpha *
            smoothstep(0.01, 0.07, u) *
            (1.0 - smoothstep(0.92, 1.0, u));
          drawFoamPressureRing(
            ctx,
            rxPos,
            ringRY,
            ringRX,
            thickness,
            continuousTime,
            rg.seed,
            rAlpha,
            'front'
          );
        }

        // 3f. Glowing white motion-blurred spray droplets streaking past outside the upper & lower rims
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < SPECK_COUNT; i++) {
          const sp = specks[i];
          sp.u += sp.speed * dt;
          if (sp.u > 1.05) {
            sp.u = 0.08 + Math.random() * 0.14;
            sp.offsetMult = 1.08 + Math.random() * 0.52;
          }
          if (sp.u > beamReach) continue;

          const sx = sp.u * beamMaxLen;
          const localR = coneRadiusAt(sp.u, nearR, farR);
          const sy =
            sp.side * localR * sp.offsetMult +
            Math.sin(continuousTime * 14.0 + sp.phase) * localR * 0.04;
          const sz = sp.size * (0.65 + sp.u * 1.15) * (pokeScale / 150);
          const fade = smoothstep(0.06, 0.16, sp.u) * beamAlpha * sp.alpha;

          // Slightly elongated along velocity for anime motion blur
          ctx.save();
          ctx.translate(sx, sy);
          ctx.scale(1.65, 0.85);
          ctx.globalAlpha = fade;
          ctx.drawImage(sprites.sprayDrop, -sz, -sz, sz * 2, sz * 2);
          ctx.restore();
        }
        ctx.restore();

        ctx.restore(); // end beam transform
      }

      // 4. Spiky deep-blue & icy-cyan/white starburst + circular nozzle rim on the Pokémon's mouth!
      if (nozzleAlpha > 0.02) {
        const pulse = 1.0 + 0.09 * Math.sin(continuousTime * 48.0);
        const starR = pokeScale * (0.1 + 0.11 * nozzleAlpha + fireFlash * 0.1) * pulse;
        drawMouthStarburst(
          ctx,
          ox,
          oy,
          beamAngle,
          starR,
          continuousTime,
          nozzleAlpha,
          sprites.cyanGlow,
          sprites.whiteCore
        );
      }

      // 5. Crisp brief cyan-white launch flash
      if (fireFlash > 0.02) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = fireFlash * 0.14;
        ctx.fillStyle = '#c8f8ff';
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

export default WaterGunCanvasOverlay;
