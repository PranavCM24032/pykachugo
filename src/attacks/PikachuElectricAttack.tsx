import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import * as THREE from 'three';
import { getSafeOverlayDpr, isSoftwareWebGl } from '../utils/webglCapabilities';
import { AttackClock, getResponsivePointRatio } from './AttackClock';
import { AttackPokemonSprite } from './AttackPokemonSprite';
import { computeThreeCastOrigin, usePokemonAttackMetrics } from './pokemonSpriteTexture';

const FLIGHT_TIME = 0.22;
const DURATION = 0.72;
const clamp01 = (x: number) => Math.min(Math.max(x, 0), 1);

const quadVert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/* ---------------- Compact Anime Electro Ball Shader ---------------- */
const electroBallFrag = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime, uFlight, uFade, uSeed;

  vec3 hash33(vec3 p) {
    p = vec3(
      dot(p, vec3(127.1, 311.7, 74.7)),
      dot(p, vec3(269.5, 183.3, 246.1)),
      dot(p, vec3(113.5, 271.9, 124.6))
    );
    return fract(sin(p) * 43758.5453123);
  }

  float voronoiEdge3D(vec3 x) {
    vec3 n = floor(x);
    vec3 f = fract(x);

    float d1 = 8.0;
    float d2 = 8.0;
    for (int k = -1; k <= 1; k++) {
      for (int j = -1; j <= 1; j++) {
        for (int i = -1; i <= 1; i++) {
          vec3 g = vec3(float(i), float(j), float(k));
          vec3 o = hash33(n + g);
          vec3 r = g + o - f;
          float d = dot(r, r);
          if (d < d1) {
            d2 = d1;
            d1 = d;
          } else if (d < d2) {
            d2 = d;
          }
        }
      }
    }
    return sqrt(d2) - sqrt(d1);
  }

  mat3 rotY(float a) {
    float c = cos(a), s = sin(a);
    return mat3(c, 0.0, s, 0.0, 1.0, 0.0, -s, 0.0, c);
  }

  mat3 rotX(float a) {
    float c = cos(a), s = sin(a);
    return mat3(1.0, 0.0, 0.0, 0.0, c, -s, 0.0, s, c);
  }

  void main() {
    if (uFade <= 0.005) discard;

    vec2 p = (vUv - 0.5) * 2.5;
    float r = length(p);
    if (r > 1.24) discard;

    float sphereR = 0.78;
    float rs = r / sphereR;
    float ang = atan(p.y, p.x);

    float insideBall = 1.0 - smoothstep(0.96, 1.02, rs);
    float plasmaWeb = 0.0;
    if (rs < 1.04) {
      float z = sqrt(max(0.0, 1.0 - min(rs * rs, 1.0)));
      vec3 sp = vec3(p / sphereR, z);
      vec3 spRot = rotY(uTime * 4.8 + uSeed) * rotX(uTime * 3.0 - uSeed * 0.5) * sp;
      float e1 = voronoiEdge3D(spRot * 3.1 + vec3(0.0, uTime * 0.9, 0.0));
      float webPrimary = 1.0 - smoothstep(0.02, 0.16, e1);
      float arcRidge = abs(sin(spRot.x * 7.5 + sin(spRot.y * 6.5 + uTime * 4.2)) * cos(spRot.z * 7.5 - uTime * 3.1));
      float webSecondary = (1.0 - smoothstep(0.03, 0.24, arcRidge)) * 0.55;
      plasmaWeb = clamp(webPrimary + webSecondary, 0.0, 1.0);
    }

    float coreNoise = sin(ang * 9.0 + uTime * 20.0) * 0.03 + sin(ang * 15.0 - uTime * 25.0) * 0.02;
    float whiteCore = exp(-pow((rs + coreNoise) / 0.26, 2.2));
    float coreHalo = exp(-pow(rs / 0.45, 2.0)) * 0.68;

    vec3 amberDark = vec3(0.46, 0.25, 0.02);
    vec3 amberMid = vec3(0.76, 0.48, 0.04);
    float shellDepth = smoothstep(0.18, 0.78, rs);
    vec3 shellCol = mix(amberMid, amberDark, shellDepth * 0.78);

    vec3 webYellow = vec3(1.42, 1.24, 0.22);
    vec3 col = mix(shellCol, webYellow, plasmaWeb * 0.72);

    float rim = exp(-pow((rs - 0.96) * 14.0, 2.0));
    float outerRimGlow = exp(-pow(max(rs - 0.95, 0.0) * 5.2, 2.0)) * (1.0 - smoothstep(1.0, 1.32, rs));
    col += vec3(1.52, 1.36, 0.12) * rim * 1.15;

    vec3 whiteCol = vec3(1.88, 1.85, 1.55);
    col = mix(col, vec3(1.48, 1.32, 0.24), coreHalo * 0.7);
    col = mix(col, whiteCol, clamp(whiteCore * 1.15, 0.0, 1.0));

    float ballAlpha = insideBall * (0.86 + 0.14 * max(whiteCore, rim));

    float ringWave = 0.55 + 0.45 * sin(ang * 5.0 - uTime * 14.0 + uSeed);
    float outerShockRing = exp(-pow((r - 0.96) * 26.0, 2.0)) * ringWave * (0.45 + 0.55 * uFlight);
    vec3 haloCol = vec3(1.38, 1.24, 0.12) * (outerRimGlow * 0.78 + outerShockRing * 0.95);

    vec3 finalCol = mix(haloCol, col, insideBall);
    if (insideBall < 0.98) {
      finalCol += haloCol * (1.0 - insideBall * 0.5);
    }

    float finalAlpha = clamp(max(ballAlpha, outerRimGlow * 0.72 + outerShockRing * 0.75), 0.0, 1.0) * uFade;
    gl_FragColor = vec4(finalCol, finalAlpha);
  }
`;

/* ---------------- Streaming Electric Energy Tail ---------------- */
const energyTailFrag = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime, uAlpha, uSeed;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float noise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash12(i);
    float b = hash12(i + vec2(1.0, 0.0));
    float c = hash12(i + vec2(0.0, 1.0));
    float d = hash12(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  void main() {
    if (uAlpha <= 0.005) discard;

    // vUv.x = 0 at tail tip, 1 at ball head
    float x = vUv.x;
    float headFade = smoothstep(1.0, 0.86, x);
    float tailTaper = pow(clamp(x, 0.0, 1.0), 0.72);
    float halfWidth = mix(0.05, 0.58, tailTaper);

    // Rapid crackling wave whipping along the energy plume behind the ball
    float flow = uTime * 24.0;
    float wave = (sin(x * 16.0 - flow + uSeed) * 0.085 + sin(x * 29.0 + flow * 0.65) * 0.045) * (1.0 - x * 0.6);
    float dy = (vUv.y - 0.5) * 2.0 - wave;
    float d = abs(dy) / max(halfWidth, 0.01);
    if (d > 1.25) discard;

    float turb = noise2(vec2(x * 7.5 - uTime * 11.0, dy * 3.5 + uSeed));
    float turb2 = noise2(vec2(x * 14.0 - uTime * 18.0, dy * 6.0 - uSeed * 0.7));

    float coreStream = exp(-pow(d / 0.34, 2.0)) * (0.75 + 0.35 * turb);
    float outerPlume = exp(-pow(d / 0.84, 1.7)) * (0.55 + 0.45 * turb2);
    float arcStrand = exp(-pow(abs(abs(dy) - halfWidth * 0.55) / 0.075, 2.0)) * smoothstep(0.35, 0.9, turb);

    float lengthEnvelope = smoothstep(0.0, 0.75, x) * headFade;
    float intensity = clamp(coreStream * 0.95 + outerPlume * 0.68 + arcStrand * 0.85, 0.0, 1.4) * lengthEnvelope;

    vec3 colOuter = vec3(1.18, 0.78, 0.06);
    vec3 colMid = vec3(1.52, 1.34, 0.22);
    vec3 colCore = vec3(1.92, 1.90, 1.62);

    vec3 col = mix(colOuter, colMid, clamp(outerPlume, 0.0, 1.0));
    col = mix(col, colCore, clamp(coreStream * 0.85 + arcStrand * 0.6, 0.0, 1.0));

    float alpha = clamp(intensity, 0.0, 1.0) * uAlpha;
    if (alpha <= 0.005) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

/* ---------------- Trailing Wake Sparks Along Flight Path ---------------- */
const tailSparkVert = /* glsl */ `
  attribute vec2 aVel;
  attribute float aBirth;
  attribute float aLife;
  attribute float aSize;
  uniform float uTime, uPx;
  varying float vFade;

  void main() {
    float age = uTime - aBirth;
    float k = age / aLife;
    vFade = (age < 0.0 || k > 1.0) ? 0.0 : pow(1.0 - k, 1.35);

    vec3 p = position;
    float a = max(age, 0.0);
    p.xy += aVel * (1.0 - exp(-4.5 * a)) / 4.5;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = aSize * uPx * (0.45 + 0.55 * vFade);
  }
`;

const tailSparkFrag = /* glsl */ `
  varying float vFade;
  void main() {
    if (vFade <= 0.005) discard;
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d > 1.0) discard;
    float a = smoothstep(1.0, 0.0, d);
    a *= a;
    vec3 col = mix(vec3(1.38, 1.15, 0.14), vec3(1.92, 1.9, 1.65), a) * 1.45;
    gl_FragColor = vec4(col * a * vFade, a * vFade);
  }
`;

interface TailSparksProps {
  startPos: THREE.Vector2;
  targetPos: THREE.Vector2;
  unit: number;
  trigger: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}

function TailSparks({ startPos, targetPos, unit, trigger, timeRef }: TailSparksProps) {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const { gl, size: canvasSize } = useThree();
  const count = 30;

  const seeds = useMemo(() => {
    void trigger;
    return Array.from({ length: count }, (_, i) => ({
      frac: i / Math.max(1, count - 1),
      latJitter: (Math.random() - 0.5) * 0.11,
      driftLat: (Math.random() - 0.5) * 0.24,
      driftBack: 0.12 + Math.random() * 0.26,
      life: 0.18 + Math.random() * 0.24,
      size: 4.5 + Math.random() * 7.5,
    }));
  }, [trigger]);

  const geometry = useMemo(() => {
    const pos = new Float32Array(count * 3);
    const vel = new Float32Array(count * 2);
    const birth = new Float32Array(count);
    const life = new Float32Array(count);
    const size = new Float32Array(count);

    const dx = targetPos.x - startPos.x;
    const dy = targetPos.y - startPos.y;
    const len = Math.hypot(dx, dy) || 1;
    const dirX = dx / len;
    const dirY = dy / len;
    const perpX = -dirY;
    const perpY = dirX;

    for (let i = 0; i < count; i++) {
      const s = seeds[i];
      const proj = Math.pow(s.frac, 1.35);
      const px = startPos.x + dx * proj + perpX * (s.latJitter * unit);
      const py = startPos.y + dy * proj + perpY * (s.latJitter * unit);
      pos[i * 3] = px;
      pos[i * 3 + 1] = py;
      pos[i * 3 + 2] = 0.21;

      vel[i * 2] = (-dirX * s.driftBack + perpX * s.driftLat) * unit;
      vel[i * 2 + 1] = (-dirY * s.driftBack + perpY * s.driftLat) * unit;
      birth[i] = s.frac * FLIGHT_TIME;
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
  }, [seeds, startPos.x, startPos.y, targetPos.x, targetPos.y, unit]);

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
        vertexShader={tailSparkVert}
        fragmentShader={tailSparkFrag}
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
        toneMapped={false}
        uniforms={uniforms}
      />
    </points>
  );
}

/* ---------------- Jagged Electric-Yellow Arc Tendrils Whipping Around & Off the Ball ---------------- */
const tendrilVert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const tendrilFrag = /* glsl */ `
  varying vec2 vUv;
  uniform float uAlpha;

  void main() {
    if (uAlpha <= 0.005) discard;
    float d = abs(vUv.y - 0.5) * 2.0;
    if (d > 1.0) discard;

    float taper = smoothstep(0.0, 0.08, vUv.x) * smoothstep(1.0, 0.85, vUv.x);
    float whiteCore = 1.0 - smoothstep(0.24, 0.42, d);
    float yellowGlow = 1.0 - smoothstep(0.40, 0.88, d);

    vec3 col = mix(vec3(1.38, 1.25, 0.06), vec3(1.88, 1.88, 1.72), whiteCore);
    float a = clamp(max(whiteCore, yellowGlow * 0.88), 0.0, 1.0) * taper * uAlpha;
    gl_FragColor = vec4(col, a);
  }
`;

interface Point2D {
  x: number;
  y: number;
}

function appendMiteredBoltToBuffers(
  pts: Point2D[],
  baseHalfWidth: number,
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
      const dot = Math.max(0.5, nx * n0x + ny * n0y);
      miterLen = Math.min(1.65, 1 / dot);
    }

    const along = i / (n - 1);
    const taper = 1.0 - along * 0.65;
    const w = baseHalfWidth * taper * miterLen;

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

function buildOrbTendrilGeometry(ballRadius: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < 7; i++) {
    const a0 = (i / 7) * Math.PI * 2 + (Math.random() - 0.5) * 0.4;
    const span = 0.65 + Math.random() * 0.75;
    const dir = Math.random() < 0.5 ? 1 : -1;
    const segs = 7;
    const pts: Point2D[] = [];
    for (let s = 0; s <= segs; s++) {
      const f = s / segs;
      const ang = a0 + dir * span * f;
      const rad = ballRadius * (0.76 + 0.24 * Math.sin(f * Math.PI) + (Math.random() - 0.5) * 0.14);
      pts.push({ x: Math.cos(ang) * rad, y: Math.sin(ang) * rad });
    }
    appendMiteredBoltToBuffers(pts, ballRadius * (0.03 + Math.random() * 0.015), 0.03, positions, uvs, indices);
  }

  for (let i = 0; i < 6; i++) {
    const baseAng = (i / 6) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
    const startR = ballRadius * (0.72 + Math.random() * 0.16);
    const endR = ballRadius * (1.28 + Math.random() * 0.42);
    const segs = 6;
    const pts: Point2D[] = [];
    let ang = baseAng;
    for (let s = 0; s <= segs; s++) {
      const f = s / segs;
      const r = startR + (endR - startR) * f;
      ang += (Math.random() - 0.5) * 0.34;
      pts.push({ x: Math.cos(ang) * r, y: Math.sin(ang) * r });
    }
    appendMiteredBoltToBuffers(pts, ballRadius * (0.028 + Math.random() * 0.015), 0.04, positions, uvs, indices);
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(indices);
  return g;
}

/* ---------------- Main Pikachu Electro Ball Attack ---------------- */
export interface PikachuElectricAttackProps {
  trigger?: number;
  playing?: boolean;
  pokemonId?: number;
  onDone?: () => void;
}

export default function PikachuElectricAttack({
  trigger = 0,
  playing = true,
  pokemonId,
  onDone,
}: PikachuElectricAttackProps) {
  const { viewport } = useThree();
  const { width, height } = viewport;
  const unit = Math.min(width, height);
  const group = useRef<THREE.Group | null>(null);
  const orbGroup = useRef<THREE.Group | null>(null);
  const tailMeshRef = useRef<THREE.Mesh | null>(null);
  const orbMatRef = useRef<THREE.ShaderMaterial | null>(null);
  const tailMatRef = useRef<THREE.ShaderMaterial | null>(null);
  const tendrilRefs = useRef<Array<THREE.Mesh | null>>([null, null, null]);
  const tendrilMats = useRef<Array<THREE.ShaderMaterial | null>>([null, null, null]);
  const timeRef = useRef({ t: -1 });
  const lastTriggerRef = useRef<number | null>(null);
  const lastAngleRef = useRef<number | null>(null);
  const startedFrameRef = useRef(false);
  const doneRef = useRef(false);
  const lastNowRef = useRef(0);

  const setupNorm = useMemo(() => {
    void trigger;
    // Sweep cleanly across the screen so the smaller ball + energy tail motion reads unmistakably
    let ang = Math.random() * Math.PI * 2;
    if (lastAngleRef.current !== null) {
      for (let attempt = 0; attempt < 6; attempt++) {
        const diff = Math.abs(
          Math.atan2(Math.sin(ang - lastAngleRef.current), Math.cos(ang - lastAngleRef.current))
        );
        if (diff >= 0.85) break;
        ang = Math.random() * Math.PI * 2;
      }
    }
    lastAngleRef.current = ang;

    const startR = 0.34 + Math.random() * 0.08;
    const targetR = 0.24 + Math.random() * 0.1;
    const jitterX = (Math.random() - 0.5) * 0.08;
    const jitterY = (Math.random() - 0.5) * 0.08;

    return {
      startNx: -Math.cos(ang) * startR + jitterX,
      startNy: -Math.sin(ang) * startR + jitterY,
      targetNx: Math.cos(ang) * targetR + jitterX * 0.5,
      targetNy: Math.sin(ang) * targetR + jitterY * 0.5,
      seed: Math.random() * 100,
    };
  }, [trigger]);

  const setup = useMemo(() => {
    const spanX = Math.min(width, unit * 1.48);
    const spanY = Math.min(height, unit * 1.38);
    const safeStartX = Math.max(0.05, width * 0.5 - unit * 0.19);
    const safeStartY = Math.max(0.05, height * 0.5 - unit * 0.19);
    const startPos = new THREE.Vector2(
      THREE.MathUtils.clamp(setupNorm.startNx * spanX, -safeStartX, safeStartX),
      THREE.MathUtils.clamp(setupNorm.startNy * spanY, -safeStartY, safeStartY)
    );
    const targetPos = new THREE.Vector2(
      THREE.MathUtils.clamp(setupNorm.targetNx * spanX, -width * 0.34, width * 0.34),
      THREE.MathUtils.clamp(setupNorm.targetNy * spanY, -height * 0.32, height * 0.32)
    );
    const dx = targetPos.x - startPos.x;
    const dy = targetPos.y - startPos.y;
    const travelDist = Math.hypot(dx, dy) || unit * 0.5;
    const angle = Math.atan2(dy, dx);
    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);

    // Compact Electro Ball (~58% of previous size) + trailing energy plume
    const quadSize = unit * 0.54;
    const ballRadius = quadSize * 0.315;
    const tailMaxLen = Math.max(unit * 0.65, travelDist * 0.92);
    const tailWidth = quadSize * 0.92;

    return {
      startPos,
      targetPos,
      angle,
      dirX,
      dirY,
      quadSize,
      ballRadius,
      tailMaxLen,
      tailWidth,
      seed: setupNorm.seed,
    };
  }, [setupNorm, width, height, unit]);

  const tendrilGeometries = useMemo(() => {
    void trigger;
    return [
      buildOrbTendrilGeometry(setup.ballRadius),
      buildOrbTendrilGeometry(setup.ballRadius),
      buildOrbTendrilGeometry(setup.ballRadius),
    ];
  }, [setup.ballRadius, trigger]);

  useEffect(() => {
    return () => {
      tendrilGeometries.forEach((g) => g.dispose());
    };
  }, [tendrilGeometries]);

  const orbUniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uFlight: { value: 0 },
      uFade: { value: 0 },
      uSeed: { value: setup.seed },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const tailUniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uAlpha: { value: 0 },
      uSeed: { value: setup.seed },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const tendrilUniformsList = useMemo(
    () => [0, 1, 2].map(() => ({ uAlpha: { value: 0 } })),
    []
  );

  useLayoutEffect(() => {
    orbUniforms.uSeed.value = setup.seed;
    tailUniforms.uSeed.value = setup.seed;
  }, [setup.seed, orbUniforms, tailUniforms]);

  useLayoutEffect(() => {
    if (!playing || trigger <= 0) {
      lastTriggerRef.current = null;
      timeRef.current.t = -1;
      startedFrameRef.current = false;
      doneRef.current = false;
      lastNowRef.current = 0;
      if (group.current) group.current.visible = false;
      if (orbMatRef.current) orbMatRef.current.uniforms.uFade.value = 0;
      if (tailMatRef.current) tailMatRef.current.uniforms.uAlpha.value = 0;
      for (let i = 0; i < 3; i++) {
        if (tendrilMats.current[i]) tendrilMats.current[i]!.uniforms.uAlpha.value = 0;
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

  const pokeSize = unit * 0.3;
  const pokeMetrics = usePokemonAttackMetrics(pokemonId);
  const facingRight = setup.dirX >= 0;
  const orbStartPos = useMemo(() => {
    const origin = computeThreeCastOrigin(
      setup.startPos.x,
      setup.startPos.y,
      pokeSize,
      facingRight,
      pokeMetrics,
      setup.dirX,
      setup.dirY,
      true
    );
    return new THREE.Vector2(origin.x, origin.y);
  }, [setup.startPos.x, setup.startPos.y, pokeSize, facingRight, pokeMetrics, setup.dirX, setup.dirY]);

  // Runs AFTER <AttackClock /> because children subscribe before parent in React
  useFrame(() => {
    const t = timeRef.current.t;
    if (!playing || t < 0 || t >= DURATION) {
      if (orbMatRef.current) orbMatRef.current.uniforms.uFade.value = 0;
      if (tailMatRef.current) tailMatRef.current.uniforms.uAlpha.value = 0;
      for (let i = 0; i < 3; i++) {
        if (tendrilMats.current[i]) tendrilMats.current[i]!.uniforms.uAlpha.value = 0;
      }
      return;
    }

    const flight = clamp01(t / FLIGHT_TIME);
    const proj = Math.pow(flight, 1.35);
    const impactAge = Math.max(0, t - FLIGHT_TIME);
    const postImpactScale =
      t >= FLIGHT_TIME ? 1.0 + 0.16 * Math.sin(Math.min(1, impactAge / 0.14) * Math.PI * 0.5) : 1.0;
    const scale = (0.36 + 0.64 * proj) * postImpactScale;

    const fade = 1.0 - clamp01((t - 0.36) / (DURATION - 0.36));
    const px = orbStartPos.x + (setup.targetPos.x - orbStartPos.x) * proj;
    const py = orbStartPos.y + (setup.targetPos.y - orbStartPos.y) * proj;

    if (orbGroup.current) {
      orbGroup.current.position.set(px, py, 0.22);
      orbGroup.current.scale.set(scale, scale, 1);
    }

    if (tailMeshRef.current && tailMatRef.current) {
      // Tail stretches cleanly behind the streaking ball during flight, then whips inward & dissipates on impact
      const tailGrow = Math.sin(Math.min(1, flight * 1.15) * Math.PI * 0.5);
      const tailCollapse = 1.0 - clamp01(impactAge / 0.22);
      const currentTailLen = setup.tailMaxLen * tailGrow * (0.25 + 0.75 * tailCollapse);
      const tailFade = (1.0 - clamp01(impactAge / 0.24)) * clamp01(flight * 4.5);

      const tdx = setup.targetPos.x - orbStartPos.x;
      const tdy = setup.targetPos.y - orbStartPos.y;
      const tLen = Math.hypot(tdx, tdy) || 1;
      const tUx = tdx / tLen;
      const tUy = tdy / tLen;
      const tAngle = Math.atan2(tUy, tUx);

      // Anchor head of tail quad (uv.x = 1) just inside the orb core
      const centerDist = currentTailLen * 0.5 - setup.ballRadius * scale * 0.25;
      tailMeshRef.current.position.set(
        px - tUx * centerDist,
        py - tUy * centerDist,
        0.2
      );
      tailMeshRef.current.rotation.set(0, 0, tAngle);
      tailMeshRef.current.scale.set(Math.max(0.01, currentTailLen), setup.tailWidth * scale, 1);
      tailMeshRef.current.visible = tailFade > 0.005;

      tailMatRef.current.uniforms.uTime.value = t;
      tailMatRef.current.uniforms.uAlpha.value = tailFade;
    }

    const fadeIn = clamp01(t / 0.042);

    if (orbMatRef.current) {
      orbMatRef.current.uniforms.uTime.value = t;
      orbMatRef.current.uniforms.uFlight.value = flight;
      orbMatRef.current.uniforms.uFade.value = Math.pow(fade, 1.15) * fadeIn;
    }

    const activeIdx = Math.floor(t * 24) % 3;
    const tendrilAlpha = Math.pow(fade, 1.1) * fadeIn * (0.85 + 0.15 * Math.sin(t * 72));
    for (let i = 0; i < 3; i++) {
      const m = tendrilRefs.current[i];
      const mat = tendrilMats.current[i];
      if (m) m.visible = i === activeIdx;
      if (mat) mat.uniforms.uAlpha.value = tendrilAlpha;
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
        x={setup.startPos.x}
        y={setup.startPos.y}
        z={0.12}
        size={pokeSize}
        castDirX={setup.dirX}
        castDirY={setup.dirY}
        castPeakFrac={0.22}
        facingRight={facingRight}
      />
      <TailSparks
        startPos={orbStartPos}
        targetPos={setup.targetPos}
        unit={unit}
        trigger={trigger}
        timeRef={timeRef}
      />
      <mesh ref={tailMeshRef} frustumCulled={false}>
        <planeGeometry args={[1, 1]} />
        <shaderMaterial
          ref={tailMatRef}
          vertexShader={quadVert}
          fragmentShader={energyTailFrag}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          toneMapped={false}
          uniforms={tailUniforms}
        />
      </mesh>
      <group ref={orbGroup}>
        <mesh>
          <planeGeometry args={[setup.quadSize, setup.quadSize]} />
          <shaderMaterial
            ref={orbMatRef}
            vertexShader={quadVert}
            fragmentShader={electroBallFrag}
            transparent
            depthWrite={false}
            toneMapped={false}
            uniforms={orbUniforms}
          />
        </mesh>
        {tendrilGeometries.map((geom, idx) => (
          <mesh
            key={idx}
            ref={(el) => {
              tendrilRefs.current[idx] = el;
            }}
            geometry={geom}
            visible={idx === 0}
            frustumCulled={false}
          >
            <shaderMaterial
              ref={(el) => {
                tendrilMats.current[idx] = el;
              }}
              vertexShader={tendrilVert}
              fragmentShader={tendrilFrag}
              transparent
              depthWrite={false}
              toneMapped={false}
              uniforms={tendrilUniformsList[idx]}
            />
          </mesh>
        ))}
      </group>
    </group>
  );
}

export interface PikachuElectricCanvasOverlayProps {
  trigger: number;
  playing: boolean;
  pokemonId?: number;
  onDone: () => void;
  onWebGLUnavailable?: () => void;
}

export const PikachuElectricCanvasOverlay: React.FC<PikachuElectricCanvasOverlayProps> = ({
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
        <PikachuElectricAttack
          trigger={trigger}
          playing={playing}
          pokemonId={pokemonId}
          onDone={onDone}
        />
        {!softwareGl && (
          <EffectComposer multisampling={0}>
            <Bloom
              mipmapBlur
              levels={4}
              intensity={0.54}
              luminanceThreshold={0.98}
              luminanceSmoothing={0.25}
            />
          </EffectComposer>
        )}
      </Canvas>
    </div>
  );
};
