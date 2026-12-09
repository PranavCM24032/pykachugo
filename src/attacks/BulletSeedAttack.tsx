import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { AttackClock, getResponsivePointRatio } from './AttackClock';
import { getSafeOverlayDpr, isSoftwareWebGl } from '../utils/webglCapabilities';
import {
  computePokemonTextureFlipBool,
  computeThreeCastOrigin,
  KNOWN_RIGHT_FACING_POKEMON_IDS,
  preloadPokemonTexture,
  resolveEffectivePokemonId,
  usePokemonAttackMetrics,
  usePokemonAttackTexture,
} from './pokemonSpriteTexture';

/**
 * Bullet Seed (#17 Grass) — Single-Point Pokémon Seed Barrage
 * - Puzzle Pokémon (`pokemonId`) pops in at one side origin point.
 * - All glowing yellow-white / lime-emerald oval seeds fire rapidly from that
 *   single origin point in front of the Pokémon, trailing bright green energy
 *   streaks across the screen and bursting on staggered impacts.
 */
const DURATION = 1.08;
const SEED_COUNT = 22;
const clamp01 = (x: number) => Math.min(Math.max(x, 0), 1);

export function prewarmBulletSeedAssets(pokemonId?: number): Promise<void> {
  return preloadPokemonTexture(pokemonId);
}

const quadVert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/* ---------------- 1. Plain Puzzle Pokémon Sprite at Side Origin (No Glow) ---------------- */
const pokemonSpriteFrag = /* glsl */ `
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

/* ---------------- 2. Single-Point Muzzle Flash & Firing Pulse ---------------- */
const muzzleFlareFrag = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime, uActive, uSeed;

  void main() {
    if (uActive <= 0.004) discard;
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;

    float ang = atan(p.y, p.x);
    float burstSpikes = pow(max(0.0, cos(ang * 5.0 + uTime * 16.0 + uSeed)), 3.0) * 0.42
                      + pow(max(0.0, sin(ang * 7.0 - uTime * 21.0)), 4.0) * 0.32;
    float core = exp(-r * r * 11.0);
    float halo = exp(-r * r * 3.4) * (0.65 + burstSpikes);
    float ring = exp(-pow((r - fract(uTime * 5.2) * 0.78) * 9.0, 2.0)) * 0.45 * (1.0 - r);

    vec3 col = mix(vec3(0.28, 0.96, 0.34), vec3(1.0, 0.98, 0.78), clamp(core * 1.2, 0.0, 1.0));
    float alpha = clamp((core * 0.95 + halo * 0.65 + ring) * (1.0 - smoothstep(0.65, 1.0, r)), 0.0, 1.0) * uActive;
    gl_FragColor = vec4(col, alpha);
  }
`;

/* ---------------- 3. Rapid-Fire Glowing Oval Seeds + Lime Trail (1 Draw Call) ---------------- */
const seedProjectileVert = /* glsl */ `
  attribute vec2 aLocal;    // x: -1.65..0.55 along flight, y: -0.5..0.5 width
  attribute vec2 aOrigin;   // exact single side emission point
  attribute vec2 aTarget;   // staggered target point
  attribute float aDelay;
  attribute float aFlight;
  attribute float aArc;
  attribute float aSize;

  uniform float uTime;

  varying vec2 vLocal;
  varying float vProgress;
  varying float vFade;

  vec2 evalPos(float u) {
    vec2 base = mix(aOrigin, aTarget, u);
    vec2 delta = aTarget - aOrigin;
    float len = max(0.0001, length(delta));
    vec2 perp = vec2(-delta.y, delta.x) / len;
    return base + perp * (sin(u * 3.14159265) * aArc);
  }

  void main() {
    float age = uTime - aDelay;
    if (age < 0.0 || age > aFlight) {
      gl_Position = vec4(0.0, 0.0, -99.0, 1.0);
      vLocal = vec2(0.0);
      vProgress = 0.0;
      vFade = 0.0;
      return;
    }

    float u = clamp(age / aFlight, 0.0, 1.0);
    // Slight snap acceleration out of the launch point
    float eased = pow(u, 0.88);
    vec2 pos = evalPos(eased);
    vec2 ahead = evalPos(min(1.0, eased + 0.025));
    vec2 back = evalPos(max(0.0, eased - 0.025));
    vec2 dir = normalize(ahead - back);
    vec2 perp = vec2(-dir.y, dir.x);

    // Keep seeds crisp and visible from frame 1 out of the single point
    float fadeIn = smoothstep(0.0, 0.08, u);
    float fadeOut = 1.0 - smoothstep(0.88, 1.0, u);
    float stretch = mix(0.82, 1.18, u);

    vec2 worldPos = pos
      + dir * (aLocal.x * aSize * 1.45 * stretch)
      + perp * (aLocal.y * aSize * 0.92);

    vLocal = aLocal;
    vProgress = u;
    vFade = fadeIn * fadeOut;

    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 0.55, 1.0);
  }
`;

const seedProjectileFrag = /* glsl */ `
  varying vec2 vLocal;
  varying float vProgress;
  varying float vFade;

  void main() {
    if (vFade <= 0.004) discard;

    // 1. Plump oval glowing seed head (centered around x = 0.14) — Treecko Image 2 style
    vec2 headCoord = vec2((vLocal.x - 0.12) / 0.34, vLocal.y / 0.24);
    float headR = length(headCoord);
    float seedCore = 1.0 - smoothstep(0.18, 0.62, headR);
    float seedBody = 1.0 - smoothstep(0.55, 0.98, headR);
    float seedAura = exp(-headR * headR * 2.1) * 0.85;

    // 2. Fast lime-emerald beam streak tail behind seed (x < 0.12) — Oshawott Image 1 style
    float tailT = clamp((-vLocal.x + 0.12) / 1.72, 0.0, 1.0);
    float inTail = step(vLocal.x, 0.18);
    float tailWidth = mix(0.24, 0.03, pow(tailT, 0.72));
    float tailCross = exp(-pow(vLocal.y / max(0.015, tailWidth), 2.0));
    float tailAlong = (1.0 - smoothstep(0.0, 1.0, tailT)) * smoothstep(-0.08, 0.08, -vLocal.x + 0.15);
    float tailMask = inTail * tailCross * tailAlong * (0.45 + 0.55 * vProgress);

    vec3 hotCream = vec3(1.0, 0.99, 0.88);
    vec3 warmGold = vec3(0.95, 1.0, 0.36);
    vec3 brightLime = vec3(0.32, 0.96, 0.34);
    vec3 deepEmerald = vec3(0.08, 0.72, 0.28);

    vec3 seedCol = mix(brightLime, warmGold, clamp(seedBody * 0.9, 0.0, 1.0));
    seedCol = mix(seedCol, hotCream, clamp(seedCore, 0.0, 1.0));

    vec3 tailCol = mix(deepEmerald, brightLime, 1.0 - tailT * 0.65);
    tailCol = mix(tailCol, hotCream, tailCross * (1.0 - tailT) * 0.48);

    float totalAlpha = clamp(max(seedBody + seedAura * 0.72, tailMask * 0.9), 0.0, 1.0) * vFade;
    vec3 finalCol = mix(tailCol, seedCol, clamp(seedBody + seedAura * 0.5, 0.0, 1.0));

    gl_FragColor = vec4(finalCol, totalAlpha);
  }
`;

/* ---------------- 4. Staggered Seed Impact Pops & Star Flares (1 Draw Call) ---------------- */
const impactPopVert = /* glsl */ `
  attribute vec2 aTarget;
  attribute float aHitTime;
  attribute float aPopDur;
  attribute float aSize;
  attribute float aSeed;

  uniform float uTime;

  varying vec2 vUv;
  varying float vK;
  varying float vSeed;

  void main() {
    float age = uTime - aHitTime;
    if (age < 0.0 || age > aPopDur) {
      gl_Position = vec4(0.0, 0.0, -99.0, 1.0);
      vUv = vec2(0.0);
      vK = 1.0;
      vSeed = 0.0;
      return;
    }

    float k = clamp(age / aPopDur, 0.0, 1.0);
    float expand = mix(0.35, 1.35, 1.0 - pow(1.0 - k, 2.2));
    vec2 worldPos = aTarget + position.xy * aSize * expand;

    vUv = uv;
    vK = k;
    vSeed = aSeed;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 0.62, 1.0);
  }
`;

const impactPopFrag = /* glsl */ `
  varying vec2 vUv;
  varying float vK;
  varying float vSeed;

  void main() {
    float fade = 1.0 - smoothstep(0.15, 1.0, vK);
    if (fade <= 0.004) discard;

    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;

    float ang = atan(p.y, p.x) + vSeed;
    float crossFlare = exp(-abs(p.x) * 8.5) * exp(-abs(p.y) * 2.2)
                     + exp(-abs(p.y) * 8.5) * exp(-abs(p.x) * 2.2);
    float ringR = 0.22 + vK * 0.68;
    float ring = exp(-pow((r - ringR) * 11.0, 2.0)) * (1.0 - vK * 0.55);
    float core = exp(-r * r * 8.0) * (1.0 - vK * 0.7);
    float rays = 0.6 + 0.4 * sin(ang * 6.0);

    vec3 col = mix(vec3(0.24, 0.94, 0.34), vec3(1.0, 0.98, 0.76), clamp(core + crossFlare * 0.65, 0.0, 1.0));
    float alpha = clamp((core * 0.9 + crossFlare * 0.55 + ring * rays * 0.75) * fade, 0.0, 1.0);
    gl_FragColor = vec4(col, alpha);
  }
`;

/* ---------------- 5. Muzzle Leaf Wisps & Impact Splash Droplets (1 Draw Call) ---------------- */
const particleVert = /* glsl */ `
  attribute vec2 aVel;
  attribute float aBirth;
  attribute float aLife;
  attribute float aSize;
  attribute float aKind; // 0 = muzzle leaf/spark, 1 = impact spark droplet

  uniform float uTime, uPx;

  varying float vFade;
  varying float vKind;
  varying float vAngle;

  void main() {
    float age = uTime - aBirth;
    float k = age / aLife;
    if (age < 0.0 || k > 1.0) {
      gl_Position = vec4(0.0, 0.0, -99.0, 1.0);
      gl_PointSize = 0.0;
      vFade = 0.0;
      vKind = aKind;
      vAngle = 0.0;
      return;
    }

    float drag = aKind < 0.5 ? 3.2 : 4.2;
    vec3 p = position;
    p.xy += aVel * (1.0 - exp(-drag * age)) / drag;
    p.y -= (aKind < 0.5 ? 0.22 : 0.55) * age * age;

    vFade = pow(1.0 - k, 1.25);
    vKind = aKind;
    vAngle = atan(aVel.y, aVel.x);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = aSize * uPx * (0.45 + 0.55 * vFade);
  }
`;

const particleFrag = /* glsl */ `
  varying float vFade;
  varying float vKind;
  varying float vAngle;

  void main() {
    if (vFade <= 0.005) discard;
    vec2 p = (gl_PointCoord - 0.5) * 2.0;
    float c = cos(vAngle);
    float s = sin(vAngle);
    vec2 q = mat2(c, s, -s, c) * p;

    if (vKind < 0.5) {
      // Tiny emerald leaf silhouette puffing from the launch point
      float x = q.x;
      float widthAtX = max(0.06, (1.0 - x * x) * 0.44);
      float leaf = abs(q.y) / widthAtX;
      if (abs(x) > 0.95 || leaf > 1.0) discard;
      float vein = exp(-abs(q.y) * 9.0) * 0.45;
      vec3 col = mix(vec3(0.16, 0.80, 0.30), vec3(0.68, 1.0, 0.48), vein + (1.0 - leaf) * 0.35);
      gl_FragColor = vec4(col, (1.0 - smoothstep(0.65, 1.0, leaf)) * vFade * 0.92);
    } else {
      // Fast glowing gold-lime spark droplet on seed impact
      float r = length(vec2(q.x * 0.65, q.y * 1.35));
      if (r > 1.0) discard;
      float core = exp(-r * r * 3.8);
      vec3 col = mix(vec3(0.32, 0.96, 0.36), vec3(1.0, 0.98, 0.72), core);
      gl_FragColor = vec4(col, core * vFade);
    }
  }
`;

interface SeedSpec {
  originX: number;
  originY: number;
  targetX: number;
  targetY: number;
  delay: number;
  flight: number;
  arc: number;
  size: number;
  seed: number;
}

/* ---------------- Scene Subcomponents ---------------- */
function SeedCasterRig({
  pokemonId,
  pokeX,
  pokeY,
  seedStartX,
  seedStartY,
  fireAngle,
  unit,
  timeRef,
}: {
  pokemonId?: number;
  pokeX: number;
  pokeY: number;
  seedStartX: number;
  seedStartY: number;
  fireAngle: number;
  unit: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}) {
  const pokeMeshRef = useRef<THREE.Mesh | null>(null);
  const pokeMatRef = useRef<THREE.ShaderMaterial | null>(null);
  const muzzleMeshRef = useRef<THREE.Mesh | null>(null);
  const muzzleMatRef = useRef<THREE.ShaderMaterial | null>(null);

  const pokeTex = usePokemonAttackTexture(pokemonId);
  const pokeMetrics = usePokemonAttackMetrics(pokemonId);
  const sourceFacesRight =
    pokeMetrics?.sourceFacesRight ??
    KNOWN_RIGHT_FACING_POKEMON_IDS.has(resolveEffectivePokemonId(pokemonId));
  const shouldFlipTex = computePokemonTextureFlipBool(false, sourceFacesRight);

  const pokeUniforms = useMemo(
    () => ({
      uTex: { value: pokeTex },
      uHasTex: { value: pokeTex ? 1 : 0 },
      uAlpha: { value: 0 },
      uFlipX: { value: shouldFlipTex ? 1.0 : 0.0 },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const muzzleUniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uActive: { value: 0 },
      uSeed: { value: Math.random() * 10 },
    }),
    []
  );

  useEffect(() => {
    if (!pokeMatRef.current) return;
    pokeMatRef.current.uniforms.uTex.value = pokeTex;
    pokeMatRef.current.uniforms.uHasTex.value = pokeTex ? 1 : 0;
  }, [pokeTex]);

  useEffect(() => {
    if (!pokeMatRef.current) return;
    pokeMatRef.current.uniforms.uFlipX.value = shouldFlipTex ? 1.0 : 0.0;
  }, [shouldFlipTex]);

  useFrame(() => {
    const t = timeRef.current.t;
    const pokeHidden = t < 0 || t > DURATION;

    if (pokeMeshRef.current && pokeMatRef.current) {
      if (pokeHidden) {
        pokeMeshRef.current.visible = false;
      } else {
        pokeMeshRef.current.visible = true;
        const enterK = clamp01(t / 0.11);
        const enterEase = 1 - Math.pow(1 - enterK, 3);
        const exitK = clamp01((t - 0.80) / 0.24);

        const firingActive = t >= 0.08 && t <= 0.68 ? 1 : 0;
        const recoilBob = firingActive * Math.sin((t - 0.08) * 52.0) * unit * 0.014;
        const slideOffset = (1 - enterEase) * unit * 0.14 + exitK * unit * 0.10;

        pokeMeshRef.current.position.set(
          pokeX + slideOffset + Math.cos(fireAngle) * -recoilBob,
          pokeY + Math.sin(fireAngle) * -recoilBob + Math.sin(enterEase * Math.PI) * unit * 0.02,
          0.42
        );
        const baseScale = unit * 0.36;
        const popScale = THREE.MathUtils.lerp(0.65, 1.0, enterEase) * (1 - exitK * 0.18);
        pokeMeshRef.current.scale.set(baseScale * popScale, baseScale * popScale, 1);
        pokeMeshRef.current.rotation.set(
          0,
          0,
          0.08 * enterEase + recoilBob * 0.9 - exitK * 0.06
        );
        pokeMatRef.current.uniforms.uFlipX.value = shouldFlipTex ? 1.0 : 0.0;
        pokeMatRef.current.uniforms.uAlpha.value = Math.min(1, enterK * 2.4) * (1 - exitK);
      }
    }

    if (muzzleMeshRef.current && muzzleMatRef.current) {
      if (t < 0.04 || t > 0.72) {
        muzzleMeshRef.current.visible = false;
      } else {
        muzzleMeshRef.current.visible = true;
        const mIn = clamp01((t - 0.04) / 0.06);
        const mOut = 1 - clamp01((t - 0.58) / 0.14);
        const muzzleScale = unit * (0.14 + 0.03 * Math.sin(t * 58));
        muzzleMeshRef.current.position.set(seedStartX, seedStartY, 0.58);
        muzzleMeshRef.current.scale.set(muzzleScale, muzzleScale, 1);
        muzzleMatRef.current.uniforms.uTime.value = t;
        muzzleMatRef.current.uniforms.uActive.value = mIn * mOut;
      }
    }
  });

  return (
    <>
      <mesh ref={pokeMeshRef} visible={false} frustumCulled={false}>
        <planeGeometry args={[1, 1]} />
        <shaderMaterial
          ref={pokeMatRef}
          vertexShader={quadVert}
          fragmentShader={pokemonSpriteFrag}
          transparent
          depthWrite={false}
          toneMapped={false}
          uniforms={pokeUniforms}
        />
      </mesh>
      <mesh ref={muzzleMeshRef} visible={false} frustumCulled={false}>
        <planeGeometry args={[1, 1]} />
        <shaderMaterial
          ref={muzzleMatRef}
          vertexShader={quadVert}
          fragmentShader={muzzleFlareFrag}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          toneMapped={false}
          uniforms={muzzleUniforms}
        />
      </mesh>
    </>
  );
}

function SeedProjectilesMesh({
  seeds,
  timeRef,
}: {
  seeds: SeedSpec[];
  timeRef: React.MutableRefObject<{ t: number }>;
}) {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const meshRef = useRef<THREE.Mesh | null>(null);

  const geometry = useMemo(() => {
    const count = seeds.length;
    const vertsPerQuad = 4;
    const totalVerts = count * vertsPerQuad;

    const positions = new Float32Array(totalVerts * 3);
    const localAttr = new Float32Array(totalVerts * 2);
    const originAttr = new Float32Array(totalVerts * 2);
    const targetAttr = new Float32Array(totalVerts * 2);
    const delayAttr = new Float32Array(totalVerts);
    const flightAttr = new Float32Array(totalVerts);
    const arcAttr = new Float32Array(totalVerts);
    const sizeAttr = new Float32Array(totalVerts);
    const indices: number[] = [];

    const quadCorners: Array<[number, number]> = [
      [-1.65, -0.5],
      [0.55, -0.5],
      [0.55, 0.5],
      [-1.65, 0.5],
    ];

    seeds.forEach((s, qi) => {
      const baseV = qi * 4;
      for (let c = 0; c < 4; c++) {
        const vi = baseV + c;
        localAttr[vi * 2] = quadCorners[c][0];
        localAttr[vi * 2 + 1] = quadCorners[c][1];
        originAttr[vi * 2] = s.originX;
        originAttr[vi * 2 + 1] = s.originY;
        targetAttr[vi * 2] = s.targetX;
        targetAttr[vi * 2 + 1] = s.targetY;
        delayAttr[vi] = s.delay;
        flightAttr[vi] = s.flight;
        arcAttr[vi] = s.arc;
        sizeAttr[vi] = s.size;
      }
      indices.push(baseV, baseV + 1, baseV + 2, baseV, baseV + 2, baseV + 3);
    });

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    g.setAttribute('aLocal', new THREE.BufferAttribute(localAttr, 2));
    g.setAttribute('aOrigin', new THREE.BufferAttribute(originAttr, 2));
    g.setAttribute('aTarget', new THREE.BufferAttribute(targetAttr, 2));
    g.setAttribute('aDelay', new THREE.BufferAttribute(delayAttr, 1));
    g.setAttribute('aFlight', new THREE.BufferAttribute(flightAttr, 1));
    g.setAttribute('aArc', new THREE.BufferAttribute(arcAttr, 1));
    g.setAttribute('aSize', new THREE.BufferAttribute(sizeAttr, 1));
    g.setIndex(indices);
    return g;
  }, [seeds]);

  useEffect(() => {
    return () => {
      geometry.dispose();
    };
  }, [geometry]);

  const uniforms = useMemo(
    () => ({
      uTime: { value: -1 },
    }),
    []
  );

  useFrame(() => {
    if (!meshRef.current || !matRef.current) return;
    const t = timeRef.current.t;
    if (t < 0.06 || t > 0.96) {
      meshRef.current.visible = false;
      return;
    }
    meshRef.current.visible = true;
    matRef.current.uniforms.uTime.value = t;
  });

  return (
    <mesh ref={meshRef} geometry={geometry} visible={false} frustumCulled={false}>
      <shaderMaterial
        ref={matRef}
        vertexShader={seedProjectileVert}
        fragmentShader={seedProjectileFrag}
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
        toneMapped={false}
        uniforms={uniforms}
      />
    </mesh>
  );
}

function SeedImpactPopsMesh({
  seeds,
  unit,
  timeRef,
}: {
  seeds: SeedSpec[];
  unit: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}) {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const meshRef = useRef<THREE.Mesh | null>(null);

  const geometry = useMemo(() => {
    const count = seeds.length;
    const totalVerts = count * 4;
    const positions = new Float32Array(totalVerts * 3);
    const uvs = new Float32Array(totalVerts * 2);
    const targetAttr = new Float32Array(totalVerts * 2);
    const hitTimeAttr = new Float32Array(totalVerts);
    const popDurAttr = new Float32Array(totalVerts);
    const sizeAttr = new Float32Array(totalVerts);
    const seedAttr = new Float32Array(totalVerts);
    const indices: number[] = [];

    const corners: Array<[number, number, number, number]> = [
      [-0.5, -0.5, 0, 0],
      [0.5, -0.5, 1, 0],
      [0.5, 0.5, 1, 1],
      [-0.5, 0.5, 0, 1],
    ];

    seeds.forEach((s, qi) => {
      const baseV = qi * 4;
      const hitT = s.delay + s.flight;
      for (let c = 0; c < 4; c++) {
        const vi = baseV + c;
        positions[vi * 3] = corners[c][0];
        positions[vi * 3 + 1] = corners[c][1];
        positions[vi * 3 + 2] = 0;
        uvs[vi * 2] = corners[c][2];
        uvs[vi * 2 + 1] = corners[c][3];
        targetAttr[vi * 2] = s.targetX;
        targetAttr[vi * 2 + 1] = s.targetY;
        hitTimeAttr[vi] = hitT;
        popDurAttr[vi] = 0.22;
        sizeAttr[vi] = unit * (0.14 + (s.seed % 0.06));
        seedAttr[vi] = s.seed;
      }
      indices.push(baseV, baseV + 1, baseV + 2, baseV, baseV + 2, baseV + 3);
    });

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    g.setAttribute('aTarget', new THREE.BufferAttribute(targetAttr, 2));
    g.setAttribute('aHitTime', new THREE.BufferAttribute(hitTimeAttr, 1));
    g.setAttribute('aPopDur', new THREE.BufferAttribute(popDurAttr, 1));
    g.setAttribute('aSize', new THREE.BufferAttribute(sizeAttr, 1));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seedAttr, 1));
    g.setIndex(indices);
    return g;
  }, [seeds, unit]);

  useEffect(() => {
    return () => {
      geometry.dispose();
    };
  }, [geometry]);

  const uniforms = useMemo(
    () => ({
      uTime: { value: -1 },
    }),
    []
  );

  useFrame(() => {
    if (!meshRef.current || !matRef.current) return;
    const t = timeRef.current.t;
    if (t < 0.20 || t > DURATION) {
      meshRef.current.visible = false;
      return;
    }
    meshRef.current.visible = true;
    matRef.current.uniforms.uTime.value = t;
  });

  return (
    <mesh ref={meshRef} geometry={geometry} visible={false} frustumCulled={false}>
      <shaderMaterial
        ref={matRef}
        vertexShader={impactPopVert}
        fragmentShader={impactPopFrag}
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
        toneMapped={false}
        uniforms={uniforms}
      />
    </mesh>
  );
}

function SeedLeavesAndSparks({
  seeds,
  seedStartX,
  seedStartY,
  fireAngle,
  unit,
  trigger,
  timeRef,
}: {
  seeds: SeedSpec[];
  seedStartX: number;
  seedStartY: number;
  fireAngle: number;
  unit: number;
  trigger: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}) {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const pointsRef = useRef<THREE.Points | null>(null);
  const { gl, size: canvasSize } = useThree();

  const leafCount = 14;
  const sparksPerSeed = 3;
  const totalCount = leafCount + seeds.length * sparksPerSeed;

  const geometry = useMemo(() => {
    void trigger;
    const pos = new Float32Array(totalCount * 3);
    const vel = new Float32Array(totalCount * 2);
    const birth = new Float32Array(totalCount);
    const life = new Float32Array(totalCount);
    const size = new Float32Array(totalCount);
    const kind = new Float32Array(totalCount);

    // 1. Tiny emerald leaves fluttering from the single launch point
    for (let i = 0; i < leafCount; i++) {
      const ang = fireAngle + (Math.random() - 0.5) * 1.15;
      const spd = (0.35 + Math.random() * 0.55) * unit;
      pos[i * 3] = seedStartX + (Math.random() - 0.5) * unit * 0.03;
      pos[i * 3 + 1] = seedStartY + (Math.random() - 0.5) * unit * 0.03;
      pos[i * 3 + 2] = 0.6;
      vel[i * 2] = Math.cos(ang) * spd;
      vel[i * 2 + 1] = Math.sin(ang) * spd;
      birth[i] = 0.08 + (i / leafCount) * 0.46;
      life[i] = 0.24 + Math.random() * 0.16;
      size[i] = 10 + Math.random() * 7;
      kind[i] = 0;
    }

    // 2. Impact sparks bursting when each seed hits
    seeds.forEach((s, si) => {
      const hitTime = s.delay + s.flight;
      for (let j = 0; j < sparksPerSeed; j++) {
        const idx = leafCount + si * sparksPerSeed + j;
        const ang = (j / sparksPerSeed) * Math.PI * 2 + (Math.random() - 0.5) * 0.9;
        const spd = (0.42 + Math.random() * 0.65) * unit;
        pos[idx * 3] = s.targetX;
        pos[idx * 3 + 1] = s.targetY;
        pos[idx * 3 + 2] = 0.64;
        vel[idx * 2] = Math.cos(ang) * spd;
        vel[idx * 2 + 1] = Math.sin(ang) * spd;
        birth[idx] = hitTime;
        life[idx] = 0.18 + Math.random() * 0.14;
        size[idx] = 7 + Math.random() * 7;
        kind[idx] = 1;
      }
    });

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aVel', new THREE.BufferAttribute(vel, 2));
    g.setAttribute('aBirth', new THREE.BufferAttribute(birth, 1));
    g.setAttribute('aLife', new THREE.BufferAttribute(life, 1));
    g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    g.setAttribute('aKind', new THREE.BufferAttribute(kind, 1));
    return g;
  }, [trigger, seeds, seedStartX, seedStartY, fireAngle, unit, totalCount]);

  useEffect(() => {
    return () => {
      geometry.dispose();
    };
  }, [geometry]);

  const uniforms = useMemo(
    () => ({
      uTime: { value: -1 },
      uPx: { value: getResponsivePointRatio(gl, canvasSize) },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useFrame(() => {
    if (!pointsRef.current || !matRef.current) return;
    const t = timeRef.current.t;
    if (t < 0.06 || t > DURATION) {
      pointsRef.current.visible = false;
      return;
    }
    pointsRef.current.visible = true;
    matRef.current.uniforms.uTime.value = t;
    matRef.current.uniforms.uPx.value = getResponsivePointRatio(gl, canvasSize);
  });

  return (
    <points ref={pointsRef} geometry={geometry} visible={false} frustumCulled={false}>
      <shaderMaterial
        ref={matRef}
        vertexShader={particleVert}
        fragmentShader={particleFrag}
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
        toneMapped={false}
        uniforms={uniforms}
      />
    </points>
  );
}

/* ---------------- Main Bullet Seed Attack ---------------- */
export interface BulletSeedAttackProps {
  trigger?: number;
  playing?: boolean;
  pokemonId?: number;
  onDone?: () => void;
}

export default function BulletSeedAttack({
  trigger = 0,
  playing = true,
  pokemonId,
  onDone,
}: BulletSeedAttackProps) {
  const { viewport } = useThree();
  const { width, height } = viewport;
  const unit = Math.min(width, height);
  const group = useRef<THREE.Group | null>(null);
  const timeRef = useRef({ t: -1 });
  const lastTriggerRef = useRef<number | null>(null);
  const startedFrameRef = useRef(false);
  const doneRef = useRef(false);
  const lastNowRef = useRef(0);

  // Single consistent side point for the puzzle's Pokémon + analyzed front/mouth muzzle point
  const pokeMetrics = usePokemonAttackMetrics(pokemonId);
  const pokeX = Math.min(width * 0.305, width * 0.5 - unit * 0.21);
  const pokeY = height * 0.135;
  const roughDirX = -width * 0.28 - pokeX;
  const roughDirY = -height * 0.16 - pokeY;
  const roughLen = Math.hypot(roughDirX, roughDirY) || 1;
  const { x: seedStartX, y: seedStartY } = computeThreeCastOrigin(
    pokeX,
    pokeY,
    unit * 0.36,
    false,
    pokeMetrics,
    roughDirX / roughLen,
    roughDirY / roughLen,
    false
  );
  const fireAngle = Math.atan2(-height * 0.16 - seedStartY, -width * 0.28 - seedStartX);

  const seedPattern = useMemo(() => {
    void trigger;
    return Array.from({ length: SEED_COUNT }, (_, i) => {
      const f = i / Math.max(1, SEED_COUNT - 1);
      // Forward cone spread landing across the opposite side
      const targetNx = -0.39 + Math.random() * 0.36;
      const targetNy = -0.32 + Math.random() * 0.48;
      return {
        targetNx,
        targetNy,
        delay: 0.08 + f * 0.50 + (Math.random() - 0.5) * 0.015,
        flight: 0.16 + Math.random() * 0.06,
        arcMul: (Math.random() - 0.5) * 0.08,
        sizeMul: 0.075 + Math.random() * 0.032,
        seed: Math.random() * 100,
      };
    });
  }, [trigger]);

  const seeds = useMemo<SeedSpec[]>(() => {
    const spanX = Math.min(width, unit * 1.48);
    const spanY = Math.min(height, unit * 1.38);
    return seedPattern.map((p) => ({
      originX: seedStartX,
      originY: seedStartY,
      targetX: THREE.MathUtils.clamp(p.targetNx * spanX, -width * 0.44, -width * 0.04),
      targetY: THREE.MathUtils.clamp(p.targetNy * spanY, -height * 0.40, height * 0.40),
      delay: p.delay,
      flight: p.flight,
      arc: p.arcMul * unit,
      size: p.sizeMul * unit,
      seed: p.seed,
    }));
  }, [seedPattern, seedStartX, seedStartY, width, height, unit]);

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
      <SeedCasterRig
        pokemonId={pokemonId}
        pokeX={pokeX}
        pokeY={pokeY}
        seedStartX={seedStartX}
        seedStartY={seedStartY}
        fireAngle={fireAngle}
        unit={unit}
        timeRef={timeRef}
      />
      <SeedProjectilesMesh seeds={seeds} timeRef={timeRef} />
      <SeedImpactPopsMesh seeds={seeds} unit={unit} timeRef={timeRef} />
      <SeedLeavesAndSparks
        seeds={seeds}
        seedStartX={seedStartX}
        seedStartY={seedStartY}
        fireAngle={fireAngle}
        unit={unit}
        trigger={trigger}
        timeRef={timeRef}
      />
    </group>
  );
}

export interface BulletSeedCanvasOverlayProps {
  trigger: number;
  playing: boolean;
  pokemonId?: number;
  onDone: () => void;
  onWebGLUnavailable?: () => void;
}

export const BulletSeedCanvasOverlay: React.FC<BulletSeedCanvasOverlayProps> = ({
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
        <BulletSeedAttack
          trigger={trigger}
          playing={playing}
          pokemonId={pokemonId}
          onDone={onDone}
        />
      </Canvas>
    </div>
  );
};
