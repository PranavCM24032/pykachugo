import React, { useEffect, useRef } from 'react';
import { playSound } from '../../services/audio';
import {
  MAP_IMAGE_HEIGHT,
  MAP_IMAGE_PATH,
  MAP_IMAGE_WIDTH,
  type MapRewardEvent,
  type MapTileRect,
} from '../../utils/mapProgress';

interface MapDustTransferOverlayProps {
  active: boolean;
  revealKey: number;
  mapRewardEvent: MapRewardEvent | null;
  isMapCelebration: boolean;
  screenRef: React.RefObject<HTMLDivElement | null>;
  pokeballStageRef: React.RefObject<HTMLDivElement | null>;
  locationCardRef?: React.RefObject<HTMLDivElement | null>;
  orbRef: React.RefObject<HTMLButtonElement | null>;
  onOrbAbsorb?: () => void;
  onComplete?: () => void;
}

interface DustParticle {
  startX: number;
  startY: number;
  ctrlX: number;
  ctrlY: number;
  burstVx: number;
  burstVy: number;
  spawnDelay: number;
  flightStart: number;
  flightDuration: number;
  size: number;
  color: string;
  isStar: boolean;
  twinklePhase: number;
  twinkleSpeed: number;
  swirlAmp: number;
  swirlFreq: number;
}

interface EmergeSpark {
  u: number;
  v: number;
  vx: number;
  vy: number;
  gravity: number;
  life: number;
  delay: number;
  size: number;
  color: string;
  phase: number;
}

interface AmbientSparkle {
  angle: number;
  radiusX: number;
  radiusY: number;
  speed: number;
  size: number;
  phase: number;
  twinkleSpeed: number;
  color: string;
}

interface OrbCollectMote {
  baseAngle: number;
  spinSpeed: number;
  startRadiusMul: number;
  phase: number;
  size: number;
  color: string;
  isStar: boolean;
}

const EMERGE_END_S = 0.48;
const HOLD_END_S = 1.5;
const DISSOLVE_DURATION_S = 0.46;
const MAX_TOTAL_S = 3.5;

const SILVER_SPARKLE_PALETTE = [
  '#ffffff', // pure starlight white
  '#f8fafc', // crisp ice highlight
  '#e0f2fe', // pale orb-energy sky tint
  '#e2e8f0', // bright silver mote
  '#bae6fd', // soft blue-orb energy glint
];

function easeOutCubic(x: number): number {
  return 1 - Math.pow(1 - x, 3);
}

function easeOutBack(x: number): number {
  const c1 = 1.35;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}

function easeInOutCubic(x: number): number {
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawTinyTwinkleGlint(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  outerRadius: number,
  rotation: number
): void {
  const innerRadius = outerRadius * 0.24;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rotation);
  ctx.beginPath();
  ctx.moveTo(0, -outerRadius);
  ctx.quadraticCurveTo(innerRadius, -innerRadius, outerRadius, 0);
  ctx.quadraticCurveTo(innerRadius, innerRadius, 0, outerRadius);
  ctx.quadraticCurveTo(-innerRadius, innerRadius, -outerRadius, 0);
  ctx.quadraticCurveTo(-innerRadius, -innerRadius, 0, -outerRadius);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawMapFragmentCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  dx: number,
  dy: number,
  dw: number,
  dh: number
): void {
  const srcAspect = sw / Math.max(1, sh);
  const dstAspect = dw / Math.max(1, dh);
  let cropX = sx;
  let cropY = sy;
  let cropW = sw;
  let cropH = sh;

  if (srcAspect > dstAspect) {
    cropW = sh * dstAspect;
    cropX = sx + (sw - cropW) * 0.5;
  } else if (dstAspect > srcAspect) {
    cropH = sw / dstAspect;
    cropY = sy + (sh - cropH) * 0.5;
  }

  ctx.drawImage(img, cropX, cropY, cropW, cropH, dx, dy, dw, dh);
}

export const MapDustTransferOverlay: React.FC<MapDustTransferOverlayProps> = ({
  active,
  revealKey,
  mapRewardEvent,
  isMapCelebration,
  screenRef,
  pokeballStageRef,
  locationCardRef,
  orbRef,
  onOrbAbsorb,
  onComplete,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onOrbAbsorbRef = useRef(onOrbAbsorb);
  onOrbAbsorbRef.current = onOrbAbsorb;
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    if (!active) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let cancelled = false;
    let rafId: number | null = null;
    let mapImg: HTMLImageElement | null = null;
    let imgReady = false;
    let particles: DustParticle[] | null = null;
    let soundMaterializePlayed = false;
    let soundDustPlayed = false;
    let absorbTriggered = false;
    let prevW = 0;
    let prevH = 0;

    const fragmentRect: MapTileRect | null =
      mapRewardEvent?.kind === 'fragment' && mapRewardEvent.previewRect
        ? mapRewardEvent.previewRect
        : null;

    const sx = fragmentRect ? (fragmentRect.leftPct / 100) * MAP_IMAGE_WIDTH : 0;
    const sy = fragmentRect ? (fragmentRect.topPct / 100) * MAP_IMAGE_HEIGHT : 0;
    const sw = fragmentRect
      ? Math.max(12, (fragmentRect.widthPct / 100) * MAP_IMAGE_WIDTH)
      : MAP_IMAGE_WIDTH;
    const sh = fragmentRect
      ? Math.max(12, (fragmentRect.heightPct / 100) * MAP_IMAGE_HEIGHT)
      : MAP_IMAGE_HEIGHT;

    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (cancelled) return;
      mapImg = img;
      imgReady = true;
    };
    img.onerror = () => {
      if (cancelled) return;
      imgReady = false;
      onCompleteRef.current?.();
    };
    img.src = MAP_IMAGE_PATH;

    // Tiny pinpoint shimmer sparks around the location-card map strip
    const emergeSparks: EmergeSpark[] = Array.from({ length: 38 }, (_, i) => ({
      u: Math.random() - 0.5,
      v: Math.random() - 0.5,
      vx: (Math.random() - 0.5) * 44,
      vy: -(16 + Math.random() * 34),
      gravity: 12 + Math.random() * 14,
      life: 0.42 + Math.random() * 0.36,
      delay: (i / 38) * 0.24,
      size: 0.75 + Math.random() * 1.15,
      color: SILVER_SPARKLE_PALETTE[i % SILVER_SPARKLE_PALETTE.length],
      phase: Math.random() * Math.PI * 2,
    }));

    const ambientSparkles: AmbientSparkle[] = Array.from({ length: 26 }, (_, i) => ({
      angle: (Math.PI * 2 * i) / 26 + Math.random() * 0.25,
      radiusX: 0.47 + Math.random() * 0.09,
      radiusY: 0.48 + Math.random() * 0.14,
      speed: (Math.random() > 0.5 ? 1 : -1) * (0.28 + Math.random() * 0.35),
      size: 0.65 + Math.random() * 1.05,
      phase: Math.random() * Math.PI * 2,
      twinkleSpeed: 7 + Math.random() * 8,
      color: SILVER_SPARKLE_PALETTE[i % SILVER_SPARKLE_PALETTE.length],
    }));

    // Tiny energy motes spiraling tightly into the Blue Orb while absorbing
    const orbCollectMotes: OrbCollectMote[] = Array.from({ length: 22 }, (_, i) => ({
      baseAngle: (Math.PI * 2 * i) / 22 + Math.random() * 0.25,
      spinSpeed: (i % 2 === 0 ? 1 : -1) * (2.6 + Math.random() * 2.2),
      startRadiusMul: 1.55 + Math.random() * 0.95,
      phase: Math.random() * Math.PI * 2,
      size: 0.75 + Math.random() * 1.05,
      color: SILVER_SPARKLE_PALETTE[i % SILVER_SPARKLE_PALETTE.length],
      isStar: i % 3 === 0,
    }));

    const syncCanvasSize = () => {
      const vw = Math.max(1, window.innerWidth);
      const vh = Math.max(1, window.innerHeight);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (vw !== prevW || vh !== prevH) {
        prevW = vw;
        prevH = vh;
        canvas.width = Math.floor(vw * dpr);
        canvas.height = Math.floor(vh * dpr);
        canvas.style.width = `${vw}px`;
        canvas.style.height = `${vh}px`;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { vw, vh };
    };

    const getStageAndOrbGeometry = (vw: number, vh: number) => {
      const screenBox = screenRef.current?.getBoundingClientRect();
      const stageBox = pokeballStageRef.current?.getBoundingClientRect();
      const cardBox = locationCardRef?.current?.getBoundingClientRect();
      const hasCardBox = Boolean(cardBox && cardBox.width > 20 && cardBox.height > 20);

      // Strict floor below the Pokémon stage so the map strip never covers the Pokémon
      const stageBottom = stageBox
        ? stageBox.bottom + 6
        : screenBox
          ? screenBox.top + screenBox.height * 0.45
          : 0;
      const screenBottom = screenBox ? screenBox.bottom - 8 : vh - 12;
      const availH = Math.max(48, screenBottom - stageBottom);

      let drawW: number;
      let drawH: number;
      let hoverX: number;
      let hoverY: number;

      if (hasCardBox && cardBox) {
        const maxAllowedW = screenBox ? Math.max(80, screenBox.width - 12) : vw - 16;
        drawW = Math.min(maxAllowedW, Math.max(100, cardBox.width));
        const naturalH = drawW / Math.max(0.4, sw / sh);
        drawH = Math.max(
          cardBox.height,
          Math.min(naturalH, availH, Math.max(cardBox.height * 1.5, 134))
        );
        hoverX = cardBox.left + cardBox.width * 0.5;
        const minCenterY = stageBottom + drawH * 0.5;
        const maxCenterY = screenBottom - drawH * 0.5;
        const rawCenterY = cardBox.top + cardBox.height * 0.5;
        hoverY =
          minCenterY <= maxCenterY
            ? Math.max(minCenterY, Math.min(maxCenterY, rawCenterY))
            : Math.max(stageBottom + drawH * 0.5, screenBottom - drawH * 0.5);
      } else {
        const maxBoxW = screenBox ? Math.min(280, screenBox.width * 0.86) : 240;
        const maxBoxH = Math.min(availH, screenBox ? screenBox.height * 0.28 : 118);
        const pieceAspect = Math.max(0.4, sw / sh);
        drawW = maxBoxW;
        drawH = drawW / pieceAspect;
        if (drawH > maxBoxH) {
          drawH = maxBoxH;
          drawW = drawH * pieceAspect;
        }
        drawW = Math.max(80, drawW);
        drawH = Math.max(46, drawH);
        hoverX = screenBox ? screenBox.left + screenBox.width * 0.5 : vw * 0.5;
        hoverY = Math.max(stageBottom + drawH * 0.5, screenBottom - drawH * 0.5 - 12);
      }

      // Emerge directly on the location card (never over the Pokémon stage)
      const energyX = hoverX;
      const energyY = hoverY;

      const orbBox = orbRef.current?.getBoundingClientRect();
      const orbX = orbBox ? orbBox.left + orbBox.width * 0.5 : Math.max(36, vw * 0.16);
      const orbY = orbBox ? orbBox.top + orbBox.height * 0.5 : 38;
      const orbR = orbBox ? Math.max(16, orbBox.width * 0.5) : 22;

      return { energyX, energyY, hoverX, hoverY, drawW, drawH, orbX, orbY, orbR };
    };

    const spawnParticles = (
      centerX: number,
      centerY: number,
      drawW: number,
      drawH: number,
      orbX: number,
      orbY: number
    ) => {
      const count = 260;
      const list: DustParticle[] = [];

      for (let i = 0; i < count; i++) {
        const u = Math.random();
        const v = Math.random();
        const startX = centerX + (u - 0.5) * drawW;
        const startY = centerY + (v - 0.5) * drawH;
        const dx = startX - centerX;
        const dy = startY - centerY;
        const radialNorm = Math.min(1, Math.hypot(dx / (drawW * 0.5), dy / (drawH * 0.5)));

        const burstAngle = Math.atan2(dy, dx) + (Math.random() - 0.5) * 0.8;
        const burstSpeed = 16 + Math.random() * 34;

        const midX = (startX + orbX) * 0.5;
        const midY = (startY + orbY) * 0.5;
        const spreadX = (Math.random() - 0.42) * Math.max(54, Math.abs(centerX - orbX) * 0.72);
        const spreadY = (Math.random() - 0.55) * 56;

        const color =
          SILVER_SPARKLE_PALETTE[Math.floor(Math.random() * SILVER_SPARKLE_PALETTE.length)];

        const spawnDelay = (1 - radialNorm) * 0.2 + Math.random() * 0.14;
        const flightStart = HOLD_END_S + spawnDelay + 0.12;
        const flightDuration = 0.74 + Math.random() * 0.36;

        list.push({
          startX,
          startY,
          ctrlX: midX + spreadX,
          ctrlY: midY + spreadY,
          burstVx: Math.cos(burstAngle) * burstSpeed,
          burstVy: Math.sin(burstAngle) * burstSpeed - 12,
          spawnDelay,
          flightStart,
          flightDuration,
          size: 0.65 + Math.random() * 0.9,
          color,
          isStar: Math.random() < 0.28,
          twinklePhase: Math.random() * Math.PI * 2,
          twinkleSpeed: 9 + Math.random() * 11,
          swirlAmp: (Math.random() > 0.5 ? 1 : -1) * (6 + Math.random() * 16),
          swirlFreq: 1.4 + Math.random() * 1.8,
        });
      }
      particles = list;
    };

    const startMs = performance.now();

    const frame = (nowMs: number) => {
      if (cancelled) return;
      const elapsed = Math.max(0, (nowMs - startMs) / 1000);
      const { vw, vh } = syncCanvasSize();
      ctx.clearRect(0, 0, vw, vh);

      if (!imgReady || !mapImg) {
        if (elapsed > 4.5) {
          onCompleteRef.current?.();
          return;
        }
        rafId = window.requestAnimationFrame(frame);
        return;
      }

      const { energyX, energyY, hoverX, hoverY, drawW, drawH, orbX, orbY, orbR } =
        getStageAndOrbGeometry(vw, vh);

      if (prefersReducedMotion) {
        if (!soundMaterializePlayed) {
          soundMaterializePlayed = true;
          playSound('materialize', 0.16);
        }
        const totalReduced = 1.4;
        if (elapsed >= totalReduced) {
          if (!absorbTriggered) {
            absorbTriggered = true;
            onOrbAbsorbRef.current?.();
          }
          onCompleteRef.current?.();
          return;
        }
        const alpha =
          elapsed < 0.25
            ? elapsed / 0.25
            : elapsed > 1.05
              ? Math.max(0, 1 - (elapsed - 1.05) / 0.35)
              : 1;
        if (elapsed >= 1.05 && !absorbTriggered) {
          absorbTriggered = true;
          playSound('hintReveal', 0.2);
          onOrbAbsorbRef.current?.();
        }
        ctx.save();
        ctx.globalAlpha = alpha;
        const left = hoverX - drawW * 0.5;
        const top = hoverY - drawH * 0.5;
        drawRoundedRectPath(ctx, left, top, drawW, drawH, 12);
        ctx.clip();
        drawMapFragmentCover(ctx, mapImg, sx, sy, sw, sh, left, top, drawW, drawH);
        ctx.restore();
        rafId = window.requestAnimationFrame(frame);
        return;
      }

      if (!soundMaterializePlayed) {
        soundMaterializePlayed = true;
        playSound('materialize', 0.18);
      }

      // 0) Gentle pinpoint shimmer on the location card as the map strip appears
      if (elapsed < 0.85) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        for (const sp of emergeSparks) {
          const t = elapsed - sp.delay;
          if (t < 0 || t > sp.life) continue;
          const lp = t / sp.life;
          const px = energyX + sp.u * drawW * 0.92 + sp.vx * t;
          const py = energyY + sp.v * drawH * 0.85 + sp.vy * t + 0.5 * sp.gravity * t * t;
          const a = Math.sin(lp * Math.PI);
          const twinkle = 0.25 + 0.75 * Math.pow(0.5 + 0.5 * Math.sin(elapsed * 14 + sp.phase), 2);
          ctx.globalAlpha = a * twinkle;
          ctx.fillStyle = sp.color;
          drawTinyTwinkleGlint(ctx, px, py, sp.size * (1.45 - lp * 0.35), elapsed * 3 + sp.phase);
        }

        ctx.restore();
      }

      // 1) Map Fragment Strip Anchored Across the Location Card Length -> Hold -> Dissolve
      const dissolveEnd = HOLD_END_S + DISSOLVE_DURATION_S;
      if (elapsed < dissolveEnd) {
        let curX = hoverX;
        let curY = hoverY;
        let scale = 1;
        let mapAlpha = 1;
        let dissolveT = 0;

        if (elapsed < EMERGE_END_S) {
          const p = elapsed / EMERGE_END_S;
          const moveP = easeOutCubic(p);
          curX = energyX + (hoverX - energyX) * moveP;
          curY = energyY + (hoverY - energyY) * moveP;
          scale = 0.72 + 0.28 * easeOutBack(p);
          mapAlpha = Math.min(1, p * 1.8);
        } else {
          const floatY = Math.sin((elapsed - EMERGE_END_S) * 3.8) * 1.5;
          curY = hoverY + floatY;
          if (elapsed > HOLD_END_S) {
            dissolveT = Math.min(1, (elapsed - HOLD_END_S) / DISSOLVE_DURATION_S);
            scale = 1 - 0.08 * easeInOutCubic(dissolveT);
            mapAlpha = Math.max(0, 1 - Math.pow(dissolveT, 1.35));
          }
        }

        const w = drawW * scale;
        const h = drawH * scale;
        const left = curX - w * 0.5;
        const top = curY - h * 0.5;

        if (mapAlpha > 0.01) {
          ctx.save();
          ctx.globalAlpha = mapAlpha;
          ctx.shadowColor = 'rgba(186, 230, 253, 0.72)';
          ctx.shadowBlur = 14;
          drawRoundedRectPath(ctx, left, top, w, h, 12);
          ctx.fillStyle = 'rgba(7, 11, 20, 0.9)';
          ctx.fill();
          ctx.restore();

          ctx.save();
          ctx.globalAlpha = mapAlpha;
          drawRoundedRectPath(ctx, left, top, w, h, 12);
          ctx.clip();
          drawMapFragmentCover(ctx, mapImg, sx, sy, sw, sh, left, top, w, h);

          // Soft specular sweep across the map card strip
          if (elapsed >= EMERGE_END_S && elapsed < HOLD_END_S + 0.12) {
            const sheenP = (elapsed - EMERGE_END_S) / 0.85;
            if (sheenP >= 0 && sheenP <= 1) {
              const sxPos = left - w * 0.35 + sheenP * (w * 1.7);
              const sheenGrad = ctx.createLinearGradient(sxPos, top, sxPos + w * 0.28, top + h);
              sheenGrad.addColorStop(0, 'rgba(255,255,255,0)');
              sheenGrad.addColorStop(0.5, 'rgba(255,255,255,0.34)');
              sheenGrad.addColorStop(1, 'rgba(255,255,255,0)');
              ctx.fillStyle = sheenGrad;
              ctx.fillRect(left, top, w, h);
            }
          }

          if (dissolveT > 0) {
            ctx.fillStyle = `rgba(224, 242, 254, ${0.46 * dissolveT})`;
            ctx.fillRect(left, top, w, h);
          }
          ctx.restore();
        }

        // Tiny twinkling sparkles gently orbiting the location-card map strip
        const ambientFade =
          elapsed < EMERGE_END_S
            ? elapsed / EMERGE_END_S
            : dissolveT > 0
              ? Math.max(0, 1 - dissolveT * 1.45)
              : 1;
        if (ambientFade > 0.02) {
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          for (const sp of ambientSparkles) {
            const a = sp.angle + elapsed * sp.speed;
            const px = curX + Math.cos(a) * w * sp.radiusX;
            const py = curY + Math.sin(a) * h * sp.radiusY;
            const twinkle =
              0.18 + 0.82 * Math.pow(0.5 + 0.5 * Math.sin(elapsed * sp.twinkleSpeed + sp.phase), 2);
            ctx.globalAlpha = ambientFade * twinkle;
            ctx.fillStyle = sp.color;
            drawTinyTwinkleGlint(ctx, px, py, sp.size * (1.2 + 0.35 * twinkle), elapsed * 1.6);
          }
          ctx.restore();
        }
      }

      // 2) Dissolve into Tiny Twinkling Energy Sparkles Collecting on the Blue Orb (zero string trails)
      if (elapsed >= HOLD_END_S) {
        if (!particles) {
          spawnParticles(hoverX, hoverY, drawW, drawH, orbX, orbY);
        }
        if (!soundDustPlayed) {
          soundDustPlayed = true;
          playSound('hintReveal', 0.22);
        }

        let arrivedRatioSum = 0;
        let activeCount = 0;
        let maxFlightEnd = dissolveEnd;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        for (const p of particles!) {
          const spawnAt = HOLD_END_S + p.spawnDelay;
          const finishAt = p.flightStart + p.flightDuration;
          if (finishAt > maxFlightEnd) maxFlightEnd = finishAt;
          if (elapsed < spawnAt || elapsed > finishAt + 0.06) continue;

          activeCount++;
          let x: number;
          let y: number;
          let alpha = 1;
          let size = p.size;

          if (elapsed < p.flightStart) {
            const localT = elapsed - spawnAt;
            const drag = 1 - Math.exp(-3.5 * localT);
            x = p.startX + p.burstVx * drag * 0.32;
            y = p.startY + p.burstVy * drag * 0.32;
            alpha = Math.min(1, localT / 0.12);
          } else {
            const rawP = Math.min(1, (elapsed - p.flightStart) / p.flightDuration);
            const t = easeInOutCubic(rawP);
            const launchLocalT = p.flightStart - spawnAt;
            const launchDrag = 1 - Math.exp(-3.5 * launchLocalT);
            const lx = p.startX + p.burstVx * launchDrag * 0.32;
            const ly = p.startY + p.burstVy * launchDrag * 0.32;

            const oneMinusT = 1 - t;
            const baseX =
              oneMinusT * oneMinusT * lx + 2 * oneMinusT * t * p.ctrlX + t * t * orbX;
            const baseY =
              oneMinusT * oneMinusT * ly + 2 * oneMinusT * t * p.ctrlY + t * t * orbY;

            const swirlDecay = Math.sin(rawP * Math.PI) * Math.pow(1 - rawP, 0.85);
            const angleOffset = rawP * Math.PI * 2 * p.swirlFreq;
            x = baseX + Math.cos(angleOffset) * p.swirlAmp * swirlDecay;
            y = baseY + Math.sin(angleOffset) * p.swirlAmp * 0.55 * swirlDecay;

            if (rawP > 0.76) {
              arrivedRatioSum += (rawP - 0.76) / 0.24;
            }
            size = p.size * (1 - rawP * 0.38);
            alpha = rawP > 0.88 ? Math.max(0, (1 - rawP) / 0.12) : 1;
          }

          const twinkle =
            0.18 + 0.82 * Math.pow(0.5 + 0.5 * Math.sin(elapsed * p.twinkleSpeed + p.twinklePhase), 2);
          ctx.globalAlpha = alpha * twinkle;
          ctx.fillStyle = p.color;

          if (p.isStar) {
            drawTinyTwinkleGlint(ctx, x, y, size * 1.48, elapsed * 3 + p.twinklePhase);
          } else {
            ctx.beginPath();
            ctx.arc(x, y, size, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // Trigger the Blue Orb energy absorption as sparkles converge on it
        const firstArriveTime = HOLD_END_S + 0.88;
        if (!absorbTriggered && (elapsed >= firstArriveTime || arrivedRatioSum > 7)) {
          absorbTriggered = true;
          playSound('ok', 0.24);
          onOrbAbsorbRef.current?.();
        }

        // Soft glowing energy halo + tiny inward-gathering sparkles directly on the Blue Orb
        if (absorbTriggered) {
          const collectElapsed = elapsed - firstArriveTime;
          const collectDur = 0.72;
          if (collectElapsed >= 0 && collectElapsed <= collectDur) {
            const rp = easeOutCubic(collectElapsed / collectDur);
            const pulseAlpha = Math.sin(rp * Math.PI);
            const glowR = orbR * (1.1 + rp * 0.85);

            ctx.globalAlpha = pulseAlpha * 0.82;
            const orbGlow = ctx.createRadialGradient(orbX, orbY, orbR * 0.15, orbX, orbY, glowR);
            orbGlow.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
            orbGlow.addColorStop(0.45, 'rgba(186, 230, 253, 0.62)');
            orbGlow.addColorStop(0.8, 'rgba(125, 211, 252, 0.24)');
            orbGlow.addColorStop(1, 'rgba(125, 211, 252, 0)');
            ctx.fillStyle = orbGlow;
            ctx.beginPath();
            ctx.arc(orbX, orbY, glowR, 0, Math.PI * 2);
            ctx.fill();

            for (const mote of orbCollectMotes) {
              const r = orbR * mote.startRadiusMul * (1 - rp * 0.86);
              const ang = mote.baseAngle + collectElapsed * mote.spinSpeed;
              const mx = orbX + Math.cos(ang) * r;
              const my = orbY + Math.sin(ang) * r;
              const twinkle =
                0.22 + 0.78 * Math.pow(0.5 + 0.5 * Math.sin(elapsed * 16 + mote.phase), 2);
              ctx.globalAlpha = pulseAlpha * twinkle;
              ctx.fillStyle = mote.color;
              if (mote.isStar) {
                drawTinyTwinkleGlint(ctx, mx, my, mote.size * 1.45, elapsed * 3.5 + mote.phase);
              } else {
                ctx.beginPath();
                ctx.arc(mx, my, mote.size, 0, Math.PI * 2);
                ctx.fill();
              }
            }
          }
        }

        ctx.restore();

        const endThreshold = Math.min(MAX_TOTAL_S, Math.max(firstArriveTime + 0.74, maxFlightEnd + 0.08));
        if (elapsed >= endThreshold && activeCount === 0) {
          onCompleteRef.current?.();
          return;
        }
        if (elapsed >= MAX_TOTAL_S) {
          onCompleteRef.current?.();
          return;
        }
      }

      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);

    return () => {
      cancelled = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [
    active,
    revealKey,
    mapRewardEvent,
    isMapCelebration,
    screenRef,
    pokeballStageRef,
    locationCardRef,
    orbRef,
  ]);

  if (!active) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="fixed inset-0 pointer-events-none z-[185]"
    />
  );
};
