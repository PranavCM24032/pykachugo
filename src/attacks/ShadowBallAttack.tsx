import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import * as THREE from 'three';
import { getSafeOverlayDpr, isSoftwareWebGl } from '../utils/webglCapabilities';
import { AttackClock, getResponsivePointRatio } from './AttackClock';
import { AttackPokemonSprite } from './AttackPokemonSprite';
import { computeThreeCastOrigin, usePokemonAttackMetrics } from './pokemonSpriteTexture';

const CHARGE_TIME = 0.16;
const FLIGHT_END = 0.42;
const DURATION = 0.94;
const clamp01 = (x: number) => Math.min(Math.max(x, 0), 1);

const quadVert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/* ---------------- Dark Purple Shadow Ball Shader (Dark Cloudy Violet Shell + Bright Center Glow + Orbiting Ink Ribbons) ---------------- */
const shadowOrbFrag = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime, uCharge, uFlight, uImpactAge, uFade, uSeed;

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

  float fbm(vec2 p) {
    float v = 0.0;
    v += 0.54 * noise2(p);
    v += 0.28 * noise2(p * 2.17 + vec2(9.2, 4.7));
    v += 0.18 * noise2(p * 4.35 + vec2(3.1, 15.8));
    return v;
  }

  void main() {
    if (uFade <= 0.005) discard;

    vec2 p = (vUv - 0.5) * 2.6;
    float r = length(p);
    if (r > 1.3) discard;

    float sphereR = 0.72;
    float rs = r / sphereR;
    float ang = atan(p.y, p.x);

    // Smooth dark-purple misty sphere with swirling internal currents
    float swirlA = ang + uTime * 3.8 - rs * 2.4 + uSeed;
    float swirlB = ang - uTime * 2.6 + rs * 3.1 - uSeed * 0.7;
    vec2 flowUv = vec2(cos(swirlA), sin(swirlA)) * rs * 1.9 + vec2(uTime * 0.9, -uTime * 0.7);
    float cloud = fbm(flowUv);
    float darkFold = fbm(vec2(cos(swirlB), sin(swirlB)) * (1.2 + rs * 2.2) - uTime * 1.3);

    // Edge distortion from wispy black-purple shadow flames licking off the sphere
    float flameWave = (fbm(vec2(ang * 2.8 + uTime * 3.2, rs * 2.4 - uTime * 2.1) + uSeed) - 0.5) * 0.12;
    float insideBall = 1.0 - smoothstep(0.92, 1.03, rs + flameWave);

    // Rich dark purple palette + glowing magenta-white center singularity
    vec3 blackInk = vec3(0.018, 0.004, 0.038);
    vec3 darkShadowPurple = vec3(0.16, 0.025, 0.34);
    vec3 deepViolet = vec3(0.38, 0.07, 0.74);
    vec3 neonMagenta = vec3(0.95, 0.24, 1.24);
    vec3 coreWhiteGlow = vec3(1.68, 1.22, 1.92);

    // Base sphere: deep dark purple towards outer rim, moody cloudy swirls inside
    float shellDepth = smoothstep(0.18, 0.92, rs);
    vec3 sphereCol = mix(deepViolet, darkShadowPurple, shellDepth * 0.85);
    sphereCol = mix(sphereCol, blackInk, smoothstep(0.46, 0.82, darkFold) * smoothstep(0.24, 0.86, rs) * 0.82);
    sphereCol += neonMagenta * smoothstep(0.55, 0.92, cloud) * (1.0 - shellDepth * 0.55) * 0.45;

    // Signature dark smoky tendrils curling across the face of the sphere (like anime Gengar Shadow Ball)
    float wispBand1 = sin(ang * 3.0 - rs * 5.2 + uTime * 5.5 + cloud * 4.2);
    float wispBand2 = sin(ang * 2.0 + rs * 4.4 - uTime * 4.2 + darkFold * 3.5);
    float darkRibbon = smoothstep(0.38, 0.88, wispBand1) * smoothstep(0.18, 0.42, rs) * (1.0 - smoothstep(0.84, 1.04, rs));
    float darkRibbon2 = smoothstep(0.48, 0.92, wispBand2) * smoothstep(0.24, 0.55, rs) * (1.0 - smoothstep(0.88, 1.05, rs));
    sphereCol = mix(sphereCol, blackInk, clamp(darkRibbon * 0.88 + darkRibbon2 * 0.72, 0.0, 0.92));

    // Bright glowing center core (matching user request + Gengar Shadow Ball center glow!)
    float pulse = 0.92 + 0.08 * sin(uTime * 22.0);
    float centerGlow = exp(-pow(rs / (0.31 * pulse), 2.0));
    float innerHalo = exp(-pow(rs / 0.54, 2.0)) * 0.75;
    float sparkDots = smoothstep(0.82, 0.96, noise2(vec2(ang * 7.0 + uTime * 3.0, rs * 10.0))) * smoothstep(0.16, 0.52, rs) * (1.0 - smoothstep(0.52, 0.84, rs));

    sphereCol = mix(sphereCol, neonMagenta, clamp(innerHalo * (0.65 + 0.25 * uFlight), 0.0, 0.88));
    sphereCol = mix(sphereCol, coreWhiteGlow, clamp(centerGlow * (0.95 + 0.25 * uCharge), 0.0, 1.0));
    sphereCol += vec3(1.35, 0.85, 1.55) * sparkDots * 0.55;

    // Translucent neon-purple outer halo ring (as seen in Let's Go Gengar Shadow Ball)
    float rimLine = exp(-pow((rs - 0.95) * 14.0, 2.0));
    float auraSoft = exp(-pow(max(rs - 0.90, 0.0) * 4.2, 2.0)) * (1.0 - smoothstep(0.95, 1.32, rs));
    float rimFlutter = 0.65 + 0.35 * sin(ang * 4.0 + uTime * 9.0 + cloud * 3.0);
    sphereCol += neonMagenta * rimLine * 1.05 * rimFlutter;

    // On impact transition, bloom the center into a bright magenta-white detonation
    float burstMix = uImpactAge >= 0.0 ? clamp(1.0 - uImpactAge / 0.16, 0.0, 1.0) : 0.0;
    sphereCol += vec3(1.35, 0.65, 1.55) * burstMix * exp(-rs * rs * 1.8) * 0.75;

    vec3 outerCol = mix(darkShadowPurple * 0.6, neonMagenta * 0.95, clamp(rimFlutter, 0.0, 1.0)) * auraSoft * 0.85;
    vec3 finalCol = mix(outerCol, sphereCol, insideBall);
    if (insideBall < 0.98) {
      finalCol += outerCol * (1.0 - insideBall * 0.4);
    }

    float ballAlpha = insideBall * (0.90 + 0.10 * max(centerGlow, rimLine));
    float finalAlpha = clamp(max(ballAlpha, auraSoft * 0.76), 0.0, 1.0) * uFade;
    gl_FragColor = vec4(finalCol, finalAlpha);
  }
`;

/* ---------------- Organic Flowing Dark-Purple Ink Tendrils (Curly Smoke Wisps, NOT Zigzag Lightning) ---------------- */
const inkWispFrag = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime, uAlpha, uDarkLayer;

  void main() {
    if (uAlpha <= 0.005) discard;

    // vUv.x = 0 at orb root, 1 at tapered curling tip
    float x = vUv.x;
    float sway = sin(x * 8.5 - uTime * 14.0) * 0.22 * x;
    float d = abs((vUv.y - 0.5) * 2.0 - sway);

    // Bulbous organic flame-tongue profile that swells slightly before tapering to a fine tip
    float shapeWidth = (0.34 + 0.58 * sin(min(1.0, x * 1.1) * 3.14159)) * (1.0 - pow(x, 1.75) * 0.85);
    float nd = d / max(0.08, shapeWidth);
    if (nd > 1.0) discard;

    float coreMask = 1.0 - smoothstep(0.32, 0.74, nd);
    float edgeMask = 1.0 - smoothstep(0.68, 1.0, nd);
    float endFade = smoothstep(0.0, 0.08, x) * smoothstep(1.0, 0.72, x);

    if (uDarkLayer > 0.5) {
      // Deep black-violet smoky ink ribbon with glowing dark-magenta rim
      vec3 inkCore = vec3(0.015, 0.003, 0.035);
      vec3 purpleEdge = vec3(0.62, 0.14, 1.02);
      vec3 col = mix(purpleEdge, inkCore, coreMask);
      float a = clamp(max(coreMask * 0.96, edgeMask * 0.75), 0.0, 1.0) * endFade * uAlpha;
      gl_FragColor = vec4(col, a);
    } else {
      // Translucent violet shadow plasma ribbon trailing behind
      vec3 violetOuter = vec3(0.45, 0.08, 0.85);
      vec3 magentaInner = vec3(1.05, 0.35, 1.32);
      vec3 col = mix(violetOuter, magentaInner, coreMask);
      float a = edgeMask * 0.72 * endFade * uAlpha;
      gl_FragColor = vec4(col, a);
    }
  }
`;

/* ---------------- Curved Shadow Ribbon Wake Shader ---------------- */
const shadowRibbonTrailFrag = /* glsl */ `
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
    return mix(
      mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x),
      mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  void main() {
    if (uAlpha <= 0.005) discard;

    float x = vUv.x;
    float taper = pow(clamp(x, 0.0, 1.0), 0.65);
    float halfW = mix(0.03, 0.44, taper);

    // Sinous, ghostly curve (smooth ink streams, not electric saw-waves)
    float flow = uTime * 11.0;
    float sway = sin(x * 7.5 - flow + uSeed) * 0.16 * (1.0 - x * 0.5);
    float dy = (vUv.y - 0.5) * 2.0 - sway;
    float d = abs(dy) / max(0.01, halfW);
    if (d > 1.25) discard;

    float smoke = noise2(vec2(x * 5.2 - uTime * 7.0, dy * 3.0 + uSeed));
    float blackStreak = exp(-pow(d / 0.36, 2.0)) * (0.72 + 0.28 * smoke);
    float purpleMist = exp(-pow(d / 0.90, 1.6)) * (0.48 + 0.52 * smoke);
    float ribbonEdge = exp(-pow(abs(abs(dy) - halfW * 0.58) / 0.09, 2.0)) * smoothstep(0.25, 0.85, smoke);

    float env = smoothstep(0.0, 0.65, x) * smoothstep(1.0, 0.84, x);
    vec3 col = mix(vec3(0.32, 0.04, 0.62), vec3(0.92, 0.24, 1.18), clamp(ribbonEdge + purpleMist * 0.35, 0.0, 1.0));
    col = mix(col, vec3(0.015, 0.003, 0.035), clamp(blackStreak * 0.9, 0.0, 0.9));

    float alpha = clamp((blackStreak * 0.88 + purpleMist * 0.62 + ribbonEdge * 0.72) * env, 0.0, 1.0) * uAlpha;
    if (alpha <= 0.005) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

/* ---------------- Impact Magenta-White Detonation Shader (Matching Reference Bottom Frame!) ---------------- */
const impactDetonationFrag = /* glsl */ `
  varying vec2 vUv;
  uniform float uImpactAge, uSeed;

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
    float t = uImpactAge;
    if (t < 0.0 || t > 0.54) discard;

    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    float ang = atan(p.y, p.x);

    float expand = 1.0 - exp(-t * 14.0);
    float fade = 1.0 - smoothstep(0.18, 0.52, t);

    // Jagged radial plasma explosion petals like the Machamp hit frame in image_f33b5648.png
    float petals = noise2(vec2(ang * 4.5 + uSeed, r * 4.0 - t * 6.0));
    float burstR = (0.28 + expand * 0.62) * (0.82 + 0.34 * petals);
    float coreSphere = 1.0 - smoothstep(burstR * 0.55, burstR, r);
    float hotCenter = exp(-pow(r / (0.24 + expand * 0.22), 2.0)) * (1.0 - smoothstep(0.08, 0.38, t));

    // Outer dark-purple splatter rim + dark ink ring expanding outward
    float ringR = 0.22 + t * 1.52;
    float darkRing = exp(-pow((r - ringR * 0.92) / 0.065, 2.0)) * exp(-t * 5.2);
    float violetRing = exp(-pow((r - ringR) / 0.085, 2.0)) * exp(-t * 5.8);

    vec3 deepPurple = vec3(0.32, 0.04, 0.64);
    vec3 brightPinkPurple = vec3(1.18, 0.38, 1.42);
    vec3 whiteCore = vec3(1.88, 1.62, 1.98);
    vec3 darkInk = vec3(0.03, 0.005, 0.06);

    vec3 col = mix(deepPurple, brightPinkPurple, coreSphere);
    col = mix(col, whiteCore, clamp(hotCenter * 1.15, 0.0, 1.0));
    col += brightPinkPurple * violetRing * 0.95;
    col = mix(col, darkInk, clamp(darkRing * 0.55, 0.0, 0.55));

    float alpha = clamp(coreSphere * 0.88 + hotCenter * 0.92 + violetRing * 0.72 + darkRing * 0.45, 0.0, 1.0) * fade;
    if (alpha <= 0.005) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

/* ---------------- Swirling Shadow Dust & Magenta Explosion Shards ---------------- */
const shadowParticlesVert = /* glsl */ `
  attribute vec2 aVel;
  attribute float aBirth;
  attribute float aLife;
  attribute float aSize;
  attribute float aKind; // 0 = magenta splatter chunk, 1 = dark violet shadow wisp, 2 = crisp white-lavender speck
  attribute float aRot;
  uniform float uTime, uPx;
  varying float vFade;
  varying float vKind;
  varying float vRot;

  void main() {
    float age = uTime - aBirth;
    float k = age / aLife;
    vFade = (age < 0.0 || k > 1.0) ? 0.0 : pow(1.0 - k, 1.2);
    vKind = aKind;
    vRot = aRot + age * 6.0;

    vec3 p = position;
    float a = max(age, 0.0);
    p.xy += aVel * (1.0 - exp(-3.4 * a)) / 3.4;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = aSize * uPx * (0.45 + 0.55 * vFade);
  }
`;

const shadowParticlesFrag = /* glsl */ `
  varying float vFade;
  varying float vKind;
  varying float vRot;

  void main() {
    if (vFade <= 0.005) discard;
    vec2 p = (gl_PointCoord - 0.5) * 2.0;
    float c = cos(vRot);
    float s = sin(vRot);
    vec2 q = mat2(c, -s, s, c) * p;

    if (vKind < 0.5) {
      // Irregular jagged magenta/purple splatter fleck (like impact burst in reference)
      float shape = abs(q.x) * 1.15 + abs(q.y) * 0.85;
      if (shape > 0.95) discard;
      float edge = smoothstep(0.95, 0.35, shape);
      vec3 col = mix(vec3(0.75, 0.14, 1.08), vec3(1.42, 0.55, 1.55), edge);
      gl_FragColor = vec4(col, edge * vFade * 0.92);
    } else if (vKind < 1.5) {
      // Dark shadow orb with subtle purple rim
      float d = length(p);
      if (d > 1.0) discard;
      float a = smoothstep(1.0, 0.15, d);
      float rim = exp(-pow((d - 0.68) * 4.5, 2.0));
      vec3 col = mix(vec3(0.02, 0.004, 0.045), vec3(0.82, 0.22, 1.12), rim * 0.8);
      gl_FragColor = vec4(col, a * vFade * 0.90);
    } else {
      // Crisp floating lavender/white energy dust
      float d = length(p);
      if (d > 1.0) discard;
      float a = smoothstep(1.0, 0.0, d);
      a *= a;
      vec3 col = mix(vec3(0.95, 0.45, 1.35), vec3(1.75, 1.55, 1.95), a);
      gl_FragColor = vec4(col, a * vFade);
    }
  }
`;

interface Point2D {
  x: number;
  y: number;
}

function appendMiteredRibbon(
  pts: Point2D[],
  maxHalfWidth: number,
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
      const tx = pts[i + 1].x - pts[i - 1].x;
      const ty = pts[i + 1].y - pts[i - 1].y;
      const l = Math.hypot(tx, ty) || 1;
      nx = -ty / l;
      ny = tx / l;
    }

    const along = i / (n - 1);
    const w = maxHalfWidth;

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

/* Smooth curling shadow tendrils instead of jagged electric lightning */
function buildOrganicShadowWispGeometry(ballRadius: number, darkLayer: boolean): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const wispCount = darkLayer ? 5 : 4;
  for (let i = 0; i < wispCount; i++) {
    const baseAng = (i / wispCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
    const curlDir = i % 2 === 0 ? 1 : -1;
    const segs = 12;
    const pts: Point2D[] = [];
    const startR = ballRadius * (darkLayer ? 0.45 : 0.62);
    const reach = ballRadius * (darkLayer ? 1.55 + Math.random() * 0.35 : 1.45 + Math.random() * 0.3);

    for (let s = 0; s <= segs; s++) {
      const f = s / segs;
      const r = THREE.MathUtils.lerp(startR, reach, f);
      // Smooth S-curl spiral like Gengar's anime Shadow Ball tendrils!
      const ang =
        baseAng +
        curlDir * (0.48 * Math.sin(f * Math.PI * 1.15) + 0.22 * f * f);
      pts.push({
        x: Math.cos(ang) * r,
        y: Math.sin(ang) * r,
      });
    }

    appendMiteredRibbon(
      pts,
      ballRadius * (darkLayer ? 0.14 : 0.19),
      darkLayer ? 0.045 : 0.032,
      positions,
      uvs,
      indices
    );
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(indices);
  return g;
}

function sampleCurvedFlight(
  p0: THREE.Vector2,
  ctrl: THREE.Vector2,
  p2: THREE.Vector2,
  t: number
): { x: number; y: number; angle: number } {
  const omt = 1 - t;
  const x = omt * omt * p0.x + 2 * omt * t * ctrl.x + t * t * p2.x;
  const y = omt * omt * p0.y + 2 * omt * t * ctrl.y + t * t * p2.y;
  const dx = 2 * omt * (ctrl.x - p0.x) + 2 * t * (p2.x - ctrl.x);
  const dy = 2 * omt * (ctrl.y - p0.y) + 2 * t * (p2.y - ctrl.y);
  return { x, y, angle: Math.atan2(dy, dx) };
}

interface ShadowParticlesProps {
  startPos: THREE.Vector2;
  ctrlPos: THREE.Vector2;
  targetPos: THREE.Vector2;
  unit: number;
  trigger: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}

function ShadowParticles({
  startPos,
  ctrlPos,
  targetPos,
  unit,
  trigger,
  timeRef,
}: ShadowParticlesProps) {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const { gl, size: canvasSize } = useThree();
  const count = 48;

  const seeds = useMemo(() => {
    void trigger;
    return Array.from({ length: count }, (_, i) => {
      const isChargeOrbit = i < 12;
      const isTrailMote = i >= 12 && i < 26;
      return {
        isChargeOrbit,
        isTrailMote,
        frac: isTrailMote ? (i - 12) / 14 : 0,
        ang: Math.random() * Math.PI * 2,
        orbitR: 0.08 + Math.random() * 0.14,
        burstSpd: 0.34 + Math.random() * 0.68,
        latJitter: (Math.random() - 0.5) * 0.16,
        life: isChargeOrbit
          ? 0.24 + Math.random() * 0.14
          : isTrailMote
            ? 0.24 + Math.random() * 0.22
            : 0.32 + Math.random() * 0.28,
        size: isChargeOrbit
          ? 4.5 + Math.random() * 5
          : isTrailMote
            ? 5.5 + Math.random() * 7
            : 7.5 + Math.random() * 10,
        kind: isChargeOrbit ? 2 : isTrailMote ? (i % 2 === 0 ? 1 : 2) : i % 3 === 0 ? 1 : 0,
        rot: Math.random() * Math.PI * 2,
      };
    });
  }, [trigger]);

  const geometry = useMemo(() => {
    const pos = new Float32Array(count * 3);
    const vel = new Float32Array(count * 2);
    const birth = new Float32Array(count);
    const life = new Float32Array(count);
    const size = new Float32Array(count);
    const kind = new Float32Array(count);
    const rot = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      const s = seeds[i];
      if (s.isChargeOrbit) {
        // Swirling motes pulling inward toward charging orb
        pos[i * 3] = startPos.x + Math.cos(s.ang) * s.orbitR * unit;
        pos[i * 3 + 1] = startPos.y + Math.sin(s.ang) * s.orbitR * unit;
        pos[i * 3 + 2] = 0.23;
        vel[i * 2] = -Math.cos(s.ang) * 0.24 * unit;
        vel[i * 2 + 1] = -Math.sin(s.ang) * 0.24 * unit;
        birth[i] = 0.01 + Math.random() * 0.09;
      } else if (s.isTrailMote) {
        const pt = sampleCurvedFlight(startPos, ctrlPos, targetPos, s.frac);
        const perpX = -Math.sin(pt.angle);
        const perpY = Math.cos(pt.angle);
        pos[i * 3] = pt.x + perpX * s.latJitter * unit;
        pos[i * 3 + 1] = pt.y + perpY * s.latJitter * unit;
        pos[i * 3 + 2] = 0.21;
        vel[i * 2] = (-Math.cos(pt.angle) * 0.14 + perpX * s.latJitter) * unit;
        vel[i * 2 + 1] = (-Math.sin(pt.angle) * 0.14 + perpY * s.latJitter) * unit;
        birth[i] = CHARGE_TIME + s.frac * (FLIGHT_END - CHARGE_TIME);
      } else {
        // Radial magenta & dark-violet impact splatter chunks
        pos[i * 3] = targetPos.x + Math.cos(s.ang) * 0.04 * unit;
        pos[i * 3 + 1] = targetPos.y + Math.sin(s.ang) * 0.04 * unit;
        pos[i * 3 + 2] = 0.26;
        vel[i * 2] = Math.cos(s.ang) * s.burstSpd * unit;
        vel[i * 2 + 1] = Math.sin(s.ang) * s.burstSpd * unit;
        birth[i] = FLIGHT_END + Math.random() * 0.03;
      }
      life[i] = s.life;
      size[i] = s.size;
      kind[i] = s.kind;
      rot[i] = s.rot;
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
  }, [seeds, startPos, ctrlPos, targetPos, unit]);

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
        vertexShader={shadowParticlesVert}
        fragmentShader={shadowParticlesFrag}
        transparent
        depthWrite={false}
        toneMapped={false}
        uniforms={uniforms}
      />
    </points>
  );
}

/* ---------------- Main Shadow Ball Attack ---------------- */
export interface ShadowBallAttackProps {
  trigger?: number;
  playing?: boolean;
  pokemonId?: number;
  onDone?: () => void;
}

export default function ShadowBallAttack({
  trigger = 0,
  playing = true,
  pokemonId,
  onDone,
}: ShadowBallAttackProps) {
  const { viewport } = useThree();
  const { width, height } = viewport;
  const unit = Math.min(width, height);
  const group = useRef<THREE.Group | null>(null);
  const orbGroup = useRef<THREE.Group | null>(null);
  const wispRotRef = useRef<THREE.Group | null>(null);
  const trailMeshRef = useRef<THREE.Mesh | null>(null);
  const detonationMeshRef = useRef<THREE.Mesh | null>(null);
  const orbMatRef = useRef<THREE.ShaderMaterial | null>(null);
  const trailMatRef = useRef<THREE.ShaderMaterial | null>(null);
  const detonationMatRef = useRef<THREE.ShaderMaterial | null>(null);
  const darkWispMatRef = useRef<THREE.ShaderMaterial | null>(null);
  const glowWispMatRef = useRef<THREE.ShaderMaterial | null>(null);
  const timeRef = useRef({ t: -1 });
  const lastTriggerRef = useRef<number | null>(null);
  const lastAngleRef = useRef<number | null>(null);
  const startedFrameRef = useRef(false);
  const doneRef = useRef(false);
  const lastNowRef = useRef(0);

  const setupNorm = useMemo(() => {
    void trigger;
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

    const curveSign = Math.random() < 0.5 ? 1 : -1;
    const startR = 0.31 + Math.random() * 0.08;
    const targetR = 0.14 + Math.random() * 0.12;

    return {
      startNx: -Math.cos(ang) * startR,
      startNy: -Math.sin(ang) * startR,
      targetNx: Math.cos(ang) * targetR + (Math.random() - 0.5) * 0.06,
      targetNy: Math.sin(ang) * targetR + (Math.random() - 0.5) * 0.06,
      curveSign,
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
    const midX = (startPos.x + targetPos.x) * 0.5;
    const midY = (startPos.y + targetPos.y) * 0.5;
    const dx = targetPos.x - startPos.x;
    const dy = targetPos.y - startPos.y;
    const dist = Math.hypot(dx, dy) || unit * 0.5;
    const perpX = -dy / dist;
    const perpY = dx / dist;
    const arcOffset = dist * 0.28 * setupNorm.curveSign;
    const ctrlPos = new THREE.Vector2(midX + perpX * arcOffset, midY + perpY * arcOffset);

    const quadSize = unit * 0.54;
    const ballRadius = quadSize * 0.285;
    const trailMaxLen = Math.max(unit * 0.56, dist * 0.82);
    const trailWidth = quadSize * 0.72;

    const launchDx = ctrlPos.x - startPos.x;
    const launchDy = ctrlPos.y - startPos.y;
    const launchLen = Math.hypot(launchDx, launchDy) || 1;

    return {
      startPos,
      ctrlPos,
      targetPos,
      launchDirX: launchDx / launchLen,
      launchDirY: launchDy / launchLen,
      quadSize,
      ballRadius,
      trailMaxLen,
      trailWidth,
      curveSign: setupNorm.curveSign,
      seed: setupNorm.seed,
    };
  }, [setupNorm, width, height, unit]);

  const darkWispGeom = useMemo(() => {
    void trigger;
    return buildOrganicShadowWispGeometry(setup.ballRadius, true);
  }, [setup.ballRadius, trigger]);

  const glowWispGeom = useMemo(() => {
    void trigger;
    return buildOrganicShadowWispGeometry(setup.ballRadius, false);
  }, [setup.ballRadius, trigger]);

  useEffect(() => {
    return () => {
      darkWispGeom.dispose();
      glowWispGeom.dispose();
    };
  }, [darkWispGeom, glowWispGeom]);

  const orbUniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uCharge: { value: 0 },
      uFlight: { value: 0 },
      uImpactAge: { value: -1 },
      uFade: { value: 0 },
      uSeed: { value: setup.seed },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const trailUniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uAlpha: { value: 0 },
      uSeed: { value: setup.seed },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const detonationUniforms = useMemo(
    () => ({
      uImpactAge: { value: -1 },
      uSeed: { value: setup.seed },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const darkWispUniforms = useMemo(
    () => ({ uTime: { value: 0 }, uAlpha: { value: 0 }, uDarkLayer: { value: 1 } }),
    []
  );

  const glowWispUniforms = useMemo(
    () => ({ uTime: { value: 0 }, uAlpha: { value: 0 }, uDarkLayer: { value: 0 } }),
    []
  );

  useLayoutEffect(() => {
    orbUniforms.uSeed.value = setup.seed;
    trailUniforms.uSeed.value = setup.seed;
    detonationUniforms.uSeed.value = setup.seed;
  }, [setup.seed, orbUniforms, trailUniforms, detonationUniforms]);

  useLayoutEffect(() => {
    if (!playing || trigger <= 0) {
      lastTriggerRef.current = null;
      timeRef.current.t = -1;
      startedFrameRef.current = false;
      doneRef.current = false;
      lastNowRef.current = 0;
      if (group.current) group.current.visible = false;
      if (orbMatRef.current) orbMatRef.current.uniforms.uFade.value = 0;
      if (trailMatRef.current) trailMatRef.current.uniforms.uAlpha.value = 0;
      if (detonationMatRef.current) detonationMatRef.current.uniforms.uImpactAge.value = -1;
      if (darkWispMatRef.current) darkWispMatRef.current.uniforms.uAlpha.value = 0;
      if (glowWispMatRef.current) glowWispMatRef.current.uniforms.uAlpha.value = 0;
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
  const facingRight = setup.targetPos.x >= setup.startPos.x;
  const orbStartPos = useMemo(() => {
    const origin = computeThreeCastOrigin(
      setup.startPos.x,
      setup.startPos.y,
      pokeSize,
      facingRight,
      pokeMetrics,
      setup.launchDirX,
      setup.launchDirY,
      true
    );
    return new THREE.Vector2(origin.x, origin.y);
  }, [
    setup.startPos.x,
    setup.startPos.y,
    pokeSize,
    facingRight,
    pokeMetrics,
    setup.launchDirX,
    setup.launchDirY,
  ]);

  useFrame(() => {
    const t = timeRef.current.t;
    if (!playing || t < 0 || t >= DURATION) {
      if (orbMatRef.current) orbMatRef.current.uniforms.uFade.value = 0;
      if (trailMatRef.current) trailMatRef.current.uniforms.uAlpha.value = 0;
      if (detonationMatRef.current) detonationMatRef.current.uniforms.uImpactAge.value = -1;
      if (darkWispMatRef.current) darkWispMatRef.current.uniforms.uAlpha.value = 0;
      if (glowWispMatRef.current) glowWispMatRef.current.uniforms.uAlpha.value = 0;
      return;
    }

    const charge = clamp01(t / CHARGE_TIME);
    const flight = clamp01((t - CHARGE_TIME) / (FLIGHT_END - CHARGE_TIME));
    const impactAge = t - FLIGHT_END;

    let px = orbStartPos.x;
    let py = orbStartPos.y;
    let moveAngle = Math.atan2(
      setup.ctrlPos.y - orbStartPos.y,
      setup.ctrlPos.x - orbStartPos.x
    );
    let scale = 0.25 + 0.58 * (1 - Math.pow(1 - charge, 2));

    if (t > CHARGE_TIME && t <= FLIGHT_END) {
      const easedFlight = flight * flight * (1.25 - 0.25 * flight);
      const sample = sampleCurvedFlight(
        orbStartPos,
        setup.ctrlPos,
        setup.targetPos,
        clamp01(easedFlight)
      );
      px = sample.x;
      py = sample.y;
      moveAngle = sample.angle;
      scale = THREE.MathUtils.lerp(0.83, 1.06, flight);
    } else if (t > FLIGHT_END) {
      px = setup.targetPos.x;
      py = setup.targetPos.y;
      scale = 1.06 + Math.min(0.24, impactAge * 1.4);
    }

    const orbFade =
      t < 0.05
        ? t / 0.05
        : impactAge >= 0
          ? 1.0 - clamp01(impactAge / 0.14)
          : 1.0;

    if (orbGroup.current) {
      orbGroup.current.position.set(px, py, 0.22);
      orbGroup.current.scale.set(scale, scale, 1);
      orbGroup.current.visible = orbFade > 0.005;
    }

    if (wispRotRef.current) {
      wispRotRef.current.rotation.z = t * 4.2 * setup.curveSign;
    }

    if (darkWispMatRef.current) {
      darkWispMatRef.current.uniforms.uTime.value = t;
      darkWispMatRef.current.uniforms.uAlpha.value = orbFade * (0.65 + 0.35 * charge);
    }
    if (glowWispMatRef.current) {
      glowWispMatRef.current.uniforms.uTime.value = t;
      glowWispMatRef.current.uniforms.uAlpha.value = orbFade * (0.55 + 0.45 * flight);
    }

    if (orbMatRef.current) {
      orbMatRef.current.uniforms.uTime.value = t;
      orbMatRef.current.uniforms.uCharge.value = charge;
      orbMatRef.current.uniforms.uFlight.value = flight;
      orbMatRef.current.uniforms.uImpactAge.value = impactAge;
      orbMatRef.current.uniforms.uFade.value = orbFade;
    }

    if (trailMeshRef.current && trailMatRef.current) {
      const trailShow = t > CHARGE_TIME ? 1.0 : 0.0;
      const tailLen = setup.trailMaxLen * Math.sin(Math.min(1, flight * 1.25) * Math.PI * 0.5);
      const trailFade =
        trailShow *
        clamp01(flight * 4.0) *
        (1.0 - clamp01(Math.max(0, impactAge) / 0.18));
      const dirX = Math.cos(moveAngle);
      const dirY = Math.sin(moveAngle);
      const centerDist = tailLen * 0.5 - setup.ballRadius * scale * 0.2;

      trailMeshRef.current.position.set(px - dirX * centerDist, py - dirY * centerDist, 0.18);
      trailMeshRef.current.rotation.set(0, 0, moveAngle);
      trailMeshRef.current.scale.set(Math.max(0.01, tailLen), setup.trailWidth * scale, 1);
      trailMeshRef.current.visible = trailFade > 0.005;

      trailMatRef.current.uniforms.uTime.value = t;
      trailMatRef.current.uniforms.uAlpha.value = trailFade;
    }

    if (detonationMeshRef.current && detonationMatRef.current) {
      detonationMeshRef.current.position.set(setup.targetPos.x, setup.targetPos.y, 0.24);
      detonationMeshRef.current.visible = impactAge >= 0 && impactAge <= 0.54;
      detonationMatRef.current.uniforms.uImpactAge.value = impactAge;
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
        castDirX={setup.launchDirX}
        castDirY={setup.launchDirY}
        castPeakFrac={0.18}
        facingRight={facingRight}
      />
      <ShadowParticles
        startPos={orbStartPos}
        ctrlPos={setup.ctrlPos}
        targetPos={setup.targetPos}
        unit={unit}
        trigger={trigger}
        timeRef={timeRef}
      />
      <mesh ref={detonationMeshRef} visible={false} frustumCulled={false}>
        <planeGeometry args={[unit * 1.15, unit * 1.15]} />
        <shaderMaterial
          ref={detonationMatRef}
          vertexShader={quadVert}
          fragmentShader={impactDetonationFrag}
          transparent
          depthWrite={false}
          toneMapped={false}
          uniforms={detonationUniforms}
        />
      </mesh>
      <mesh ref={trailMeshRef} visible={false} frustumCulled={false}>
        <planeGeometry args={[1, 1]} />
        <shaderMaterial
          ref={trailMatRef}
          vertexShader={quadVert}
          fragmentShader={shadowRibbonTrailFrag}
          transparent
          depthWrite={false}
          toneMapped={false}
          uniforms={trailUniforms}
        />
      </mesh>
      <group ref={orbGroup}>
        <mesh>
          <planeGeometry args={[setup.quadSize, setup.quadSize]} />
          <shaderMaterial
            ref={orbMatRef}
            vertexShader={quadVert}
            fragmentShader={shadowOrbFrag}
            transparent
            depthWrite={false}
            toneMapped={false}
            uniforms={orbUniforms}
          />
        </mesh>
        <group ref={wispRotRef}>
          <mesh geometry={glowWispGeom} frustumCulled={false}>
            <shaderMaterial
              ref={glowWispMatRef}
              vertexShader={quadVert}
              fragmentShader={inkWispFrag}
              transparent
              depthWrite={false}
              toneMapped={false}
              uniforms={glowWispUniforms}
            />
          </mesh>
          <mesh geometry={darkWispGeom} frustumCulled={false}>
            <shaderMaterial
              ref={darkWispMatRef}
              vertexShader={quadVert}
              fragmentShader={inkWispFrag}
              transparent
              depthWrite={false}
              toneMapped={false}
              uniforms={darkWispUniforms}
            />
          </mesh>
        </group>
      </group>
    </group>
  );
}

export interface ShadowBallCanvasOverlayProps {
  trigger: number;
  playing: boolean;
  pokemonId?: number;
  onDone: () => void;
  onWebGLUnavailable?: () => void;
}

export const ShadowBallCanvasOverlay: React.FC<ShadowBallCanvasOverlayProps> = ({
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
        <ShadowBallAttack trigger={trigger} playing={playing} pokemonId={pokemonId} onDone={onDone} />
        {!softwareGl && (
          <EffectComposer multisampling={0}>
            <Bloom
              mipmapBlur
              levels={4}
              intensity={0.58}
              luminanceThreshold={0.98}
              luminanceSmoothing={0.25}
            />
          </EffectComposer>
        )}
      </Canvas>
    </div>
  );
};
