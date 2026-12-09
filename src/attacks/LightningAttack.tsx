import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import * as THREE from 'three';
import { getSafeOverlayDpr, isSoftwareWebGl } from '../utils/webglCapabilities';
import { AttackClock, getResponsivePointRatio } from './AttackClock';
import { AttackPokemonSprite } from './AttackPokemonSprite';

const STRIKE_TIME = 0.08;
const SURGE_END = 0.36;
const DURATION = 0.84;
const clamp01 = (x: number) => Math.min(Math.max(x, 0), 1);

const quadVert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/* ---------------- Jagged Forked Lightning Ribbon Shader (White-Hot Core + Golden-Yellow Electric Glow) ---------------- */
const lightningBoltFrag = /* glsl */ `
  varying vec2 vUv;
  uniform float uAlpha;
  uniform float uIntensity;

  void main() {
    if (uAlpha <= 0.005) discard;

    // vUv.y in [0, 1], distance from centerline
    float d = abs(vUv.y - 0.5) * 2.0;
    if (d > 1.0) discard;

    // Slight tip fade along branch length (vUv.x)
    float tipFade = smoothstep(1.0, 0.78, vUv.x) * smoothstep(0.0, 0.03, vUv.x);

    float whiteCore = 1.0 - smoothstep(0.14, 0.34, d);
    float goldBody = 1.0 - smoothstep(0.28, 0.72, d);
    float outerHalo = exp(-d * d * 4.2);

    vec3 haloYellow = vec3(1.15, 0.78, 0.06);
    vec3 electricGold = vec3(1.62, 1.38, 0.22);
    vec3 whiteHot = vec3(2.10, 2.04, 1.78);

    vec3 col = mix(haloYellow, electricGold, goldBody);
    col = mix(col, whiteHot, clamp(whiteCore * 1.15, 0.0, 1.0));
    col *= uIntensity;

    float alpha = clamp(max(whiteCore, max(goldBody * 0.88, outerHalo * 0.58)), 0.0, 1.0) * tipFade * uAlpha;
    if (alpha <= 0.004) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

/* ---------------- Vertical Golden Thunder Surge & Radial Electric Flare (Ref 1 & Ref 2) ---------------- */
const thunderSurgeFrag = /* glsl */ `
  varying vec2 vUv;
  uniform float uAge, uSeed;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float noise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x),
      mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  void main() {
    float t = uAge;
    if (t < 0.0 || t > 0.58) discard;

    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    float ang = atan(p.y, p.x);

    float fade = (1.0 - smoothstep(0.16, 0.56, t)) * clamp(t / 0.025, 0.0, 1.0);

    // Rising vertical electric aura streaks (like image_dcbee8aa.png)
    float streakNoise = noise2(vec2(p.x * 16.0 + uSeed, p.y * 2.2 - t * 18.0));
    float columnMask = exp(-pow(p.x / (0.28 + t * 0.9), 2.0)) * smoothstep(-0.85, 0.2, p.y);
    float verticalBeams = columnMask * smoothstep(0.38, 0.92, streakNoise) * (1.0 - smoothstep(0.14, 0.48, t));

    // Blinding radial starburst flash + golden ray spikes (like image_870bfce6.png)
    float rays = 0.5 + 0.5 * sin(ang * 14.0 + uSeed * 2.0 + sin(ang * 5.0) * 1.4);
    float starFlash = exp(-r * r * (7.5 + t * 14.0)) * (0.75 + 0.55 * rays);
    float coreBloom = exp(-pow(r / (0.22 - min(t, 0.18) * 0.4), 2.0)) * exp(-t * 8.5);

    // Expanding ground-impact electric shock ring
    float ringR = 0.14 + t * 1.72;
    float ringWobble = 0.022 * sin(ang * 12.0 - t * 24.0 + uSeed);
    float shockRing = exp(-pow((r - ringR + ringWobble) / 0.055, 2.0)) * exp(-t * 6.8);

    vec3 deepGold = vec3(1.18, 0.72, 0.05);
    vec3 electricYellow = vec3(1.62, 1.38, 0.18);
    vec3 whiteCore = vec3(2.05, 2.00, 1.72);

    vec3 col = deepGold * verticalBeams * 1.1
             + electricYellow * (starFlash * 0.95 + shockRing * 1.15)
             + whiteCore * (coreBloom * 1.35 + shockRing * 0.45);

    float alpha = clamp(verticalBeams * 0.72 + starFlash * 0.85 + coreBloom * 0.95 + shockRing * 0.82, 0.0, 1.0) * fade;
    if (alpha <= 0.004) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

/* ---------------- High-Voltage Electric Sparks & Debris Flecks ---------------- */
const sparkVert = /* glsl */ `
  attribute vec2 aVel;
  attribute float aBirth;
  attribute float aLife;
  attribute float aSize;
  attribute float aKind; // 0 = white-gold electric spark, 1 = dark flying debris rock/ash
  attribute float aRot;
  uniform float uTime, uPx;
  varying float vFade;
  varying float vKind;
  varying float vRot;

  void main() {
    float age = uTime - aBirth;
    float k = age / aLife;
    vFade = (age < 0.0 || k > 1.0) ? 0.0 : pow(1.0 - k, 1.25);
    vKind = aKind;
    vRot = aRot + age * 14.0;

    vec3 p = position;
    float a = max(age, 0.0);
    p.xy += aVel * (1.0 - exp(-3.8 * a)) / 3.8;
    p.y -= 0.45 * a * a * aKind;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = aSize * uPx * (0.45 + 0.55 * vFade);
  }
`;

const sparkFrag = /* glsl */ `
  varying float vFade;
  varying float vKind;
  varying float vRot;

  void main() {
    if (vFade <= 0.005) discard;
    vec2 p = (gl_PointCoord - 0.5) * 2.0;

    if (vKind < 0.5) {
      float d = length(p);
      if (d > 1.0) discard;
      float a = smoothstep(1.0, 0.0, d);
      a *= a;
      vec3 col = mix(vec3(1.48, 1.12, 0.14), vec3(2.05, 2.00, 1.75), a);
      gl_FragColor = vec4(col, a * vFade);
    } else {
      float c = cos(vRot);
      float s = sin(vRot);
      vec2 q = mat2(c, -s, s, c) * p;
      float shape = abs(q.x) * 1.3 + abs(q.y) * 0.9;
      if (shape > 0.9) discard;
      float edge = smoothstep(0.9, 0.35, shape);
      vec3 col = mix(vec3(0.08, 0.06, 0.04), vec3(0.95, 0.68, 0.18), 0.35);
      gl_FragColor = vec4(col, edge * vFade * 0.92);
    }
  }
`;

interface Point2D {
  x: number;
  y: number;
}

function appendJaggedBoltRibbon(
  pts: Point2D[],
  startHalfW: number,
  endHalfW: number,
  z: number,
  positions: number[],
  uvs: number[],
  indices: number[]
) {
  if (pts.length < 2) return;
  const baseVertex = positions.length / 3;
  const n = pts.length;

  for (let i = 0; i < n; i++) {
    let nx = 0;
    let ny = 0;
    let miterLen = 1;

    if (i === 0) {
      const tx = pts[1].x - pts[0].x;
      const ty = pts[1].y - pts[0].y;
      const l = Math.hypot(tx, ty) || 1;
      nx = -ty / l;
      ny = tx / l;
    } else if (i === n - 1) {
      const tx = pts[n - 1].x - pts[n - 2].x;
      const ty = pts[n - 1].y - pts[n - 2].y;
      const l = Math.hypot(tx, ty) || 1;
      nx = -ty / l;
      ny = tx / l;
    } else {
      const dx0 = pts[i].x - pts[i - 1].x;
      const dy0 = pts[i].y - pts[i - 1].y;
      const l0 = Math.hypot(dx0, dy0) || 1;
      const n0x = -dy0 / l0;
      const n0y = dx0 / l0;

      const dx1 = pts[i + 1].x - pts[i].x;
      const dy1 = pts[i + 1].y - pts[i].y;
      const l1 = Math.hypot(dx1, dy1) || 1;
      const n1x = -dy1 / l1;
      const n1y = dx1 / l1;

      const mx = n0x + n1x;
      const my = n0y + n1y;
      const ml = Math.hypot(mx, my) || 1;
      nx = mx / ml;
      ny = my / ml;
      const dot = Math.max(0.45, nx * n0x + ny * n0y);
      miterLen = Math.min(1.75, 1 / dot);
    }

    const along = i / (n - 1);
    const w = THREE.MathUtils.lerp(startHalfW, endHalfW, along) * miterLen;

    positions.push(pts[i].x + nx * w, pts[i].y + ny * w, z);
    uvs.push(along, 1);

    positions.push(pts[i].x - nx * w, pts[i].y - ny * w, z);
    uvs.push(along, 0);
  }

  for (let i = 0; i < n - 1; i++) {
    const v0 = baseVertex + i * 2;
    const v1 = v0 + 1;
    const v2 = v0 + 2;
    const v3 = v0 + 3;
    indices.push(v0, v1, v2, v2, v1, v3);
  }
}

function generateJaggedPath(
  start: Point2D,
  end: Point2D,
  segments: number,
  jitterScale: number
): Point2D[] {
  const pts: Point2D[] = [];
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy) || 1;
  const perpX = -dy / len;
  const perpY = dx / len;

  for (let i = 0; i <= segments; i++) {
    const f = i / segments;
    const env = i === 0 || i === segments ? 0 : Math.sin(f * Math.PI);
    const offset = (Math.random() - 0.5) * 2 * jitterScale * len * env;
    pts.push({
      x: start.x + dx * f + perpX * offset,
      y: start.y + dy * f + perpY * offset,
    });
  }
  return pts;
}

/* Builds dramatic forked sky-to-strike + radiating starburst lightning geometry */
function buildForkedLightningGeometry(
  width: number,
  height: number,
  unit: number,
  strikeX: number,
  strikeY: number
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  // 1. Hero main sky lightning bolt striking down into the center target
  const topOriginX = strikeX + (Math.random() - 0.5) * width * 0.52;
  const topOriginY = height * 0.62;
  const mainTrunk = generateJaggedPath(
    { x: topOriginX, y: topOriginY },
    { x: strikeX, y: strikeY },
    13,
    0.16
  );
  appendJaggedBoltRibbon(mainTrunk, unit * 0.036, unit * 0.022, 0.25, positions, uvs, indices);

  // 2. Secondary diagonal sky strike crossing from top corner
  const sideOriginX = (topOriginX > strikeX ? -1 : 1) * width * (0.28 + Math.random() * 0.2);
  const sideBolt = generateJaggedPath(
    { x: sideOriginX, y: height * 0.58 },
    { x: strikeX, y: strikeY },
    10,
    0.18
  );
  appendJaggedBoltRibbon(sideBolt, unit * 0.022, unit * 0.012, 0.24, positions, uvs, indices);

  // 3. Forked sub-branches splitting off the main trunk mid-air
  for (let b = 0; b < 4; b++) {
    const forkIdx = 2 + Math.floor(Math.random() * (mainTrunk.length - 5));
    const origin = mainTrunk[forkIdx];
    const dirSign = b % 2 === 0 ? -1 : 1;
    const forkTarget: Point2D = {
      x: origin.x + dirSign * unit * (0.22 + Math.random() * 0.34),
      y: origin.y - unit * (0.18 + Math.random() * 0.32),
    };
    const branchPts = generateJaggedPath(origin, forkTarget, 6, 0.22);
    appendJaggedBoltRibbon(branchPts, unit * 0.015, unit * 0.003, 0.23, positions, uvs, indices);
  }

  // 4. Radiating impact discharge arcs snapping outward from strike center (Ref 1 & Ref 2)
  const radialCount = 6;
  for (let r = 0; r < radialCount; r++) {
    const ang = (r / radialCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
    const reach = unit * (0.34 + Math.random() * 0.36);
    const outEnd: Point2D = {
      x: strikeX + Math.cos(ang) * reach,
      y: strikeY + Math.sin(ang) * reach,
    };
    const arcPts = generateJaggedPath({ x: strikeX, y: strikeY }, outEnd, 7, 0.2);
    appendJaggedBoltRibbon(arcPts, unit * 0.018, unit * 0.003, 0.26, positions, uvs, indices);
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(indices);
  return g;
}

interface LightningSparksProps {
  strikeX: number;
  strikeY: number;
  unit: number;
  trigger: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}

function LightningSparks({ strikeX, strikeY, unit, trigger, timeRef }: LightningSparksProps) {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const { gl, size: canvasSize } = useThree();
  const count = 42;

  const geometry = useMemo(() => {
    void trigger;
    const pos = new Float32Array(count * 3);
    const vel = new Float32Array(count * 2);
    const birth = new Float32Array(count);
    const life = new Float32Array(count);
    const size = new Float32Array(count);
    const kind = new Float32Array(count);
    const rot = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const offsetR = Math.random() * 0.08 * unit;
      pos[i * 3] = strikeX + Math.cos(ang) * offsetR;
      pos[i * 3 + 1] = strikeY + Math.sin(ang) * offsetR;
      pos[i * 3 + 2] = 0.28;

      const isDebris = i % 5 === 0 ? 1 : 0;
      const spd = (isDebris ? 0.26 + Math.random() * 0.45 : 0.42 + Math.random() * 0.85) * unit;
      vel[i * 2] = Math.cos(ang) * spd;
      vel[i * 2 + 1] = Math.sin(ang) * spd + (isDebris ? 0.14 * unit : 0);
      birth[i] = STRIKE_TIME + Math.random() * 0.06;
      life[i] = 0.28 + Math.random() * 0.36;
      size[i] = isDebris ? 6 + Math.random() * 6 : 4.5 + Math.random() * 7.5;
      kind[i] = isDebris;
      rot[i] = Math.random() * Math.PI * 2;
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aVel', new THREE.BufferAttribute(vel, 2));
    g.setAttribute('aBirth', new THREE.BufferAttribute(birth, 1));
    g.setAttribute('aLife', new THREE.BufferAttribute(life, 1));
    g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    g.setAttribute('aKind', new THREE.BufferAttribute(kind, 1));
    g.setAttribute('aRot', new THREE.BufferAttribute(rot, 1));
    return g;
  }, [trigger, strikeX, strikeY, unit]);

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
        vertexShader={sparkVert}
        fragmentShader={sparkFrag}
        transparent
        depthWrite={false}
        toneMapped={false}
        uniforms={uniforms}
      />
    </points>
  );
}

/* ---------------- Main Forked Lightning Strike Attack ---------------- */
export interface LightningAttackProps {
  trigger?: number;
  playing?: boolean;
  pokemonId?: number;
  onDone?: () => void;
}

export default function LightningAttack({
  trigger = 0,
  playing = true,
  pokemonId,
  onDone,
}: LightningAttackProps) {
  const { viewport } = useThree();
  const { width, height } = viewport;
  const unit = Math.min(width, height);
  const group = useRef<THREE.Group | null>(null);
  const surgeMeshRef = useRef<THREE.Mesh | null>(null);
  const surgeMatRef = useRef<THREE.ShaderMaterial | null>(null);
  const boltRefs = useRef<Array<THREE.Mesh | null>>([null, null, null, null]);
  const boltMats = useRef<Array<THREE.ShaderMaterial | null>>([null, null, null, null]);
  const timeRef = useRef({ t: -1 });
  const lastTriggerRef = useRef<number | null>(null);
  const startedFrameRef = useRef(false);
  const doneRef = useRef(false);
  const lastNowRef = useRef(0);

  const strikeSetup = useMemo(() => {
    void trigger;
    return {
      nx: (Math.random() - 0.5) * 0.22,
      ny: -0.06 + Math.random() * 0.16,
      seed: Math.random() * 100,
    };
  }, [trigger]);

  const strikePos = useMemo(() => {
    const spanX = Math.min(width, unit * 1.48);
    const spanY = Math.min(height, unit * 1.38);
    const x = THREE.MathUtils.clamp(strikeSetup.nx * spanX, -width * 0.28, width * 0.28);
    const y = THREE.MathUtils.clamp(strikeSetup.ny * spanY, -height * 0.26, height * 0.26);
    const safeCasterX = Math.min(width * 0.22, Math.max(0.05, width * 0.5 - unit * 0.19));
    const casterX = x >= 0 ? -safeCasterX : safeCasterX;
    const casterY = -Math.min(height * 0.14, unit * 0.22);
    const dx = x - casterX;
    const dy = y - casterY;
    const len = Math.hypot(dx, dy) || 1;
    return {
      x,
      y,
      casterX,
      casterY,
      dirX: dx / len,
      dirY: dy / len,
      seed: strikeSetup.seed,
    };
  }, [strikeSetup, width, height, unit]);

  const boltFrames = useMemo(() => {
    void trigger;
    return [0, 1, 2, 3].map(() =>
      buildForkedLightningGeometry(width, height, unit, strikePos.x, strikePos.y)
    );
  }, [width, height, unit, strikePos.x, strikePos.y, trigger]);

  useEffect(() => {
    return () => {
      boltFrames.forEach((g) => g.dispose());
    };
  }, [boltFrames]);

  const surgeUniforms = useMemo(
    () => ({
      uAge: { value: -1 },
      uSeed: { value: strikePos.seed },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const boltUniformsList = useMemo(
    () => [0, 1, 2, 3].map(() => ({ uAlpha: { value: 0 }, uIntensity: { value: 1 } })),
    []
  );

  useLayoutEffect(() => {
    surgeUniforms.uSeed.value = strikePos.seed;
  }, [strikePos.seed, surgeUniforms]);

  useLayoutEffect(() => {
    if (!playing || trigger <= 0) {
      lastTriggerRef.current = null;
      timeRef.current.t = -1;
      startedFrameRef.current = false;
      doneRef.current = false;
      lastNowRef.current = 0;
      if (group.current) group.current.visible = false;
      if (surgeMatRef.current) surgeMatRef.current.uniforms.uAge.value = -1;
      for (let i = 0; i < 4; i++) {
        if (boltMats.current[i]) boltMats.current[i]!.uniforms.uAlpha.value = 0;
      }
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

  useFrame(() => {
    const t = timeRef.current.t;
    if (!playing || t < 0 || t >= DURATION) {
      if (surgeMatRef.current) surgeMatRef.current.uniforms.uAge.value = -1;
      for (let i = 0; i < 4; i++) {
        if (boltMats.current[i]) boltMats.current[i]!.uniforms.uAlpha.value = 0;
      }
      return;
    }

    const strikeAge = t - STRIKE_TIME;

    if (surgeMeshRef.current && surgeMatRef.current) {
      surgeMeshRef.current.position.set(strikePos.x, strikePos.y, 0.21);
      surgeMeshRef.current.visible = strikeAge >= 0 && strikeAge <= 0.58;
      surgeMatRef.current.uniforms.uAge.value = strikeAge;
    }

    // High-voltage strobe flicker across the 4 forked bolt frames
    const activeFrame = Math.floor(t * 28) % 4;
    let boltAlpha = 0;
    let intensity = 1.0;

    if (t < STRIKE_TIME) {
      // Brief pre-strike leader arc tease
      boltAlpha = 0.28 * clamp01(t / STRIKE_TIME);
      intensity = 0.72;
    } else if (t <= SURGE_END) {
      // Blinding main strike + double re-strike flicker
      const flicker = 0.72 + 0.28 * Math.abs(Math.sin(t * 78.0));
      boltAlpha = flicker;
      intensity = 1.18;
    } else {
      const decay = 1.0 - clamp01((t - SURGE_END) / (DURATION - SURGE_END));
      const crackle = Math.sin(t * 95.0) > -0.35 ? 1.0 : 0.25;
      boltAlpha = Math.pow(decay, 1.55) * crackle;
      intensity = 0.95;
    }
    boltAlpha *= clamp01(t / 0.025);

    for (let i = 0; i < 4; i++) {
      const m = boltRefs.current[i];
      const mat = boltMats.current[i];
      if (m) m.visible = i === activeFrame && boltAlpha > 0.01;
      if (mat) {
        mat.uniforms.uAlpha.value = boltAlpha;
        mat.uniforms.uIntensity.value = intensity;
      }
    }
  });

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
        x={strikePos.casterX}
        y={strikePos.casterY}
        z={0.12}
        size={unit * 0.32}
        castDirX={strikePos.dirX}
        castDirY={strikePos.dirY}
        castPeakFrac={0.12}
        facingRight={strikePos.dirX >= 0}
      />
      <LightningSparks
        strikeX={strikePos.x}
        strikeY={strikePos.y}
        unit={unit}
        trigger={trigger}
        timeRef={timeRef}
      />
      <mesh ref={surgeMeshRef} visible={false} frustumCulled={false}>
        <planeGeometry args={[unit * 1.45, unit * 1.45]} />
        <shaderMaterial
          ref={surgeMatRef}
          vertexShader={quadVert}
          fragmentShader={thunderSurgeFrag}
          transparent
          depthWrite={false}
          toneMapped={false}
          uniforms={surgeUniforms}
        />
      </mesh>
      {boltFrames.map((geom, idx) => (
        <mesh
          key={idx}
          ref={(el) => {
            boltRefs.current[idx] = el;
          }}
          geometry={geom}
          visible={idx === 0}
          frustumCulled={false}
        >
          <shaderMaterial
            ref={(el) => {
              boltMats.current[idx] = el;
            }}
            vertexShader={quadVert}
            fragmentShader={lightningBoltFrag}
            transparent
            depthWrite={false}
            toneMapped={false}
            uniforms={boltUniformsList[idx]}
          />
        </mesh>
      ))}
    </group>
  );
}

export interface LightningCanvasOverlayProps {
  trigger: number;
  playing: boolean;
  pokemonId?: number;
  onDone: () => void;
  onWebGLUnavailable?: () => void;
}

export const LightningCanvasOverlay: React.FC<LightningCanvasOverlayProps> = ({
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
        <LightningAttack trigger={trigger} playing={playing} pokemonId={pokemonId} onDone={onDone} />
        {!softwareGl && (
          <EffectComposer multisampling={0}>
            <Bloom
              mipmapBlur
              levels={4}
              intensity={0.68}
              luminanceThreshold={0.44}
              luminanceSmoothing={0.48}
            />
          </EffectComposer>
        )}
      </Canvas>
    </div>
  );
};
