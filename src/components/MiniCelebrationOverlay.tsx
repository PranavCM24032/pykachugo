import React, { useEffect, useRef } from 'react';
import {
  playPatakhaBurstAudio,
  playPatakhaLaunchAudio,
  startAnarFountainAudio,
  stopMiniCelebrationAudio,
} from '../services/audio';

export interface MiniCelebrationOverlayProps {
  /** Increment to trigger a fresh photographic corner Anar + Patakha burst; 0 = idle. */
  burstKey: number;
  /** Intensity level: 1 = Low, 2 = Medium (default), 3 = High. */
  intensity?: 1 | 2 | 3;
  /** Optional override for number of sky-shot Patakha rockets; defaults to random 3 to 5. */
  rocketCount?: number;
}

interface NeedleSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  width: number;
  streakMul: number; // simulated shutter exposure length for real DSLR needle streaks
  gravity: number;
  drag: number;
  phase: number;
  palette: 'gold' | 'copper' | 'titanium' | 'shell' | 'tail';
  bounced: boolean;
  canSplit: boolean;
}

interface SmokePuff {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  grow: number;
  life: number;
  maxLife: number;
  alpha: number;
  tint: 'warm' | 'cool';
}

interface Rocket {
  launch: number;
  burst: number;
  startX: number;
  targetX: number;
  targetY: number;
  pitch: number;
  power: number;
  launched: boolean;
  done: boolean;
  tailAcc: number;
}

interface SkyFlash {
  x: number;
  y: number;
  radius: number;
  alpha: number;
  decay: number;
}

const rand = (a: number, b: number): number => a + Math.random() * (b - a);

/** Pre-bake soft radial smoke sprites once for zero per-frame gradient overhead */
let cachedWarmSmoke: HTMLCanvasElement | null = null;
let cachedCoolSmoke: HTMLCanvasElement | null = null;

function getSmokeSprite(tint: 'warm' | 'cool'): HTMLCanvasElement {
  if (tint === 'warm' && cachedWarmSmoke) return cachedWarmSmoke;
  if (tint === 'cool' && cachedCoolSmoke) return cachedCoolSmoke;
  const sz = 96;
  const c = document.createElement('canvas');
  c.width = sz;
  c.height = sz;
  const g = c.getContext('2d');
  if (g) {
    const grad = g.createRadialGradient(sz / 2, sz / 2, 2, sz / 2, sz / 2, sz / 2);
    if (tint === 'warm') {
      grad.addColorStop(0, 'rgba(255, 224, 178, 0.42)');
      grad.addColorStop(0.38, 'rgba(218, 176, 138, 0.18)');
      grad.addColorStop(0.72, 'rgba(140, 122, 112, 0.06)');
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    } else {
      grad.addColorStop(0, 'rgba(226, 238, 255, 0.36)');
      grad.addColorStop(0.4, 'rgba(170, 194, 232, 0.14)');
      grad.addColorStop(0.74, 'rgba(115, 130, 160, 0.04)');
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    }
    g.fillStyle = grad;
    g.fillRect(0, 0, sz, sz);
  }
  if (tint === 'warm') cachedWarmSmoke = c;
  else cachedCoolSmoke = c;
  return c;
}

/**
 * Draw the blindingly bright teardrop white-hot plasma flame core + tall amber-gold column
 * matching real Diwali Anar photography (`image_582db909`, `image_45e69a05`, `image_c0ded5af`).
 */
function drawAnarPlasmaColumn(
  ctx: CanvasRenderingContext2D,
  nozzleX: number,
  nozzleY: number,
  bottomY: number,
  tiltRad: number,
  height: number,
  intensity: number,
  elapsed: number,
  seed: number
) {
  if (intensity <= 0.01) return;

  const flicker1 = 0.88 + 0.16 * Math.sin(elapsed * 58 + seed);
  const flicker2 = 0.91 + 0.14 * Math.cos(elapsed * 83 + seed * 2.1);
  const colHeight = height * (0.44 + 0.08 * flicker1) * (0.45 + 0.55 * intensity);
  const coreHeight = height * (0.145 + 0.03 * flicker2) * (0.4 + 0.6 * intensity);

  // 1) Elliptical warm ground-bounce illumination pool right around the corner cone
  ctx.save();
  ctx.translate(nozzleX, bottomY - 1);
  ctx.scale(1, 0.24);
  const floorR = Math.max(46, Math.min(98, height * 0.17)) * flicker1;
  const floorGrad = ctx.createRadialGradient(0, 0, 1, 0, 0, floorR);
  floorGrad.addColorStop(0, `rgba(255, 232, 168, ${(0.56 * intensity).toFixed(3)})`);
  floorGrad.addColorStop(0.38, `rgba(255, 162, 64, ${(0.28 * intensity).toFixed(3)})`);
  floorGrad.addColorStop(0.75, `rgba(205, 92, 24, ${(0.09 * intensity).toFixed(3)})`);
  floorGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = floorGrad;
  ctx.beginPath();
  ctx.arc(0, 0, floorR, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // 2) Tall vertical golden-amber luminous plume rising along cone axis
  ctx.save();
  ctx.translate(nozzleX, nozzleY);
  ctx.rotate(tiltRad);

  const outerW = Math.max(18, colHeight * 0.16) * flicker1;
  const outerGrad = ctx.createLinearGradient(0, 4, 0, -colHeight);
  outerGrad.addColorStop(0, `rgba(255, 250, 212, ${(0.78 * intensity).toFixed(3)})`);
  outerGrad.addColorStop(0.22, `rgba(255, 212, 86, ${(0.48 * intensity).toFixed(3)})`);
  outerGrad.addColorStop(0.58, `rgba(255, 146, 36, ${(0.22 * intensity).toFixed(3)})`);
  outerGrad.addColorStop(1, 'rgba(220, 82, 16, 0)');

  ctx.fillStyle = outerGrad;
  ctx.beginPath();
  ctx.moveTo(-3.5, 2);
  ctx.quadraticCurveTo(-outerW * 0.95, -colHeight * 0.52, -outerW * 1.45, -colHeight);
  ctx.lineTo(outerW * 1.45, -colHeight);
  ctx.quadraticCurveTo(outerW * 0.95, -colHeight * 0.52, 3.5, 2);
  ctx.closePath();
  ctx.fill();

  // 3) Mid bright champagne-gold jet spear
  const midH = colHeight * 0.62;
  const midW = Math.max(8, midH * 0.095) * flicker2;
  const midGrad = ctx.createLinearGradient(0, 2, 0, -midH);
  midGrad.addColorStop(0, `rgba(255, 255, 245, ${(0.95 * intensity).toFixed(3)})`);
  midGrad.addColorStop(0.38, `rgba(255, 232, 128, ${(0.64 * intensity).toFixed(3)})`);
  midGrad.addColorStop(0.8, `rgba(255, 178, 52, ${(0.20 * intensity).toFixed(3)})`);
  midGrad.addColorStop(1, 'rgba(255, 140, 24, 0)');

  ctx.fillStyle = midGrad;
  ctx.beginPath();
  ctx.moveTo(-2.4, 2);
  ctx.quadraticCurveTo(-midW * 1.05, -midH * 0.45, 0, -midH);
  ctx.quadraticCurveTo(midW * 1.05, -midH * 0.45, 2.4, 2);
  ctx.closePath();
  ctx.fill();

  // 4) Blinding white-hot teardrop plasma lance straight out of the nozzle
  const lanceW = Math.max(4.5, coreHeight * 0.115) * flicker2;
  const lanceGrad = ctx.createLinearGradient(0, 2, 0, -coreHeight);
  lanceGrad.addColorStop(0, `rgba(255, 255, 255, ${(1.0 * intensity).toFixed(3)})`);
  lanceGrad.addColorStop(0.55, `rgba(255, 253, 236, ${(0.96 * intensity).toFixed(3)})`);
  lanceGrad.addColorStop(0.85, `rgba(255, 235, 175, ${(0.45 * intensity).toFixed(3)})`);
  lanceGrad.addColorStop(1, 'rgba(255, 210, 120, 0)');

  ctx.fillStyle = lanceGrad;
  ctx.beginPath();
  ctx.moveTo(-1.8, 2);
  ctx.bezierCurveTo(
    -lanceW * 1.15,
    -coreHeight * 0.25,
    -lanceW * 0.9,
    -coreHeight * 0.72,
    0,
    -coreHeight
  );
  ctx.bezierCurveTo(
    lanceW * 0.9,
    -coreHeight * 0.72,
    lanceW * 1.15,
    -coreHeight * 0.25,
    1.8,
    2
  );
  ctx.closePath();
  ctx.fill();

  ctx.restore();
}

/**
 * Photographic 60 FPS Diwali Corner-Spark Fountain (foreground `z-[35]`) +
 * Randomized Background Sky-Shot Patakha Bursts (background `z-[2]`).
 * No Anar cone body is drawn — sparks erupt directly from the bottom-left & bottom-right corners.
 */
export const MiniCelebrationOverlay: React.FC<MiniCelebrationOverlayProps> = ({
  burstKey,
  intensity = 2,
  rocketCount,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fgCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    const bgCanvas = bgCanvasRef.current;
    const fgCanvas = fgCanvasRef.current;
    if (!container || !bgCanvas || !fgCanvas) return;
    const bgCtx = bgCanvas.getContext('2d', { alpha: true });
    const fgCtx = fgCanvas.getContext('2d', { alpha: true });
    if (!bgCtx || !fgCtx) return;

    const clearBoth = () => {
      bgCtx.setTransform(1, 0, 0, 1, 0, 0);
      bgCtx.clearRect(0, 0, bgCanvas.width, bgCanvas.height);
      fgCtx.setTransform(1, 0, 0, 1, 0, 0);
      fgCtx.clearRect(0, 0, fgCanvas.width, fgCanvas.height);
    };

    if (burstKey <= 0) {
      stopMiniCelebrationAudio();
      clearBoth();
      return;
    }

    const prefersReducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReducedMotion) {
      clearBoth();
      return;
    }

    const isLowSpec =
      typeof navigator !== 'undefined' &&
      typeof navigator.hardwareConcurrency === 'number' &&
      navigator.hardwareConcurrency <= 4;
    const densityScale = isLowSpec ? 0.65 : 1;

    let width = 1;
    let height = 1;
    let dpr = 1;

    const resize = () => {
      const rect = container.getBoundingClientRect();
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      const pw = Math.round(width * dpr);
      const ph = Math.round(height * dpr);
      bgCanvas.width = pw;
      bgCanvas.height = ph;
      fgCanvas.width = pw;
      fgCanvas.height = ph;
    };

    const ro = new ResizeObserver(resize);
    ro.observe(container);
    resize();

    const power = Math.max(1, Math.min(3, Math.round(intensity)));
    // Randomly pick 3 to 5 background sparkle bursts each reveal unless explicitly overridden
    const count =
      typeof rocketCount === 'number'
        ? Math.max(1, Math.min(5, Math.round(rocketCount)))
        : 3 + Math.floor(Math.random() * 3);
    const ANAR_DURATION = 3.4;

    const warmSmokeImg = getSmokeSprite('warm');
    const coolSmokeImg = getSmokeSprite('cool');

    const fgSparks: NeedleSpark[] = [];
    const bgSparks: NeedleSpark[] = [];
    const smokes: SmokePuff[] = [];
    const flashes: SkyFlash[] = [];
    const rockets: Rocket[] = [];

    // Shuffle horizontal sky lanes so the 3-5 random bursts spread cleanly across the screen
    const laneIndices = Array.from({ length: count }, (_, i) => i);
    for (let i = laneIndices.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = laneIndices[i];
      laneIndices[i] = laneIndices[j];
      laneIndices[j] = tmp;
    }

    let launchCursor = rand(0.05, 0.22);
    laneIndices.forEach((lane, i) => {
      const laneSpan = 0.78 / count;
      const laneStart = 0.11 + lane * laneSpan;
      const targetX = rand(laneStart + laneSpan * 0.14, laneStart + laneSpan * 0.86);
      const targetY = rand(0.11, 0.42);
      // Launch strictly from the bottom-left (0) or bottom-right (1) corner bound
      const startX = targetX <= 0.5 ? 0 : 1;
      const dur = rand(0.46, 0.72);
      rockets.push({
        launch: launchCursor,
        burst: launchCursor + dur,
        startX,
        targetX,
        targetY,
        pitch: rand(490, 740),
        power: i === count - 1 ? rand(1.04, 1.2) : rand(0.84, 1.04),
        launched: false,
        done: false,
        tailAcc: 0,
      });
      launchCursor += rand(0.36, 0.72);
    });

    const emitAnarNeedles = (nx: number, ny: number, tiltRad: number, fadeScale: number) => {
      const hScale = Math.max(0.75, Math.min(1.4, height / 520));
      const coneScale = Math.min(1, Math.max(0.55, fadeScale));

      // A) Dense high-velocity central golden column needles (tight cone)
      const coreNeedles = Math.max(3, Math.round((7 + power * 3.5) * densityScale * coneScale));
      for (let i = 0; i < coreNeedles; i++) {
        // Gaussian spread creates dense fiery core + delicate fanning edges like real photo #1
        const gSpread = (Math.random() + Math.random() + Math.random() - 1.5) * 0.19;
        const angle = -Math.PI / 2 + tiltRad + gSpread;
        const speed = rand(300, 680) * hScale * (0.65 + 0.35 * fadeScale);
        const life = rand(0.45, 1.18);
        fgSparks.push({
          x: nx + rand(-2.2, 2.2),
          y: ny + rand(-4, 0),
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          life,
          maxLife: life,
          width: rand(0.75, 1.65),
          streakMul: rand(0.026, 0.044),
          gravity: rand(310, 470) * hScale,
          drag: rand(0.976, 0.990),
          phase: rand(0, 6.28),
          palette: Math.random() < 0.72 ? 'gold' : 'copper',
          bounced: false,
          canSplit: Math.random() < 0.08,
        });
      }

      // B) Wide fanning copper-orange cascade sparks that rain outward across the front glass
      const fanNeedles = Math.max(2, Math.round((4 + power * 2.2) * densityScale * coneScale));
      for (let i = 0; i < fanNeedles; i++) {
        const angle = -Math.PI / 2 + tiltRad + rand(-0.62, 0.62);
        const speed = rand(180, 460) * hScale * (0.65 + 0.35 * fadeScale);
        const life = rand(0.72, 1.55);
        fgSparks.push({
          x: nx + rand(-3, 3),
          y: ny + rand(-6, 0),
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          life,
          maxLife: life,
          width: rand(0.65, 1.35),
          streakMul: rand(0.028, 0.048),
          gravity: rand(360, 520) * hScale,
          drag: rand(0.972, 0.986),
          phase: rand(0, 6.28),
          palette: 'copper',
          bounced: false,
          canSplit: false,
        });
      }

      // C) Crisp blinding silver-white / ice-blue titanium needle streaks (like ref #2 & #3)
      const tiCount = Math.max(1, Math.round((2 + power) * densityScale * coneScale));
      for (let i = 0; i < tiCount; i++) {
        const gSpread = (Math.random() + Math.random() - 1) * 0.24;
        const angle = -Math.PI / 2 + tiltRad + gSpread;
        const speed = rand(380, 740) * hScale * (0.7 + 0.3 * fadeScale);
        const life = rand(0.32, 0.78);
        fgSparks.push({
          x: nx + rand(-1.5, 1.5),
          y: ny - rand(0, 8),
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          life,
          maxLife: life,
          width: rand(0.9, 1.9),
          streakMul: rand(0.036, 0.058),
          gravity: rand(260, 380) * hScale,
          drag: rand(0.982, 0.992),
          phase: rand(0, 6.28),
          palette: 'titanium',
          bounced: false,
          canSplit: Math.random() < 0.14,
        });
      }
    };

    const emitSmokePuff = (nx: number, ny: number, tiltRad: number, fadeScale: number) => {
      if (smokes.length > 48) return;
      const hScale = Math.max(0.75, Math.min(1.3, height / 520));
      const life = rand(0.95, 1.85);
      smokes.push({
        x: nx + Math.sin(tiltRad) * rand(24, 80) * hScale + rand(-8, 8),
        y: ny - rand(34, 110) * hScale,
        vx: Math.sin(tiltRad) * rand(18, 46) + rand(-14, 14),
        vy: -rand(55, 125) * hScale,
        radius: rand(16, 30) * hScale,
        grow: rand(28, 52) * hScale,
        life,
        maxLife: life,
        alpha: rand(0.18, 0.34) * fadeScale,
        tint: Math.random() < 0.58 ? 'warm' : 'cool',
      });
    };

    const explodePatakha = (x: number, y: number, shellPower: number) => {
      const sScale = Math.max(0.68, Math.min(1.25, Math.min(width, height) / 420));
      const outerCount = Math.round(72 * (0.65 + power * 0.22) * shellPower * densityScale);

      flashes.push({
        x,
        y,
        radius: Math.max(width, height) * 0.38 * shellPower,
        alpha: 0.32 * shellPower,
        decay: 2.1,
      });

      // Outer golden needle chrysanthemum burst
      for (let i = 0; i < outerCount; i++) {
        const angle = (i / outerCount) * Math.PI * 2 + rand(-0.07, 0.07);
        const depth = Math.sqrt(Math.random());
        const speed = rand(130, 315) * depth * sScale * shellPower;
        const life = rand(0.78, 1.48);
        bgSparks.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          life,
          maxLife: life,
          width: rand(0.85, 1.8),
          streakMul: rand(0.032, 0.052),
          gravity: rand(110, 185) * sScale,
          drag: rand(0.964, 0.980),
          phase: rand(0, 6.28),
          palette: i % 5 === 0 ? 'titanium' : 'shell',
          bounced: false,
          canSplit: false,
        });
      }

      // Crisp bright titanium white center sparks
      const innerCount = Math.round(22 * shellPower * densityScale);
      for (let i = 0; i < innerCount; i++) {
        const angle = rand(0, Math.PI * 2);
        const speed = rand(40, 125) * sScale * shellPower;
        const life = rand(0.38, 0.72);
        bgSparks.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          life,
          maxLife: life,
          width: rand(0.9, 1.6),
          streakMul: 0.03,
          gravity: 90 * sScale,
          drag: 0.958,
          phase: rand(0, 6.28),
          palette: 'titanium',
          bounced: false,
          canSplit: false,
        });
      }
    };

    // Frame-0 synchronized Anar fountain audio
    stopMiniCelebrationAudio();
    startAnarFountainAudio(ANAR_DURATION, 0.28);

    let active = true;
    let raf = 0;
    let lastNow = 0;
    let elapsed = 0;
    let sparkAcc = 0;
    let smokeAcc = 0;

    const renderSparkList = (
      targetCtx: CanvasRenderingContext2D,
      list: NeedleSpark[],
      dt: number,
      bottomY: number,
      allowBounce: boolean
    ) => {
      targetCtx.lineCap = 'round';
      for (let i = list.length - 1; i >= 0; i--) {
        const s = list[i];
        s.life -= dt;
        if (s.life <= 0) {
          list.splice(i, 1);
          continue;
        }

        const dragPow = Math.pow(s.drag, dt * 60);
        s.vx *= dragPow;
        s.vy *= dragPow;
        s.vy += s.gravity * dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;

        // Ground-bounce physics along the bottom edge for foreground corner embers
        if (allowBounce && !s.bounced && s.y >= bottomY && s.vy > 35) {
          s.y = bottomY;
          s.vy = -s.vy * rand(0.22, 0.42);
          s.vx = s.vx * rand(0.55, 0.85) + rand(-42, 42);
          s.bounced = true;
          s.life = Math.min(s.life, rand(0.14, 0.34));
        }

        // Occasional mid-air titanium "chut-put" micro-crackle fork
        if (s.canSplit && s.life < s.maxLife * 0.42 && list.length < 950) {
          s.canSplit = false;
          for (let k = 0; k < 2; k++) {
            const a = rand(0, Math.PI * 2);
            const sp = rand(45, 115);
            const ml = rand(0.12, 0.24);
            list.push({
              x: s.x,
              y: s.y,
              vx: s.vx * 0.25 + Math.cos(a) * sp,
              vy: s.vy * 0.25 + Math.sin(a) * sp,
              life: ml,
              maxLife: ml,
              width: rand(0.65, 1.15),
              streakMul: 0.025,
              gravity: 210,
              drag: 0.94,
              phase: rand(0, 6.28),
              palette: 'titanium',
              bounced: true,
              canSplit: false,
            });
          }
        }

        const t = s.life / s.maxLife;
        const flicker = 0.72 + 0.28 * Math.sin(elapsed * 46 + s.phase);
        const alpha = Math.min(1, t * flicker * (s.palette === 'titanium' ? 1.2 : 1.05));
        if (alpha <= 0.025) continue;

        // Velocity-aligned razor needle streak (authentic DSLR exposure streak)
        const tailX = s.x - s.vx * s.streakMul;
        const tailY = s.y - s.vy * s.streakMul;
        const lw = Math.max(0.5, s.width * (0.45 + 0.55 * t));

        let haloCol: string;
        let coreCol: string;
        if (s.palette === 'titanium') {
          haloCol = t > 0.45 ? 'rgb(188, 218, 255)' : 'rgb(255, 224, 178)';
          coreCol = '#ffffff';
        } else if (s.palette === 'copper') {
          haloCol = t > 0.5 ? 'rgb(255, 148, 42)' : 'rgb(218, 68, 16)';
          coreCol = t > 0.55 ? 'rgb(255, 218, 128)' : 'rgb(255, 122, 34)';
        } else if (s.palette === 'shell' || s.palette === 'gold') {
          if (t > 0.72) {
            haloCol = 'rgb(255, 224, 118)';
            coreCol = 'rgb(255, 254, 238)';
          } else if (t > 0.38) {
            haloCol = 'rgb(255, 176, 48)';
            coreCol = 'rgb(255, 238, 164)';
          } else {
            haloCol = 'rgb(228, 86, 18)';
            coreCol = 'rgb(255, 152, 48)';
          }
        } else {
          haloCol = 'rgb(255, 184, 72)';
          coreCol = 'rgb(255, 240, 184)';
        }

        // Soft narrow glow halo
        targetCtx.globalAlpha = alpha * (s.palette === 'titanium' ? 0.42 : 0.28);
        targetCtx.strokeStyle = haloCol;
        targetCtx.lineWidth = lw * 2.5;
        targetCtx.beginPath();
        targetCtx.moveTo(tailX, tailY);
        targetCtx.lineTo(s.x, s.y);
        targetCtx.stroke();

        // Crisp razor-thin white/gold needle core
        targetCtx.globalAlpha = alpha;
        targetCtx.strokeStyle = coreCol;
        targetCtx.lineWidth = lw;
        targetCtx.beginPath();
        targetCtx.moveTo(tailX + (s.x - tailX) * 0.22, tailY + (s.y - tailY) * 0.22);
        targetCtx.lineTo(s.x, s.y);
        targetCtx.stroke();
      }
    };

    const frame = (now: number) => {
      if (!active) return;
      raf = window.requestAnimationFrame(frame);

      if (document.hidden) {
        lastNow = now;
        return;
      }

      const dt = lastNow ? Math.min(0.038, Math.max(0.001, (now - lastNow) / 1000)) : 1 / 60;
      lastNow = now;
      elapsed += dt;

      bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      bgCtx.clearRect(0, 0, width, height);
      fgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      fgCtx.clearRect(0, 0, width, height);

      // Hidden Anar nozzles pinned strictly at the exact corner-most bounds of the container
      const bottomY = height;
      const leftNozzleX = 0;
      const leftNozzleY = height;
      const rightNozzleX = width;
      const rightNozzleY = height;
      const tiltL = 0.34;
      const tiltR = -0.34;

      const anarFade =
        elapsed < 0.12
          ? elapsed / 0.12
          : elapsed < ANAR_DURATION - 0.58
            ? 1
            : Math.max(0, (ANAR_DURATION - elapsed) / 0.58);

      if (anarFade > 0.01) {
        sparkAcc += dt * 44;
        while (sparkAcc >= 1) {
          sparkAcc -= 1;
          emitAnarNeedles(leftNozzleX, leftNozzleY, tiltL, anarFade);
          emitAnarNeedles(rightNozzleX, rightNozzleY, tiltR, anarFade);
        }

        smokeAcc += dt * 11;
        while (smokeAcc >= 1) {
          smokeAcc -= 1;
          emitSmokePuff(leftNozzleX, leftNozzleY, tiltL, anarFade);
          emitSmokePuff(rightNozzleX, rightNozzleY, tiltR, anarFade);
        }
      }

      // ===== BACKGROUND LAYER (z-[2]): Random 2-3 Sky-Shot Patakha Rockets & Bursts =====
      bgCtx.save();
      bgCtx.globalCompositeOperation = 'lighter';

      for (let i = flashes.length - 1; i >= 0; i--) {
        const f = flashes[i];
        f.alpha -= f.decay * dt;
        if (f.alpha <= 0.005) {
          flashes.splice(i, 1);
          continue;
        }
        const g = bgCtx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.radius);
        g.addColorStop(0, `rgba(255, 246, 206, ${(f.alpha * 0.8).toFixed(3)})`);
        g.addColorStop(0.38, `rgba(255, 174, 58, ${(f.alpha * 0.34).toFixed(3)})`);
        g.addColorStop(1, 'rgba(0, 0, 0, 0)');
        bgCtx.fillStyle = g;
        bgCtx.beginPath();
        bgCtx.arc(f.x, f.y, f.radius, 0, Math.PI * 2);
        bgCtx.fill();
      }

      for (let r = 0; r < rockets.length; r++) {
        const rocket = rockets[r];
        if (elapsed >= rocket.launch && !rocket.launched) {
          rocket.launched = true;
          playPatakhaLaunchAudio(rocket.burst - rocket.launch, rocket.pitch, 0.2);
        }
        if (elapsed >= rocket.launch && elapsed < rocket.burst) {
          const prog = (elapsed - rocket.launch) / (rocket.burst - rocket.launch);
          const eased = 1 - Math.pow(1 - prog, 2.15);
          const rx = (rocket.startX + (rocket.targetX - rocket.startX) * prog) * width;
          const ry = (1 - (1 - rocket.targetY) * eased) * height;

          rocket.tailAcc += dt * 48;
          while (rocket.tailAcc >= 1) {
            rocket.tailAcc -= 1;
            const life = rand(0.15, 0.34);
            bgSparks.push({
              x: rx + rand(-1.2, 1.2),
              y: ry + 2,
              vx: rand(-20, 20),
              vy: rand(35, 95),
              life,
              maxLife: life,
              width: rand(0.7, 1.3),
              streakMul: 0.028,
              gravity: 120,
              drag: 0.94,
              phase: rand(0, 6.28),
              palette: 'tail',
              bounced: false,
              canSplit: false,
            });
          }

          const head = bgCtx.createRadialGradient(rx, ry, 0, rx, ry, 11);
          head.addColorStop(0, 'rgba(255, 255, 250, 1)');
          head.addColorStop(0.35, 'rgba(255, 224, 130, 0.7)');
          head.addColorStop(1, 'rgba(255, 140, 24, 0)');
          bgCtx.fillStyle = head;
          bgCtx.beginPath();
          bgCtx.arc(rx, ry, 11, 0, Math.PI * 2);
          bgCtx.fill();
        } else if (elapsed >= rocket.burst && !rocket.done) {
          rocket.done = true;
          explodePatakha(rocket.targetX * width, rocket.targetY * height, rocket.power);
          playPatakhaBurstAudio(rocket.power, 0.35);
        }
      }

      renderSparkList(bgCtx, bgSparks, dt, bottomY, false);
      bgCtx.restore();

      // ===== FOREGROUND LAYER (z-[35]): Pure Corner Spark Fountains (No Cone) =====
      if (smokes.length > 0) {
        fgCtx.save();
        fgCtx.globalCompositeOperation = 'screen';
        for (let i = smokes.length - 1; i >= 0; i--) {
          const sm = smokes[i];
          sm.life -= dt;
          if (sm.life <= 0) {
            smokes.splice(i, 1);
            continue;
          }
          sm.x += sm.vx * dt;
          sm.y += sm.vy * dt;
          sm.vx *= Math.pow(0.985, dt * 60);
          sm.radius += sm.grow * dt;
          const p = 1 - sm.life / sm.maxLife;
          const fade = p < 0.2 ? p / 0.2 : Math.pow(1 - (p - 0.2) / 0.8, 1.4);
          fgCtx.globalAlpha = sm.alpha * fade;
          const sprite = sm.tint === 'warm' ? warmSmokeImg : coolSmokeImg;
          fgCtx.drawImage(sprite, sm.x - sm.radius, sm.y - sm.radius, sm.radius * 2, sm.radius * 2);
        }
        fgCtx.restore();
      }

      fgCtx.save();
      fgCtx.globalCompositeOperation = 'lighter';

      if (anarFade > 0.01) {
        drawAnarPlasmaColumn(fgCtx, leftNozzleX, leftNozzleY, bottomY, tiltL, height, anarFade, elapsed, 0.7);
        drawAnarPlasmaColumn(fgCtx, rightNozzleX, rightNozzleY, bottomY, tiltR, height, anarFade, elapsed, 3.1);
      }

      renderSparkList(fgCtx, fgSparks, dt, bottomY, true);
      fgCtx.restore();

      const allRocketsDone = rockets.every((r) => r.done);
      if (
        elapsed > ANAR_DURATION + 1.2 &&
        allRocketsDone &&
        fgSparks.length === 0 &&
        bgSparks.length === 0 &&
        smokes.length === 0 &&
        flashes.length === 0
      ) {
        active = false;
        window.cancelAnimationFrame(raf);
        bgCtx.clearRect(0, 0, width, height);
        fgCtx.clearRect(0, 0, width, height);
      }
    };

    raf = window.requestAnimationFrame(frame);

    return () => {
      active = false;
      window.cancelAnimationFrame(raf);
      ro.disconnect();
      stopMiniCelebrationAudio();
      clearBoth();
    };
  }, [burstKey, intensity, rocketCount]);

  return (
    <>
      {/* Background sky-shot Patakha layer (behind Pokémon & badge card) */}
      <div
        ref={containerRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-[2] overflow-hidden"
      >
        <canvas ref={bgCanvasRef} className="block h-full w-full" />
      </div>
      {/* Foreground corner-spark fountain layer (in front of Pokémon & badge card) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-[35] overflow-hidden"
      >
        <canvas ref={fgCanvasRef} className="block h-full w-full" />
      </div>
    </>
  );
};
