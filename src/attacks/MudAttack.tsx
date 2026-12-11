import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { getSafeOverlayDpr, isSoftwareWebGl } from '../utils/webglCapabilities';
import { AttackClock, getResponsivePointRatio } from './AttackClock';
import { AttackPokemonSprite } from './AttackPokemonSprite';
import { computeThreeCastOrigin, usePokemonAttackMetrics } from './pokemonSpriteTexture';

const MAX_GLOBS = 4;

const IMPACT_TIME = 0.11;
const DURATION = 1.18;

/* ---------------- 1. Incoming Wet Mud Ball (Depth -> Glass) ---------------- */
const mudBallVert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const mudBallFrag = /* glsl */ `
  uniform float uAlpha;
  uniform float uSeed;
  varying vec2 vUv;

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
      mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  void main() {
    if (uAlpha <= 0.005) discard;
    vec2 p = (vUv - 0.5) * 2.0;
    float ang = atan(p.y, p.x);
    float lumpy = 1.0 + 0.12 * sin(ang * 3.0 + uSeed) + 0.08 * cos(ang * 5.0 - uSeed * 1.7);
    vec2 q = p / lumpy;
    float r = length(q);
    if (r > 1.0) discard;

    float z = sqrt(max(0.0, 1.0 - r * r));
    vec3 N = normalize(vec3(q.x, q.y, z));
    float grit = noise2(q * 6.5 + uSeed);
    N = normalize(N + vec3((grit - 0.5) * 0.25, (noise2(q * 7.2) - 0.5) * 0.25, 0.0));

    vec3 L = normalize(vec3(-0.48, 0.58, 0.66));
    vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
    float diff = max(dot(N, L), 0.0);
    float spec = pow(max(dot(N, H), 0.0), 26.0);

    vec3 darkMud = vec3(0.14, 0.08, 0.04);
    vec3 midMud = vec3(0.36, 0.22, 0.12);
    vec3 clayMud = vec3(0.52, 0.34, 0.19);

    vec3 col = mix(darkMud, midMud, 0.25 + diff * 0.75);
    col = mix(col, clayMud, grit * 0.35);
    col += vec3(0.92, 0.85, 0.75) * spec * 0.72;

    float edge = smoothstep(1.0, 0.88, r);
    gl_FragColor = vec4(col, edge * uAlpha);
  }
`;

interface MudGlobSpec {
  active: boolean;
  startX: number;
  startY: number;
  hitX: number;
  hitY: number;
  delay: number;
  size: number;
  seed: number;
}

interface MudGlobProps {
  spec: MudGlobSpec;
  timeRef: React.MutableRefObject<{ t: number }>;
}

function MudGlob({ spec, timeRef }: MudGlobProps) {
  const meshRef = useRef<THREE.Mesh | null>(null);
  const matRef = useRef<THREE.ShaderMaterial | null>(null);

  const uniforms = useMemo(
    () => ({
      uAlpha: { value: 1 },
      uSeed: { value: spec.seed },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useLayoutEffect(() => {
    uniforms.uSeed.value = spec.seed;
    uniforms.uAlpha.value = 0;
  }, [spec.seed, uniforms]);

  useFrame(() => {
    if (!meshRef.current || !matRef.current) return;
    if (!spec.active) {
      meshRef.current.visible = false;
      return;
    }
    const localT = timeRef.current.t - spec.delay;
    if (localT < 0 || localT > IMPACT_TIME + 0.025) {
      meshRef.current.visible = false;
      return;
    }

    meshRef.current.visible = true;
    const f = Math.min(1, localT / IMPACT_TIME);
    const ease = Math.pow(f, 1.75);
    const x = THREE.MathUtils.lerp(spec.startX, spec.hitX, ease);
    const y = THREE.MathUtils.lerp(spec.startY, spec.hitY, ease);
    const z = THREE.MathUtils.lerp(-0.08, 0.3, ease);
    const sc = spec.size * THREE.MathUtils.lerp(0.18, 1.0, ease);

    meshRef.current.position.set(x, y, z);
    meshRef.current.scale.set(sc, sc * (1 - Math.max(0, localT - IMPACT_TIME) * 6), 1);
    matRef.current.uniforms.uAlpha.value =
      localT > IMPACT_TIME ? Math.max(0, 1 - (localT - IMPACT_TIME) / 0.025) : Math.min(1, f * 3.8);
  });

  return (
    <mesh ref={meshRef} visible={false} frustumCulled={false}>
      <planeGeometry args={[1, 1]} />
      <shaderMaterial
        ref={matRef}
        vertexShader={mudBallVert}
        fragmentShader={mudBallFrag}
        transparent
        depthWrite={false}
        uniforms={uniforms}
      />
    </mesh>
  );
}

/* ---------------- 2. Procedural Thick Wet Mud Splat Heightmap + Normal-Shaded Glass Decal ---------------- */
const MUD_POOL_TARGET = MAX_GLOBS;
const mudSplatCanvasPool: HTMLCanvasElement[] = [];
let mudPoolRefillScheduled = false;
let mudPrewarmPromise: Promise<void> | null = null;

function renderMudSplatCanvas(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const size = 512;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return c;

  const cx = size * 0.5;
  const cy = size * 0.46;

  // R = thickness heightmap (0..255), G = grit/moisture variation, A = mask
  ctx.clearRect(0, 0, size, size);

  // 1. Irregular organic splat core (deformed polygon)
  const lobePts = 22;
  const baseRadius = size * (0.16 + Math.random() * 0.04);
  ctx.fillStyle = 'rgba(235, 180, 120, 1)';
  ctx.beginPath();
  for (let i = 0; i <= lobePts; i++) {
    const a = (i / lobePts) * Math.PI * 2;
    const rad =
      baseRadius *
      (0.74 + 0.34 * Math.sin(a * 3 + Math.random() * 1.4) + Math.random() * 0.24);
    const px = cx + Math.cos(a) * rad;
    const py = cy + Math.sin(a) * rad;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();

  // 2. Radiating messy mud splatter arms & detached splash droplets
  const streakCount = 14 + Math.floor(Math.random() * 7);
  for (let s = 0; s < streakCount; s++) {
    const ang = Math.random() * Math.PI * 2;
    const startR = baseRadius * (0.5 + Math.random() * 0.35);
    const len = size * (0.08 + Math.pow(Math.random(), 1.35) * 0.22);
    const w0 = 8 + Math.random() * 14;
    const w1 = 2 + Math.random() * 5;

    const nx = -Math.sin(ang);
    const ny = Math.cos(ang);
    const sx = cx + Math.cos(ang) * startR;
    const sy = cy + Math.sin(ang) * startR;
    const ex = cx + Math.cos(ang) * (startR + len);
    const ey = cy + Math.sin(ang) * (startR + len);

    ctx.fillStyle = `rgba(${195 + Math.floor(Math.random() * 45)}, 150, 100, 1)`;
    ctx.beginPath();
    ctx.moveTo(sx + nx * w0, sy + ny * w0);
    ctx.quadraticCurveTo(
      (sx + ex) * 0.5 + nx * (w0 * 0.38),
      (sy + ey) * 0.5 + ny * (w0 * 0.38),
      ex + nx * w1,
      ey + ny * w1
    );
    ctx.arc(ex, ey, w1, ang - Math.PI * 0.5, ang + Math.PI * 0.5);
    ctx.quadraticCurveTo(
      (sx + ex) * 0.5 - nx * (w0 * 0.38),
      (sy + ey) * 0.5 - ny * (w0 * 0.38),
      sx - nx * w0,
      sy - ny * w0
    );
    ctx.closePath();
    ctx.fill();

    // Detached mud blob beyond streak tip
    if (Math.random() < 0.72) {
      const dropDist = startR + len + 6 + Math.random() * 24;
      const dropR = 2.5 + Math.random() * 7.5;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(ang) * dropDist, cy + Math.sin(ang) * dropDist, dropR, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 3. Fine scattered mud specks
  for (let d = 0; d < 36; d++) {
    const ang = Math.random() * Math.PI * 2;
    const dist = baseRadius * (0.9 + Math.random() * 1.9);
    const r = 1.5 + Math.random() * 4.2;
    ctx.fillStyle = `rgba(${160 + Math.floor(Math.random() * 70)}, 140, 100, 1)`;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(ang) * dist, cy + Math.sin(ang) * dist, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // 4. Viscous downward mud drip streaks oozing down the glass
  const dripCount = 3 + Math.floor(Math.random() * 3);
  for (let dr = 0; dr < dripCount; dr++) {
    const dx = cx + (Math.random() - 0.5) * baseRadius * 1.3;
    const dyStart = cy + baseRadius * (0.35 + Math.random() * 0.35);
    const dripLen = size * (0.14 + Math.random() * 0.2);
    const w = 4 + Math.random() * 6;

    ctx.fillStyle = 'rgba(215, 175, 110, 1)';
    ctx.beginPath();
    ctx.moveTo(dx - w * 0.7, dyStart);
    ctx.lineTo(dx + w * 0.7, dyStart);
    ctx.lineTo(dx + w * 0.48, dyStart + dripLen);
    ctx.arc(dx, dyStart + dripLen, w * 0.68, 0, Math.PI, false);
    ctx.lineTo(dx - w * 0.48, dyStart + dripLen);
    ctx.closePath();
    ctx.fill();
  }

  const smooth = document.createElement('canvas');
  smooth.width = size;
  smooth.height = size;
  const sCtx = smooth.getContext('2d');
  if (sCtx) {
    sCtx.filter = 'blur(3.2px)';
    sCtx.drawImage(c, 0, 0);
    sCtx.filter = 'none';
    return smooth;
  }
  return c;
}

function scheduleMudPoolRefill(): void {
  if (mudPoolRefillScheduled || mudSplatCanvasPool.length >= MUD_POOL_TARGET) return;
  if (typeof window === 'undefined') return;
  mudPoolRefillScheduled = true;

  const step = () => {
    mudPoolRefillScheduled = false;
    if (mudSplatCanvasPool.length >= MUD_POOL_TARGET) return;
    const canvas = renderMudSplatCanvas();
    if (canvas) mudSplatCanvasPool.push(canvas);
    if (mudSplatCanvasPool.length < MUD_POOL_TARGET) {
      scheduleMudPoolRefill();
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

export function prewarmMudSplatAssets(): Promise<void> {
  if (typeof document === 'undefined' || mudSplatCanvasPool.length >= MUD_POOL_TARGET) {
    return Promise.resolve();
  }
  if (mudPrewarmPromise) return mudPrewarmPromise;

  mudPrewarmPromise = new Promise<void>((resolve) => {
    const step = () => {
      if (mudSplatCanvasPool.length < MUD_POOL_TARGET) {
        const canvas = renderMudSplatCanvas();
        if (canvas) mudSplatCanvasPool.push(canvas);
      }
      if (mudSplatCanvasPool.length >= MUD_POOL_TARGET) {
        mudPrewarmPromise = null;
        resolve();
      } else {
        window.setTimeout(step, 0);
      }
    };
    step();
  });

  return mudPrewarmPromise;
}

function generateMudSplatTexture(): THREE.CanvasTexture {
  const pooled = mudSplatCanvasPool.pop() ?? renderMudSplatCanvas();
  scheduleMudPoolRefill();
  const canvas = pooled ?? document.createElement('canvas');
  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = isSoftwareWebGl() ? 1 : 4;
  tex.needsUpdate = true;
  return tex;
}

const mudSplatVert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const mudSplatFrag = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D uSplatTex;
  uniform float uTimeAfterHit;
  uniform float uSeed;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
      mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  void main() {
    float t = uTimeAfterHit;
    if (t < 0.0 || t > 1.06) {
      gl_FragColor = vec4(0.0);
      return;
    }

    // Fast radial splatter expansion right on impact (0 -> 0.045s)
    float pop = clamp(t / 0.045, 0.0, 1.0);
    float popScale = mix(0.32, 1.0, 1.0 - pow(1.0 - pop, 3.0));
    vec2 uv = (vUv - 0.5) / popScale + 0.5;

    // Gentle downward gravity ooze over time
    float ooze = clamp(t / 0.95, 0.0, 1.0);
    uv.y += ooze * ooze * 0.045;

    if (uv.x < 0.01 || uv.x > 0.99 || uv.y < 0.01 || uv.y > 0.99) {
      gl_FragColor = vec4(0.0);
      return;
    }

    vec4 center = texture2D(uSplatTex, uv);
    float mask = smoothstep(0.18, 0.36, center.a);
    if (mask <= 0.005) discard;

    // Derive 3D surface normal from heightmap gradients so mud blobs look thick & wet
    float eps = 0.0065;
    float hL = texture2D(uSplatTex, uv - vec2(eps, 0.0)).a;
    float hR = texture2D(uSplatTex, uv + vec2(eps, 0.0)).a;
    float hD = texture2D(uSplatTex, uv - vec2(0.0, eps)).a;
    float hU = texture2D(uSplatTex, uv + vec2(0.0, eps)).a;

    float grit = noise2(uv * 28.0 + uSeed);
    vec3 N = normalize(vec3((hL - hR) * 3.8 + (grit - 0.5) * 0.16, (hD - hU) * 3.8 + (noise2(uv * 31.0) - 0.5) * 0.16, 0.45));

    vec3 L = normalize(vec3(-0.46, 0.62, 0.64));
    vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
    float diff = max(dot(N, L), 0.0);
    float wetSpec = pow(max(dot(N, H), 0.0), 34.0);
    float sheen = pow(max(dot(N, H), 0.0), 9.0) * 0.2;

    // Rich dark earthy mud tones + wet highlights
    vec3 mudShadow = vec3(0.11, 0.06, 0.025);
    vec3 mudLoam = vec3(0.32, 0.19, 0.095);
    vec3 mudClay = vec3(0.49, 0.31, 0.16);

    vec3 col = mix(mudShadow, mudLoam, 0.35 + diff * 0.65);
    col = mix(col, mudClay, grit * 0.32 * center.r);
    col += vec3(0.95, 0.88, 0.78) * (wetSpec * 0.78 + sheen);

    // Subtle dark edge thickness rim
    float innerSolid = smoothstep(0.2, 0.65, center.a);
    col *= mix(0.68, 1.0, innerSolid);

    float fade = 1.0 - smoothstep(0.76, 1.04, t);
    gl_FragColor = vec4(col, mask * 0.96 * fade);
  }
`;

interface MudGlassSplatProps {
  spec: MudGlobSpec;
  trigger: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}

function createEmptyTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
  tex.needsUpdate = true;
  return tex;
}

function MudGlassSplat({ spec, trigger, timeRef }: MudGlassSplatProps) {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const splatTex = useMemo(() => {
    if (!spec.active || trigger <= 0) return createEmptyTexture();
    return generateMudSplatTexture();
  }, [spec.active, trigger, spec.seed]);

  useEffect(() => {
    return () => {
      splatTex.dispose();
    };
  }, [splatTex]);

  const uniforms = useMemo(
    () => ({
      uSplatTex: { value: splatTex },
      uTimeAfterHit: { value: -1 },
      uSeed: { value: spec.seed },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useLayoutEffect(() => {
    uniforms.uSplatTex.value = splatTex;
    uniforms.uSeed.value = spec.seed;
    uniforms.uTimeAfterHit.value = -1;
  }, [splatTex, spec.seed, uniforms]);

  useFrame(() => {
    if (!matRef.current) return;
    matRef.current.uniforms.uTimeAfterHit.value = spec.active
      ? timeRef.current.t - (spec.delay + IMPACT_TIME)
      : -1;
  });

  const splatSize = spec.size * 2.55;

  return (
    <mesh position={[spec.hitX, spec.hitY, 0.22]} visible={spec.active}>
      <planeGeometry args={[splatSize, splatSize]} />
      <shaderMaterial
        ref={matRef}
        vertexShader={mudSplatVert}
        fragmentShader={mudSplatFrag}
        transparent
        depthWrite={false}
        uniforms={uniforms}
      />
    </mesh>
  );
}

/* ---------------- 3. Flying Wet Mud Droplets ---------------- */
const mudDropVert = /* glsl */ `
  attribute vec2 aVel;
  attribute float aBirth;
  attribute float aLife;
  attribute float aSize;
  attribute float aSeed;

  uniform float uTime, uPx;
  varying float vFade;
  varying float vSeed;

  void main() {
    float age = uTime - aBirth;
    float k = age / aLife;
    vFade = (age < 0.0 || k > 1.0) ? 0.0 : pow(1.0 - k, 1.25);
    vSeed = aSeed;

    float a = max(age, 0.0);
    vec3 p = position;
    p.xy += aVel * (1.0 - exp(-2.8 * a)) / 2.8;
    p.y -= 1.45 * a * a;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = aSize * uPx * (0.65 + 0.35 * vFade);
  }
`;

const mudDropFrag = /* glsl */ `
  varying float vFade;
  varying float vSeed;

  void main() {
    if (vFade <= 0.005) discard;
    vec2 p = (gl_PointCoord - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;

    float z = sqrt(max(0.0, 1.0 - r * r));
    vec3 N = vec3(p.x, p.y, z);
    float spec = pow(max(0.0, dot(N, normalize(vec3(-0.4, 0.55, 0.72)))), 22.0);
    vec3 baseCol = mix(vec3(0.20, 0.11, 0.05), vec3(0.42, 0.26, 0.13), fract(vSeed));
    vec3 col = baseCol + vec3(0.85, 0.78, 0.68) * spec * 0.65;
    gl_FragColor = vec4(col, smoothstep(1.0, 0.72, r) * vFade * 0.94);
  }
`;

interface MudDropletsProps {
  globs: MudGlobSpec[];
  unit: number;
  trigger: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}

function MudDroplets({ globs, unit, trigger, timeRef }: MudDropletsProps) {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const { gl, size: canvasSize } = useThree();
  const perGlob = 12;
  const count = MAX_GLOBS * perGlob;

  const dropletSeeds = useMemo(() => {
    void trigger;
    return Array.from({ length: count }, () => ({
      ang: Math.random() * Math.PI * 2,
      offRMul: Math.random() * 0.05,
      spdMul: 0.24 + Math.random() * 0.56,
      birthOff: Math.random() * 0.025,
      life: 0.35 + Math.random() * 0.32,
      size: 5 + Math.random() * 8,
      seed: Math.random() * 10,
    }));
  }, [trigger, count]);

  const geometry = useMemo(() => {
    const pos = new Float32Array(count * 3);
    const vel = new Float32Array(count * 2);
    const birth = new Float32Array(count);
    const life = new Float32Array(count);
    const size = new Float32Array(count);
    const seed = new Float32Array(count);

    globs.forEach((g, gi) => {
      const hitT = g.delay + IMPACT_TIME;
      for (let j = 0; j < perGlob; j++) {
        const idx = gi * perGlob + j;
        const s = dropletSeeds[idx];
        if (!g.active) {
          birth[idx] = 999;
          life[idx] = 0.1;
          size[idx] = 0;
          continue;
        }
        const offR = s.offRMul * unit;
        pos[idx * 3] = g.hitX + Math.cos(s.ang) * offR;
        pos[idx * 3 + 1] = g.hitY + Math.sin(s.ang) * offR;
        pos[idx * 3 + 2] = 0.28;

        const spd = s.spdMul * unit;
        vel[idx * 2] = Math.cos(s.ang) * spd;
        vel[idx * 2 + 1] = Math.sin(s.ang) * spd + 0.14 * unit;
        birth[idx] = hitT + s.birthOff;
        life[idx] = s.life;
        size[idx] = s.size;
        seed[idx] = s.seed;
      }
    });

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setAttribute('aVel', new THREE.BufferAttribute(vel, 2));
    geom.setAttribute('aBirth', new THREE.BufferAttribute(birth, 1));
    geom.setAttribute('aLife', new THREE.BufferAttribute(life, 1));
    geom.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geom.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    return geom;
  }, [dropletSeeds, globs, unit, count]);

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
        vertexShader={mudDropVert}
        fragmentShader={mudDropFrag}
        transparent
        depthWrite={false}
        uniforms={uniforms}
      />
    </points>
  );
}

/* ---------------- Main Ground Mud Attack ---------------- */
export interface MudAttackProps {
  trigger?: number;
  playing?: boolean;
  pokemonId?: number;
  onDone?: () => void;
}

export default function MudAttack({
  trigger = 0,
  playing = true,
  pokemonId,
  onDone,
}: MudAttackProps) {
  const { viewport } = useThree();
  const { width, height } = viewport;
  const unit = Math.min(width, height);
  const group = useRef<THREE.Group | null>(null);
  const timeRef = useRef({ t: -1 });
  const lastTriggerRef = useRef<number | null>(null);
  const startedFrameRef = useRef(false);
  const doneRef = useRef(false);
  const lastNowRef = useRef(0);

  const globSetup = useMemo(() => {
    void trigger;
    const activeCount = 2 + Math.floor(Math.random() * 3);
    const castRight = Math.random() < 0.5;
    const pocketNx = (Math.random() - 0.5) * 0.18;
    const pocketNy = (Math.random() - 0.5) * 0.16;
    const seeds = Array.from({ length: MAX_GLOBS }, (_, i) => ({
      active: i < activeCount,
      hitNx: THREE.MathUtils.clamp(pocketNx + (Math.random() - 0.5) * 0.44, -0.36, 0.36),
      hitNy: THREE.MathUtils.clamp(pocketNy + (Math.random() - 0.5) * 0.42, -0.32, 0.32),
      startJitterX: (Math.random() - 0.5) * 0.05,
      startJitterY: (Math.random() - 0.5) * 0.05,
      delay: i * (0.035 + Math.random() * 0.03),
      sizeMul: 0.16 + Math.random() * 0.11,
      seed: Math.random() * 100,
    }));
    return { castRight, pocketNx, pocketNy, seeds };
  }, [trigger]);

  const pokeSize = unit * 0.32;
  const pokeMetrics = usePokemonAttackMetrics(pokemonId);

  const casterState = useMemo(() => {
    const spanX = Math.min(width, unit * 1.45);
    const spanY = Math.min(height, unit * 1.35);
    const safePokeX = Math.max(0.05, width * 0.5 - unit * 0.2);
    const safePokeY = Math.max(0.05, height * 0.5 - unit * 0.2);

    let sumX = 0;
    let sumY = 0;
    let activeHits = 0;
    for (const s of globSetup.seeds) {
      if (!s.active) continue;
      const sz = unit * s.sizeMul;
      const maxHitX = Math.max(0.08, width * 0.48 - sz * 0.45);
      const maxHitY = Math.max(0.08, height * 0.46 - sz * 0.45);
      sumX += THREE.MathUtils.clamp(s.hitNx * spanX, -maxHitX, maxHitX);
      sumY += THREE.MathUtils.clamp(s.hitNy * spanY, -maxHitY, maxHitY);
      activeHits += 1;
    }

    const avgHitX = activeHits > 0 ? sumX / activeHits : THREE.MathUtils.clamp(globSetup.pocketNx * spanX, -safePokeX, safePokeX);
    const avgHitY = activeHits > 0 ? sumY / activeHits : THREE.MathUtils.clamp(globSetup.pocketNy * spanY, -safePokeY, safePokeY);
    // Perspective depth compensation: sprite sits at z=-0.18 behind splats at z=0.22 (camera z=5)
    const depthComp = (5 - -0.18) / (5 - 0.22);
    const pokeX = THREE.MathUtils.clamp(avgHitX * depthComp, -safePokeX, safePokeX);
    const pokeY = THREE.MathUtils.clamp(avgHitY * depthComp, -safePokeY, safePokeY);

    const facingRight = globSetup.castRight;
    const rawDirX = facingRight ? 0.94 : -0.94;
    const rawDirY = 0.34;
    const len = Math.hypot(rawDirX, rawDirY) || 1;
    const dirX = rawDirX / len;
    const dirY = rawDirY / len;
    const mouth = computeThreeCastOrigin(
      pokeX,
      pokeY,
      pokeSize,
      facingRight,
      pokeMetrics,
      dirX,
      dirY,
      true
    );
    return { pokeX, pokeY, dirX, dirY, facingRight, mouth };
  }, [globSetup, width, height, unit, pokeSize, pokeMetrics]);

  const globs = useMemo<MudGlobSpec[]>(() => {
    const spanX = Math.min(width, unit * 1.45);
    const spanY = Math.min(height, unit * 1.35);
    return globSetup.seeds.map((s) => {
      const sz = unit * s.sizeMul;
      const maxHitX = Math.max(0.08, width * 0.48 - sz * 0.45);
      const maxHitY = Math.max(0.08, height * 0.46 - sz * 0.45);
      const hitX = THREE.MathUtils.clamp(s.hitNx * spanX, -maxHitX, maxHitX);
      const hitY = THREE.MathUtils.clamp(s.hitNy * spanY, -maxHitY, maxHitY);
      return {
        active: s.active,
        startX: casterState.mouth.x + s.startJitterX * spanX,
        startY: casterState.mouth.y + s.startJitterY * spanY,
        hitX,
        hitY,
        delay: s.delay,
        size: sz,
        seed: s.seed,
      };
    });
  }, [globSetup.seeds, casterState.mouth.x, casterState.mouth.y, width, height, unit]);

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
      <AttackPokemonSprite
        pokemonId={pokemonId}
        timeRef={timeRef}
        duration={DURATION}
        x={casterState.pokeX}
        y={casterState.pokeY}
        z={-0.18}
        size={pokeSize}
        castDirX={casterState.dirX}
        castDirY={casterState.dirY}
        castPeakFrac={0.14}
        facingRight={casterState.facingRight}
      />
      {globs.map((g, idx) => (
        <React.Fragment key={idx}>
          <MudGlassSplat spec={g} trigger={trigger} timeRef={timeRef} />
          <MudGlob spec={g} timeRef={timeRef} />
        </React.Fragment>
      ))}
      <MudDroplets globs={globs} unit={unit} trigger={trigger} timeRef={timeRef} />
    </group>
  );
}

export interface MudCanvasOverlayProps {
  trigger: number;
  playing: boolean;
  pokemonId?: number;
  onDone: () => void;
  onWebGLUnavailable?: () => void;
}

export const MudCanvasOverlay: React.FC<MudCanvasOverlayProps> = ({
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
        <MudAttack trigger={trigger} playing={playing} pokemonId={pokemonId} onDone={onDone} />
      </Canvas>
    </div>
  );
};
