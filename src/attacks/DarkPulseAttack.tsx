import React, { useEffect, useRef } from 'react';
import { getPokemonArtworkUrl } from '../services/gameBackend';
import { getCachedPreloadedImage, preloadSingleImageAsync } from '../services/assetPreloader';
import { UNIFIED_ATTACK_DURATION } from './AttackClock';
import { resolveEffectivePokemonId } from './pokemonSpriteTexture';

/**
 * Dark Pulse (#12 Dark) — Simple, Bold Anime Interlocking Black & Neon-Magenta Rings
 * - Transparent 2D canvas overlay (`alpha: true`), unified 1.0s duration.
 * - Pokémon positioned at the upper side, facing toward the bottom destination.
 * - Fires a tight perspective-flaring stream of overlapping, alternating-tilt hollow
 *   pitch-black elliptical rings framed by vivid neon magenta-fuchsia glow halos.
 */
export const HONCHKROW_ID = 430;
const DARK_FALLBACK_ID = 197; // Umbreon fallback

const RING_COUNT = 9;
const CHARGE_POINT_COUNT = 10;
const IMPACT_SPARK_COUNT = 14;

export function prewarmDarkPulseAssets(pokemonId?: number): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  const primaryId =
    pokemonId && Number(pokemonId) > 0
      ? resolveEffectivePokemonId(pokemonId)
      : HONCHKROW_ID;
  return preloadSingleImageAsync(getPokemonArtworkUrl(primaryId), 2200).then((img) => {
    if (!img && primaryId !== HONCHKROW_ID) {
      return preloadSingleImageAsync(getPokemonArtworkUrl(HONCHKROW_ID), 1800).then(() => undefined);
    }
    return undefined;
  });
}

export interface DarkPulseCanvasOverlayProps {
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

interface PulseRing {
  delay: number;
  travelDur: number;
  tilt: number;
  aspect: number;
  wobblePhase: number;
  wobbleAmp: number;
  lateralDrift: number;
  thickMul: number;
}

interface ChargePoint {
  angle: number;
  startDist: number;
  size: number;
  delay: number;
}

interface ImpactSpark {
  angle: number;
  speed: number;
  size: number;
  delay: number;
}

const spriteMetricsCache = new WeakMap<HTMLImageElement, SpriteMetrics>();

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

function measurePokemonSprite(img: HTMLImageElement): SpriteMetrics {
  const cached = spriteMetricsCache.get(img);
  if (cached) return cached;

  const naturalW = Math.max(1, img.naturalWidth || 475);
  const naturalH = Math.max(1, img.naturalHeight || 475);
  let visWidthFrac = 0.78;
  let visHeightFrac = 0.78;
  let visCenterXFrac = 0.5;
  let visCenterYFrac = 0.5;
  let mouthOffsetXNorm = -0.34;
  let mouthOffsetYNorm = -0.14;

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

        // PokeAPI artwork faces LEFT (-X): find leftmost contour in upper-head band
        const y0 = Math.floor(minY + bh * 0.22);
        const y1 = Math.floor(minY + bh * 0.52);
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
          mouthOffsetXNorm = clamp((sumX / count - cx) / bw, -0.45, -0.18);
          mouthOffsetYNorm = clamp((sumY / count - cy) / bh, -0.28, -0.02);
        }
      }
    }
  } catch {
    // Keep clean default anchor if pixel read is unavailable
  }

  const result: SpriteMetrics = {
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
  spriteMetricsCache.set(img, result);
  return result;
}

function buildPulseRings(): PulseRing[] {
  const rings: PulseRing[] = [];
  for (let i = 0; i < RING_COUNT; i++) {
    const sign = i % 2 === 0 ? 1 : -1;
    rings.push({
      delay: 0.08 + i * 0.048,
      travelDur: 0.50 + (i % 3) * 0.03,
      // Alternating oblique tilt creates the interlocking anime ribbon-loop look
      tilt: sign * (0.34 + (i % 3) * 0.14),
      aspect: 0.54 + (i % 2) * 0.13 + ((i * 7) % 5) * 0.015,
      wobblePhase: i * 1.15 + Math.random() * 0.6,
      wobbleAmp: 0.045 + (i % 2) * 0.025,
      lateralDrift: sign * (0.04 + (i % 3) * 0.022),
      thickMul: 0.92 + (i % 2) * 0.18,
    });
  }
  return rings;
}

function buildChargePoints(): ChargePoint[] {
  const pts: ChargePoint[] = [];
  for (let i = 0; i < CHARGE_POINT_COUNT; i++) {
    pts.push({
      angle: (i / CHARGE_POINT_COUNT) * Math.PI * 2 + (Math.random() - 0.5) * 0.25,
      startDist: 0.85 + Math.random() * 0.65,
      size: 0.75 + Math.random() * 0.65,
      delay: Math.random() * 0.04,
    });
  }
  return pts;
}

function buildImpactSparks(): ImpactSpark[] {
  const sparks: ImpactSpark[] = [];
  for (let i = 0; i < IMPACT_SPARK_COUNT; i++) {
    // Fan upward and sideways off the bottom enemy impact point
    sparks.push({
      angle: -Math.PI + (i / (IMPACT_SPARK_COUNT - 1)) * Math.PI + (Math.random() - 0.5) * 0.18,
      speed: 0.55 + Math.random() * 0.85,
      size: 0.7 + Math.random() * 0.9,
      delay: 0.36 + Math.random() * 0.26,
    });
  }
  return sparks;
}

function pickEndpoints(): {
  srcNormX: number;
  srcNormY: number;
  destNormX: number;
  destNormY: number;
} {
  // Always top-to-bottom diagonal sweep matching the Honchkrow anime shot
  const fromLeft = Math.random() < 0.5;
  return {
    srcNormX: fromLeft ? 0.22 + Math.random() * 0.08 : 0.70 + Math.random() * 0.08,
    srcNormY: 0.16 + Math.random() * 0.05,
    destNormX: fromLeft ? 0.70 + Math.random() * 0.10 : 0.20 + Math.random() * 0.10,
    destNormY: 1.02,
  };
}

/**
 * Traces a smooth closed elliptical ring with subtle organic anime wave wobble.
 */
function tracePulseRing(
  ctx: CanvasRenderingContext2D,
  rx: number,
  ry: number,
  wobblePhase: number,
  wobbleAmp: number,
  t: number,
  segments = 52
): void {
  ctx.beginPath();
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const wave =
      1 +
      Math.sin(a * 2 + wobblePhase + t * 5.0) * wobbleAmp +
      Math.cos(a * 3 - wobblePhase * 1.3) * (wobbleAmp * 0.45);
    const x = Math.cos(a) * rx * wave;
    const y = Math.sin(a) * ry * wave;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

/**
 * Strokes the signature anime Dark Pulse ring:
 * vivid neon magenta-purple outer glow wrapping a crisp pitch-black ink core.
 */
function strokeDarkPulseRing(
  ctx: CanvasRenderingContext2D,
  baseWidth: number,
  alpha: number
): void {
  if (alpha <= 0.01) return;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // Soft wide violet-magenta bloom
  ctx.strokeStyle = `rgba(186, 0, 235, ${(0.24 * alpha).toFixed(3)})`;
  ctx.lineWidth = baseWidth * 4.4;
  ctx.stroke();

  // Vivid hot-magenta middle halo
  ctx.strokeStyle = `rgba(255, 22, 220, ${(0.68 * alpha).toFixed(3)})`;
  ctx.lineWidth = baseWidth * 2.5;
  ctx.stroke();

  // Tight bright fuchsia rim hugging the black loop
  ctx.strokeStyle = `rgba(255, 118, 245, ${(0.88 * alpha).toFixed(3)})`;
  ctx.lineWidth = baseWidth * 1.48;
  ctx.stroke();

  // Bold pitch-black ink core
  ctx.strokeStyle = `rgba(8, 2, 14, ${(0.98 * alpha).toFixed(3)})`;
  ctx.lineWidth = baseWidth * 1.04;
  ctx.stroke();
}

export const DarkPulseCanvasOverlay: React.FC<DarkPulseCanvasOverlayProps> = ({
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

  // Reuse preloaded decoded Pokémon artwork synchronously when available
  useEffect(() => {
    let cancelled = false;
    const applyImg = (img: HTMLImageElement) => {
      if (cancelled) return;
      spriteRef.current = measurePokemonSprite(img);
    };

    const resolvedId =
      pokemonId && Number(pokemonId) > 0
        ? resolveEffectivePokemonId(pokemonId)
        : HONCHKROW_ID;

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
        const firstFallbackId = resolvedId !== HONCHKROW_ID ? HONCHKROW_ID : DARK_FALLBACK_ID;
        void preloadSingleImageAsync(getPokemonArtworkUrl(firstFallbackId), 3000).then((fb) => {
          if (fb) {
            applyImg(fb);
          } else if (!cancelled && firstFallbackId !== DARK_FALLBACK_ID) {
            void preloadSingleImageAsync(getPokemonArtworkUrl(DARK_FALLBACK_ID), 2500).then(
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
    let rings = buildPulseRings();
    let chargePoints = buildChargePoints();
    let impactSparks = buildImpactSparks();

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

      // Subtle entry/exit envelopes
      const spriteAlpha = smoothstep(0.0, 0.07, t) * (1 - smoothstep(0.84, 0.99, t));
      const masterFade = 1 - smoothstep(0.82, 0.99, t);

      // Compute Pokémon sprite placement & exact mouth origin
      const metrics = spriteRef.current;
      const targetVisSize = clamp(minDim * 0.27, 88, 220);
      let mouthX = srcCenterX + (facingRight ? targetVisSize * 0.34 : -targetVisSize * 0.34);
      let mouthY = srcCenterY - targetVisSize * 0.06;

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
        const recoil = smoothstep(0.08, 0.16, t) * (1 - smoothstep(0.22, 0.72, t));
        const recoilDx = (facingRight ? -1 : 1) * recoil * minDim * 0.018;
        const recoilDy = -recoil * minDim * 0.012;
        const popScale = lerp(0.86, 1.0, smoothstep(0.0, 0.1, t)) + recoil * 0.04;

        mouthX = srcCenterX + recoilDx + flipX * metrics.mouthOffsetXNorm * visW * popScale;
        mouthY = srcCenterY + recoilDy + metrics.mouthOffsetYNorm * visH * popScale;

        // Draw Pokémon sprite (crisp, facing straight toward destination)
        ctx.save();
        ctx.globalAlpha = spriteAlpha;
        ctx.translate(srcCenterX + recoilDx, srcCenterY + recoilDy);
        ctx.scale(flipX * popScale, popScale);
        const offsetX = -metrics.visCenterXFrac * drawW;
        const offsetY = -metrics.visCenterYFrac * drawH;
        ctx.drawImage(metrics.img, offsetX, offsetY, drawW, drawH);
        ctx.restore();
      }

      const dx = destX - mouthX;
      const dy = destY - mouthY;
      const beamLen = Math.max(1, Math.hypot(dx, dy));
      const ux = dx / beamLen;
      const uy = dy / beamLen;
      const px = -uy;
      const py = ux;
      const beamAngle = Math.atan2(dy, dx);

      // 1. Subtle straight radial charge points converging into the beak (0.00–0.18s)
      if (t < 0.22) {
        for (let i = 0; i < chargePoints.length; i++) {
          const cp = chargePoints[i];
          const p = clamp01((t - cp.delay) / 0.14);
          if (p <= 0 || p >= 1) continue;
          const dist = lerp(minDim * 0.11 * cp.startDist, 0, p * p);
          const cx = mouthX + Math.cos(cp.angle) * dist;
          const cy = mouthY + Math.sin(cp.angle) * dist;
          const a = Math.sin(p * Math.PI) * 0.9;
          const r = clamp(minDim * 0.008 * cp.size * (1 - p * 0.45), 2, 7);

          ctx.save();
          ctx.fillStyle = `rgba(255, 36, 224, ${(a * 0.75).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(cx, cy, r * 2.1, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = `rgba(14, 2, 22, ${a.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }

      // 2. Soft magenta emission wash along the pulse cone so the rings sit in cohesive neon energy
      const streamEnv = smoothstep(0.08, 0.18, t) * (1 - smoothstep(0.74, 0.95, t));
      if (streamEnv > 0.01) {
        const reach = clamp01((t - 0.08) / 0.36);
        const coneLen = beamLen * reach * 1.05;
        ctx.save();
        ctx.translate(mouthX, mouthY);
        ctx.rotate(beamAngle);
        const grad = ctx.createLinearGradient(0, 0, Math.max(1, coneLen), 0);
        grad.addColorStop(0, `rgba(255, 34, 224, ${(0.34 * streamEnv).toFixed(3)})`);
        grad.addColorStop(0.55, `rgba(212, 16, 240, ${(0.14 * streamEnv).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(140, 0, 210, 0)');
        ctx.fillStyle = grad;
        const nearR = minDim * 0.032;
        const farR = minDim * 0.25 * reach;
        ctx.beginPath();
        ctx.arc(0, 0, nearR, Math.PI * 0.5, Math.PI * 1.5);
        ctx.lineTo(coneLen, -farR);
        ctx.lineTo(coneLen, farR);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      // 3. Glowing neon-magenta mouth aura right at the beak
      const mouthEnv = smoothstep(0.02, 0.11, t) * (1 - smoothstep(0.56, 0.80, t));
      if (mouthEnv > 0.01) {
        const pulse = 1 + 0.14 * Math.sin(t * 48);
        const orbR = minDim * 0.072 * mouthEnv * pulse;
        const mg = ctx.createRadialGradient(mouthX, mouthY, 0, mouthX, mouthY, orbR);
        mg.addColorStop(0, `rgba(255, 195, 252, ${(0.92 * mouthEnv).toFixed(3)})`);
        mg.addColorStop(0.28, `rgba(255, 28, 224, ${(0.82 * mouthEnv).toFixed(3)})`);
        mg.addColorStop(0.65, `rgba(170, 0, 225, ${(0.32 * mouthEnv).toFixed(3)})`);
        mg.addColorStop(1, 'rgba(120, 0, 190, 0)');
        ctx.fillStyle = mg;
        ctx.beginPath();
        ctx.arc(mouthX, mouthY, orbR, 0, Math.PI * 2);
        ctx.fill();
      }

      // 4. Perspective-flaring interlocking BLACK + NEON MAGENTA elliptical pulse rings
      // Draw far-to-near (mouth -> bottom enemy) so huge foreground rings overlap cleanly!
      const ringOrder = rings
        .map((ring, idx) => ({
          ring,
          idx,
          u: (t - ring.delay) / ring.travelDur,
        }))
        .filter((item) => item.u > 0 && item.u < 1.24)
        .sort((a, b) => a.u - b.u);

      for (let i = 0; i < ringOrder.length; i++) {
        const { ring, u } = ringOrder[i];
        // Slight perspective acceleration as rings rush toward foreground
        const distFrac = Math.pow(u, 1.18);
        const spreadOffset = ring.lateralDrift * minDim * Math.pow(clamp01(u), 1.2);
        const cx = mouthX + ux * (beamLen * distFrac) + px * spreadOffset;
        const cy = mouthY + uy * (beamLen * distFrac) + py * spreadOffset;

        // Strong perspective radius flare (tiny at beak -> huge bold overlapping rings at bottom)
        const baseR = lerp(minDim * 0.026, minDim * 0.34, Math.pow(distFrac, 1.16));
        const rx = baseR * ring.aspect;
        const ry = baseR;

        // Thick bold ink stroke scaling cleanly with perspective depth
        const strokeW = clamp(
          lerp(minDim * 0.007, minDim * 0.026, Math.pow(clamp01(u), 1.05)) * ring.thickMul,
          2.2,
          17
        );

        const alpha =
          smoothstep(0.0, 0.07, u) *
          (1 - smoothstep(0.92, 1.24, u)) *
          masterFade;

        if (alpha <= 0.01) continue;

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(beamAngle + ring.tilt * smoothstep(0.0, 0.25, u));
        tracePulseRing(ctx, rx, ry, ring.wobblePhase, ring.wobbleAmp, t);
        strokeDarkPulseRing(ctx, strokeW, alpha);
        ctx.restore();
      }

      // 5. Simple bottom impact shock glow + expanding black/magenta rings + crisp sparks
      const impX = destX;
      const impY = Math.min(height - minDim * 0.02, destY - minDim * 0.02);
      const impactEnv = smoothstep(0.34, 0.46, t) * (1 - smoothstep(0.76, 0.98, t));
      if (impactEnv > 0.01) {
        const flashR = minDim * (0.24 + 0.12 * Math.sin(t * 26));
        const ig = ctx.createRadialGradient(impX, impY, 0, impX, impY, flashR);
        ig.addColorStop(0, `rgba(255, 60, 232, ${(0.55 * impactEnv).toFixed(3)})`);
        ig.addColorStop(0.45, `rgba(170, 0, 225, ${(0.28 * impactEnv).toFixed(3)})`);
        ig.addColorStop(1, 'rgba(60, 0, 110, 0)');
        ctx.fillStyle = ig;
        ctx.beginPath();
        ctx.arc(impX, impY, flashR, 0, Math.PI * 2);
        ctx.fill();

        // Two clean flat ground shock rings pulsing outward at the impact zone
        for (let k = 0; k < 2; k++) {
          const su = clamp01((t - (0.38 + k * 0.14)) / 0.42);
          if (su <= 0 || su >= 1) continue;
          const sr = lerp(minDim * 0.06, minDim * 0.36, 1 - Math.pow(1 - su, 2.2));
          const sa = (1 - su) * 0.85 * masterFade;
          ctx.save();
          ctx.translate(impX, impY);
          tracePulseRing(ctx, sr, sr * 0.36, k * 2.1, 0.03, t, 40);
          strokeDarkPulseRing(ctx, clamp(minDim * 0.011 * (1 - su * 0.5), 2, 8), sa);
          ctx.restore();
        }

        // Crisp black-with-magenta-halo impact motes
        for (let i = 0; i < impactSparks.length; i++) {
          const sp = impactSparks[i];
          const su = clamp01((t - sp.delay) / 0.34);
          if (su <= 0 || su >= 1) continue;
          const dist = minDim * 0.24 * sp.speed * (1 - Math.pow(1 - su, 2));
          const sx = impX + Math.cos(sp.angle) * dist;
          const sy = impY + Math.sin(sp.angle) * dist;
          const sr = clamp(minDim * 0.009 * sp.size * (1 - su * 0.65), 1.8, 7.5);
          const sa = (1 - su) * masterFade;
          ctx.fillStyle = `rgba(255, 28, 224, ${(sa * 0.78).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(sx, sy, sr * 1.9, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = `rgba(10, 2, 16, ${sa.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(sx, sy, sr, 0, Math.PI * 2);
          ctx.fill();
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
      rings = buildPulseRings();
      chargePoints = buildChargePoints();
      impactSparks = buildImpactSparks();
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

export default DarkPulseCanvasOverlay;
