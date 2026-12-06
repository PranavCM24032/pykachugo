import React, { useEffect, useRef } from 'react';
import { getPokemonArtworkUrl } from '../services/gameBackend';
import { getCachedPreloadedImage, preloadSingleImageAsync } from '../services/assetPreloader';
import { UNIFIED_ATTACK_DURATION } from './AttackClock';
import { resolveEffectivePokemonId } from './pokemonSpriteTexture';

export const GLACEON_ID = 471;
const ICE_FALLBACK_ID = 144; // Articuno fallback

export function prewarmIceShardAssets(pokemonId?: number): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  const primaryId =
    pokemonId && Number(pokemonId) > 0
      ? resolveEffectivePokemonId(pokemonId)
      : GLACEON_ID;
  return preloadSingleImageAsync(getPokemonArtworkUrl(primaryId), 2200).then((img) => {
    if (!img && primaryId !== GLACEON_ID) {
      return preloadSingleImageAsync(getPokemonArtworkUrl(GLACEON_ID), 1800).then(() => undefined);
    }
    return undefined;
  });
}

export interface IceShardCanvasOverlayProps {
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

interface ShardItem {
  angleOffset: number; // relative to main fan center angle (radians)
  delay: number; // normalized 0..1 launch delay
  duration: number; // travel duration in normalized timeline
  sizeMult: number; // shard scale variation
  aspect: number; // elongation ratio (len / halfWidth)
  shapeVariant: number; // 0 = sleek Glaceon prism, 1 = broad Articuno tear-crystal, 2 = chunky Vanillite shard
  tailMult: number; // bright white frost-comet sheath length
  rollJitter: number; // subtle twist for natural anime scatter
  isHero: boolean;
  hitPopped: boolean;
}

interface DiamondStar {
  u: number;
  angleOffset: number;
  speed: number;
  size: number;
  phase: number;
  twinkleRate: number;
}

interface FrostChip {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  vRot: number;
  size: number;
  life: number;
  maxLife: number;
}

interface ChargeSpeck {
  angle: number;
  dist: number;
  speed: number;
  size: number;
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

        // Locate front face/mouth edge in upper head band (20%–48% from top)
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
  // Always originate near upper side & fan downward toward the bottom enemy (matching Articuno & Glaceon!)
  const fromLeft = Math.random() < 0.5;
  const srcNormX = fromLeft ? 0.24 + Math.random() * 0.14 : 0.62 + Math.random() * 0.14;
  const srcNormY = 0.16 + Math.random() * 0.06;
  const destNormX = fromLeft ? 0.54 + Math.random() * 0.16 : 0.3 + Math.random() * 0.16;
  const destNormY = 1.02;
  return { srcNormX, srcNormY, destNormX, destNormY };
}

/**
 * Draws a crisp 4-point anime diamond sparkle star (exact Glaceon Ice Shard reference detail).
 */
function drawDiamondStar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  alpha: number,
  glowSprite?: HTMLCanvasElement
): void {
  if (alpha <= 0.03 || r < 1.2) return;
  const inner = r * 0.18;
  ctx.save();
  ctx.translate(x, y);
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = alpha;

  if (glowSprite) {
    const gr = r * 1.35;
    ctx.drawImage(glowSprite, -gr, -gr, gr * 2, gr * 2);
  }

  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.quadraticCurveTo(inner * 0.4, -inner * 0.4, r, 0);
  ctx.quadraticCurveTo(inner * 0.4, inner * 0.4, 0, r);
  ctx.quadraticCurveTo(-inner * 0.4, inner * 0.4, -r, 0);
  ctx.quadraticCurveTo(-inner * 0.4, -inner * 0.4, 0, -r);
  ctx.closePath();

  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.restore();
}

/**
 * Draws a multi-faceted anime Ice Shard crystal with:
 * - Glowing pure-white comet frost sheath wrapping the crystal & tapering backward (Articuno ref)
 * - Authentic chiseled white/ice-mint upper facets & periwinkle-blue lower facets (Glaceon ref)
 * - Crisp thin internal bevel lines & bright white crystal rim!
 * Local space: +X is forward (direction of travel toward enemy).
 */
function drawFacetedIceShard(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  halfLen: number,
  halfWid: number,
  tailLen: number,
  variant: number,
  alpha: number,
  isHero: boolean
): void {
  if (alpha <= 0.02 || halfLen < 2.5) return;

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);

  // 1. Luminous pure-white comet / frost-sheath wake enveloping the shard & trailing sharply backward
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = (isHero ? 0.88 : 0.72) * alpha;
  ctx.beginPath();
  ctx.moveTo(halfLen * 1.24, 0);
  ctx.bezierCurveTo(
    halfLen * 0.88,
    -halfWid * 1.48,
    -halfLen * 0.28,
    -halfWid * 1.38,
    -halfLen - tailLen,
    0
  );
  ctx.bezierCurveTo(
    -halfLen * 0.28,
    halfWid * 1.38,
    halfLen * 0.88,
    halfWid * 1.48,
    halfLen * 1.24,
    0
  );
  ctx.closePath();

  const tailGrad = ctx.createLinearGradient(-halfLen - tailLen, 0, halfLen * 1.24, 0);
  tailGrad.addColorStop(0.0, 'rgba(155, 228, 255, 0)');
  tailGrad.addColorStop(0.38, 'rgba(205, 245, 255, 0.55)');
  tailGrad.addColorStop(0.78, 'rgba(255, 255, 255, 0.92)');
  tailGrad.addColorStop(1.0, 'rgba(255, 255, 255, 0.98)');
  ctx.fillStyle = tailGrad;
  ctx.fill();
  ctx.restore();

  // 2. Crisp multi-faceted anime crystal outer polygon (3 distinct silhouettes)
  let outer: Array<[number, number]>;
  let ridge: Array<[number, number]>;
  let lowerFacet: Array<[number, number]>;

  if (variant === 0) {
    // Sleek Glaceon elongated hexagonal prism shard
    outer = [
      [halfLen * 1.04, -halfWid * 0.04],
      [halfLen * 0.58, -halfWid * 0.78],
      [-halfLen * 0.28, -halfWid * 0.92],
      [-halfLen * 0.98, -halfWid * 0.22],
      [-halfLen * 0.82, halfWid * 0.52],
      [halfLen * 0.18, halfWid * 0.88],
      [halfLen * 0.78, halfWid * 0.52],
    ];
    ridge = [
      [halfLen * 0.92, -halfWid * 0.02],
      [halfLen * 0.32, halfWid * 0.06],
      [-halfLen * 0.36, -halfWid * 0.04],
      [-halfLen * 0.88, halfWid * 0.14],
    ];
    lowerFacet = [
      ridge[0],
      ridge[1],
      ridge[2],
      ridge[3],
      outer[4],
      outer[5],
      outer[6],
    ];
  } else if (variant === 1) {
    // Bold Articuno rounded-front glowing teardrop crystal
    outer = [
      [halfLen * 0.98, 0],
      [halfLen * 0.62, -halfWid * 0.92],
      [-halfLen * 0.12, -halfWid * 0.86],
      [-halfLen * 1.05, 0],
      [-halfLen * 0.12, halfWid * 0.86],
      [halfLen * 0.62, halfWid * 0.92],
    ];
    ridge = [
      [halfLen * 0.72, 0],
      [halfLen * 0.12, -halfWid * 0.08],
      [-halfLen * 0.85, 0],
    ];
    lowerFacet = [ridge[0], ridge[1], ridge[2], outer[4], outer[5]];
  } else {
    // Chunky Vanillite faceted ice chunk
    outer = [
      [halfLen * 0.88, -halfWid * 0.18],
      [halfLen * 0.44, -halfWid * 0.96],
      [-halfLen * 0.38, -halfWid * 0.84],
      [-halfLen * 0.9, -halfWid * 0.1],
      [-halfLen * 0.52, halfWid * 0.82],
      [halfLen * 0.36, halfWid * 0.94],
      [halfLen * 0.9, halfWid * 0.34],
    ];
    ridge = [
      [halfLen * 0.72, halfWid * 0.04],
      [halfLen * 0.08, -halfWid * 0.06],
      [-halfLen * 0.72, halfWid * 0.12],
    ];
    lowerFacet = [ridge[0], ridge[1], ridge[2], outer[4], outer[5], outer[6]];
  }

  // Base bright crystalline white-ice body (source-over keeps crisp silhouette over any background!)
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 0.96 * alpha;
  ctx.beginPath();
  for (let i = 0; i < outer.length; i++) {
    if (i === 0) ctx.moveTo(outer[i][0], outer[i][1]);
    else ctx.lineTo(outer[i][0], outer[i][1]);
  }
  ctx.closePath();

  const bodyGrad = ctx.createLinearGradient(0, -halfWid, 0, halfWid);
  bodyGrad.addColorStop(0.0, '#ffffff');
  bodyGrad.addColorStop(0.42, '#e6f9ff');
  bodyGrad.addColorStop(0.72, '#a8cdfa');
  bodyGrad.addColorStop(1.0, '#6e8ee8');
  ctx.fillStyle = bodyGrad;
  ctx.fill();

  // Lower chiseled periwinkle-blue shaded facet (exact Glaceon & Articuno anime ice hue!)
  ctx.beginPath();
  for (let i = 0; i < lowerFacet.length; i++) {
    if (i === 0) ctx.moveTo(lowerFacet[i][0], lowerFacet[i][1]);
    else ctx.lineTo(lowerFacet[i][0], lowerFacet[i][1]);
  }
  ctx.closePath();
  const shadeGrad = ctx.createLinearGradient(-halfLen, 0, halfLen, halfWid);
  shadeGrad.addColorStop(0.0, 'rgba(84, 112, 218, 0.88)');
  shadeGrad.addColorStop(0.55, 'rgba(116, 152, 238, 0.72)');
  shadeGrad.addColorStop(1.0, 'rgba(185, 226, 255, 0.5)');
  ctx.fillStyle = shadeGrad;
  ctx.fill();

  // Secondary dark-periwinkle rear bevel wedge for strong 3D crystal depth
  ctx.beginPath();
  ctx.moveTo(ridge[1][0], ridge[1][1]);
  ctx.lineTo(ridge[ridge.length - 1][0], ridge[ridge.length - 1][1]);
  ctx.lineTo(outer[Math.min(4, outer.length - 1)][0], outer[Math.min(4, outer.length - 1)][1]);
  ctx.closePath();
  ctx.fillStyle = 'rgba(68, 92, 204, 0.62)';
  ctx.fill();

  // Crisp pure-white top specular bevel facet
  ctx.beginPath();
  ctx.moveTo(outer[0][0], outer[0][1]);
  ctx.lineTo(outer[1][0], outer[1][1]);
  ctx.lineTo(ridge[1][0], ridge[1][1]);
  ctx.lineTo(ridge[0][0], ridge[0][1]);
  ctx.closePath();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
  ctx.fill();

  // Internal crisp white facet ridge lines
  ctx.beginPath();
  for (let i = 0; i < ridge.length; i++) {
    if (i === 0) ctx.moveTo(ridge[i][0], ridge[i][1]);
    else ctx.lineTo(ridge[i][0], ridge[i][1]);
  }
  // Cross-bevel cut lines to outer vertices
  ctx.moveTo(ridge[1][0], ridge[1][1]);
  ctx.lineTo(outer[1][0], outer[1][1]);
  ctx.moveTo(ridge[1][0], ridge[1][1]);
  ctx.lineTo(outer[outer.length - 2][0], outer[outer.length - 2][1]);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.82)';
  ctx.lineWidth = Math.max(0.9, halfWid * 0.11);
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Outer glowing pure-white crystal rim (makes every shard pop cleanly!)
  ctx.beginPath();
  for (let i = 0; i < outer.length; i++) {
    if (i === 0) ctx.moveTo(outer[i][0], outer[i][1]);
    else ctx.lineTo(outer[i][0], outer[i][1]);
  }
  ctx.closePath();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = Math.max(1.2, halfWid * (isHero ? 0.18 : 0.14));
  ctx.lineJoin = 'round';
  ctx.stroke();

  ctx.restore();
}

export const IceShardCanvasOverlay: React.FC<IceShardCanvasOverlayProps> = ({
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

  // Load puzzle Pokémon artwork (defaulting to Glaceon #471, fallback Articuno #144)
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
        : GLACEON_ID;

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
          resolvedId !== GLACEON_ID ? GLACEON_ID : ICE_FALLBACK_ID;
        void preloadSingleImageAsync(getPokemonArtworkUrl(firstFallbackId), 3000).then((fb) => {
          if (fb) {
            applyImg(fb, false);
          } else if (!cancelled && firstFallbackId !== ICE_FALLBACK_ID) {
            void preloadSingleImageAsync(getPokemonArtworkUrl(ICE_FALLBACK_ID), 2500).then(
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
      frostMist: createSoftGlow(
        [
          [0.0, 'rgba(230, 255, 255, 0.95)'],
          [0.36, 'rgba(136, 238, 255, 0.56)'],
          [0.72, 'rgba(54, 152, 255, 0.16)'],
          [1.0, 'rgba(0, 0, 0, 0)'],
        ],
        84
      ),
      whiteGlint: createSoftGlow(
        [
          [0.0, 'rgba(255, 255, 255, 1)'],
          [0.35, 'rgba(218, 250, 255, 0.88)'],
          [0.72, 'rgba(110, 212, 255, 0.22)'],
          [1.0, 'rgba(0, 0, 0, 0)'],
        ],
        56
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

    const SHARD_COUNT = 34;
    const STAR_COUNT = 34;
    const CHARGE_COUNT = 24;
    const FAN_HALF_ANGLE = 0.56; // Wide dramatic ~64° anime Ice Shard spray fan

    const buildShards = (): ShardItem[] =>
      Array.from({ length: SHARD_COUNT }, (_, i) => {
        const isHero = i % 3 === 0;
        const laneFrac = ((i * 0.6180339887) % 1) * 2 - 1; // golden-ratio even scatter across fan
        const wave = Math.floor(i / 11); // 3 rapid overlapping waves
        return {
          angleOffset: laneFrac * FAN_HALF_ANGLE + (Math.random() - 0.5) * 0.08,
          delay: 0.1 + wave * 0.14 + Math.random() * 0.12,
          duration: isHero ? 0.38 + Math.random() * 0.14 : 0.32 + Math.random() * 0.16,
          sizeMult: isHero ? 1.05 + Math.random() * 0.42 : 0.52 + Math.random() * 0.36,
          aspect: i % 3 === 2 ? 1.65 + Math.random() * 0.35 : 2.35 + Math.random() * 0.85,
          shapeVariant: i % 3,
          tailMult: isHero ? 1.55 + Math.random() * 0.85 : 1.15 + Math.random() * 0.75,
          rollJitter: (Math.random() - 0.5) * 0.06,
          isHero,
          hitPopped: false,
        };
      });

    let shards: ShardItem[] = buildShards();

    const stars: DiamondStar[] = Array.from({ length: STAR_COUNT }, (_, i) => ({
      u: 0.06 + (i / STAR_COUNT) * 0.92,
      angleOffset: (Math.random() * 2 - 1) * (FAN_HALF_ANGLE * 1.18),
      speed: 0.45 + Math.random() * 0.75,
      size: 5 + Math.random() * 11,
      phase: Math.random() * Math.PI * 2,
      twinkleRate: 14 + Math.random() * 18,
    }));

    const chargeSpecks: ChargeSpeck[] = Array.from({ length: CHARGE_COUNT }, (_, i) => ({
      angle: (i / CHARGE_COUNT) * Math.PI * 2 + Math.random() * 0.25,
      dist: 0.24 + Math.random() * 0.82,
      speed: 2.5 + Math.random() * 1.5,
      size: 2.2 + Math.random() * 3.2,
    }));

    const chips: FrostChip[] = [];
    let chipCursor = 0;
    const spawnHitChips = (hx: number, hy: number, scale: number) => {
      for (let k = 0; k < 4; k++) {
        const a = -Math.PI * (0.12 + Math.random() * 0.76); // bounce upward from bottom enemy edge
        const spd = (120 + Math.random() * 260) * (scale / 135);
        if (chips.length < 64) {
          chips.push({
            x: hx + (Math.random() - 0.5) * 18,
            y: hy - 2,
            vx: Math.cos(a) * spd,
            vy: Math.sin(a) * spd,
            rot: Math.random() * Math.PI * 2,
            vRot: (Math.random() - 0.5) * 14,
            size: (4 + Math.random() * 7) * (scale / 135),
            life: 0,
            maxLife: 0.22 + Math.random() * 0.2,
          });
        } else {
          const slot = chips[chipCursor % 64];
          chipCursor = (chipCursor + 1) % 64;
          slot.x = hx + (Math.random() - 0.5) * 18;
          slot.y = hy - 2;
          slot.vx = Math.cos(a) * spd;
          slot.vy = Math.sin(a) * spd;
          slot.rot = Math.random() * Math.PI * 2;
          slot.vRot = (Math.random() - 0.5) * 14;
          slot.size = (4 + Math.random() * 7) * (scale / 135);
          slot.life = 0;
          slot.maxLife = 0.22 + Math.random() * 0.2;
        }
      }
    };

    const activeShards: Array<{ item: ShardItem; u: number; sx: number; sy: number; ang: number }> = [];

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
      shards = buildShards();
      chips.length = 0;
      chipCursor = 0;
      for (let i = 0; i < CHARGE_COUNT; i++) {
        chargeSpecks[i].angle = Math.random() * Math.PI * 2;
        chargeSpecks[i].dist = 0.24 + Math.random() * 0.88;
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

      // Snappy 1.0s Ice Shard timeline
      const pokeAlpha = smoothstep(0.0, 0.07, p) * (1.0 - smoothstep(0.86, 1.0, p));
      const gatherAlpha = p < 0.19 ? smoothstep(0.0, 0.05, p) * (1.0 - smoothstep(0.12, 0.19, p)) : 0;
      const coneAlpha =
        p < 0.1
          ? 0
          : p < 0.22
            ? smoothstep(0.1, 0.22, p)
            : 1.0 - smoothstep(0.72, 0.96, p);
      const launchFlash =
        p >= 0.1 && p < 0.25 ? Math.exp(-(p - 0.1) * 18.0) * smoothstep(0.1, 0.13, p) : 0;

      // Measure & scale Pokémon artwork cleanly for mobile & desktop
      const minDim = Math.min(width, height);
      const metrics = spriteRef.current;
      const targetVisH = clamp(minDim * 0.26, 68, 224);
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

      const pokeScale = clamp((visW + visH) * 0.5, 60, 240);
      const padX = clamp(visW * 0.54, 34, width * 0.26);
      const padY = clamp(visH * 0.46, 28, height * 0.22);
      const pokeX = clamp(endpoints.srcNormX * width, padX, width - padX);
      const pokeY = clamp(endpoints.srcNormY * height, padY, height * 0.3);
      const destX = clamp(endpoints.destNormX * width, width * 0.2, width * 0.8);
      const destY = height * endpoints.destNormY;

      const roughDx = destX - pokeX;
      const roughDy = destY - pokeY;
      const roughLen = Math.max(1, Math.hypot(roughDx, roughDy));
      const roughUx = roughDx / roughLen;
      const roughUy = roughDy / roughLen;
      // PokeAPI artwork faces LEFT natively -> flipX = -1 mirrors it to face RIGHT toward destination
      const facingRight = roughUx >= 0;
      const flipX = facingRight ? -1 : 1;

      const recoil = (launchFlash * 0.06 + coneAlpha * 0.02) * pokeScale;
      const pokeDrawX = pokeX - roughUx * recoil;
      const pokeDrawY = Math.max(padY * 0.82, pokeY - roughUy * recoil);
      const leanAngle = facingRight ? 0.24 : -0.24;
      const breathe = 1.0 + Math.sin(continuousTime * 16.0) * 0.016 + launchFlash * 0.04;

      // Exact transformed mouth anchor locked to Pokémon sprite
      const localMouthX = (metrics ? metrics.mouthOffsetXNorm : -0.3) * visW;
      const localMouthY = (metrics ? metrics.mouthOffsetYNorm : -0.14) * visH;
      const smx = localMouthX * flipX * breathe;
      const smy = localMouthY * breathe;
      const cosL = Math.cos(leanAngle);
      const sinL = Math.sin(leanAngle);
      const ox = pokeDrawX + smx * cosL - smy * sinL;
      const oy = pokeDrawY + smx * sinL + smy * cosL;

      const centerAngle = Math.atan2(destY - oy, destX - ox);
      const maxFanLen = Math.hypot(width, height) * 1.05;

      // 1. Soft translucent Glaceon-style frosty mint-aqua & sky-blue fan stream (NO opaque background!)
      if (coneAlpha > 0.01) {
        ctx.save();
        ctx.translate(ox, oy);
        ctx.rotate(centerAngle);
        const reach = smoothstep(0.1, 0.34, p);
        const fanLen = maxFanLen * reach;

        // Broad soft mint-cyan frost breeze cone
        ctx.globalCompositeOperation = 'lighter';
        ctx.beginPath();
        ctx.arc(0, 0, pokeScale * 0.08, Math.PI * 0.5, Math.PI * 1.5, false);
        ctx.lineTo(Math.cos(-FAN_HALF_ANGLE * 1.08) * fanLen, Math.sin(-FAN_HALF_ANGLE * 1.08) * fanLen);
        ctx.arc(0, 0, fanLen, -FAN_HALF_ANGLE * 1.08, FAN_HALF_ANGLE * 1.08, false);
        ctx.closePath();

        const fanGrad = ctx.createRadialGradient(0, 0, pokeScale * 0.06, 0, 0, Math.max(40, fanLen));
        fanGrad.addColorStop(0.0, `rgba(215, 255, 255, ${0.42 * coneAlpha})`);
        fanGrad.addColorStop(0.28, `rgba(130, 245, 248, ${0.24 * coneAlpha})`);
        fanGrad.addColorStop(0.68, `rgba(56, 174, 255, ${0.14 * coneAlpha})`);
        fanGrad.addColorStop(1.0, 'rgba(24, 118, 240, 0)');
        ctx.fillStyle = fanGrad;
        ctx.fill();

        // Crisp translucent icy wind speed-rays radiating through the fan
        const rayCount = 11;
        const rayGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, Math.max(40, fanLen));
        rayGrad.addColorStop(0, `rgba(225, 255, 255, ${0.28 * coneAlpha})`);
        rayGrad.addColorStop(0.55, `rgba(145, 242, 255, ${0.18 * coneAlpha})`);
        rayGrad.addColorStop(1, 'rgba(65, 180, 255, 0)');
        ctx.strokeStyle = rayGrad;
        for (let r = 0; r < rayCount; r++) {
          const rf = (r / (rayCount - 1)) * 2 - 1;
          const rAng = rf * FAN_HALF_ANGLE * 1.02;
          const pulse = 0.6 + 0.4 * Math.sin(continuousTime * 22.0 + r * 1.7);
          const endX = Math.cos(rAng) * fanLen;
          const endY = Math.sin(rAng) * fanLen;
          ctx.globalAlpha = pulse;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(endX, endY);
          ctx.lineWidth = r % 2 === 0 ? Math.max(3, pokeScale * 0.06) : Math.max(1.5, pokeScale * 0.025);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 2. Chilly luminous frost aura behind Pokémon
      if (pokeAlpha > 0.01) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const auraR = pokeScale * (0.82 + gatherAlpha * 0.35 + launchFlash * 0.3);
        ctx.globalAlpha = (0.24 + gatherAlpha * 0.28 + coneAlpha * 0.14) * pokeAlpha;
        ctx.drawImage(sprites.frostMist, pokeDrawX - auraR, pokeDrawY - auraR, auraR * 2, auraR * 2);
        ctx.restore();
      }

      // 3. Render Pokémon sprite (always facing the attack destination!)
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

      // 4. Radial inward frost-crystal sparkle charge around mouth (0..0.19s)
      if (gatherAlpha > 0.01) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const pullSpan = pokeScale * 1.25;
        for (let i = 0; i < CHARGE_COUNT; i++) {
          const sp = chargeSpecks[i];
          sp.dist -= sp.speed * dt * (1.3 + (1.0 - sp.dist) * 2.2);
          if (sp.dist <= 0.05) {
            sp.dist = 0.72 + Math.random() * 0.36;
            sp.angle = Math.random() * Math.PI * 2;
          }
          const r = sp.dist * pullSpan;
          const sx = ox + Math.cos(sp.angle) * r;
          const sy = oy + Math.sin(sp.angle) * r;
          const a =
            gatherAlpha *
            smoothstep(0.05, 0.22, sp.dist) *
            (1.0 - smoothstep(0.8, 1.08, sp.dist));
          if (a <= 0.02) continue;
          const gr = sp.size * 2.1 * (pokeScale / 135);
          ctx.globalAlpha = a;
          ctx.drawImage(sprites.whiteGlint, sx - gr, sy - gr, gr * 2, gr * 2);
        }
        ctx.restore();
      }

      // 5. Soft circular glowing frost-mouth burst right as shards emerge
      const mouthGlowAlpha =
        p < 0.02
          ? 0
          : p < 0.14
            ? smoothstep(0.02, 0.14, p)
            : 1.0 - smoothstep(0.55, 0.85, p);
      if (mouthGlowAlpha > 0.02) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const mr = pokeScale * (0.24 + launchFlash * 0.26);
        ctx.globalAlpha = 0.72 * mouthGlowAlpha;
        ctx.drawImage(sprites.frostMist, ox - mr * 1.4, oy - mr * 1.4, mr * 2.8, mr * 2.8);
        ctx.globalAlpha = 0.85 * mouthGlowAlpha;
        ctx.drawImage(sprites.whiteGlint, ox - mr * 0.65, oy - mr * 0.65, mr * 1.3, mr * 1.3);
        ctx.restore();
      }

      // 6. FACETED ANIME ICE SHARDS (perspective-scaling Glaceon/Articuno/Vanillite barrage!)
      // Draw smaller/farther shards first, huge hero foreground shards on top
      activeShards.length = 0;
      for (let i = 0; i < shards.length; i++) {
        const s = shards[i];
        const rawT = (p - s.delay) / s.duration;
        if (rawT < 0 || rawT > 1.12) continue;
        // Perspective acceleration: small crisp crystals launch from mouth & rush hugely toward bottom!
        const u = Math.pow(clamp01(rawT), 1.48);
        const ang = centerAngle + s.angleOffset;
        const dist = u * maxFanLen;
        const sx = ox + Math.cos(ang) * dist;
        const sy = oy + Math.sin(ang) * dist;

        // Spawn tiny bouncing frost chips when shard slams across the bottom enemy edge
        if (!s.hitPopped && sy >= height - 10 && sx >= -20 && sx <= width + 20) {
          s.hitPopped = true;
          spawnHitChips(sx, height, pokeScale);
        }

        if (sx < -220 || sx > width + 220 || sy < -220 || sy > height + 240) continue;
        activeShards.push({ item: s, u, sx, sy, ang });
      }

      activeShards.sort((a, b) => a.u - b.u);

      for (let i = 0; i < activeShards.length; i++) {
        const { item, u, sx, sy, ang } = activeShards[i];
        // Dramatic perspective growth from tiny mouth crystal -> bold foreground shard!
        const baseHalfWid = lerp(pokeScale * 0.032, clamp(minDim * 0.068, 16, 46), Math.pow(u, 0.85));
        const halfWid = baseHalfWid * item.sizeMult;
        const halfLen = halfWid * item.aspect;
        const tailLen = halfLen * item.tailMult * (0.45 + 0.85 * u);
        const fade =
          smoothstep(0.0, 0.05, u) *
          (1.0 - smoothstep(0.86, 1.0, p));

        drawFacetedIceShard(
          ctx,
          sx,
          sy,
          ang + item.rollJitter,
          halfLen,
          halfWid,
          tailLen,
          item.shapeVariant,
          fade,
          item.isHero
        );
      }

      // 7. Twinkling crisp 4-point diamond star sparkles throughout the Ice Shard fan (Glaceon ref!)
      if (coneAlpha > 0.02) {
        const starReach = smoothstep(0.08, 0.36, p);
        for (let i = 0; i < STAR_COUNT; i++) {
          const st = stars[i];
          st.u += st.speed * dt;
          if (st.u > 0.96) {
            st.u = 0.05 + Math.random() * 0.12;
            st.angleOffset = (Math.random() * 2 - 1) * (FAN_HALF_ANGLE * 1.15);
          }
          if (st.u > starReach) continue;
          const ang = centerAngle + st.angleOffset;
          const dist = st.u * maxFanLen * 0.88;
          const sx = ox + Math.cos(ang) * dist;
          const sy = oy + Math.sin(ang) * dist;
          if (sx < -20 || sx > width + 20 || sy < -20 || sy > height + 20) continue;

          const twinkle = 0.3 + 0.7 * Math.pow(Math.sin(continuousTime * st.twinkleRate + st.phase) * 0.5 + 0.5, 2.0);
          const sr = st.size * (0.55 + st.u * 0.75) * (pokeScale / 135) * (0.65 + 0.35 * twinkle);
          drawDiamondStar(ctx, sx, sy, sr, coneAlpha * twinkle, sprites.whiteGlint);
        }
      }

      // 8. Splintering bottom impact frost chips as shards hit the enemy edge
      if (chips.length > 0) {
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        for (let i = chips.length - 1; i >= 0; i--) {
          const ch = chips[i];
          ch.life += dt;
          if (ch.life >= ch.maxLife) {
            const lastIdx = chips.length - 1;
            if (i < lastIdx) {
              chips[i] = chips[lastIdx];
            }
            chips.pop();
            continue;
          }
          const cu = ch.life / ch.maxLife;
          ch.x += ch.vx * dt;
          ch.y += ch.vy * dt;
          ch.vy += 420 * dt;
          ch.rot += ch.vRot * dt;

          const fade = (1.0 - smoothstep(0.4, 1.0, cu)) * (1.0 - smoothstep(0.88, 1.0, p));
          ctx.save();
          ctx.translate(ch.x, ch.y);
          ctx.rotate(ch.rot);
          ctx.globalAlpha = fade * 0.92;
          ctx.beginPath();
          ctx.moveTo(ch.size, 0);
          ctx.lineTo(-ch.size * 0.3, -ch.size * 0.55);
          ctx.lineTo(-ch.size * 0.85, ch.size * 0.15);
          ctx.lineTo(0, ch.size * 0.5);
          ctx.closePath();
          ctx.fillStyle = i % 2 === 0 ? '#e6f9ff' : '#8cb4f5';
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1;
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
        ctx.restore();
      }

      // 9. Crisp subtle icy-white launch flash
      if (launchFlash > 0.02) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = launchFlash * 0.13;
        ctx.fillStyle = '#dcf8ff';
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

export default IceShardCanvasOverlay;
