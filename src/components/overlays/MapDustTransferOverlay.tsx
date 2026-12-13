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
  color: string;
}

const EMERGE_END_S = 0.52;
const HOLD_END_S = 1.54;
const DISSOLVE_DURATION_S = 0.46;
const MAX_TOTAL_S = 3.5;

const SILVER_SPARKLE_PALETTE = [
  '#ffffff', // pure starlight silver
  '#f8fafc', // ice-silver highlight
  '#e2e8f0', // bright metallic silver
  '#cbd5e1', // brushed silver
  '#d4d4d8', // platinum silver
];

function easeOutCubic(x: number): number {
  return 1 - Math.pow(1 - x, 3);
}

function easeOutBack(x: number): number {
  const c1 = 1.6;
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
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawFourPointStar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  outerRadius: number,
  rotation: number
): void {
  const innerRadius = outerRadius * 0.34;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rotation);
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const r = i % 2 === 0 ? outerRadius : innerRadius;
    const angle = (i * Math.PI) / 4;
    const px = Math.cos(angle) * r;
    const py = Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export const MapDustTransferOverlay: React.FC<MapDustTransferOverlayProps> = ({
  active,
  revealKey,
  mapRewardEvent,
  isMapCelebration,
  screenRef,
  pokeballStageRef,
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

    // Silver energy eruption sparkles rising directly from the Pokéball energy release point
    const emergeSparks: EmergeSpark[] = Array.from({ length: 34 }, (_, i) => {
      const spread = (Math.random() - 0.5) * 150;
      return {
        vx: spread,
        vy: -(85 + Math.random() * 145),
        gravity: 90 + Math.random() * 50,
        life: 0.45 + Math.random() * 0.4,
        delay: (i / 34) * 0.24,
        size: 2.2 + Math.random() * 3.4,
        color: SILVER_SPARKLE_PALETTE[i % SILVER_SPARKLE_PALETTE.length],
        phase: Math.random() * Math.PI * 2,
      };
    });

    const ambientSparkles: AmbientSparkle[] = Array.from({ length: 22 }, (_, i) => ({
      angle: (Math.PI * 2 * i) / 22 + Math.random() * 0.25,
      radiusX: 0.52 + Math.random() * 0.18,
      radiusY: 0.56 + Math.random() * 0.22,
      speed: (Math.random() > 0.5 ? 1 : -1) * (0.35 + Math.random() * 0.45),
      size: 2 + Math.random() * 3.2,
      phase: Math.random() * Math.PI * 2,
      color: SILVER_SPARKLE_PALETTE[i % SILVER_SPARKLE_PALETTE.length],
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

      const maxBoxW = screenBox
        ? Math.min(isMapCelebration || !fragmentRect ? 215 : 175, screenBox.width * 0.66)
        : 185;
      const maxBoxH = screenBox ? Math.min(138, screenBox.height * 0.3) : 125;

      const pieceAspect = sw / sh;
      let drawW = maxBoxW;
      let drawH = drawW / pieceAspect;
      if (drawH > maxBoxH) {
        drawH = maxBoxH;
        drawW = drawH * pieceAspect;
      }
      drawW = Math.max(60, drawW);
      drawH = Math.max(46, drawH);

      // Exact Pokéball energy release point inside #pokemonReveal
      const energyX = stageBox
        ? stageBox.left + stageBox.width * 0.5
        : screenBox
          ? screenBox.left + screenBox.width * 0.5
          : vw * 0.5;
      const energyY = stageBox
        ? stageBox.top + stageBox.height * 0.65
        : screenBox
          ? screenBox.top + screenBox.height * 0.46
          : vh * 0.5;

      // Hover cleanly inside the Pokédex screen above the Pokéball energy point
      const rawHoverY = energyY - (screenBox ? Math.min(72, screenBox.height * 0.16) : 56);
      const minHoverY = screenBox ? screenBox.top + drawH * 0.5 + 22 : drawH * 0.5 + 24;
      const maxHoverY = screenBox
        ? screenBox.bottom - drawH * 0.5 - 14
        : vh - drawH * 0.5 - 24;
      const hoverX = energyX;
      const hoverY = Math.max(minHoverY, Math.min(maxHoverY, rawHoverY));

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
      const count = 220;
      const list: DustParticle[] = [];

      for (let i = 0; i < count; i++) {
        const u = Math.random();
        const v = Math.random();
        const startX = centerX + (u - 0.5) * drawW;
        const startY = centerY + (v - 0.5) * drawH;
        const dx = startX - centerX;
        const dy = startY - centerY;
        const radialNorm = Math.min(1, Math.hypot(dx / (drawW * 0.5), dy / (drawH * 0.5)));

        const burstAngle = Math.atan2(dy, dx) + (Math.random() - 0.5) * 0.9;
        const burstSpeed = 28 + Math.random() * 68;

        const midX = (startX + orbX) * 0.5;
        const midY = (startY + orbY) * 0.5;
        const spreadX = (Math.random() - 0.35) * Math.max(70, Math.abs(centerX - orbX) * 0.85);
        const spreadY = (Math.random() - 0.6) * 70;

        const color =
          SILVER_SPARKLE_PALETTE[Math.floor(Math.random() * SILVER_SPARKLE_PALETTE.length)];

        const spawnDelay = (1 - radialNorm) * 0.22 + Math.random() * 0.14;
        const flightStart = HOLD_END_S + spawnDelay + 0.14;
        const flightDuration = 0.72 + Math.random() * 0.38;

        list.push({
          startX,
          startY,
          ctrlX: midX + spreadX,
          ctrlY: midY + spreadY,
          burstVx: Math.cos(burstAngle) * burstSpeed,
          burstVy: Math.sin(burstAngle) * burstSpeed - 18,
          spawnDelay,
          flightStart,
          flightDuration,
          size: 1.6 + Math.random() * 3.1,
          color,
          isStar: Math.random() < 0.36,
          twinklePhase: Math.random() * Math.PI * 2,
          twinkleSpeed: 6 + Math.random() * 10,
          swirlAmp: (Math.random() > 0.5 ? 1 : -1) * (10 + Math.random() * 24),
          swirlFreq: 1.5 + Math.random() * 2,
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
        drawRoundedRectPath(ctx, left, top, drawW, drawH, 10);
        ctx.clip();
        ctx.drawImage(mapImg, sx, sy, sw, sh, left, top, drawW, drawH);
        ctx.restore();
        rafId = window.requestAnimationFrame(frame);
        return;
      }

      if (!soundMaterializePlayed) {
        soundMaterializePlayed = true;
        playSound('materialize', 0.18);
      }

      // 0) Silver energy eruption right from the Pokéball energy release point
      if (elapsed < 0.9) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        if (elapsed < 0.45) {
          const flareP = elapsed / 0.45;
          const flareAlpha = Math.sin(flareP * Math.PI) * 0.9;
          const flareR = 26 + flareP * 38;
          const flareGrad = ctx.createRadialGradient(energyX, energyY, 2, energyX, energyY, flareR);
          flareGrad.addColorStop(0, `rgba(255, 255, 255, ${flareAlpha})`);
          flareGrad.addColorStop(0.45, `rgba(226, 232, 240, ${flareAlpha * 0.65})`);
          flareGrad.addColorStop(1, 'rgba(203, 213, 225, 0)');
          ctx.fillStyle = flareGrad;
          ctx.beginPath();
          ctx.arc(energyX, energyY, flareR, 0, Math.PI * 2);
          ctx.fill();
        }

        for (const sp of emergeSparks) {
          const t = elapsed - sp.delay;
          if (t < 0 || t > sp.life) continue;
          const lp = t / sp.life;
          const px = energyX + sp.vx * t;
          const py = energyY + sp.vy * t + 0.5 * sp.gravity * t * t;
          const a = Math.sin(lp * Math.PI);
          ctx.globalAlpha = a * 0.95;
          ctx.fillStyle = sp.color;
          drawFourPointStar(ctx, px, py, sp.size * (1 - lp * 0.35), elapsed * 4 + sp.phase);
        }

        ctx.restore();
      }

      // 1) Floating Pure Map Piece (Emerge from Pokéball Energy Point -> Stay ~1s -> Dissolve)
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
          scale = 0.14 + 0.86 * easeOutBack(p);
          mapAlpha = Math.min(1, p * 1.65);
        } else {
          const floatY = Math.sin((elapsed - EMERGE_END_S) * 4.4) * 3.2;
          curY = hoverY + floatY;
          if (elapsed > HOLD_END_S) {
            dissolveT = Math.min(1, (elapsed - HOLD_END_S) / DISSOLVE_DURATION_S);
            scale = 1 - 0.14 * easeInOutCubic(dissolveT);
            mapAlpha = Math.max(0, 1 - Math.pow(dissolveT, 1.35));
          }
        }

        const w = drawW * scale;
        const h = drawH * scale;
        const left = curX - w * 0.5;
        const top = curY - h * 0.5;

        // Soft radiant silver halo directly around the map piece (zero card box)
        ctx.save();
        const haloRadius = Math.max(w, h) * 0.82;
        const haloGrad = ctx.createRadialGradient(
          curX,
          curY,
          Math.min(w, h) * 0.15,
          curX,
          curY,
          haloRadius
        );
        haloGrad.addColorStop(0, `rgba(248, 250, 252, ${0.44 * mapAlpha})`);
        haloGrad.addColorStop(0.55, `rgba(203, 213, 225, ${0.24 * mapAlpha})`);
        haloGrad.addColorStop(1, 'rgba(203, 213, 225, 0)');
        ctx.fillStyle = haloGrad;
        ctx.beginPath();
        ctx.arc(curX, curY, haloRadius, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        if (mapAlpha > 0.01) {
          ctx.save();
          ctx.globalAlpha = mapAlpha;
          ctx.shadowColor = 'rgba(226, 232, 240, 0.82)';
          ctx.shadowBlur = 18;
          drawRoundedRectPath(ctx, left, top, w, h, 10);
          ctx.clip();
          ctx.drawImage(mapImg, sx, sy, sw, sh, left, top, w, h);

          // Diagonal silver sheen shimmer while staying on screen
          if (elapsed >= EMERGE_END_S && elapsed < HOLD_END_S + 0.12) {
            const sheenP = (elapsed - EMERGE_END_S) / 0.85;
            if (sheenP >= 0 && sheenP <= 1) {
              const sxPos = left - w * 0.4 + sheenP * (w * 1.8);
              const sheenGrad = ctx.createLinearGradient(sxPos, top, sxPos + w * 0.35, top + h);
              sheenGrad.addColorStop(0, 'rgba(255,255,255,0)');
              sheenGrad.addColorStop(0.5, 'rgba(255,255,255,0.44)');
              sheenGrad.addColorStop(1, 'rgba(255,255,255,0)');
              ctx.fillStyle = sheenGrad;
              ctx.fillRect(left, top, w, h);
            }
          }

          if (dissolveT > 0) {
            ctx.fillStyle = `rgba(241, 245, 249, ${0.58 * dissolveT})`;
            ctx.fillRect(left, top, w, h);
          }
          ctx.restore();

          // Luminous silver edge outline
          ctx.save();
          ctx.globalAlpha = mapAlpha * 0.92;
          ctx.strokeStyle = dissolveT > 0 ? '#ffffff' : 'rgba(226, 232, 240, 0.9)';
          ctx.lineWidth = 1.75;
          drawRoundedRectPath(ctx, left, top, w, h, 10);
          ctx.stroke();
          ctx.restore();
        }

        // Orbiting silver 4-point star sparkles while hovering
        const ambientFade =
          elapsed < EMERGE_END_S
            ? elapsed / EMERGE_END_S
            : dissolveT > 0
              ? Math.max(0, 1 - dissolveT * 1.4)
              : 1;
        if (ambientFade > 0.02) {
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          for (const sp of ambientSparkles) {
            const a = sp.angle + elapsed * sp.speed;
            const px = curX + Math.cos(a) * w * sp.radiusX;
            const py = curY + Math.sin(a) * h * sp.radiusY;
            const twinkle = 0.45 + 0.55 * Math.sin(elapsed * 7 + sp.phase);
            ctx.globalAlpha = ambientFade * twinkle;
            ctx.fillStyle = sp.color;
            drawFourPointStar(ctx, px, py, sp.size * (0.8 + 0.35 * twinkle), elapsed * 1.8);
          }
          ctx.restore();
        }
      }

      // 2) Dissolve into Pure Silver Sparkling Dust & Stream into the Blue Orb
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
            x = p.startX + p.burstVx * drag * 0.34;
            y = p.startY + p.burstVy * drag * 0.34;
            alpha = Math.min(1, localT / 0.12);
          } else {
            const rawP = Math.min(1, (elapsed - p.flightStart) / p.flightDuration);
            const t = easeInOutCubic(rawP);
            const launchLocalT = p.flightStart - spawnAt;
            const launchDrag = 1 - Math.exp(-3.5 * launchLocalT);
            const lx = p.startX + p.burstVx * launchDrag * 0.34;
            const ly = p.startY + p.burstVy * launchDrag * 0.34;

            const oneMinusT = 1 - t;
            const baseX =
              oneMinusT * oneMinusT * lx + 2 * oneMinusT * t * p.ctrlX + t * t * orbX;
            const baseY =
              oneMinusT * oneMinusT * ly + 2 * oneMinusT * t * p.ctrlY + t * t * orbY;

            const swirlDecay = Math.sin(rawP * Math.PI);
            const angleOffset = rawP * Math.PI * 2 * p.swirlFreq;
            x = baseX + Math.cos(angleOffset) * p.swirlAmp * swirlDecay;
            y = baseY + Math.sin(angleOffset) * p.swirlAmp * 0.55 * swirlDecay;

            if (rawP > 0.05 && rawP < 0.96) {
              const tailT = Math.max(0, t - 0.07);
              const tailOneMinus = 1 - tailT;
              const tx =
                tailOneMinus * tailOneMinus * lx +
                2 * tailOneMinus * tailT * p.ctrlX +
                tailT * tailT * orbX;
              const ty =
                tailOneMinus * tailOneMinus * ly +
                2 * tailOneMinus * tailT * p.ctrlY +
                tailT * tailT * orbY;
              ctx.globalAlpha = 0.45 * (1 - rawP * 0.5);
              ctx.strokeStyle = p.color;
              ctx.lineWidth = Math.max(1, size * 0.55);
              ctx.beginPath();
              ctx.moveTo(tx, ty);
              ctx.lineTo(x, y);
              ctx.stroke();
            }

            if (rawP > 0.78) {
              arrivedRatioSum += (rawP - 0.78) / 0.22;
            }
            size = p.size * (1 - rawP * 0.45);
            alpha = rawP > 0.88 ? Math.max(0, (1 - rawP) / 0.12) : 1;
          }

          const twinkle = 0.6 + 0.4 * Math.sin(elapsed * p.twinkleSpeed + p.twinklePhase);
          ctx.globalAlpha = alpha * twinkle;
          ctx.fillStyle = p.color;

          if (p.isStar) {
            drawFourPointStar(ctx, x, y, size * 1.55, elapsed * 3 + p.twinklePhase);
          } else {
            ctx.beginPath();
            ctx.arc(x, y, size, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // Trigger the Blue Speaker Orb absorption pulse as the silver sparkles land in the orb
        const firstArriveTime = HOLD_END_S + 0.92;
        if (!absorbTriggered && (elapsed >= firstArriveTime || arrivedRatioSum > 8)) {
          absorbTriggered = true;
          playSound('ok', 0.24);
          onOrbAbsorbRef.current?.();
        }

        // Expanding glowing silver absorption ring directly on top of the Blue Orb
        if (absorbTriggered) {
          const ringElapsed = elapsed - firstArriveTime;
          const ringDur = 0.65;
          if (ringElapsed >= 0 && ringElapsed <= ringDur) {
            const rp = easeOutCubic(ringElapsed / ringDur);
            const ringR = orbR * (0.85 + rp * 1.45);
            ctx.globalAlpha = (1 - rp) * 0.92;
            const orbGlow = ctx.createRadialGradient(orbX, orbY, orbR * 0.2, orbX, orbY, ringR * 1.25);
            orbGlow.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
            orbGlow.addColorStop(0.45, 'rgba(226, 232, 240, 0.62)');
            orbGlow.addColorStop(0.8, 'rgba(203, 213, 225, 0.34)');
            orbGlow.addColorStop(1, 'rgba(203, 213, 225, 0)');
            ctx.fillStyle = orbGlow;
            ctx.beginPath();
            ctx.arc(orbX, orbY, ringR * 1.25, 0, Math.PI * 2);
            ctx.fill();

            ctx.strokeStyle = '#e2e8f0';
            ctx.lineWidth = 2.2 * (1 - rp);
            ctx.beginPath();
            ctx.arc(orbX, orbY, ringR, 0, Math.PI * 2);
            ctx.stroke();
          }
        }

        ctx.restore();

        const endThreshold = Math.min(MAX_TOTAL_S, Math.max(firstArriveTime + 0.68, maxFlightEnd + 0.08));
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
  }, [active, revealKey, mapRewardEvent, isMapCelebration, screenRef, pokeballStageRef, orbRef]);

  if (!active) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="fixed inset-0 pointer-events-none z-[185]"
    />
  );
};
