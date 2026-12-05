import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Minimize2, Pause, Play, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import { getPokemonArtworkUrl } from '../services/gameBackend';
import { playElementalErrorSound } from '../services/audio';
import { preloadSingleImageAsync } from '../services/assetPreloader';
import { resolveEffectivePokemonId } from './pokemonSpriteTexture';

export type SolarBeamPhase =
  | 'idle'
  | 'gathering'
  | 'charging'
  | 'release'
  | 'sustained'
  | 'dissipation';

export const SOLAR_BEAM_DURATION = 6.8;

const PHASE_LABELS: Record<SolarBeamPhase, string> = {
  idle: 'Idle',
  gathering: 'Gathering',
  charging: 'Charging',
  release: 'Release',
  sustained: 'Sustained Attack',
  dissipation: 'Dissipation',
};

export function prewarmSolarBeamAssets(pokemonId?: number): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  const targetUrl = getPokemonArtworkUrl(resolveEffectivePokemonId(pokemonId));
  return Promise.all([
    preloadSingleImageAsync(targetUrl, 2200),
    preloadSingleImageAsync('/assets/img/pikachu.png', 1500),
  ]).then(() => undefined);
}

export interface SolarBeamCanvasProps {
  /** Monotonic trigger number: incrementing restarts the animation from t=0 */
  trigger?: number;
  /** Whether the animation clock is currently running */
  playing?: boolean;
  /** Loop continuously when sequence ends (for standalone showcase) */
  loop?: boolean;
  /** Speed multiplier (1.0 = full 6.8s cinematic sequence) */
  speedMultiplier?: number;
  /** Puzzle Pokemon ID displayed at the Solar Beam point source */
  pokemonId?: number;
  /** Called once when non-looping sequence finishes */
  onComplete?: () => void;
  /** Optional phase callback (fires only on discrete phase changes) */
  onPhaseChange?: (phase: SolarBeamPhase) => void;
}

interface GatherParticle {
  angle: number;
  startDist: number;
  dist: number;
  angVel: number;
  radialSpeed: number;
  size: number;
  colorIdx: number; // 0=gold, 1=lime, 2=pale
  isLeaf: boolean;
  leafRot: number;
  leafSpin: number;
  streamId: number;
  prevX: number;
  prevY: number;
  hasPrev: boolean;
}

interface RingParticle {
  ringIdx: number;
  theta: number;
  speed: number;
  size: number;
  colorIdx: number;
}

interface BeamParticle {
  t: number; // 0..1+ along cone beam
  speed: number;
  laneOffset: number; // -1..+1 fraction of local cone half-height
  spiralPhase: number;
  size: number;
  colorIdx: number;
  isLeaf: boolean;
  rot: number;
  spin: number;
}

interface EdgeSpark {
  u: number; // 0..1 progress along beam
  offsetY: number; // perpendicular escape offset
  vu: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  colorIdx: number;
}

interface BurstStreak {
  angle: number;
  length: number;
  width: number;
  colorIdx: number;
}

interface RibbonSpec {
  phaseOffset: number;
  wavelengthFactor: number;
  freqSpeed: number;
  radiusMult: number;
  thicknessRatio: number; // thickness relative to local cone radius
  color: string;
  coreColor: string;
  alpha: number;
  isSecondary: boolean;
}

interface ConeLayerSpec {
  pinFrac: number;
  spreadFrac: number;
  edgeColor: string;
  midColor: string;
  centerColor: string;
  baseAlpha: number;
}

interface SpriteMetrics {
  img: HTMLImageElement;
  naturalW: number;
  naturalH: number;
  visWidthFrac: number;
  visHeightFrac: number;
  visCenterXFrac: number;
  visCenterYFrac: number;
  /** Mouth anchor offset relative to visible bounding box center, normalized by visW / visH (for left-facing artwork) */
  mouthOffsetXNorm: number;
  mouthOffsetYNorm: number;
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

function measurePokemonSprite(img: HTMLImageElement): SpriteMetrics {
  const naturalW = Math.max(1, img.naturalWidth || 256);
  const naturalH = Math.max(1, img.naturalHeight || 256);
  let visWidthFrac = 0.78;
  let visHeightFrac = 0.78;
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
          const alpha = data[(y * probeSize + x) * 4 + 3];
          if (alpha > 20) {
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

        // Estimate the front face/mouth edge in the upper-middle head band (24%–48% from top)
        const bandTop = Math.max(minY, Math.floor(minY + boxH * 0.24));
        const bandBot = Math.min(maxY, Math.ceil(minY + boxH * 0.48));
        let sumFrontX = 0;
        let sumFrontY = 0;
        let bandRows = 0;
        for (let y = bandTop; y <= bandBot; y++) {
          for (let x = minX; x <= maxX; x++) {
            if (data[(y * probeSize + x) * 4 + 3] > 64) {
              sumFrontX += x;
              sumFrontY += y;
              bandRows++;
              break;
            }
          }
        }
        if (bandRows > 0) {
          const avgFrontX = sumFrontX / bandRows;
          const avgFrontY = sumFrontY / bandRows;
          mouthOffsetXNorm = clamp((avgFrontX - centerX) / boxW, -0.44, -0.18);
          mouthOffsetYNorm = clamp((avgFrontY - centerY) / boxH, -0.26, -0.02);
        }
      }
    }
  } catch {
    // Fallback metrics when pixel probe is blocked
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

function createGlowSprite(
  innerColor: string,
  midColor: string,
  outerColor: string,
  size = 64
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const gctx = c.getContext('2d');
  if (!gctx) return c;
  const half = size * 0.5;
  const grad = gctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, innerColor);
  grad.addColorStop(0.28, midColor);
  grad.addColorStop(0.62, outerColor);
  grad.addColorStop(1.0, 'rgba(0,0,0,0)');
  gctx.fillStyle = grad;
  gctx.fillRect(0, 0, size, size);
  return c;
}

function createLeafSprite(coreColor: string, glowColor: string, size = 48): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const lctx = c.getContext('2d');
  if (!lctx) return c;

  const half = size * 0.5;

  const aura = lctx.createRadialGradient(half, half, 0, half, half, half);
  aura.addColorStop(0.0, glowColor);
  aura.addColorStop(0.55, 'rgba(132, 255, 64, 0.14)');
  aura.addColorStop(1.0, 'rgba(0,0,0,0)');
  lctx.fillStyle = aura;
  lctx.fillRect(0, 0, size, size);

  // Tapered anime energy leaf silhouette
  lctx.save();
  lctx.translate(half, half);
  lctx.beginPath();
  lctx.moveTo(-size * 0.34, 0);
  lctx.quadraticCurveTo(0, -size * 0.21, size * 0.36, 0);
  lctx.quadraticCurveTo(0, size * 0.21, -size * 0.34, 0);
  lctx.closePath();

  const bodyGrad = lctx.createLinearGradient(-size * 0.34, 0, size * 0.36, 0);
  bodyGrad.addColorStop(0, glowColor);
  bodyGrad.addColorStop(0.55, coreColor);
  bodyGrad.addColorStop(1, '#ffffff');
  lctx.fillStyle = bodyGrad;
  lctx.fill();

  lctx.beginPath();
  lctx.moveTo(-size * 0.28, 0);
  lctx.lineTo(size * 0.3, 0);
  lctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
  lctx.lineWidth = Math.max(1.2, size * 0.035);
  lctx.stroke();
  lctx.restore();

  return c;
}

const CONE_LAYER_SPECS: readonly ConeLayerSpec[] = [
  {
    pinFrac: 0.095,
    spreadFrac: 1.0,
    edgeColor: 'rgba(88, 245, 58, 0.28)',
    midColor: 'rgba(195, 255, 68, 0.42)',
    centerColor: 'rgba(255, 232, 74, 0.56)',
    baseAlpha: 0.92,
  },
  {
    pinFrac: 0.075,
    spreadFrac: 0.72,
    edgeColor: 'rgba(116, 255, 56, 0.52)',
    midColor: 'rgba(218, 255, 76, 0.78)',
    centerColor: 'rgba(255, 244, 128, 0.92)',
    baseAlpha: 0.96,
  },
  {
    pinFrac: 0.055,
    spreadFrac: 0.48,
    edgeColor: 'rgba(255, 224, 62, 0.65)',
    midColor: 'rgba(255, 248, 165, 0.92)',
    centerColor: 'rgba(255, 255, 235, 0.98)',
    baseAlpha: 1.0,
  },
  {
    pinFrac: 0.036,
    spreadFrac: 0.28,
    edgeColor: 'rgba(255, 252, 205, 0.72)',
    midColor: 'rgba(255, 255, 245, 0.96)',
    centerColor: 'rgba(255, 255, 255, 1.0)',
    baseAlpha: 1.0,
  },
];

/**
 * Pre-bakes a pixel-smooth feathered point-to-cone energy beam texture
 * so every point along X has clean radial falloff from rounded origin (x=0) to flared cone (x=W).
 * The stops match the semicircular world-space radial cap at x=0 (0.24 mid, 0.60 edge, 1.0 clear).
 */
function createConeTexture(spec: ConeLayerSpec, texW = 256, texH = 256): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = texW;
  c.height = texH;
  const bctx = c.getContext('2d');
  if (!bctx) return c;

  const midY = texH * 0.5;
  for (let px = 0; px < texW; px++) {
    const u = px / Math.max(1, texW - 1);
    const halfSpan = lerp(spec.pinFrac, spec.spreadFrac, u) * midY;
    const yTop = midY - halfSpan;
    const yBot = midY + halfSpan;
    const g = bctx.createLinearGradient(0, yTop, 0, yBot);
    g.addColorStop(0.0, 'rgba(0,0,0,0)');
    g.addColorStop(0.2, spec.edgeColor);
    g.addColorStop(0.38, spec.midColor);
    g.addColorStop(0.5, spec.centerColor);
    g.addColorStop(0.62, spec.midColor);
    g.addColorStop(0.8, spec.edgeColor);
    g.addColorStop(1.0, 'rgba(0,0,0,0)');
    bctx.fillStyle = g;
    bctx.fillRect(px, yTop, 1.5, halfSpan * 2);
  }
  return c;
}

/**
 * Pre-bakes a semicircular radial arc cap sprite for a cone layer so the beam origin near the
 * Pokémon's mouth forms a smooth circular arc instead of a hard straight vertical line.
 */
function createCircularArcCapSprite(spec: ConeLayerSpec, size = 128): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size * 2;
  const gctx = c.getContext('2d');
  if (!gctx) return c;

  // Center of the circle lies on the right edge (x = size, y = size) so the sprite holds the
  // exact left semicircle (x <= 0 in beam-local space) matching createConeTexture's column x = 0.
  const grad = gctx.createRadialGradient(size, size, 0, size, size, size);
  grad.addColorStop(0.0, spec.centerColor);
  grad.addColorStop(0.24, spec.midColor);
  grad.addColorStop(0.6, spec.edgeColor);
  grad.addColorStop(1.0, 'rgba(0,0,0,0)');

  gctx.fillStyle = grad;
  gctx.beginPath();
  gctx.arc(size, size, size, Math.PI * 0.5, Math.PI * 1.5, false);
  gctx.closePath();
  gctx.fill();
  return c;
}

const RIBBON_SPECS: readonly RibbonSpec[] = [
  // Primary alternating golden-yellow, white-yellow, and luminous lime-green helical ribbons
  {
    phaseOffset: 0.0,
    wavelengthFactor: 0.22,
    freqSpeed: 13.0,
    radiusMult: 1.15,
    thicknessRatio: 0.22,
    color: 'rgba(255, 214, 40, 0.92)',
    coreColor: 'rgba(255, 252, 215, 0.95)',
    alpha: 0.9,
    isSecondary: false,
  },
  {
    phaseOffset: (Math.PI * 2) / 3,
    wavelengthFactor: 0.22,
    freqSpeed: 13.0,
    radiusMult: 1.2,
    thicknessRatio: 0.2,
    color: 'rgba(132, 255, 58, 0.9)',
    coreColor: 'rgba(232, 255, 180, 0.92)',
    alpha: 0.88,
    isSecondary: false,
  },
  {
    phaseOffset: (Math.PI * 4) / 3,
    wavelengthFactor: 0.22,
    freqSpeed: 13.0,
    radiusMult: 1.1,
    thicknessRatio: 0.18,
    color: 'rgba(255, 245, 128, 0.94)',
    coreColor: 'rgba(255, 255, 255, 0.98)',
    alpha: 0.92,
    isSecondary: false,
  },
  // Secondary faster curved energy streaks weaving around the cone
  {
    phaseOffset: 0.95,
    wavelengthFactor: 0.15,
    freqSpeed: 18.2,
    radiusMult: 1.35,
    thicknessRatio: 0.1,
    color: 'rgba(170, 255, 68, 0.86)',
    coreColor: 'rgba(255, 255, 224, 0.9)',
    alpha: 0.78,
    isSecondary: true,
  },
  {
    phaseOffset: 3.1,
    wavelengthFactor: 0.145,
    freqSpeed: 19.4,
    radiusMult: 1.4,
    thicknessRatio: 0.09,
    color: 'rgba(255, 226, 66, 0.88)',
    coreColor: 'rgba(255, 255, 240, 0.92)',
    alpha: 0.76,
    isSecondary: true,
  },
  {
    phaseOffset: 5.05,
    wavelengthFactor: 0.13,
    freqSpeed: 21.6,
    radiusMult: 1.5,
    thicknessRatio: 0.07,
    color: 'rgba(102, 255, 118, 0.78)',
    coreColor: 'rgba(240, 255, 210, 0.85)',
    alpha: 0.68,
    isSecondary: true,
  },
];

const RING_SPECS = [
  { tiltX: 0.38, rotSpeed: 2.3, radiusMult: 1.55, angle0: 0.2, color: '#ffe45e', width: 2.2 },
  { tiltX: 0.44, rotSpeed: -2.9, radiusMult: 1.92, angle0: 1.4, color: '#84ff4d', width: 1.9 },
  { tiltX: 0.31, rotSpeed: 3.6, radiusMult: 2.28, angle0: 2.5, color: '#fff7a8', width: 1.5 },
  { tiltX: 0.52, rotSpeed: -1.8, radiusMult: 2.65, angle0: 4.1, color: '#a3ff3b', width: 1.4 },
] as const;

function pickMovingEndpoints(): {
  srcNormX: number;
  srcNormY: number;
  destNormX: number;
  destNormY: number;
} {
  // Always pick a distinct source zone across the viewport and a distant destination zone
  const srcOnLeft = Math.random() < 0.5;
  const srcNormX = srcOnLeft ? 0.16 + Math.random() * 0.24 : 0.6 + Math.random() * 0.24;
  const srcNormY = 0.2 + Math.random() * 0.6;

  // Aim across toward the opposite side & vary vertical destination freely
  const destNormX = srcOnLeft ? 0.72 + Math.random() * 0.24 : 0.04 + Math.random() * 0.24;
  let destNormY = 0.12 + Math.random() * 0.76;
  if (Math.abs(destNormY - srcNormY) < 0.12) {
    destNormY = srcNormY < 0.5 ? 0.62 + Math.random() * 0.26 : 0.12 + Math.random() * 0.26;
  }

  return { srcNormX, srcNormY, destNormX, destNormY };
}

export const SolarBeamCanvas: React.FC<SolarBeamCanvasProps> = ({
  trigger = 0,
  playing = true,
  loop = true,
  speedMultiplier = 1.0,
  pokemonId = 25,
  onComplete,
  onPhaseChange,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const playingRef = useRef(playing);
  const loopRef = useRef(loop);
  const speedRef = useRef(speedMultiplier);
  const onCompleteRef = useRef(onComplete);
  const onPhaseChangeRef = useRef(onPhaseChange);
  const triggerResetFnRef = useRef<(() => void) | null>(null);
  const spriteMetricsRef = useRef<SpriteMetrics | null>(null);

  playingRef.current = playing;
  loopRef.current = loop;
  speedRef.current = Math.max(0.25, speedMultiplier);
  onCompleteRef.current = onComplete;
  onPhaseChangeRef.current = onPhaseChange;

  // Load crisp transparent reveal-screen Pokemon PNG for the puzzle's pokemonId
  useEffect(() => {
    let cancelled = false;
    let remoteLoaded = false;

    const handleLoaded = (img: HTMLImageElement, isRemote: boolean) => {
      if (cancelled) return;
      if (!isRemote && remoteLoaded) return;
      if (isRemote) remoteLoaded = true;
      spriteMetricsRef.current = measurePokemonSprite(img);
    };

    const localImg = new Image();
    localImg.onload = () => handleLoaded(localImg, false);
    localImg.src = '/assets/img/pikachu.png';

    const resolvedId = Math.max(1, Math.floor(Number(pokemonId || 25)));
    const targetUrl = getPokemonArtworkUrl(resolvedId);
    const remoteImg = new Image();
    remoteImg.crossOrigin = 'anonymous';
    remoteImg.onload = () => handleLoaded(remoteImg, true);
    remoteImg.src = targetUrl;

    return () => {
      cancelled = true;
    };
  }, [pokemonId]);

  useEffect(() => {
    triggerResetFnRef.current?.();
  }, [trigger]);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    const sprites = {
      goldGlow: createGlowSprite(
        'rgba(255,255,255,1)',
        'rgba(255,216,58,0.85)',
        'rgba(255,178,24,0.18)',
        64
      ),
      limeGlow: createGlowSprite(
        'rgba(255,255,240,1)',
        'rgba(138,255,58,0.82)',
        'rgba(64,225,84,0.18)',
        64
      ),
      paleGlow: createGlowSprite(
        'rgba(255,255,255,1)',
        'rgba(255,248,170,0.85)',
        'rgba(235,255,120,0.16)',
        64
      ),
      leafGold: createLeafSprite('#ffe44d', 'rgba(255, 200, 36, 0.9)', 48),
      leafLime: createLeafSprite('#b8ff4d', 'rgba(92, 255, 68, 0.9)', 48),
      cones: CONE_LAYER_SPECS.map((spec) => ({
        spec,
        tex: createConeTexture(spec, 256, 256),
        cap: createCircularArcCapSprite(spec, 128),
      })),
    };

    let width = Math.max(320, container.clientWidth || window.innerWidth);
    let height = Math.max(200, container.clientHeight || window.innerHeight);
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const applyCanvasSize = () => {
      const rect = container.getBoundingClientRect();
      width = Math.max(240, Math.round(rect.width || window.innerWidth));
      height = Math.max(160, Math.round(rect.height || window.innerHeight));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    };
    applyCanvasSize();

    const resizeObserver = new ResizeObserver(() => {
      applyCanvasSize();
    });
    resizeObserver.observe(container);

    const GATHER_COUNT = 320;
    const RING_PARTICLE_COUNT = 44;
    const BEAM_PARTICLE_COUNT = 140;
    const EDGE_SPARK_COUNT = 120;
    const BURST_STREAK_COUNT = 36;

    const gatherParticles: GatherParticle[] = Array.from({ length: GATHER_COUNT }, (_, i) => ({
      angle: 0,
      startDist: 100,
      dist: 100,
      angVel: 1,
      radialSpeed: 1,
      size: 6,
      colorIdx: i % 3,
      isLeaf: i % 8 === 0,
      leafRot: 0,
      leafSpin: 2,
      streamId: i % 5,
      prevX: 0,
      prevY: 0,
      hasPrev: false,
    }));

    const ringParticles: RingParticle[] = Array.from({ length: RING_PARTICLE_COUNT }, (_, i) => ({
      ringIdx: i % RING_SPECS.length,
      theta: (i / RING_PARTICLE_COUNT) * Math.PI * 2 + Math.random() * 0.5,
      speed: (i % 2 === 0 ? 1 : -1) * (2.6 + Math.random() * 2.2),
      size: 6 + Math.random() * 8,
      colorIdx: i % 3,
    }));

    const beamParticles: BeamParticle[] = Array.from({ length: BEAM_PARTICLE_COUNT }, (_, i) => ({
      t: Math.random(),
      speed: 1.25 + Math.random() * 1.45,
      laneOffset: (Math.random() - 0.5) * 1.65,
      spiralPhase: Math.random() * Math.PI * 2,
      size: i % 5 === 0 ? 18 + Math.random() * 12 : 7 + Math.random() * 11,
      colorIdx: i % 3,
      isLeaf: i % 6 === 0,
      rot: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 11.0,
    }));

    const edgeSparks: EdgeSpark[] = Array.from({ length: EDGE_SPARK_COUNT }, (_, i) => ({
      u: 0,
      offsetY: 0,
      vu: 0,
      vy: 0,
      life: 1,
      maxLife: 0.4,
      size: 5,
      colorIdx: i % 3,
    }));

    const burstStreaks: BurstStreak[] = Array.from({ length: BURST_STREAK_COUNT }, (_, i) => ({
      angle: (i / BURST_STREAK_COUNT) * Math.PI * 2 + (Math.random() - 0.5) * 0.14,
      length: 0.4 + Math.random() * 0.9,
      width: 1.4 + Math.random() * 3.0,
      colorIdx: i % 3,
    }));

    const spawnGatherParticle = (p: GatherParticle, initialPhase = true) => {
      p.angle = Math.random() * Math.PI * 2;
      const maxSpan = Math.max(width, height) * 0.68;
      p.startDist = initialPhase
        ? maxSpan * (0.18 + Math.random() * 0.82)
        : maxSpan * (0.62 + Math.random() * 0.38);
      p.dist = p.startDist;
      p.angVel = 0;
      p.radialSpeed = 0.28 + Math.random() * 0.44;
      p.size = 2.6 + Math.random() * 4.8;
      p.isLeaf = false;
      p.leafRot = 0;
      p.leafSpin = 0;
      p.hasPrev = false;
    };

    const respawnEdgeSpark = (sp: EdgeSpark) => {
      sp.u = Math.random() * 0.92;
      const edgeSide = Math.random() > 0.5 ? 1 : -1;
      sp.offsetY = edgeSide * (0.78 + Math.random() * 0.26);
      sp.vu = 0.42 + Math.random() * 0.72;
      sp.vy = edgeSide * (65 + Math.random() * 160) + (Math.random() - 0.5) * 40;
      sp.maxLife = 0.22 + Math.random() * 0.36;
      sp.life = 0;
      sp.size = 4.5 + Math.random() * 7.5;
    };

    let endpoints = pickMovingEndpoints();
    let elapsed = 0;
    let continuousTime = 0;
    let lastPhase: SolarBeamPhase = 'idle';
    let completedNotified = false;
    let lastFrameMs = performance.now();
    let rafId = 0;

    const resetSequence = () => {
      endpoints = pickMovingEndpoints();
      elapsed = 0;
      completedNotified = false;
      lastPhase = 'idle';
      lastFrameMs = performance.now();
      onPhaseChangeRef.current?.('idle');
      for (let i = 0; i < GATHER_COUNT; i++) {
        spawnGatherParticle(gatherParticles[i], true);
      }
      for (let i = 0; i < EDGE_SPARK_COUNT; i++) {
        edgeSparks[i].life = edgeSparks[i].maxLife;
      }
      if (playingRef.current && rafId === 0) {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    triggerResetFnRef.current = resetSequence;
    resetSequence();

    const pickGlowSprite = (idx: number) =>
      idx === 0 ? sprites.goldGlow : idx === 1 ? sprites.limeGlow : sprites.paleGlow;

    /**
     * Draws back or front half of 3D helical spiral ribbons along the beam-local X axis (0..beamEndLen),
     * tapering smoothly to zero thickness at the circular-arc origin near x=0.
     */
    const drawConicalHelicalRibbons = (
      halfPass: 'back' | 'front',
      beamEndLen: number,
      beamMaxLen: number,
      halfHNear: number,
      halfHFar: number,
      beamIntensity: number,
      phaseTime: number
    ) => {
      if (beamEndLen < 12 || beamIntensity <= 0.02) return;
      const stepX = Math.max(6, Math.round(beamMaxLen / 160));
      const baseWaveLen = Math.max(120, beamMaxLen * 0.92);

      for (let r = 0; r < RIBBON_SPECS.length; r++) {
        const spec = RIBBON_SPECS[r];
        const waveLen = baseWaveLen * spec.wavelengthFactor;
        const twoPiOverLambda = (Math.PI * 2) / waveLen;

        let inRun = false;
        const runPtsX: number[] = [];
        const runPtsY: number[] = [];
        const runHalfWidths: number[] = [];

        const flushSegment = () => {
          if (runPtsX.length < 2) {
            runPtsX.length = 0;
            runPtsY.length = 0;
            runHalfWidths.length = 0;
            return;
          }
          const depthScale = halfPass === 'back' ? 0.42 : 1.0;

          ctx.beginPath();
          for (let k = 0; k < runPtsX.length; k++) {
            const x = runPtsX[k];
            const y = runPtsY[k] - runHalfWidths[k];
            if (k === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          for (let k = runPtsX.length - 1; k >= 0; k--) {
            ctx.lineTo(runPtsX[k], runPtsY[k] + runHalfWidths[k]);
          }
          ctx.closePath();

          ctx.globalAlpha = spec.alpha * beamIntensity * depthScale;
          ctx.fillStyle = spec.color;
          ctx.fill();

          if (halfPass === 'front' || !spec.isSecondary) {
            ctx.beginPath();
            for (let k = 0; k < runPtsX.length; k++) {
              const x = runPtsX[k];
              const y = runPtsY[k] - runHalfWidths[k] * 0.34;
              if (k === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }
            for (let k = runPtsX.length - 1; k >= 0; k--) {
              ctx.lineTo(runPtsX[k], runPtsY[k] + runHalfWidths[k] * 0.34);
            }
            ctx.closePath();
            ctx.globalAlpha = spec.alpha * beamIntensity * depthScale * 0.94;
            ctx.fillStyle = spec.coreColor;
            ctx.fill();
          }

          runPtsX.length = 0;
          runPtsY.length = 0;
          runHalfWidths.length = 0;
        };

        for (let x = 0; x <= beamEndLen; x += stepX) {
          const uCone = x / Math.max(1, beamMaxLen);
          const localConeHalfH = lerp(halfHNear, halfHFar, uCone);
          const rootTight = smoothstep(0.0, 0.045, uCone);
          const spiralRadius = localConeHalfH * spec.radiusMult * (0.2 + 0.8 * rootTight);

          const theta = x * twoPiOverLambda - phaseTime * spec.freqSpeed + spec.phaseOffset;
          const sinT = Math.sin(theta);
          const cosT = Math.cos(theta);

          const isCurrentHalf = halfPass === 'front' ? cosT >= -0.06 : cosT <= 0.06;

          if (isCurrentHalf) {
            runPtsX.push(x);
            runPtsY.push(sinT * spiralRadius);
            // Taper ribbon thickness to 0 at x=0 so no blunt vertical edge appears near the mouth
            runHalfWidths.push(Math.max(0.1, localConeHalfH * spec.thicknessRatio * 0.5 * rootTight));
            inRun = true;
          } else if (inRun) {
            flushSegment();
            inRun = false;
          }
        }
        if (inRun) flushSegment();
      }
      ctx.globalAlpha = 1;
    };

    const renderFrame = (nowMs: number) => {
      if (!playingRef.current) {
        rafId = 0;
        return;
      }
      const rawDt = (nowMs - lastFrameMs) * 0.001;
      lastFrameMs = nowMs;
      const dt = Math.min(Math.max(rawDt, 0), 0.036);
      continuousTime += dt;

      elapsed += dt * speedRef.current;
      if (elapsed >= SOLAR_BEAM_DURATION) {
        if (loopRef.current) {
          elapsed = elapsed % SOLAR_BEAM_DURATION;
          resetSequence();
        } else {
          elapsed = SOLAR_BEAM_DURATION;
          if (!completedNotified) {
            completedNotified = true;
            onCompleteRef.current?.();
            rafId = 0;
            return;
          }
        }
      }

      let phase: SolarBeamPhase = 'idle';
      if (elapsed < 0.45) phase = 'idle';
      else if (elapsed < 1.85) phase = 'gathering';
      else if (elapsed < 3.05) phase = 'charging';
      else if (elapsed < 3.55) phase = 'release';
      else if (elapsed < 5.55) phase = 'sustained';
      else phase = 'dissipation';

      if (phase !== lastPhase) {
        lastPhase = phase;
        onPhaseChangeRef.current?.(phase);
      }

      const gatherMix =
        elapsed < 0.45
          ? 0.14
          : elapsed < 1.85
            ? 0.14 + smoothstep(0.45, 1.85, elapsed) * 0.86
            : elapsed < 3.05
              ? 1.0
              : 1.0 - smoothstep(3.05, 3.6, elapsed);

      const orbCharge =
        elapsed < 0.8
          ? smoothstep(0.2, 0.8, elapsed) * 0.22
          : elapsed < 3.05
            ? 0.22 + smoothstep(0.8, 2.9, elapsed) * 0.78
            : elapsed < 5.55
              ? 0.92 + 0.08 * Math.sin(continuousTime * 28.0)
              : Math.max(0, 1.0 - smoothstep(5.55, 6.6, elapsed));

      const pinchCurve =
        elapsed >= 2.82 && elapsed < 3.05
          ? smoothstep(2.82, 3.05, elapsed)
          : elapsed >= 3.05 && elapsed < 3.18
            ? 1.0 - smoothstep(3.05, 3.18, elapsed)
            : 0;

      const releaseFlash =
        elapsed >= 3.03 && elapsed < 3.65
          ? Math.exp(-(elapsed - 3.03) * 6.5) * smoothstep(3.03, 3.07, elapsed)
          : 0;

      const beamReach =
        elapsed < 3.05
          ? 0
          : elapsed < 3.28
            ? Math.pow(smoothstep(3.05, 3.28, elapsed), 0.7)
            : 1.0;

      const beamIntensity =
        elapsed < 3.05
          ? 0
          : elapsed < 3.2
            ? smoothstep(3.05, 3.2, elapsed)
            : elapsed < 5.55
              ? 0.95 + 0.05 * Math.sin(continuousTime * 34.0)
              : Math.max(0, 1.0 - smoothstep(5.55, 6.65, elapsed));

      const dissipationFade =
        elapsed >= 5.55 ? 1.0 - smoothstep(5.55, 6.8, elapsed) : 1.0;

      // Measure stage & scale Pokemon artwork + all VFX directly relative to Pokemon dimensions
      const minDim = Math.min(width, height);
      const metrics = spriteMetricsRef.current;
      const targetPokeVisH = clamp(minDim * 0.24, 64, 230);

      let drawW = targetPokeVisH;
      let drawH = targetPokeVisH;
      let visW = targetPokeVisH;
      let visH = targetPokeVisH;

      if (metrics) {
        const aspect = metrics.naturalW / metrics.naturalH;
        drawH = targetPokeVisH / metrics.visHeightFrac;
        drawW = drawH * aspect;

        // Guard width on very wide creatures (e.g. Rayquaza / Charizard)
        const maxDrawW = Math.min(width * 0.34, targetPokeVisH * 1.9);
        if (drawW * metrics.visWidthFrac > maxDrawW) {
          const shrink = maxDrawW / (drawW * metrics.visWidthFrac);
          drawW *= shrink;
          drawH *= shrink;
        }
        visW = drawW * metrics.visWidthFrac;
        visH = drawH * metrics.visHeightFrac;
      }

      // Unified Pokemon scale anchor so small/large creatures proportion the orb & cone neatly
      const pokeScale = clamp((visW + visH) * 0.5, 54, 260);

      // Map randomized endpoints cleanly inside viewport & keep target inside a natural forward cone
      const padX = clamp(visW * 0.62, 36, width * 0.28);
      const padY = clamp(visH * 0.62, 36, height * 0.28);
      const pokeX = clamp(endpoints.srcNormX * width, padX, width - padX);
      const pokeY = clamp(endpoints.srcNormY * height, padY, height - padY);
      const destX = endpoints.destNormX * width;
      const rawHoriz = Math.max(40, Math.abs(destX - pokeX));
      const destY = clamp(
        endpoints.destNormY * height,
        pokeY - rawHoriz * 0.85,
        pokeY + rawHoriz * 0.85
      );

      const roughDx = destX - pokeX;
      const roughDy = destY - pokeY;
      const roughLen = Math.max(1, Math.hypot(roughDx, roughDy));
      const roughUx = roughDx / roughLen;
      const roughUy = roughDy / roughLen;
      const roughAngle = Math.atan2(roughUy, roughUx);
      const facingRight = roughUx >= 0;
      const flipX = facingRight ? -1 : 1;

      // Compute exact Pokémon draw transform first so the beam source locks to the mouth on every frame
      const shakeAmp = (releaseFlash * 8.0 + beamIntensity * 1.3) * (pokeScale / 135);
      const shakeX = Math.sin(continuousTime * 71.0) * shakeAmp;
      const shakeY = Math.cos(continuousTime * 83.0) * shakeAmp;
      const floatY = Math.sin(continuousTime * 7.2) * (pokeScale * 0.025);
      const recoil = (releaseFlash * 0.08 + beamIntensity * 0.025) * pokeScale;
      const pokeDrawX = pokeX - roughUx * recoil + shakeX * 0.45;
      const pokeDrawY = pokeY - roughUy * recoil + floatY + shakeY * 0.45;

      const leanAngle = facingRight
        ? clamp(roughAngle * 0.4, -0.48, 0.48)
        : clamp(-Math.atan2(roughDy, -roughDx) * 0.4, -0.48, 0.48);
      const breathe = 1.0 + Math.sin(continuousTime * 9.0) * 0.02 + pinchCurve * 0.04;

      // Transform local mouth coordinates through the identical Pokémon matrix
      const localMouthX = (metrics ? metrics.mouthOffsetXNorm : -0.3) * visW;
      const localMouthY = (metrics ? metrics.mouthOffsetYNorm : -0.14) * visH;
      const scaledMouthX = localMouthX * flipX * breathe;
      const scaledMouthY = localMouthY * breathe;
      const cosLean = Math.cos(leanAngle);
      const sinLean = Math.sin(leanAngle);
      const mouthWorldX = pokeDrawX + scaledMouthX * cosLean - scaledMouthY * sinLean;
      const mouthWorldY = pokeDrawY + scaledMouthX * sinLean + scaledMouthY * cosLean;

      // Align the beam ray directly from the Pokémon's mouth to the destination
      const rayDx = destX - mouthWorldX;
      const rayDy = destY - mouthWorldY;
      const rayLen = Math.max(1, Math.hypot(rayDx, rayDy));
      const ux = rayDx / rayLen;
      const uy = rayDy / rayLen;
      const beamAngle = Math.atan2(uy, ux);

      // Lock point-source emission right at the mouth with a tiny forward offset so the circular arc hugs it
      const mouthClearance = pokeScale * 0.08;
      const ox = mouthWorldX + ux * mouthClearance;
      const oy = mouthWorldY + uy * mouthClearance;

      // Ray travels through randomized destination point and cleanly past the viewport boundary
      const viewportDiag = Math.hypot(width, height);
      const beamMaxLen = Math.max(rayLen, viewportDiag * 1.15) + 240;
      const beamEndLen = beamMaxLen * beamReach;

      // Rounded origin -> conical expansion sized directly from Pokemon dimensions
      const maxOrbR = pokeScale * 0.34;
      const halfHNear = pokeScale * 0.082 * (0.45 + 0.55 * beamIntensity);
      const halfHFar =
        halfHNear +
        Math.max(pokeScale * 1.1, beamMaxLen * 0.195) * (0.55 + 0.45 * beamIntensity);

      // 1. Transparent canvas clear (uses the app's existing background with no separate backdrop)
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      // Soft aura behind the Pokemon at source synced with energy build
      ctx.globalCompositeOperation = 'lighter';
      const pokeVisAlpha =
        smoothstep(0.0, 0.22, elapsed) * (1.0 - smoothstep(6.2, 6.8, elapsed));

      if (pokeVisAlpha > 0.01) {
        const auraR = pokeScale * (0.85 + orbCharge * 0.55 + releaseFlash * 0.45);
        ctx.globalAlpha = (0.18 + orbCharge * 0.42) * pokeVisAlpha;
        ctx.drawImage(sprites.limeGlow, pokeDrawX - auraR, pokeDrawY - auraR, auraR * 2, auraR * 2);
      }

      // 2. Render Pokemon artwork at the moving source, facing & leaning toward destination
      if (metrics && pokeVisAlpha > 0.01) {
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = pokeVisAlpha;

        ctx.translate(pokeDrawX, pokeDrawY);
        ctx.rotate(leanAngle);
        ctx.scale(flipX * breathe, breathe);

        const shiftX = (0.5 - metrics.visCenterXFrac) * drawW;
        const shiftY = (0.5 - metrics.visCenterYFrac) * drawH;
        ctx.drawImage(metrics.img, -drawW * 0.5 + shiftX, -drawH * 0.5 + shiftY, drawW, drawH);
        ctx.restore();
      }

      ctx.globalCompositeOperation = 'lighter';

      // 3. Straight radial collection of small light points pulling directly into (ox, oy)
      if (gatherMix > 0.01 && dissipationFade > 0.01) {
        const pullAccel = 0.32 + smoothstep(0.35, 2.85, elapsed) * 2.55;
        const maxSpan = Math.max(width, height) * 0.68;

        for (let i = 0; i < GATHER_COUNT; i++) {
          const p = gatherParticles[i];
          const normD = clamp01(p.dist / maxSpan);
          const speedBoost = 0.65 + (1.0 - normD) * (1.0 - normD) * 3.8;

          if (playingRef.current) {
            p.dist -= p.radialSpeed * maxSpan * pullAccel * speedBoost * dt;

            if (p.dist <= 4) {
              if (elapsed < 2.95) {
                spawnGatherParticle(p, false);
              } else {
                p.dist = 0;
              }
            }
          }

          if (p.dist <= 1) continue;

          const cosA = Math.cos(p.angle);
          const sinA = Math.sin(p.angle);
          const px = ox + cosA * p.dist;
          const py = oy + sinA * p.dist;
          const edgeFade =
            smoothstep(0.0, 0.09, p.dist / maxSpan) *
            (1.0 - smoothstep(0.78, 1.0, p.dist / maxSpan));
          const pAlpha = clamp01((0.3 + gatherMix * 0.7) * edgeFade * dissipationFade);
          const scaleFactor = clamp(pokeScale / 135, 0.65, 1.35);
          const nearShrink = 0.62 + 0.38 * smoothstep(0.0, 0.25, normD);
          const glowR = p.size * 1.65 * scaleFactor * nearShrink;

          if (pAlpha > 0.02) {
            // Subtle straight inward streak aligned strictly along the radial ray
            const streakLen = Math.min(
              p.dist * 0.28,
              (5 + speedBoost * 8.5 * gatherMix) * p.radialSpeed * scaleFactor
            );
            if (streakLen > 1.5 && gatherMix > 0.2) {
              ctx.beginPath();
              ctx.moveTo(px + cosA * streakLen, py + sinA * streakLen);
              ctx.lineTo(px, py);
              ctx.strokeStyle =
                p.colorIdx === 0
                  ? `rgba(255, 228, 96, ${pAlpha * 0.42})`
                  : p.colorIdx === 1
                    ? `rgba(154, 255, 78, ${pAlpha * 0.42})`
                    : `rgba(255, 252, 210, ${pAlpha * 0.48})`;
              ctx.lineWidth = Math.max(0.8, p.size * 0.24 * scaleFactor * nearShrink);
              ctx.lineCap = 'round';
              ctx.stroke();
            }

            // Soft glowing radial light point
            ctx.globalAlpha = pAlpha * 0.92;
            const spr = pickGlowSprite(p.colorIdx);
            ctx.drawImage(spr, px - glowR, py - glowR, glowR * 2, glowR * 2);

            // Crisp bright pinpoint center
            const dotR = Math.max(0.9, p.size * 0.26 * scaleFactor * nearShrink);
            ctx.globalAlpha = pAlpha;
            ctx.fillStyle = '#ffffff';
            ctx.beginPath();
            ctx.arc(px, py, dotR, 0, Math.PI * 2);
            ctx.fill();
          }

          p.prevX = px;
          p.prevY = py;
          p.hasPrev = true;
        }
        ctx.globalAlpha = 1;
      }

      // 4. Beam-Local Frame aligned along randomized ray from Point Source (ox, oy) -> Destination
      if (beamIntensity > 0.01 && beamReach > 0.02) {
        ctx.save();
        ctx.translate(ox, oy);
        ctx.rotate(beamAngle);

        // 4a. Back-half Helical Spiral Ribbons (behind cone core)
        if (beamReach > 0.04) {
          drawConicalHelicalRibbons(
            'back',
            beamEndLen,
            beamMaxLen,
            halfHNear,
            halfHFar,
            beamIntensity,
            continuousTime
          );
        }

        // 4b. Multi-layer Circular-Arc Origin -> Conical Solar Beam
        // Each layer joins a matched semicircular radial cap (x <= 0, facing the Pokémon's mouth)
        // seamlessly to the feathered cone body (x >= 0) so there is zero flat straight line at source.
        const shimmerScales = [
          1.0 + 0.06 * Math.sin(continuousTime * 41.0),
          1.0 + 0.045 * Math.cos(continuousTime * 53.0),
          1.0,
          1.0,
        ];
        const coneVisualHalfH = halfHFar * 2.1;

        for (let i = 0; i < sprites.cones.length; i++) {
          const layer = sprites.cones[i];
          const layerHalfH = coneVisualHalfH * shimmerScales[i];
          const capR = Math.max(4, layerHalfH * layer.spec.pinFrac);
          ctx.globalAlpha = layer.spec.baseAlpha * beamIntensity;

          // Left semicircular arc cap hugging the mouth / charging orb (x in [-capR, 0])
          ctx.drawImage(layer.cap, -capR, -capR, capR, capR * 2);

          // Expanding feathered cone body starting cleanly at x = 0 (x in [0, beamEndLen])
          ctx.save();
          ctx.beginPath();
          ctx.rect(0, -layerHalfH * 1.15, beamEndLen, layerHalfH * 2.3);
          ctx.clip();
          ctx.drawImage(layer.tex, 0, -layerHalfH, beamMaxLen, layerHalfH * 2);
          ctx.restore();
        }
        ctx.globalAlpha = 1;

        // Subtle luminous circular-arc collar framing the rounded beam origin
        const collarR = Math.max(maxOrbR * 0.72, coneVisualHalfH * CONE_LAYER_SPECS[1].pinFrac * 0.78);
        ctx.save();
        ctx.globalAlpha = 0.55 * beamIntensity;
        ctx.strokeStyle = 'rgba(255, 252, 205, 0.9)';
        ctx.lineWidth = Math.max(1.5, pokeScale * 0.022);
        ctx.beginPath();
        ctx.arc(0, 0, collarR, Math.PI * 0.58, Math.PI * 1.42, false);
        ctx.stroke();
        ctx.restore();

        // 4c. Glowing Energy Streaks & Spinning Leaf Fragments racing along the expanding cone
        if (beamReach > 0.08) {
          for (let i = 0; i < BEAM_PARTICLE_COUNT; i++) {
            const bp = beamParticles[i];
            if (playingRef.current) {
              bp.t += bp.speed * dt;
              bp.rot += bp.spin * dt;
              if (bp.t > 1.05) {
                bp.t = Math.random() * 0.05;
                bp.laneOffset = (Math.random() - 0.5) * 1.65;
              }
            }

            if (bp.t > beamReach) continue;
            const bx = bp.t * beamMaxLen;
            const localHalfH = lerp(halfHNear, halfHFar, bp.t);
            const swirlY =
              Math.sin(bp.t * 16.0 - continuousTime * 14.0 + bp.spiralPhase) *
              localHalfH *
              0.32;
            const by = bp.laneOffset * localHalfH + swirlY;
            const fade = smoothstep(0.0, 0.07, bp.t) * beamIntensity;
            const sz = bp.size * (0.55 + bp.t * 0.75) * (pokeScale / 135);

            if (bp.isLeaf) {
              ctx.save();
              ctx.translate(bx, by);
              ctx.rotate(bp.rot);
              ctx.globalAlpha = fade * 0.95;
              const lTex = bp.colorIdx === 1 ? sprites.leafLime : sprites.leafGold;
              ctx.drawImage(lTex, -sz, -sz, sz * 2, sz * 2);
              ctx.restore();
            } else {
              ctx.globalAlpha = fade * 0.88;
              const spr = pickGlowSprite(bp.colorIdx);
              ctx.drawImage(spr, bx - sz * 1.9, by - sz * 0.52, sz * 3.8, sz * 1.04);
            }
          }

          // Sparks escaping outward from the upper and lower cone edges
          for (let i = 0; i < EDGE_SPARK_COUNT; i++) {
            const sp = edgeSparks[i];
            if (playingRef.current) {
              sp.life += dt;
              sp.u += sp.vu * dt;
              sp.offsetY += (sp.vy * dt) / Math.max(20, lerp(halfHNear, halfHFar, sp.u));
              if (sp.life >= sp.maxLife && beamIntensity > 0.25) {
                respawnEdgeSpark(sp);
              }
            }
            const k = 1.0 - clamp01(sp.life / sp.maxLife);
            if (k <= 0.02 || sp.u > beamReach) continue;
            const sx = sp.u * beamMaxLen;
            const sy = sp.offsetY * lerp(halfHNear, halfHFar, sp.u);
            const sz = sp.size * (pokeScale / 135);
            ctx.globalAlpha = k * beamIntensity * 0.9;
            const spr = pickGlowSprite(sp.colorIdx);
            ctx.drawImage(spr, sx - sz, sy - sz, sz * 2, sz * 2);
          }
          ctx.globalAlpha = 1;
        }

        // 4d. Front-half Helical Spiral Energy Ribbons (wrapping cleanly in front of beam core)
        if (beamReach > 0.04) {
          drawConicalHelicalRibbons(
            'front',
            beamEndLen,
            beamMaxLen,
            halfHNear,
            halfHFar,
            beamIntensity,
            continuousTime
          );
        }

        ctx.restore();
      }

      // 5. Point-Source Pulsating Energy Orb & Rotating Elliptical Rings at (ox, oy)
      if (orbCharge > 0.01) {
        const pulse =
          1.0 + 0.09 * Math.sin(continuousTime * 19.0) + 0.05 * Math.cos(continuousTime * 31.0);
        const beamFocusShrink = 1.0 - beamIntensity * 0.36;
        const compressScale = (1.0 - pinchCurve * 0.44 + releaseFlash * 0.55) * beamFocusShrink;
        const orbR = maxOrbR * (0.28 + 0.72 * orbCharge) * pulse * compressScale;

        const outerR = orbR * (3.4 + releaseFlash * 2.6);
        const auraGrad = ctx.createRadialGradient(ox, oy, 0, ox, oy, outerR);
        auraGrad.addColorStop(0.0, `rgba(255, 255, 255, ${0.96 * orbCharge})`);
        auraGrad.addColorStop(0.18, `rgba(255, 240, 128, ${0.78 * orbCharge})`);
        auraGrad.addColorStop(0.45, `rgba(148, 255, 58, ${0.34 * orbCharge})`);
        auraGrad.addColorStop(0.75, `rgba(74, 222, 92, ${0.12 * orbCharge})`);
        auraGrad.addColorStop(1.0, 'rgba(0,0,0,0)');

        ctx.fillStyle = auraGrad;
        ctx.beginPath();
        ctx.arc(ox, oy, outerR, 0, Math.PI * 2);
        ctx.fill();

        const coreGrad = ctx.createRadialGradient(ox, oy, 0, ox, oy, orbR * 1.1);
        coreGrad.addColorStop(0.0, 'rgba(255, 255, 255, 1)');
        coreGrad.addColorStop(0.42, `rgba(255, 252, 212, ${0.96 * orbCharge})`);
        coreGrad.addColorStop(0.78, `rgba(255, 218, 52, ${0.72 * orbCharge})`);
        coreGrad.addColorStop(1.0, 'rgba(132, 255, 58, 0)');
        ctx.fillStyle = coreGrad;
        ctx.beginPath();
        ctx.arc(ox, oy, orbR * 1.1, 0, Math.PI * 2);
        ctx.fill();

        const ringVis = orbCharge * (1.0 - beamIntensity * 0.42) * dissipationFade;
        if (ringVis > 0.03) {
          for (let r = 0; r < RING_SPECS.length; r++) {
            const spec = RING_SPECS[r];
            const rot = spec.angle0 + continuousTime * spec.rotSpeed;
            const rx = orbR * spec.radiusMult * (1.0 - pinchCurve * 0.35);
            const ry = rx * spec.tiltX;

            ctx.save();
            ctx.translate(ox, oy);
            ctx.rotate(rot);
            ctx.globalAlpha = ringVis * 0.78;
            ctx.strokeStyle = spec.color;
            ctx.lineWidth = spec.width * (pokeScale / 130);
            ctx.beginPath();
            ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
            ctx.stroke();

            ctx.globalAlpha = ringVis * 0.55;
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = Math.max(1, spec.width * 0.42 * (pokeScale / 130));
            ctx.beginPath();
            ctx.ellipse(0, 0, rx, ry, 0, rot * 1.7, rot * 1.7 + Math.PI * 0.75);
            ctx.stroke();
            ctx.restore();
          }

          for (let i = 0; i < RING_PARTICLE_COUNT; i++) {
            const rp = ringParticles[i];
            const spec = RING_SPECS[rp.ringIdx];
            if (playingRef.current) {
              rp.theta += rp.speed * dt;
            }
            const rot = spec.angle0 + continuousTime * spec.rotSpeed;
            const rx = orbR * spec.radiusMult * (1.0 - pinchCurve * 0.35);
            const ry = rx * spec.tiltX;
            const lx = Math.cos(rp.theta) * rx;
            const ly = Math.sin(rp.theta) * ry;
            const cosR = Math.cos(rot);
            const sinR = Math.sin(rot);
            const px = ox + lx * cosR - ly * sinR;
            const py = oy + lx * sinR + ly * cosR;
            const rSz = rp.size * (pokeScale / 135);

            ctx.globalAlpha = ringVis * 0.92;
            const spr = pickGlowSprite(rp.colorIdx);
            ctx.drawImage(spr, px - rSz, py - rSz, rSz * 2, rSz * 2);
          }
        }
        ctx.globalAlpha = 1;
      }

      // 6. Radial Light Streaks & Soft Screen Flash during Release
      if (releaseFlash > 0.01) {
        const streakBaseLen = pokeScale * (1.6 + (1.0 - releaseFlash) * 2.8);
        for (let i = 0; i < BURST_STREAK_COUNT; i++) {
          const st = burstStreaks[i];
          const len = streakBaseLen * st.length;
          const x1 = ox + Math.cos(st.angle) * (maxOrbR * 0.45);
          const y1 = oy + Math.sin(st.angle) * (maxOrbR * 0.45);
          const x2 = ox + Math.cos(st.angle) * len;
          const y2 = oy + Math.sin(st.angle) * len;

          ctx.globalAlpha = releaseFlash * 0.85;
          ctx.strokeStyle =
            st.colorIdx === 0 ? '#ffe566' : st.colorIdx === 1 ? '#9eff4d' : '#ffffff';
          ctx.lineWidth = st.width * (0.5 + releaseFlash) * (pokeScale / 135);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }

        ctx.globalAlpha = releaseFlash * 0.16;
        ctx.fillStyle = '#fff9d6';
        ctx.fillRect(0, 0, width, height);
        ctx.globalAlpha = 1;
      }

      ctx.restore();
      rafId = window.requestAnimationFrame(renderFrame);
    };

    if (playingRef.current) {
      lastFrameMs = performance.now();
      rafId = window.requestAnimationFrame(renderFrame);
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      triggerResetFnRef.current = null;
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full bg-transparent overflow-hidden select-none"
    >
      <canvas ref={canvasRef} className="block w-full h-full bg-transparent" />
    </div>
  );
};

export interface SolarBeamOverlayProps {
  trigger: number;
  playing: boolean;
  onDone: () => void;
  previewMode?: boolean;
  pokemonId?: number;
}

export const SolarBeamOverlay: React.FC<SolarBeamOverlayProps> = ({
  trigger,
  playing,
  onDone,
  previewMode = false,
  pokemonId = 25,
}) => {
  const speedMultiplier = previewMode ? 1.0 : SOLAR_BEAM_DURATION;

  return (
    <div
      aria-hidden="true"
      className={`absolute inset-0 w-full h-full pointer-events-none [&_*]:!pointer-events-none z-[120] transition-opacity duration-200 bg-transparent ${
        playing ? 'opacity-100 visible' : 'opacity-0 invisible'
      }`}
    >
      <SolarBeamCanvas
        trigger={trigger}
        playing={playing}
        loop={false}
        speedMultiplier={speedMultiplier}
        pokemonId={pokemonId}
        onComplete={onDone}
      />
    </div>
  );
};

export const SolarBeamCanvasOverlay = SolarBeamOverlay;

export interface SolarBeamExperienceProps {
  pokemonId?: number;
}

export const SolarBeamExperience: React.FC<SolarBeamExperienceProps> = ({ pokemonId }) => {
  const resolvedPokemonId = useMemo(() => {
    if (pokemonId && pokemonId > 0) return pokemonId;
    if (typeof window !== 'undefined') {
      const q = Number(new URLSearchParams(window.location.search).get('pokemonId') || 0);
      if (q > 0) return Math.floor(q);
    }
    return 25;
  }, [pokemonId]);

  const [playing, setPlaying] = useState(true);
  const [trigger, setTrigger] = useState(1);
  const [muted, setMuted] = useState(true);
  const [phase, setPhase] = useState<SolarBeamPhase>('idle');
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const handleReplay = useCallback(() => {
    setPlaying(true);
    setTrigger((t) => t + 1);
    if (!muted) {
      playElementalErrorSound('SOLAR_BEAM');
    }
  }, [muted]);

  const handleToggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen restricted inside iframe
    }
  }, []);

  return (
    <main className="relative w-screen h-[100dvh] bg-transparent overflow-hidden select-none">
      <SolarBeamCanvas
        trigger={trigger}
        playing={playing}
        loop={true}
        speedMultiplier={1.0}
        pokemonId={resolvedPokemonId}
        onPhaseChange={setPhase}
      />

      {/* Unobtrusive perimeter controls leaving pure-black Solar Beam center 100% clear */}
      <div className="pointer-events-none fixed inset-0 z-10 flex flex-col justify-between p-4 sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <header>
            <h1 className="text-lg sm:text-2xl font-bold tracking-wide text-amber-200 leading-none">
              Solar Beam
            </h1>
            <div className="mt-1.5 flex items-center gap-2 text-xs text-lime-300/80 font-mono">
              <span>Canvas VFX</span>
              <span aria-hidden="true">·</span>
              <span>{PHASE_LABELS[phase]}</span>
            </div>
          </header>

          <div className="pointer-events-auto flex items-center gap-2">
            <button
              type="button"
              onClick={() => setMuted((prev) => !prev)}
              aria-label={muted ? 'Enable Solar Beam SFX' : 'Mute Solar Beam SFX'}
              className="min-w-[44px] min-h-[44px] px-3 rounded-xl bg-black/80 border border-white/15 hover:border-lime-400/60 text-slate-100 inline-flex items-center justify-center gap-2 text-xs font-semibold transition-colors cursor-pointer"
            >
              {muted ? (
                <VolumeX className="w-4 h-4 text-slate-400" />
              ) : (
                <Volume2 className="w-4 h-4 text-lime-400" />
              )}
              <span className="hidden sm:inline">{muted ? 'Sound Off' : 'Sound On'}</span>
            </button>

            <button
              type="button"
              onClick={handleToggleFullscreen}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
              className="min-w-[44px] min-h-[44px] rounded-xl bg-black/80 border border-white/15 hover:border-lime-400/60 text-slate-100 inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              {isFullscreen ? (
                <Minimize2 className="w-4 h-4 text-lime-300" />
              ) : (
                <Maximize2 className="w-4 h-4 text-slate-200" />
              )}
            </button>
          </div>
        </div>

        <div className="flex items-end justify-end">
          <div className="pointer-events-auto flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPlaying((p) => !p)}
              className="min-w-[44px] min-h-[44px] px-3.5 rounded-xl bg-black/80 border border-white/15 hover:border-white/35 text-slate-100 inline-flex items-center justify-center gap-2 text-xs font-semibold transition-colors cursor-pointer"
            >
              {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 text-lime-300" />}
              <span>{playing ? 'Pause' : 'Play'}</span>
            </button>

            <button
              type="button"
              onClick={handleReplay}
              className="min-h-[44px] px-4 rounded-xl bg-lime-400 hover:bg-lime-300 text-slate-950 inline-flex items-center justify-center gap-2 text-xs sm:text-sm font-bold transition-colors cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Replay Attack</span>
            </button>
          </div>
        </div>
      </div>
    </main>
  );
};

export default SolarBeamExperience;
