import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import * as THREE from 'three';
import { getSafeOverlayDpr, isSoftwareWebGl } from '../utils/webglCapabilities';
import { AttackClock, getResponsivePointRatio } from './AttackClock';
import { AttackPokemonSprite } from './AttackPokemonSprite';
import { computeThreeCastOrigin, usePokemonAttackMetrics } from './pokemonSpriteTexture';

const IMPACT_TIME = 0.105;
const DURATION = 1.05;

const clamp01 = (x: number) => Math.min(Math.max(x, 0), 1);

/* ---------------- Incoming Sudden Ember Orb ---------------- */
const emberOrbVert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const emberOrbFrag = /* glsl */ `
  varying vec2 vUv;
  uniform float uProgress;
  uniform float uAlive;
  void main() {
    if (uAlive < 0.5) { gl_FragColor = vec4(0.0); return; }
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) { gl_FragColor = vec4(0.0); return; }

    float wobble = 1.0 + 0.12 * sin(atan(p.y, p.x) * 5.0 + uProgress * 22.0);
    float d = r / wobble;

    float core = exp(-d * d * 18.0);
    float mid = exp(-d * d * 5.5);
    float halo = exp(-d * d * 2.2) * 0.7;

    float entryFade = smoothstep(0.0, 0.24, uProgress);
    vec3 col = vec3(1.0, 0.25, 0.03) * halo * 1.4
             + vec3(1.0, 0.58, 0.08) * mid * 1.6
             + vec3(1.0, 0.96, 0.72) * core * 2.2;
    float a = clamp(core + mid * 0.9 + halo * 0.7, 0.0, 1.0) * entryFade;
    gl_FragColor = vec4(col * a, a);
  }
`;

interface EmberProjectileProps {
  start: THREE.Vector3;
  hit: THREE.Vector3;
  size: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}

function EmberProjectile({ start, hit, size, timeRef }: EmberProjectileProps) {
  const meshRef = useRef<THREE.Mesh | null>(null);
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const uniforms = useMemo(
    () => ({
      uProgress: { value: 0 },
      uAlive: { value: 0 },
    }),
    []
  );

  useFrame(() => {
    if (!meshRef.current || !matRef.current) return;
    const t = timeRef.current.t;
    if (t < 0 || t >= IMPACT_TIME) {
      meshRef.current.visible = false;
      matRef.current.uniforms.uAlive.value = 0;
      return;
    }
    const z = clamp01(t / IMPACT_TIME);
    const zEase = Math.pow(z, 2.1);
    meshRef.current.visible = true;
    meshRef.current.position.lerpVectors(start, hit, zEase);
    const s = 0.16 + zEase * 0.84;
    meshRef.current.scale.set(s, s, 1);
    matRef.current.uniforms.uProgress.value = z;
    matRef.current.uniforms.uAlive.value = 1;
  });

  return (
    <mesh ref={meshRef} visible={false} position={[start.x, start.y, 0.15]}>
      <planeGeometry args={[size, size]} />
      <shaderMaterial
        ref={matRef}
        vertexShader={emberOrbVert}
        fragmentShader={emberOrbFrag}
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
        toneMapped={false}
        uniforms={uniforms}
      />
    </mesh>
  );
}

/* ---------------- Billowy Anime Fire Cloud Splat on Glass ---------------- */
const emberCloudFrag = /* glsl */ `
  varying vec2 vUv;
  uniform float uT;
  uniform float uSeed;

  float hash(float n) { return fract(sin(n * 127.1 + uSeed * 31.7) * 43758.5453123); }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash(i.x + i.y * 57.0);
    float b = hash(i.x + 1.0 + i.y * 57.0);
    float c = hash(i.x + (i.y + 1.0) * 57.0);
    float d = hash(i.x + 1.0 + (i.y + 1.0) * 57.0);
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float amp = 0.5;
    for (int i = 0; i < 3; i++) {
      v += amp * vnoise(p);
      p = p * 2.07 + vec2(13.1, 7.7);
      amp *= 0.5;
    }
    return v;
  }

  void main() {
    float t = uT;
    if (t < 0.0) { gl_FragColor = vec4(0.0); return; }

    float life = clamp(t / 0.94, 0.0, 1.0);
    if (life >= 1.0) { gl_FragColor = vec4(0.0); return; }

    // Rapid impact pop then gentle upward billow on the glass
    float pop = 1.0 - pow(1.0 - clamp(t / 0.12, 0.0, 1.0), 3.0);
    float swell = 0.34 + 0.66 * pop + life * 0.16;

    vec2 p = (vUv - 0.5) * 2.0;
    p.y -= life * 0.12; // subtle rising heat curl on glass
    p /= swell;

    // Build an organic multi-lobe anime fire-cloud SDF (like Ember impact smoke-flame puff)
    float d = length(p) - 0.38;
    for (int i = 0; i < 8; i++) {
      float fi = float(i);
      float ang = fi * 0.785398 + hash(fi + 11.0) * 0.45;
      float rad = mix(0.24, 0.48, hash(fi + 23.0));
      float lobeR = mix(0.24, 0.37, hash(fi + 37.0));
      vec2 c = vec2(cos(ang), sin(ang)) * rad;
      c.y += life * mix(0.02, 0.14, hash(fi + 51.0));
      d = min(d, length(p - c) - lobeR);
    }

    // Subtle turbulent edge & inner anime curl folds
    float n1 = fbm(p * 3.1 + vec2(0.0, -t * 1.4));
    float n2 = fbm(p * 6.2 + vec2(t * 0.6, -t * 2.1));
    d += (n1 - 0.5) * 0.14 + (n2 - 0.5) * 0.06;

    // Fade out cleanly near end of life
    float fade = 1.0 - smoothstep(0.42, 1.0, life);
    float flash = exp(-t * 12.0);

    // Three layered cel-anime fire zones matching the Ember splat:
    // 1) Outer deep crimson-red smoky cloud
    float outerMask = smoothstep(0.06, -0.05, d);
    // 2) Middle fiery orange cumulus billow
    float midMask = smoothstep(-0.07, -0.18, d + (n2 - 0.5) * 0.07);
    // 3) Inner blazing golden-yellow core with subtle swirling curl edge
    float coreMask = smoothstep(-0.20, -0.32, d + (n1 - 0.5) * 0.09);

    vec3 outerCol = vec3(0.76, 0.15, 0.05);  // deep smoky ember red
    vec3 midCol   = vec3(1.15, 0.46, 0.05);  // vivid anime fire orange
    vec3 coreCol  = vec3(1.65, 1.24, 0.24);  // hot golden-yellow core

    vec3 col = outerCol * outerMask;
    col = mix(col, midCol, midMask);
    col = mix(col, coreCol, coreMask);

    // Crisp inner flame-curl highlight ring at impact + soft outer heat halo
    float rimGlow = exp(-max(d, 0.0) * 6.5) * 0.35;
    col += vec3(1.0, 0.32, 0.04) * rimGlow;
    col += vec3(1.2, 0.95, 0.55) * flash * outerMask * 0.85;

    float alpha = clamp(outerMask * 0.96 + rimGlow * 0.45, 0.0, 1.0) * fade;
    gl_FragColor = vec4(col * alpha, alpha);
  }
`;

interface EmberCloudProps {
  hit: THREE.Vector3;
  size: number;
  trigger: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}

function EmberCloud({ hit, size, trigger, timeRef }: EmberCloudProps) {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const seed = useMemo(() => {
    void trigger;
    return Math.random() * 100 + trigger * 0.37;
  }, [trigger]);
  const uniforms = useMemo(
    () => ({
      uT: { value: -1 },
      uSeed: { value: seed },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useLayoutEffect(() => {
    uniforms.uSeed.value = seed;
    uniforms.uT.value = -1;
  }, [seed, uniforms]);

  useFrame(() => {
    if (!matRef.current) return;
    matRef.current.uniforms.uT.value = timeRef.current.t - IMPACT_TIME;
  });

  return (
    <mesh position={[hit.x, hit.y, 0.2]}>
      <planeGeometry args={[size, size]} />
      <shaderMaterial
        ref={matRef}
        vertexShader={emberOrbVert}
        fragmentShader={emberCloudFrag}
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
        toneMapped={false}
        uniforms={uniforms}
      />
    </mesh>
  );
}

/* ---------------- Flight Trail & Licking Fire Particles ---------------- */
const emberFlameVert = /* glsl */ `
  attribute vec2 aVel;
  attribute float aBirth;
  attribute float aLife;
  attribute float aSize;
  attribute float aSeed;
  uniform float uTime, uPx;
  varying float vFade;
  varying float vLife;
  varying float vSeed;
  void main() {
    float age = uTime - aBirth;
    float k = age / aLife;
    vFade = (age < 0.0 || k > 1.0) ? 0.0 : sin(clamp(k, 0.0, 1.0) * 3.14159) * pow(1.0 - k, 0.55);
    vLife = clamp(k, 0.0, 1.0);
    vSeed = aSeed;
    vec3 p = position;
    float a = max(age, 0.0);
    p.xy += aVel * (1.0 - exp(-3.4 * a)) / 3.4;
    p.x += sin(a * 11.0 + aSeed * 6.2831) * 0.04 * a;
    p.y += 0.48 * a * a;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = aSize * uPx * (0.65 + 0.55 * sin(clamp(k, 0.0, 1.0) * 3.14159));
  }
`;

const emberFlameFrag = /* glsl */ `
  uniform float uTime;
  varying float vFade;
  varying float vLife;
  varying float vSeed;
  void main() {
    if (vFade <= 0.0) discard;
    vec2 uv = gl_PointCoord;
    // Flip Y so tip points upward like a rising flame tongue
    vec2 p = vec2((uv.x - 0.5) * 2.0, (0.5 - uv.y) * 2.0);
    float flicker = sin(uTime * 18.0 + vSeed * 25.0 + p.y * 3.5) * 0.14;
    p.x += flicker * smoothstep(-0.4, 0.9, p.y);
    // Teardrop flame taper: wider near bottom, sharp licking tip near top
    float widthScale = mix(1.05, 0.28, smoothstep(-0.7, 0.85, p.y));
    p.x /= max(widthScale, 0.18);
    float d = length(p);
    if (d > 1.0) discard;

    float core = exp(-d * d * 8.5) * (1.0 - vLife * 0.65);
    float body = smoothstep(1.0, 0.15, d);
    vec3 redCol = vec3(0.85, 0.18, 0.04);
    vec3 orangeCol = vec3(1.15, 0.48, 0.06);
    vec3 yellowCol = vec3(1.55, 1.2, 0.32);

    vec3 col = mix(redCol, orangeCol, smoothstep(0.0, 0.55, body));
    col = mix(col, yellowCol, clamp(core, 0.0, 1.0));
    float a = body * vFade * 0.92;
    gl_FragColor = vec4(col * a, a);
  }
`;

interface EmberFireParticlesProps {
  start: THREE.Vector3;
  hit: THREE.Vector3;
  unit: number;
  trigger: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}

function EmberFireParticles({ start, hit, unit, trigger, timeRef }: EmberFireParticlesProps) {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const { gl, size: canvasSize } = useThree();
  const trailCount = 18;
  const burstCount = 36;
  const count = trailCount + burstCount;

  const particleSeeds = useMemo(() => {
    void trigger;
    return {
      trail: Array.from({ length: trailCount }, () => ({
        jx: Math.random() - 0.5,
        jy: Math.random() - 0.5,
        ang: Math.random() * Math.PI * 2,
        spdMul: 0.12 + Math.random() * 0.32,
        life: 0.24 + Math.random() * 0.22,
        size: 16 + Math.random() * 18,
        seed: Math.random(),
      })),
      burst: Array.from({ length: burstCount }, (_, j) => ({
        ang: (j / burstCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.35,
        r0Mul: 0.04 + Math.random() * 0.16,
        spdMul: 0.34 + Math.random() * 0.72,
        yBoost: 0.15 + Math.random() * 0.22,
        birth: IMPACT_TIME + Math.random() * 0.11,
        life: 0.38 + Math.random() * 0.44,
        size: 20 + Math.random() * 24,
        seed: Math.random(),
      })),
    };
  }, [trigger]);

  const geometry = useMemo(() => {
    const pos = new Float32Array(count * 3);
    const vel = new Float32Array(count * 2);
    const birth = new Float32Array(count);
    const life = new Float32Array(count);
    const size = new Float32Array(count);
    const seed = new Float32Array(count);

    // 1. Flight wake fire particles trailing the sudden incoming Ember
    for (let i = 0; i < trailCount; i++) {
      const s = particleSeeds.trail[i];
      const f = (i + 0.5) / trailCount;
      const zEase = Math.pow(f, 2.1);
      const px = start.x + (hit.x - start.x) * zEase + s.jx * unit * 0.06;
      const py = start.y + (hit.y - start.y) * zEase + s.jy * unit * 0.06;
      pos[i * 3] = px;
      pos[i * 3 + 1] = py;
      pos[i * 3 + 2] = 0.18;

      const spd = s.spdMul * unit;
      vel[i * 2] = Math.cos(s.ang) * spd;
      vel[i * 2 + 1] = Math.sin(s.ang) * spd + 0.14 * unit;
      birth[i] = f * IMPACT_TIME * 0.96;
      life[i] = s.life;
      size[i] = s.size;
      seed[i] = s.seed;
    }

    // 2. Bursting & rising flame-tongue particles splashing outward from the glass impact
    for (let j = 0; j < burstCount; j++) {
      const s = particleSeeds.burst[j];
      const i = trailCount + j;
      const r0 = s.r0Mul * unit;
      pos[i * 3] = hit.x + Math.cos(s.ang) * r0;
      pos[i * 3 + 1] = hit.y + Math.sin(s.ang) * r0;
      pos[i * 3 + 2] = 0.24;

      const spd = s.spdMul * unit;
      vel[i * 2] = Math.cos(s.ang) * spd;
      vel[i * 2 + 1] = Math.sin(s.ang) * spd + s.yBoost * unit;
      birth[i] = s.birth;
      life[i] = s.life;
      size[i] = s.size;
      seed[i] = s.seed;
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aVel', new THREE.BufferAttribute(vel, 2));
    g.setAttribute('aBirth', new THREE.BufferAttribute(birth, 1));
    g.setAttribute('aLife', new THREE.BufferAttribute(life, 1));
    g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    return g;
  }, [particleSeeds, count, start.x, start.y, hit.x, hit.y, unit]);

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
        vertexShader={emberFlameVert}
        fragmentShader={emberFlameFrag}
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
        toneMapped={false}
        uniforms={uniforms}
      />
    </points>
  );
}

/* ---------------- Rising Glowing Ember Sparks ---------------- */
const emberSparkVert = /* glsl */ `
  attribute vec2 aVel;
  attribute float aBirth;
  attribute float aLife;
  attribute float aSize;
  uniform float uTime, uPx;
  varying float vFade;
  varying float vHot;
  void main() {
    float age = uTime - aBirth;
    float k = age / aLife;
    vFade = (age < 0.0 || k > 1.0) ? 0.0 : pow(1.0 - k, 1.3);
    vHot = 1.0 - k;
    vec3 p = position;
    // Buoyant deceleration + gentle upward ember drift
    p.xy += aVel * (1.0 - exp(-2.8 * max(age, 0.0))) / 2.8;
    p.y += 0.55 * max(age, 0.0) * max(age, 0.0);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = aSize * uPx * (0.45 + 0.55 * vFade);
  }
`;

const emberSparkFrag = /* glsl */ `
  varying float vFade;
  varying float vHot;
  void main() {
    if (vFade <= 0.0) discard;
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float a = smoothstep(1.0, 0.0, d);
    a *= a;
    vec3 col = mix(vec3(1.0, 0.35, 0.04), vec3(1.2, 1.05, 0.45), clamp(vHot * a, 0.0, 1.0)) * 1.8;
    gl_FragColor = vec4(col * a * vFade, a * vFade);
  }
`;

interface EmberSparksProps {
  hit: THREE.Vector3;
  unit: number;
  trigger: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}

function EmberSparks({ hit, unit, trigger, timeRef }: EmberSparksProps) {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const { gl, size: canvasSize } = useThree();
  const count = 48;

  const sparkSeeds = useMemo(() => {
    void trigger;
    return Array.from({ length: count }, () => ({
      ang: Math.random() * Math.PI * 2,
      r0Mul: Math.random() * 0.16,
      spdMul: 0.28 + Math.random() * 0.68,
      birth: IMPACT_TIME + Math.random() * 0.12,
      life: 0.48 + Math.random() * 0.52,
      size: 6 + Math.random() * 10,
    }));
  }, [trigger]);

  const geometry = useMemo(() => {
    const pos = new Float32Array(count * 3);
    const vel = new Float32Array(count * 2);
    const birth = new Float32Array(count);
    const life = new Float32Array(count);
    const size = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      const s = sparkSeeds[i];
      const r0 = s.r0Mul * unit;
      pos[i * 3] = hit.x + Math.cos(s.ang) * r0;
      pos[i * 3 + 1] = hit.y + Math.sin(s.ang) * r0;
      pos[i * 3 + 2] = 0.26;

      const spd = s.spdMul * unit;
      vel[i * 2] = Math.cos(s.ang) * spd;
      vel[i * 2 + 1] = Math.sin(s.ang) * spd + 0.22 * unit;

      birth[i] = s.birth;
      life[i] = s.life;
      size[i] = s.size;
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aVel', new THREE.BufferAttribute(vel, 2));
    g.setAttribute('aBirth', new THREE.BufferAttribute(birth, 1));
    g.setAttribute('aLife', new THREE.BufferAttribute(life, 1));
    g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    return g;
  }, [sparkSeeds, hit.x, hit.y, unit]);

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
        vertexShader={emberSparkVert}
        fragmentShader={emberSparkFrag}
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
        toneMapped={false}
        uniforms={uniforms}
      />
    </points>
  );
}

/* ---------------- Main Ember Attack ---------------- */
export interface EmberAttackProps {
  trigger?: number;
  playing?: boolean;
  pokemonId?: number;
  onDone?: () => void;
}

export default function EmberAttack({
  trigger = 0,
  playing = true,
  pokemonId,
  onDone,
}: EmberAttackProps) {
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
      x: (Math.random() - 0.5) * 0.42,
      y: (Math.random() - 0.5) * 0.38,
    };
  }, [trigger]);

  const hit = useMemo(() => {
    const spanX = Math.min(width, unit * 1.48);
    const spanY = Math.min(height, unit * 1.38);
    return new THREE.Vector3(
      THREE.MathUtils.clamp(hitNorm.x * spanX, -width * 0.34, width * 0.34),
      THREE.MathUtils.clamp(hitNorm.y * spanY, -height * 0.32, height * 0.32),
      0
    );
  }, [hitNorm, width, height, unit]);

  const start = useMemo(() => {
    const safeX = Math.min(width * 0.22, Math.max(0.05, width * 0.5 - unit * 0.19));
    return new THREE.Vector3((hitNorm.x >= 0 ? -1 : 1) * safeX, -Math.min(height * 0.16, unit * 0.24), 0);
  }, [hitNorm.x, width, height, unit]);

  const pokeSize = unit * 0.3;
  const pokeMetrics = usePokemonAttackMetrics(pokemonId);

  const facingRight = hit.x >= start.x;

  const mouthPos = useMemo(() => {
    const rawDx = hit.x - start.x;
    const rawDy = hit.y - start.y;
    const rawLen = Math.hypot(rawDx, rawDy) || 1;
    const origin = computeThreeCastOrigin(
      start.x,
      start.y,
      pokeSize,
      facingRight,
      pokeMetrics,
      rawDx / rawLen,
      rawDy / rawLen,
      true
    );
    return new THREE.Vector3(origin.x, origin.y, 0);
  }, [start.x, start.y, pokeSize, facingRight, pokeMetrics, hit.x, hit.y]);

  const castDir = useMemo(() => {
    const dx = hit.x - mouthPos.x;
    const dy = hit.y - mouthPos.y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: dx / len, y: dy / len };
  }, [hit.x, hit.y, mouthPos.x, mouthPos.y]);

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
        x={start.x}
        y={start.y}
        z={0.12}
        size={pokeSize}
        castDirX={castDir.x}
        castDirY={castDir.y}
        castPeakFrac={0.12}
        facingRight={facingRight}
      />
      <EmberProjectile start={mouthPos} hit={hit} size={unit * 0.28} timeRef={timeRef} />
      <EmberCloud hit={hit} size={unit * 0.72} trigger={trigger} timeRef={timeRef} />
      <EmberFireParticles start={mouthPos} hit={hit} unit={unit} trigger={trigger} timeRef={timeRef} />
      <EmberSparks hit={hit} unit={unit} trigger={trigger} timeRef={timeRef} />
    </group>
  );
}

export interface EmberCanvasOverlayProps {
  trigger: number;
  playing: boolean;
  pokemonId?: number;
  onDone: () => void;
  onWebGLUnavailable?: () => void;
}

export const EmberCanvasOverlay: React.FC<EmberCanvasOverlayProps> = ({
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
      style={{ mixBlendMode: 'screen' }}
    >
      <Canvas
        orthographic
        camera={{ position: [0, 0, 10], zoom: 100 }}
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
          });
        }}
      >
        <EmberAttack trigger={trigger} playing={playing} pokemonId={pokemonId} onDone={onDone} />
        {!softwareGl && (
          <EffectComposer multisampling={0}>
            <Bloom
              mipmapBlur
              levels={4}
              intensity={0.58}
              luminanceThreshold={0.28}
              luminanceSmoothing={0.58}
            />
          </EffectComposer>
        )}
      </Canvas>
    </div>
  );
};
