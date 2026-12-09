import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import * as THREE from 'three';
import { AttackClock, getResponsivePointRatio } from './AttackClock';
import { AttackPokemonSprite } from './AttackPokemonSprite';
import { getSafeOverlayDpr, isSoftwareWebGl } from '../utils/webglCapabilities';

const IMPACT_TIME = 0.11;
const DURATION = 1.28;
const ROCK_ASSET_URL = '/assets/img/rock.png';

/* ---------------- Clean Cutout Loader for Uploaded Stone Image ---------------- */
let cachedRockTexture: THREE.Texture | null = null;
let rockLoadPromise: Promise<void> | null = null;
const rockListeners = new Set<() => void>();

function extractCleanRockTexture(img: HTMLImageElement): THREE.CanvasTexture {
  const maxDim = 512;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 512, img.naturalHeight || 512));
  const w = Math.max(64, Math.round((img.naturalWidth || 512) * scale));
  const h = Math.max(64, Math.round((img.naturalHeight || 512) * scale));

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) {
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  ctx.drawImage(img, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;
  const total = w * h;
  const bgMask = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const isBackgroundWhite = (idx: number) => {
    const p = idx * 4;
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const minC = Math.min(r, g, b);
    const maxC = Math.max(r, g, b);
    return minC > 224 && maxC - minC < 24;
  };

  // Seed flood-fill from all 4 outer edges so interior stone highlights stay 100% intact
  for (let x = 0; x < w; x++) {
    const top = x;
    const bot = (h - 1) * w + x;
    if (isBackgroundWhite(top) && !bgMask[top]) {
      bgMask[top] = 1;
      queue[tail++] = top;
    }
    if (isBackgroundWhite(bot) && !bgMask[bot]) {
      bgMask[bot] = 1;
      queue[tail++] = bot;
    }
  }
  for (let y = 0; y < h; y++) {
    const left = y * w;
    const right = y * w + (w - 1);
    if (isBackgroundWhite(left) && !bgMask[left]) {
      bgMask[left] = 1;
      queue[tail++] = left;
    }
    if (isBackgroundWhite(right) && !bgMask[right]) {
      bgMask[right] = 1;
      queue[tail++] = right;
    }
  }

  while (head < tail) {
    const curr = queue[head++];
    const cx = curr % w;
    const cy = (curr - cx) / w;
    const neighbors = [
      cx > 0 ? curr - 1 : -1,
      cx < w - 1 ? curr + 1 : -1,
      cy > 0 ? curr - w : -1,
      cy < h - 1 ? curr + w : -1,
    ];
    for (let k = 0; k < 4; k++) {
      const nb = neighbors[k];
      if (nb >= 0 && !bgMask[nb] && isBackgroundWhite(nb)) {
        bgMask[nb] = 1;
        queue[tail++] = nb;
      }
    }
  }

  // Soft 1-pixel edge feather + zero out exterior background cleanly
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    if (bgMask[i]) {
      data[p + 3] = 0;
      continue;
    }
    const x = i % w;
    const y = (i - x) / w;
    let bgNeighbors = 0;
    if (x > 0 && bgMask[i - 1]) bgNeighbors++;
    if (x < w - 1 && bgMask[i + 1]) bgNeighbors++;
    if (y > 0 && bgMask[i - w]) bgNeighbors++;
    if (y < h - 1 && bgMask[i + w]) bgNeighbors++;
    if (bgNeighbors > 0) {
      const lum = (data[p] + data[p + 1] + data[p + 2]) / 3;
      const edgeFade = lum > 205 ? 0.25 : 0.65;
      data[p + 3] = Math.round(data[p + 3] * edgeFade);
    }
  }

  ctx.putImageData(imgData, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = isSoftwareWebGl() ? 1 : 4;
  tex.needsUpdate = true;
  return tex;
}

export function preloadRockTexture(): Promise<void> {
  if (cachedRockTexture || typeof Image === 'undefined') return Promise.resolve();
  if (rockLoadPromise) return rockLoadPromise;

  rockLoadPromise = new Promise<void>((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    const finalize = () => {
      if (!cachedRockTexture) {
        cachedRockTexture = extractCleanRockTexture(img);
        rockListeners.forEach((fn) => fn());
      }
      resolve();
    };
    img.onload = () => {
      if (typeof img.decode === 'function') {
        img.decode().then(finalize, finalize);
      } else {
        finalize();
      }
    };
    img.onerror = () => {
      rockLoadPromise = null;
      resolve();
    };
    img.src = ROCK_ASSET_URL;
  });

  return rockLoadPromise;
}

function useStoneTexture(): THREE.Texture | null {
  const [tex, setTex] = useState<THREE.Texture | null>(() => cachedRockTexture);

  useEffect(() => {
    if (cachedRockTexture) {
      setTex(cachedRockTexture);
      return;
    }
    const onReady = () => setTex(cachedRockTexture);
    rockListeners.add(onReady);
    preloadRockTexture();

    return () => {
      rockListeners.delete(onReady);
    };
  }, []);

  return tex;
}

/* ---------------- 1. Single Sudden Stone Rush Using Uploaded Rock Cutout ---------------- */
const rockBillboardVert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const rockBillboardFrag = /* glsl */ `
  uniform sampler2D uTex;
  uniform float uHasTex;
  uniform float uAlpha;
  uniform float uFlash;
  varying vec2 vUv;

  void main() {
    if (uAlpha <= 0.005) discard;

    if (uHasTex > 0.5) {
      vec4 tex = texture2D(uTex, vUv);
      if (tex.a <= 0.02) discard;

      // Subtle directional depth contrast + warm rim kick when rushing through the CRT glow
      float edgeGlow = smoothstep(0.35, 0.95, 1.0 - tex.a) * 0.25;
      float depthShade = mix(0.84, 1.14, clamp(vUv.y * 0.7 + (1.0 - vUv.x) * 0.35, 0.0, 1.0));
      vec3 col = tex.rgb * depthShade + vec3(0.95, 0.82, 0.65) * (edgeGlow + uFlash * 0.45);
      gl_FragColor = vec4(col, tex.a * uAlpha);
    } else {
      // Fallback stone silhouette while decoding first image frame
      vec2 p = (vUv - 0.5) * 2.0;
      float r = length(p * vec2(0.95, 1.18));
      if (r > 0.85) discard;
      vec3 col = mix(vec3(0.38, 0.34, 0.29), vec3(0.72, 0.65, 0.56), smoothstep(0.85, 0.1, r));
      gl_FragColor = vec4(col, uAlpha);
    }
  }
`;

interface RockBoulderProps {
  hitX: number;
  hitY: number;
  unit: number;
  trigger: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}

function RockBoulder({ hitX, hitY, unit, trigger, timeRef }: RockBoulderProps) {
  const meshRef = useRef<THREE.Mesh | null>(null);
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const stoneTex = useStoneTexture();

  const uniforms = useMemo(
    () => ({
      uTex: { value: stoneTex },
      uHasTex: { value: stoneTex ? 1 : 0 },
      uAlpha: { value: 1 },
      uFlash: { value: 0 },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useEffect(() => {
    if (!matRef.current) return;
    matRef.current.uniforms.uTex.value = stoneTex;
    matRef.current.uniforms.uHasTex.value = stoneTex ? 1 : 0;
  }, [stoneTex]);

  const motion = useMemo(() => {
    void trigger;
    const startRot = (Math.random() - 0.5) * 0.9;
    const spinSpeed = (Math.random() < 0.5 ? 1 : -1) * (4.5 + Math.random() * 4.5);
    return {
      startX: hitX * 0.22 + (Math.random() - 0.5) * unit * 0.22,
      startY: hitY * 0.22 - unit * 0.08 + (Math.random() - 0.5) * unit * 0.16,
      startRot,
      spinSpeed,
      reboundVx: (Math.random() - 0.5) * unit * 0.32,
    };
  }, [trigger, hitX, hitY, unit]);

  useFrame(() => {
    if (!meshRef.current || !matRef.current) return;
    const t = timeRef.current.t;

    if (t < 0 || t > IMPACT_TIME + 0.16) {
      meshRef.current.visible = false;
      return;
    }

    meshRef.current.visible = true;

    if (t <= IMPACT_TIME) {
      const f = Math.min(1, t / IMPACT_TIME);
      const ease = Math.pow(f, 1.8);
      const x = motion.startX + (hitX - motion.startX) * ease;
      const y = motion.startY + (hitY - motion.startY) * ease;
      const z = THREE.MathUtils.lerp(-4.0, 0.34, ease);
      const sc = unit * THREE.MathUtils.lerp(0.09, 0.42, ease);

      meshRef.current.position.set(x, y, z);
      meshRef.current.scale.set(sc, sc, 1);
      meshRef.current.rotation.set(0.15 * (1 - f), 0, motion.startRot + t * motion.spinSpeed);
      matRef.current.uniforms.uAlpha.value = Math.min(1, f * 4.0);
      matRef.current.uniforms.uFlash.value = f > 0.85 ? (f - 0.85) * 4.0 : 0;
    } else {
      // Heavy rebound & quick drop after slamming the CRT pane
      const rt = (t - IMPACT_TIME) / 0.16;
      const sc = unit * 0.42 * (1 - rt * 0.35);
      meshRef.current.position.set(
        hitX + motion.reboundVx * rt,
        hitY - unit * 0.32 * rt * rt,
        0.34 - rt * 0.45
      );
      meshRef.current.scale.set(sc, sc, 1);
      meshRef.current.rotation.set(0, 0, motion.startRot + t * motion.spinSpeed * 0.65);
      matRef.current.uniforms.uAlpha.value = Math.max(0, 1 - rt * 1.25);
      matRef.current.uniforms.uFlash.value = Math.max(0, 1 - rt * 3.0);
    }
  });

  return (
    <mesh ref={meshRef} visible={false} frustumCulled={false}>
      <planeGeometry args={[1, 1]} />
      <shaderMaterial
        ref={matRef}
        vertexShader={rockBillboardVert}
        fragmentShader={rockBillboardFrag}
        transparent
        depthWrite={false}
        toneMapped={false}
        uniforms={uniforms}
      />
    </mesh>
  );
}

/* ---------------- 2. High-Detail Asymmetric Shattered Glass Texture Generator ---------------- */
const GLASS_POOL_TARGET = 2;
const glassCrackCanvasPool: HTMLCanvasElement[] = [];
let glassPoolRefillScheduled = false;
let glassPrewarmPromise: Promise<void> | null = null;

function createEmptyCrackTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
  tex.needsUpdate = true;
  return tex;
}

function renderBrokenGlassCanvas(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const size = 1024;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return c;

  const cx = size * 0.5;
  const cy = size * 0.5;
  const maxR = size * 0.485;

  // Helper for organic asymmetric angular distribution (clustered sectors + wide empty spans)
  const rayCount = 12 + Math.floor(Math.random() * 5);
  const rawAngles: number[] = [];
  let cursor = Math.random() * Math.PI * 2;
  for (let i = 0; i < rayCount; i++) {
    const step =
      Math.random() < 0.32
        ? 0.12 + Math.random() * 0.18
        : 0.36 + Math.random() * 0.52;
    cursor += step;
    rawAngles.push(cursor);
  }
  const totalSpan = rawAngles[rawAngles.length - 1] - rawAngles[0] + (0.25 + Math.random() * 0.35);
  const baseOffset = Math.random() * Math.PI * 2;
  const rays = rawAngles.map((a) => baseOffset + ((a - rawAngles[0]) / totalSpan) * Math.PI * 2);

  interface PolyPt {
    x: number;
    y: number;
    r: number;
    ang: number;
  }

  const rayPaths: PolyPt[][] = [];

  rays.forEach((baseAng) => {
    const pts: PolyPt[] = [];
    const steps = 11 + Math.floor(Math.random() * 6);
    const reach = maxR * (0.52 + Math.random() * 0.48);
    const curveDir = (Math.random() - 0.5) * 0.45;
    let curAng = baseAng;
    let curX = cx + Math.cos(baseAng) * (3 + Math.random() * 5);
    let curY = cy + Math.sin(baseAng) * (3 + Math.random() * 5);
    pts.push({ x: curX, y: curY, r: Math.hypot(curX - cx, curY - cy), ang: curAng });

    for (let s = 1; s <= steps; s++) {
      const f = s / steps;
      const segLen = (reach / steps) * (0.72 + Math.random() * 0.56);
      curAng += curveDir * 0.08 + (Math.random() - 0.5) * (f < 0.3 ? 0.18 : 0.28);
      curX += Math.cos(curAng) * segLen;
      curY += Math.sin(curAng) * segLen;
      pts.push({ x: curX, y: curY, r: Math.hypot(curX - cx, curY - cy), ang: curAng });
    }
    rayPaths.push(pts);
  });

  const strokeGlassCrack = (
    pts: Array<{ x: number; y: number }>,
    baseWidth: number,
    brightness: number,
    withDoubleWall: boolean
  ) => {
    if (pts.length < 2) return;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'miter';

    ctx.save();
    ctx.translate(1.4, 1.4);
    ctx.strokeStyle = `rgba(4, 10, 16, ${0.42 * brightness})`;
    ctx.lineWidth = baseWidth * 1.45;
    ctx.beginPath();
    pts.forEach((pt, idx) => (idx === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
    ctx.stroke();
    ctx.restore();

    for (let i = 0; i < pts.length - 1; i++) {
      const t = i / Math.max(1, pts.length - 2);
      const taper = 1 - t * 0.62;
      const facetCatch = 0.32 + Math.pow(Math.random(), 1.35) * 0.68;
      const alpha = Math.min(1, brightness * facetCatch * (1 - t * 0.28));
      const w = Math.max(0.55, baseWidth * taper);

      ctx.strokeStyle =
        facetCatch > 0.78
          ? `rgba(248, 252, 255, ${alpha})`
          : `rgba(182, 206, 224, ${alpha * 0.82})`;
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(pts[i].x, pts[i].y);
      ctx.lineTo(pts[i + 1].x, pts[i + 1].y);
      ctx.stroke();

      if (withDoubleWall && t < 0.62 && Math.random() < 0.65) {
        const dx = pts[i + 1].x - pts[i].x;
        const dy = pts[i + 1].y - pts[i].y;
        const len = Math.hypot(dx, dy) || 1;
        const nx = (-dy / len) * (1.6 + Math.random() * 1.6);
        const ny = (dx / len) * (1.6 + Math.random() * 1.6);
        ctx.strokeStyle = `rgba(220, 240, 255, ${alpha * 0.42})`;
        ctx.lineWidth = Math.max(0.45, w * 0.5);
        ctx.beginPath();
        ctx.moveTo(pts[i].x + nx, pts[i].y + ny);
        ctx.lineTo(pts[i + 1].x + nx, pts[i + 1].y + ny);
        ctx.stroke();
      }
    }
  };

  const heavySectorStart = Math.floor(Math.random() * rayPaths.length);
  for (let off = 0; off < 4; off++) {
    const rA = rayPaths[(heavySectorStart + off) % rayPaths.length];
    const rB = rayPaths[(heavySectorStart + off + 1) % rayPaths.length];
    if (rA.length > 4 && rB.length > 4 && Math.random() < 0.75) {
      const i1 = 1 + Math.floor(Math.random() * 2);
      const i2 = i1 + 1 + Math.floor(Math.random() * 2);
      if (i2 < rA.length && i2 < rB.length) {
        ctx.fillStyle = `rgba(215, 238, 255, ${0.035 + Math.random() * 0.065})`;
        ctx.beginPath();
        ctx.moveTo(rA[i1].x, rA[i1].y);
        ctx.lineTo(rA[i2].x, rA[i2].y);
        ctx.lineTo(rB[i2].x, rB[i2].y);
        ctx.lineTo(rB[i1].x, rB[i1].y);
        ctx.closePath();
        ctx.fill();
      }
    }
  }

  rayPaths.forEach((pts, idx) => {
    const isMajor = idx % 3 === 0 || Math.random() < 0.45;
    strokeGlassCrack(pts, isMajor ? 2.6 : 1.35, isMajor ? 0.98 : 0.62, isMajor);

    if (pts.length > 5 && Math.random() < 0.72) {
      const forkIdx = 2 + Math.floor(Math.random() * (pts.length - 4));
      const origin = pts[forkIdx];
      const forkSteps = 3 + Math.floor(Math.random() * 4);
      const forkPts: Array<{ x: number; y: number }> = [{ x: origin.x, y: origin.y }];
      let fAng = origin.ang + (Math.random() < 0.5 ? -1 : 1) * (0.28 + Math.random() * 0.45);
      let fx = origin.x;
      let fy = origin.y;
      for (let fs = 0; fs < forkSteps; fs++) {
        fAng += (Math.random() - 0.5) * 0.25;
        const fLen = 14 + Math.random() * 26;
        fx += Math.cos(fAng) * fLen;
        fy += Math.sin(fAng) * fLen;
        forkPts.push({ x: fx, y: fy });
      }
      strokeGlassCrack(forkPts, 1.15, 0.55 + Math.random() * 0.35, false);
    }
  });

  const bridgeClusters = 5;
  for (let band = 0; band < bridgeClusters; band++) {
    const bandR = maxR * (0.09 + band * 0.13 + (Math.random() - 0.5) * 0.04);
    const pocketStart = Math.floor(Math.random() * rayPaths.length);
    const pocketLen = 3 + Math.floor(Math.random() * Math.max(3, rayPaths.length - 4));

    for (let step = 0; step < pocketLen; step++) {
      if (Math.random() < 0.28) continue;
      const i0 = (pocketStart + step) % rayPaths.length;
      const i1 = (i0 + 1) % rayPaths.length;
      const pA = rayPaths[i0].reduce((best, cur) =>
        Math.abs(cur.r - bandR) < Math.abs(best.r - bandR) ? cur : best
      );
      const pB = rayPaths[i1].reduce((best, cur) =>
        Math.abs(cur.r - bandR) < Math.abs(best.r - bandR) ? cur : best
      );

      const midX = (pA.x + pB.x) * 0.5 + (Math.random() - 0.5) * 14;
      const midY = (pA.y + pB.y) * 0.5 + (Math.random() - 0.5) * 14;
      const width = band < 2 ? 1.85 : 1.05;
      const bright = band < 2 ? 0.85 : 0.45 + Math.random() * 0.38;
      strokeGlassCrack([pA, { x: midX, y: midY }, pB], width, bright, band < 3 && Math.random() < 0.5);
    }
  }

  const microCount = 34;
  for (let m = 0; m < microCount; m++) {
    const ang = Math.random() * Math.PI * 2;
    const len = 8 + Math.pow(Math.random(), 1.6) * 68;
    const rStart = Math.random() * 10;
    const x0 = cx + Math.cos(ang) * rStart;
    const y0 = cy + Math.sin(ang) * rStart;
    const midAng = ang + (Math.random() - 0.5) * 0.28;
    const x1 = x0 + Math.cos(midAng) * (len * 0.5);
    const y1 = y0 + Math.sin(midAng) * (len * 0.5);
    const x2 = x1 + Math.cos(ang + (Math.random() - 0.5) * 0.35) * (len * 0.5);
    const y2 = y1 + Math.sin(ang + (Math.random() - 0.5) * 0.35) * (len * 0.5);

    ctx.strokeStyle = `rgba(242, 249, 255, ${0.32 + Math.random() * 0.68})`;
    ctx.lineWidth = 0.6 + Math.random() * 1.4;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  const craterGrad = ctx.createRadialGradient(cx, cy, 1, cx, cy, 42);
  craterGrad.addColorStop(0, 'rgba(255, 255, 255, 0.72)');
  craterGrad.addColorStop(0.28, 'rgba(220, 240, 255, 0.34)');
  craterGrad.addColorStop(0.68, 'rgba(180, 210, 230, 0.08)');
  craterGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = craterGrad;
  ctx.beginPath();
  ctx.arc(cx, cy, 42, 0, Math.PI * 2);
  ctx.fill();

  for (let d = 0; d < 85; d++) {
    const ang = Math.random() * Math.PI * 2;
    const dist = Math.pow(Math.random(), 1.4) * maxR * 0.75;
    const dx = cx + Math.cos(ang) * dist;
    const dy = cy + Math.sin(ang) * dist;
    const speckR = 0.6 + Math.random() * 1.6;
    ctx.fillStyle = `rgba(240, 248, 255, ${0.22 + Math.random() * 0.65})`;
    ctx.fillRect(dx, dy, speckR, speckR);
  }

  return c;
}

function scheduleGlassPoolRefill(): void {
  if (glassPoolRefillScheduled || glassCrackCanvasPool.length >= GLASS_POOL_TARGET) return;
  if (typeof window === 'undefined') return;
  glassPoolRefillScheduled = true;

  const step = () => {
    glassPoolRefillScheduled = false;
    if (glassCrackCanvasPool.length >= GLASS_POOL_TARGET) return;
    const canvas = renderBrokenGlassCanvas();
    if (canvas) glassCrackCanvasPool.push(canvas);
    if (glassCrackCanvasPool.length < GLASS_POOL_TARGET) {
      scheduleGlassPoolRefill();
    }
  };

  const ric = (window as Window & { requestIdleCallback?: (cb: () => void) => number })
    .requestIdleCallback;
  if (typeof ric === 'function') {
    ric(step);
  } else {
    window.setTimeout(step, 16);
  }
}

export function prewarmRockBreakAssets(): Promise<void> {
  const rockPromise = preloadRockTexture();
  if (typeof document === 'undefined' || glassCrackCanvasPool.length >= GLASS_POOL_TARGET) {
    return rockPromise;
  }
  if (!glassPrewarmPromise) {
    glassPrewarmPromise = new Promise<void>((resolve) => {
      const step = () => {
        if (glassCrackCanvasPool.length < GLASS_POOL_TARGET) {
          const canvas = renderBrokenGlassCanvas();
          if (canvas) glassCrackCanvasPool.push(canvas);
        }
        if (glassCrackCanvasPool.length >= GLASS_POOL_TARGET) {
          glassPrewarmPromise = null;
          resolve();
        } else {
          window.setTimeout(step, 0);
        }
      };
      step();
    });
  }
  return Promise.all([rockPromise, glassPrewarmPromise]).then(() => undefined);
}

function generateBrokenGlassTexture(): THREE.CanvasTexture {
  const pooled = glassCrackCanvasPool.pop() ?? renderBrokenGlassCanvas();
  scheduleGlassPoolRefill();
  const canvas = pooled ?? document.createElement('canvas');
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = isSoftwareWebGl() ? 1 : 4;
  tex.needsUpdate = true;
  return tex;
}

const crackVert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const crackFrag = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D uCrackTex;
  uniform float uTimeAfterHit;
  uniform float uSeed;

  void main() {
    float t = uTimeAfterHit;
    if (t < 0.0 || t > 1.16) {
      gl_FragColor = vec4(0.0);
      return;
    }

    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    float ang = atan(p.y, p.x);

    float jitterReach = 0.82 + 0.24 * sin(ang * 5.0 + uSeed) + 0.14 * cos(ang * 9.0 - uSeed * 1.7);
    float grow = clamp(t / 0.055, 0.0, 1.0);
    grow = (1.0 - pow(1.0 - grow, 3.0)) * 1.35 * jitterReach;
    float reveal = smoothstep(grow, grow - 0.14, r);

    float fade = 1.0 - smoothstep(0.80, 1.14, t);
    float impactFlash = exp(-r * r * 16.0) * exp(-t * 15.0);

    vec4 crackSample = texture2D(uCrackTex, vUv);
    vec4 depthOffset = texture2D(uCrackTex, vUv + vec2(0.0022, -0.0022));

    float sheenCoord = (p.x * 0.65 - p.y * 0.75) - mix(-1.2, 1.2, clamp(t / 0.75, 0.0, 1.0));
    float sheen = exp(-sheenCoord * sheenCoord * 12.0) * 0.42;

    vec3 col = crackSample.rgb * (1.0 + sheen)
             + vec3(0.75, 0.92, 1.05) * depthOffset.a * 0.18
             + vec3(1.35, 1.25, 1.08) * impactFlash;

    float alpha = clamp(crackSample.a * reveal + impactFlash * 0.85, 0.0, 1.0) * fade;
    gl_FragColor = vec4(col, alpha);
  }
`;

interface GlassShatterWebProps {
  hitX: number;
  hitY: number;
  unit: number;
  trigger: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}

function GlassShatterWeb({ hitX, hitY, unit, trigger, timeRef }: GlassShatterWebProps) {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const seed = useMemo(() => {
    void trigger;
    return Math.random() * 100;
  }, [trigger]);

  const crackTex = useMemo(() => {
    if (trigger <= 0) return createEmptyCrackTexture();
    return generateBrokenGlassTexture();
  }, [trigger]);

  useEffect(() => {
    return () => {
      crackTex.dispose();
    };
  }, [crackTex]);

  const uniforms = useMemo(
    () => ({
      uCrackTex: { value: crackTex },
      uTimeAfterHit: { value: -1 },
      uSeed: { value: seed },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useLayoutEffect(() => {
    if (!matRef.current) return;
    matRef.current.uniforms.uCrackTex.value = crackTex;
    matRef.current.uniforms.uSeed.value = seed;
  }, [crackTex, seed]);

  useFrame(() => {
    if (!matRef.current) return;
    matRef.current.uniforms.uTimeAfterHit.value = timeRef.current.t - IMPACT_TIME;
  });

  const webSize = unit * 1.75;

  return (
    <mesh position={[hitX, hitY, 0.22]} rotation={[0, 0, (seed % 6.28) * 0.15]}>
      <planeGeometry args={[webSize, webSize]} />
      <shaderMaterial
        ref={matRef}
        vertexShader={crackVert}
        fragmentShader={crackFrag}
        transparent
        depthWrite={false}
        toneMapped={false}
        uniforms={uniforms}
      />
    </mesh>
  );
}

/* ---------------- 3. Flying Glass Shards & Stone Chips ---------------- */
const debrisVert = /* glsl */ `
  attribute vec2 aVel;
  attribute float aBirth;
  attribute float aLife;
  attribute float aSize;
  attribute float aRot;
  attribute float aKind; // 0 = sharp glass splinter, 1 = natural stone crumb

  uniform float uTime, uPx;
  varying float vFade;
  varying float vRot;
  varying float vKind;

  void main() {
    float age = uTime - aBirth;
    float k = age / aLife;
    vFade = (age < 0.0 || k > 1.0) ? 0.0 : pow(1.0 - k, 1.25);
    vRot = aRot + age * 14.0;
    vKind = aKind;

    float a = max(age, 0.0);
    vec3 p = position;
    p.xy += aVel * (1.0 - exp(-2.5 * a)) / 2.5;
    p.y -= 1.4 * a * a;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = aSize * uPx * (0.65 + 0.35 * vFade);
  }
`;

const debrisFrag = /* glsl */ `
  varying float vFade;
  varying float vRot;
  varying float vKind;

  void main() {
    if (vFade <= 0.005) discard;
    vec2 p = (gl_PointCoord - 0.5) * 2.0;
    float c = cos(vRot);
    float s = sin(vRot);
    vec2 q = mat2(c, -s, s, c) * p;

    if (vKind < 0.5) {
      float shape = abs(q.x) * 1.4 + abs(q.y) * 0.72;
      if (shape > 0.92) discard;
      float edge = smoothstep(0.92, 0.52, shape);
      float glint = 0.55 + 0.45 * sin(vRot * 2.4);
      vec3 col = mix(vec3(0.72, 0.88, 1.02), vec3(1.25, 1.35, 1.45), glint);
      gl_FragColor = vec4(col, edge * vFade * 0.88);
    } else {
      float shape = max(abs(q.x), abs(q.y) * 1.18) + 0.32 * abs(q.x + q.y);
      if (shape > 0.9) discard;
      float bevel = smoothstep(-0.6, 0.7, q.y - q.x * 0.4);
      vec3 col = mix(vec3(0.36, 0.32, 0.27), vec3(0.68, 0.60, 0.49), bevel);
      gl_FragColor = vec4(col, vFade * 0.92);
    }
  }
`;

interface ShatterDebrisProps {
  hitX: number;
  hitY: number;
  unit: number;
  trigger: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}

function ShatterDebris({ hitX, hitY, unit, trigger, timeRef }: ShatterDebrisProps) {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const { gl, size: canvasSize } = useThree();
  const count = 32;

  const geometry = useMemo(() => {
    void trigger;
    const pos = new Float32Array(count * 3);
    const vel = new Float32Array(count * 2);
    const birth = new Float32Array(count);
    const life = new Float32Array(count);
    const size = new Float32Array(count);
    const rot = new Float32Array(count);
    const kind = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      const isGlass = i < 22;
      const ang = Math.random() * Math.PI * 2;
      const offsetR = Math.random() * 0.06 * unit;
      pos[i * 3] = hitX + Math.cos(ang) * offsetR;
      pos[i * 3 + 1] = hitY + Math.sin(ang) * offsetR;
      pos[i * 3 + 2] = 0.28;

      const spd = (isGlass ? 0.28 + Math.random() * 0.68 : 0.22 + Math.random() * 0.48) * unit;
      vel[i * 2] = Math.cos(ang) * spd;
      vel[i * 2 + 1] = Math.sin(ang) * spd + 0.12 * unit;
      birth[i] = IMPACT_TIME + Math.random() * 0.025;
      life[i] = isGlass ? 0.44 + Math.random() * 0.34 : 0.38 + Math.random() * 0.28;
      size[i] = isGlass ? 6 + Math.random() * 8 : 5 + Math.random() * 6;
      rot[i] = Math.random() * Math.PI * 2;
      kind[i] = isGlass ? 0 : 1;
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aVel', new THREE.BufferAttribute(vel, 2));
    g.setAttribute('aBirth', new THREE.BufferAttribute(birth, 1));
    g.setAttribute('aLife', new THREE.BufferAttribute(life, 1));
    g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    g.setAttribute('aRot', new THREE.BufferAttribute(rot, 1));
    g.setAttribute('aKind', new THREE.BufferAttribute(kind, 1));
    return g;
  }, [trigger, hitX, hitY, unit]);

  useEffect(() => {
    return () => {
      geometry.dispose();
    };
  }, [geometry]);

  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uPx: { value: getResponsivePointRatio(gl, canvasSize) },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useFrame(() => {
    if (!matRef.current) return;
    matRef.current.uniforms.uTime.value = timeRef.current.t;
    matRef.current.uniforms.uPx.value = getResponsivePointRatio(gl, canvasSize);
  });

  return (
    <points geometry={geometry} frustumCulled={false}>
      <shaderMaterial
        ref={matRef}
        vertexShader={debrisVert}
        fragmentShader={debrisFrag}
        transparent
        depthWrite={false}
        toneMapped={false}
        uniforms={uniforms}
      />
    </points>
  );
}

/* ---------------- Main Rock Break Attack ---------------- */
export interface RockBreakAttackProps {
  trigger?: number;
  playing?: boolean;
  pokemonId?: number;
  onDone?: () => void;
}

export default function RockBreakAttack({
  trigger = 0,
  playing = true,
  pokemonId,
  onDone,
}: RockBreakAttackProps) {
  const { viewport } = useThree();
  const { width, height } = viewport;
  const unit = Math.min(width, height);
  const group = useRef<THREE.Group | null>(null);
  const timeRef = useRef({ t: -1 });
  const lastTriggerRef = useRef<number | null>(null);
  const startedFrameRef = useRef(false);
  const doneRef = useRef(false);
  const lastNowRef = useRef(0);

  const hitNorm = useMemo(() => {
    void trigger;
    return {
      x: (Math.random() - 0.5) * 0.44,
      y: (Math.random() - 0.5) * 0.38,
    };
  }, [trigger]);

  const hitSpot = useMemo(() => {
    const spanX = Math.min(width, unit * 1.45);
    const spanY = Math.min(height, unit * 1.35);
    return {
      x: THREE.MathUtils.clamp(hitNorm.x * spanX, -width * 0.32, width * 0.32),
      y: THREE.MathUtils.clamp(hitNorm.y * spanY, -height * 0.28, height * 0.28),
    };
  }, [hitNorm, width, height, unit]);

  useLayoutEffect(() => {
    if (!playing || trigger <= 0) {
      lastTriggerRef.current = null;
      timeRef.current.t = -1;
      startedFrameRef.current = false;
      doneRef.current = false;
      lastNowRef.current = 0;
      if (group.current) group.current.visible = false;
      return;
    }
    if (trigger !== lastTriggerRef.current) {
      lastTriggerRef.current = trigger;
      timeRef.current.t = 0;
      startedFrameRef.current = false;
      doneRef.current = false;
      lastNowRef.current = 0;
      if (group.current) group.current.visible = true;
    }
  }, [trigger, playing]);

  const rockCast = useMemo(() => {
    const px = -hitSpot.x * 0.38;
    const py = -height * 0.12;
    const dx = hitSpot.x - px;
    const dy = hitSpot.y - py;
    const len = Math.hypot(dx, dy) || 1;
    return {
      px,
      py,
      ux: dx / len,
      uy: dy / len,
      facingRight: dx >= 0,
    };
  }, [hitSpot.x, hitSpot.y, height]);

  return (
    <group ref={group}>
      <AttackClock
        groupRef={group}
        timeRef={timeRef}
        startedFrameRef={startedFrameRef}
        doneRef={doneRef}
        lastNowRef={lastNowRef}
        duration={DURATION}
        playing={playing}
        onDone={onDone}
      />
      <AttackPokemonSprite
        pokemonId={pokemonId}
        timeRef={timeRef}
        duration={DURATION}
        x={rockCast.px}
        y={rockCast.py}
        z={-0.2}
        size={unit * 0.32}
        castDirX={rockCast.ux}
        castDirY={rockCast.uy}
        castPeakFrac={0.14}
        facingRight={rockCast.facingRight}
      />
      <GlassShatterWeb hitX={hitSpot.x} hitY={hitSpot.y} unit={unit} trigger={trigger} timeRef={timeRef} />
      <RockBoulder hitX={hitSpot.x} hitY={hitSpot.y} unit={unit} trigger={trigger} timeRef={timeRef} />
      <ShatterDebris hitX={hitSpot.x} hitY={hitSpot.y} unit={unit} trigger={trigger} timeRef={timeRef} />
    </group>
  );
}

export interface RockBreakCanvasOverlayProps {
  trigger: number;
  playing: boolean;
  pokemonId?: number;
  onDone: () => void;
  onWebGLUnavailable?: () => void;
}

export const RockBreakCanvasOverlay: React.FC<RockBreakCanvasOverlayProps> = ({
  trigger,
  playing,
  pokemonId,
  onDone,
  onWebGLUnavailable,
}) => {
  const softwareGl = isSoftwareWebGl();
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const onWebGLUnavailableRef = useRef(onWebGLUnavailable);
  onWebGLUnavailableRef.current = onWebGLUnavailable;

  return (
    <div
      aria-hidden="true"
      className={`absolute inset-0 w-full h-full pointer-events-none [&_*]:!pointer-events-none z-[120] transition-opacity duration-150 ease-out ${
        playing ? 'opacity-100 visible' : 'opacity-0 invisible'
      }`}
    >
      <Canvas
        camera={{ position: [0, 0, 5], fov: 45 }}
        frameloop={playing ? 'always' : 'demand'}
        dpr={getSafeOverlayDpr()}
        style={{ pointerEvents: 'none' }}
        gl={{
          alpha: true,
          premultipliedAlpha: true,
          antialias: false,
          powerPreference: 'high-performance',
        }}
        onCreated={({ gl }) => {
          gl.setClearColor(0x000000, 0);
          gl.domElement.addEventListener('webglcontextlost', (e) => {
            if (!gl.domElement.isConnected) return;
            e.preventDefault();
            if (playingRef.current) onDone();
            onWebGLUnavailableRef.current?.();
          });
        }}
      >
        <RockBreakAttack trigger={trigger} playing={playing} pokemonId={pokemonId} onDone={onDone} />
        {!softwareGl && (
          <EffectComposer multisampling={0}>
            <Bloom
              mipmapBlur
              levels={4}
              intensity={0.35}
              luminanceThreshold={0.95}
              luminanceSmoothing={0.25}
            />
          </EffectComposer>
        )}
      </Canvas>
    </div>
  );
};
