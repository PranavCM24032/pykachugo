import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { AttackClock, getResponsivePointRatio } from './AttackClock';
import { getSafeOverlayDpr, isSoftwareWebGl } from '../utils/webglCapabilities';
import {
  computePokemonTextureFlipBool,
  KNOWN_RIGHT_FACING_POKEMON_IDS,
  preloadPokemonTexture,
  resolveEffectivePokemonId,
  usePokemonAttackMetrics,
  usePokemonAttackTexture,
} from './pokemonSpriteTexture';

export { preloadPokemonTexture };

const IMPACT_TIME = 0.12;
const DURATION = 1.12;

/* ---------------- 1. High-Detail Shattered Glass Texture Pool ---------------- */
const GLASS_POOL_TARGET = 2;
const glassCrackCanvasPool: HTMLCanvasElement[] = [];
let glassPoolRefillScheduled = false;
let glassPrewarmPromise: Promise<void> | null = null;

function createEmptyCrackTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
  tex.needsUpdate = true;
  return tex;
}

function renderShatterGlassCanvas(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const lowSpec =
    isSoftwareWebGl() ||
    (typeof navigator !== 'undefined' && (navigator.hardwareConcurrency || 4) <= 4);
  const actualSize = lowSpec ? 512 : 1024;
  const size = 1024;
  const c = document.createElement('canvas');
  c.width = actualSize;
  c.height = actualSize;
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  if (actualSize !== size) {
    ctx.scale(actualSize / size, actualSize / size);
  }

  const cx = size * 0.5;
  const cy = size * 0.5;
  const maxR = size * 0.49;

  // Clean, localized radial crack rays around the impact point (lightweight, non-cluttered)
  const rayCount = 8 + Math.floor(Math.random() * 3);
  const rawAngles: number[] = [];
  let cursor = Math.random() * Math.PI * 2;
  for (let i = 0; i < rayCount; i++) {
    const step = 0.52 + Math.random() * 0.52;
    cursor += step;
    rawAngles.push(cursor);
  }
  const totalSpan = rawAngles[rawAngles.length - 1] - rawAngles[0] + (0.4 + Math.random() * 0.4);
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
    const steps = 8 + Math.floor(Math.random() * 4);
    const reach = maxR * (0.44 + Math.random() * 0.36);
    const curveDir = (Math.random() - 0.5) * 0.34;
    let curAng = baseAng;
    let curX = cx + Math.cos(baseAng) * (4 + Math.random() * 5);
    let curY = cy + Math.sin(baseAng) * (4 + Math.random() * 5);
    pts.push({ x: curX, y: curY, r: Math.hypot(curX - cx, curY - cy), ang: curAng });

    for (let s = 1; s <= steps; s++) {
      const f = s / steps;
      const segLen = (reach / steps) * (0.75 + Math.random() * 0.45);
      curAng += curveDir * 0.08 + (Math.random() - 0.5) * (f < 0.3 ? 0.16 : 0.24);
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
    ctx.translate(1.2, 1.2);
    ctx.strokeStyle = `rgba(3, 8, 18, ${0.42 * brightness})`;
    ctx.lineWidth = baseWidth * 1.4;
    ctx.beginPath();
    pts.forEach((pt, idx) => (idx === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
    ctx.stroke();
    ctx.restore();

    for (let i = 0; i < pts.length - 1; i++) {
      const t = i / Math.max(1, pts.length - 2);
      const taper = 1 - t * 0.65;
      const facetCatch = 0.35 + Math.pow(Math.random(), 1.3) * 0.65;
      const alpha = Math.min(1, brightness * facetCatch * (1 - t * 0.3));
      const w = Math.max(0.55, baseWidth * taper);

      ctx.strokeStyle =
        facetCatch > 0.72
          ? `rgba(248, 252, 255, ${alpha})`
          : `rgba(175, 220, 252, ${alpha * 0.82})`;
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(pts[i].x, pts[i].y);
      ctx.lineTo(pts[i + 1].x, pts[i + 1].y);
      ctx.stroke();

      if (withDoubleWall && t < 0.55 && Math.random() < 0.55) {
        const dx = pts[i + 1].x - pts[i].x;
        const dy = pts[i + 1].y - pts[i].y;
        const len = Math.hypot(dx, dy) || 1;
        const nx = (-dy / len) * (1.4 + Math.random() * 1.4);
        const ny = (dx / len) * (1.4 + Math.random() * 1.4);
        ctx.strokeStyle = `rgba(225, 244, 255, ${alpha * 0.42})`;
        ctx.lineWidth = Math.max(0.45, w * 0.5);
        ctx.beginPath();
        ctx.moveTo(pts[i].x + nx, pts[i].y + ny);
        ctx.lineTo(pts[i + 1].x + nx, pts[i + 1].y + ny);
        ctx.stroke();
      }
    }
  };

  // Subtle fractured glass facets right near the impact point
  const heavySectorStart = Math.floor(Math.random() * rayPaths.length);
  for (let off = 0; off < 2; off++) {
    const rA = rayPaths[(heavySectorStart + off) % rayPaths.length];
    const rB = rayPaths[(heavySectorStart + off + 1) % rayPaths.length];
    if (rA.length > 3 && rB.length > 3) {
      const i1 = 1;
      const i2 = 2 + Math.floor(Math.random() * 2);
      if (i2 < rA.length && i2 < rB.length) {
        ctx.fillStyle = `rgba(210, 240, 255, ${0.04 + Math.random() * 0.05})`;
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
    const isMajor = idx % 2 === 0;
    strokeGlassCrack(pts, isMajor ? 2.2 : 1.25, isMajor ? 0.92 : 0.6, isMajor);

    if (pts.length > 4 && Math.random() < 0.48) {
      const forkIdx = 2 + Math.floor(Math.random() * (pts.length - 3));
      const origin = pts[forkIdx];
      const forkSteps = 2 + Math.floor(Math.random() * 3);
      const forkPts: Array<{ x: number; y: number }> = [{ x: origin.x, y: origin.y }];
      let fAng = origin.ang + (Math.random() < 0.5 ? -1 : 1) * (0.28 + Math.random() * 0.4);
      let fx = origin.x;
      let fy = origin.y;
      for (let fs = 0; fs < forkSteps; fs++) {
        fAng += (Math.random() - 0.5) * 0.22;
        const fLen = 14 + Math.random() * 22;
        fx += Math.cos(fAng) * fLen;
        fy += Math.sin(fAng) * fLen;
        forkPts.push({ x: fx, y: fy });
      }
      strokeGlassCrack(forkPts, 1.05, 0.52 + Math.random() * 0.28, false);
    }
  });

  // Two compact inner spiderweb rings around impact center
  const bridgeClusters = 2;
  for (let band = 0; band < bridgeClusters; band++) {
    const bandR = maxR * (0.12 + band * 0.14 + (Math.random() - 0.5) * 0.03);
    const pocketStart = Math.floor(Math.random() * rayPaths.length);
    const pocketLen = 3 + Math.floor(Math.random() * Math.max(2, rayPaths.length - 3));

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

      const midX = (pA.x + pB.x) * 0.5 + (Math.random() - 0.5) * 10;
      const midY = (pA.y + pB.y) * 0.5 + (Math.random() - 0.5) * 10;
      strokeGlassCrack([pA, { x: midX, y: midY }, pB], band === 0 ? 1.55 : 1.0, band === 0 ? 0.78 : 0.48, false);
    }
  }

  // Crisp small core shatter lines
  const microCount = 16;
  for (let m = 0; m < microCount; m++) {
    const ang = Math.random() * Math.PI * 2;
    const len = 8 + Math.pow(Math.random(), 1.4) * 44;
    const rStart = Math.random() * 8;
    const x0 = cx + Math.cos(ang) * rStart;
    const y0 = cy + Math.sin(ang) * rStart;
    const midAng = ang + (Math.random() - 0.5) * 0.24;
    const x1 = x0 + Math.cos(midAng) * (len * 0.5);
    const y1 = y0 + Math.sin(midAng) * (len * 0.5);
    const x2 = x1 + Math.cos(ang + (Math.random() - 0.5) * 0.3) * (len * 0.5);
    const y2 = y1 + Math.sin(ang + (Math.random() - 0.5) * 0.3) * (len * 0.5);

    ctx.strokeStyle = `rgba(244, 250, 255, ${0.34 + Math.random() * 0.52})`;
    ctx.lineWidth = 0.6 + Math.random() * 1.1;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  const craterGrad = ctx.createRadialGradient(cx, cy, 1, cx, cy, 30);
  craterGrad.addColorStop(0, 'rgba(255, 255, 255, 0.55)');
  craterGrad.addColorStop(0.32, 'rgba(212, 240, 255, 0.24)');
  craterGrad.addColorStop(0.7, 'rgba(175, 215, 240, 0.06)');
  craterGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = craterGrad;
  ctx.beginPath();
  ctx.arc(cx, cy, 30, 0, Math.PI * 2);
  ctx.fill();

  for (let d = 0; d < 24; d++) {
    const ang = Math.random() * Math.PI * 2;
    const dist = Math.pow(Math.random(), 1.35) * maxR * 0.52;
    const dx = cx + Math.cos(ang) * dist;
    const dy = cy + Math.sin(ang) * dist;
    const speckR = 0.6 + Math.random() * 1.2;
    ctx.fillStyle = `rgba(240, 248, 255, ${0.22 + Math.random() * 0.5})`;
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
    const canvas = renderShatterGlassCanvas();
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

export function prewarmPokemonBreakAssets(pokemonId?: number): Promise<void> {
  const pokePromise = preloadPokemonTexture(pokemonId);
  if (typeof document === 'undefined' || glassCrackCanvasPool.length >= GLASS_POOL_TARGET) {
    return pokePromise;
  }
  if (!glassPrewarmPromise) {
    glassPrewarmPromise = new Promise<void>((resolve) => {
      const step = () => {
        if (glassCrackCanvasPool.length < GLASS_POOL_TARGET) {
          const canvas = renderShatterGlassCanvas();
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
  return Promise.all([pokePromise, glassPrewarmPromise]).then(() => undefined);
}

function generateShatterGlassTexture(): THREE.CanvasTexture {
  const pooled = glassCrackCanvasPool.pop() ?? renderShatterGlassCanvas();
  scheduleGlassPoolRefill();
  const canvas = pooled ?? document.createElement('canvas');
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = isSoftwareWebGl() ? 1 : 4;
  tex.needsUpdate = true;
  return tex;
}

/* ---------------- 2. Clean Quad Vertex & Plain Pokémon Lunge Sprite (No Glow) ---------------- */
const quadVert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const pokemonLungeFrag = /* glsl */ `
  uniform sampler2D uTex;
  uniform float uHasTex;
  uniform float uAlpha;
  uniform float uFlipX;
  varying vec2 vUv;

  void main() {
    if (uAlpha <= 0.005) discard;

    if (uHasTex > 0.5) {
      vec2 suv = vec2(mix(vUv.x, 1.0 - vUv.x, uFlipX), vUv.y);
      vec4 tex = texture2D(uTex, suv);
      if (tex.a <= 0.02) discard;
      gl_FragColor = vec4(tex.rgb, tex.a * uAlpha);
    } else {
      vec2 p = (vUv - 0.5) * 2.0;
      if (length(p) > 0.85) discard;
      gl_FragColor = vec4(0.08, 0.1, 0.16, uAlpha);
    }
  }
`;

interface SuddenPokemonLungeProps {
  pokemonId?: number;
  hitX: number;
  hitY: number;
  height: number;
  unit: number;
  trigger: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}

function SuddenPokemonLunge({
  pokemonId,
  hitX,
  hitY,
  height,
  unit,
  trigger,
  timeRef,
}: SuddenPokemonLungeProps) {
  const meshRef = useRef<THREE.Mesh | null>(null);
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const pokeTex = usePokemonAttackTexture(pokemonId);
  const pokeMetrics = usePokemonAttackMetrics(pokemonId);

  const uniforms = useMemo(
    () => ({
      uTex: { value: pokeTex },
      uHasTex: { value: pokeTex ? 1 : 0 },
      uAlpha: { value: 0 },
      uFlipX: { value: 0 },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useEffect(() => {
    if (!matRef.current) return;
    matRef.current.uniforms.uTex.value = pokeTex;
    matRef.current.uniforms.uHasTex.value = pokeTex ? 1 : 0;
  }, [pokeTex]);

  const motion = useMemo(() => {
    void trigger;
    const startX = hitX * 0.45 + (Math.random() - 0.5) * unit * 0.16;
    const startY = -height * 0.72;
    const dx = hitX - startX;
    const tiltDir = dx >= 0 ? -1 : 1;
    return {
      startX,
      startY,
      facingRight: dx >= 0,
      tilt: tiltDir * (0.06 + Math.random() * 0.06),
      recoilX: (dx >= 0 ? -1 : 1) * (0.04 + Math.random() * 0.05) * unit,
    };
  }, [trigger, hitX, height, unit]);

  const sourceFacesRight =
    pokeMetrics?.sourceFacesRight ??
    KNOWN_RIGHT_FACING_POKEMON_IDS.has(resolveEffectivePokemonId(pokemonId));
  const shouldFlipTex = computePokemonTextureFlipBool(motion.facingRight, sourceFacesRight);

  useEffect(() => {
    if (!matRef.current) return;
    matRef.current.uniforms.uFlipX.value = shouldFlipTex ? 1.0 : 0.0;
  }, [shouldFlipTex]);

  useFrame(() => {
    if (!meshRef.current || !matRef.current) return;
    const t = timeRef.current.t;

    if (t < 0 || t > 0.72) {
      meshRef.current.visible = false;
      return;
    }

    meshRef.current.visible = true;
    matRef.current.uniforms.uFlipX.value = shouldFlipTex ? 1.0 : 0.0;

    if (t <= IMPACT_TIME) {
      // Sudden upward pounce from bottom to top, compact size, clean & unlit (no glow)
      const f = Math.min(1, t / IMPACT_TIME);
      const upSnap = 1 - Math.pow(1 - f, 2.1);
      const x = motion.startX + (hitX - motion.startX) * upSnap;
      const y = motion.startY + (hitY - motion.startY) * upSnap;
      const z = THREE.MathUtils.lerp(-0.25, 0.35, upSnap);
      const sc = unit * THREE.MathUtils.lerp(0.24, 0.38, upSnap);

      meshRef.current.position.set(x, y, z);
      meshRef.current.scale.set(sc, sc, 1);
      meshRef.current.rotation.set(0, 0, motion.tilt * Math.sin(f * Math.PI * 0.5));
      matRef.current.uniforms.uAlpha.value = Math.min(1, f * 5.5);
    } else if (t <= 0.30) {
      // Brief impact shudder against the cracked glass
      const holdT = (t - IMPACT_TIME) / (0.30 - IMPACT_TIME);
      const tremor = Math.sin(holdT * 42.0) * Math.exp(-holdT * 4.5) * unit * 0.02;
      const sc = unit * (0.38 + 0.02 * Math.sin(holdT * Math.PI));

      meshRef.current.position.set(hitX + tremor, hitY + tremor * 0.6, 0.35 - holdT * 0.05);
      meshRef.current.scale.set(sc, sc, 1);
      meshRef.current.rotation.set(0, 0, motion.tilt * (1 - holdT * 0.4) + tremor * 0.25);
      matRef.current.uniforms.uAlpha.value = 1;
    } else {
      // Drop cleanly back down off-screen
      const rt = Math.min(1, (t - 0.30) / 0.42);
      const drop = rt * rt;
      const sc = unit * (0.38 - 0.12 * rt);

      meshRef.current.position.set(
        hitX + motion.recoilX * rt,
        hitY - height * 0.62 * drop,
        0.30 - 0.35 * rt
      );
      meshRef.current.scale.set(sc, sc, 1);
      meshRef.current.rotation.set(0, 0, motion.tilt * 0.6 * (1 - rt));
      matRef.current.uniforms.uAlpha.value = Math.max(0, 1 - Math.pow(rt, 1.3));
    }
  });

  return (
    <mesh ref={meshRef} visible={false} frustumCulled={false}>
      <planeGeometry args={[1, 1]} />
      <shaderMaterial
        ref={matRef}
        vertexShader={quadVert}
        fragmentShader={pokemonLungeFrag}
        transparent
        depthWrite={false}
        toneMapped={false}
        uniforms={uniforms}
      />
    </mesh>
  );
}

/* ---------------- 4. Spiderweb Shattered Glass Overlay ---------------- */
const crackFrag = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D uCrackTex;
  uniform float uTimeAfterHit;
  uniform float uSeed;

  void main() {
    float t = uTimeAfterHit;
    if (t < 0.0 || t > 0.98) {
      gl_FragColor = vec4(0.0);
      return;
    }

    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    float ang = atan(p.y, p.x);

    float jitterReach = 0.85 + 0.2 * sin(ang * 5.0 + uSeed) + 0.12 * cos(ang * 9.0 - uSeed * 1.7);
    float grow = clamp(t / 0.045, 0.0, 1.0);
    grow = (1.0 - pow(1.0 - grow, 3.0)) * 1.35 * jitterReach;
    float reveal = smoothstep(grow, grow - 0.14, r);

    float fade = 1.0 - smoothstep(0.62, 0.96, t);

    vec4 crackSample = texture2D(uCrackTex, vUv);
    vec4 depthOffset = texture2D(uCrackTex, vUv + vec2(0.002, -0.002));

    vec3 col = crackSample.rgb + vec3(0.78, 0.92, 1.05) * depthOffset.a * 0.14;

    float alpha = clamp(crackSample.a * reveal * 0.85, 0.0, 1.0) * fade;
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
    return generateShatterGlassTexture();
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

  const webSize = unit * 0.68;

  return (
    <mesh position={[hitX, hitY, 0.39]} rotation={[0, 0, (seed % 6.28) * 0.14]}>
      <planeGeometry args={[webSize, webSize]} />
      <shaderMaterial
        ref={matRef}
        vertexShader={quadVert}
        fragmentShader={crackFrag}
        transparent
        depthWrite={false}
        toneMapped={false}
        uniforms={uniforms}
      />
    </mesh>
  );
}

/* ---------------- 5. Exploding Crystal Glass Shards ---------------- */
const shardVert = /* glsl */ `
  attribute vec2 aVel;
  attribute float aBirth;
  attribute float aLife;
  attribute float aSize;
  attribute float aRot;

  uniform float uTime, uPx;
  varying float vFade;
  varying float vRot;

  void main() {
    float age = uTime - aBirth;
    float k = age / aLife;
    vFade = (age < 0.0 || k > 1.0) ? 0.0 : pow(1.0 - k, 1.2);
    vRot = aRot + age * 16.0;

    float a = max(age, 0.0);
    vec3 p = position;
    p.xy += aVel * (1.0 - exp(-2.4 * a)) / 2.4;
    p.y -= 1.55 * a * a;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = aSize * uPx * (0.65 + 0.35 * vFade);
  }
`;

const shardFrag = /* glsl */ `
  varying float vFade;
  varying float vRot;

  void main() {
    if (vFade <= 0.005) discard;
    vec2 p = (gl_PointCoord - 0.5) * 2.0;
    float c = cos(vRot);
    float s = sin(vRot);
    vec2 q = mat2(c, -s, s, c) * p;

    // Sharp triangular/diamond glass shard silhouette
    float shape = abs(q.x) * 1.45 + abs(q.y) * 0.68;
    if (shape > 0.92) discard;

    float edge = smoothstep(0.92, 0.42, shape);
    float glint = 0.5 + 0.5 * sin(vRot * 2.7);
    vec3 col = mix(vec3(0.70, 0.90, 1.06), vec3(1.32, 1.40, 1.48), glint);
    gl_FragColor = vec4(col, edge * vFade * 0.92);
  }
`;

interface GlassShardBurstProps {
  hitX: number;
  hitY: number;
  unit: number;
  trigger: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}

function GlassShardBurst({ hitX, hitY, unit, trigger, timeRef }: GlassShardBurstProps) {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const { gl, size: canvasSize } = useThree();
  const count = 14;

  const geometry = useMemo(() => {
    void trigger;
    const pos = new Float32Array(count * 3);
    const vel = new Float32Array(count * 2);
    const birth = new Float32Array(count);
    const life = new Float32Array(count);
    const size = new Float32Array(count);
    const rot = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const offsetR = Math.random() * 0.05 * unit;
      pos[i * 3] = hitX + Math.cos(ang) * offsetR;
      pos[i * 3 + 1] = hitY + Math.sin(ang) * offsetR;
      pos[i * 3 + 2] = 0.42;

      const spd = (0.28 + Math.random() * 0.56) * unit;
      vel[i * 2] = Math.cos(ang) * spd;
      vel[i * 2 + 1] = Math.sin(ang) * spd + 0.1 * unit;
      birth[i] = IMPACT_TIME + Math.random() * 0.02;
      life[i] = 0.36 + Math.random() * 0.28;
      size[i] = 5 + Math.random() * 6;
      rot[i] = Math.random() * Math.PI * 2;
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aVel', new THREE.BufferAttribute(vel, 2));
    g.setAttribute('aBirth', new THREE.BufferAttribute(birth, 1));
    g.setAttribute('aLife', new THREE.BufferAttribute(life, 1));
    g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    g.setAttribute('aRot', new THREE.BufferAttribute(rot, 1));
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
        vertexShader={shardVert}
        fragmentShader={shardFrag}
        transparent
        depthWrite={false}
        toneMapped={false}
        uniforms={uniforms}
      />
    </points>
  );
}

/* ---------------- Main Sudden Pokémon Glass Break Attack ---------------- */
export interface PokemonGlassBreakAttackProps {
  trigger?: number;
  playing?: boolean;
  pokemonId?: number;
  onDone?: () => void;
}

export default function PokemonGlassBreakAttack({
  trigger = 0,
  playing = true,
  pokemonId,
  onDone,
}: PokemonGlassBreakAttackProps) {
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
      x: (Math.random() - 0.5) * 0.16,
      y: 0.04 + Math.random() * 0.1,
    };
  }, [trigger]);

  const hitSpot = useMemo(() => {
    const spanX = Math.min(width, unit * 1.45);
    const spanY = Math.min(height, unit * 1.35);
    return {
      x: THREE.MathUtils.clamp(hitNorm.x * spanX, -width * 0.26, width * 0.26),
      y: THREE.MathUtils.clamp(hitNorm.y * spanY, -height * 0.24, height * 0.24),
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
      <SuddenPokemonLunge
        pokemonId={pokemonId}
        hitX={hitSpot.x}
        hitY={hitSpot.y}
        height={height}
        unit={unit}
        trigger={trigger}
        timeRef={timeRef}
      />
      <GlassShatterWeb
        hitX={hitSpot.x}
        hitY={hitSpot.y}
        unit={unit}
        trigger={trigger}
        timeRef={timeRef}
      />
      <GlassShardBurst
        hitX={hitSpot.x}
        hitY={hitSpot.y}
        unit={unit}
        trigger={trigger}
        timeRef={timeRef}
      />
    </group>
  );
}

export interface PokemonGlassBreakCanvasOverlayProps {
  trigger: number;
  playing: boolean;
  pokemonId?: number;
  onDone: () => void;
  onWebGLUnavailable?: () => void;
}

export const PokemonGlassBreakCanvasOverlay: React.FC<PokemonGlassBreakCanvasOverlayProps> = ({
  trigger,
  playing,
  pokemonId,
  onDone,
}) => {
  const softwareGl = isSoftwareWebGl();
  const playingRef = useRef(playing);
  playingRef.current = playing;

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
          antialias: !softwareGl,
          powerPreference: 'high-performance',
        }}
        onCreated={({ gl }) => {
          gl.setClearColor(0x000000, 0);
          gl.domElement.addEventListener('webglcontextlost', (e) => {
            if (!gl.domElement.isConnected) return;
            e.preventDefault();
            if (playingRef.current) onDone();
          });
        }}
      >
        <PokemonGlassBreakAttack
          trigger={trigger}
          playing={playing}
          pokemonId={pokemonId}
          onDone={onDone}
        />
      </Canvas>
    </div>
  );
};
