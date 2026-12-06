import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { AttackClock, UNIFIED_ATTACK_DURATION, getResponsivePointRatio } from './AttackClock';
import { getSafeOverlayDpr, isSoftwareWebGl } from '../utils/webglCapabilities';
import { preloadPokemonTexture, usePokemonAttackTexture } from './pokemonSpriteTexture';

/**
 * Stone Tomb (#18 Rock) — Center Pokémon + 7 Natural Chiseled 3D Quarry Boulders
 * - Runs natively on the shared UNIFIED_ATTACK_DURATION (1.05s) timeline.
 * - Center: Active puzzle Pokémon (`pokemonId`) crisp at center with zero glow.
 * - Phase 1 (0.00s–0.28s): 7 organic, asymmetric natural 3D rock boulders (each uniquely sculpted
 *   via quarry cleavage planes, weathered mineral strata, jagged fissures & luminous white-cyan rim aura)
 *   snap suddenly into a clean radial dome ring encircling the center Pokémon.
 * - Phase 2 (0.28s–0.74s): Those same 7 radially-arranged natural stones lunge forward onto the
 *   screen in staggered impacts, triggering shockwaves & seismic screen + camera wobble.
 * - Phase 3 (0.74s–1.05s): All 7 boulders tumble and fall down off-screen.
 */
const DURATION = UNIFIED_ATTACK_DURATION;
const STONE_COUNT = 7;
const SPARK_COUNT = 16;
const clamp01 = (x: number) => Math.min(Math.max(x, 0), 1);

const IMPACT_BEATS = [0.36, 0.41, 0.46, 0.51, 0.56, 0.61, 0.66] as const;

export function prewarmStoneTombAssets(pokemonId?: number): Promise<void> {
  return preloadPokemonTexture(pokemonId);
}

/**
 * Builds an asymmetric, natural broken-quarry 3D boulder BufferGeometry.
 * Cleaves multiple oblique planes on a subdivided icosahedron so faces look like real weathered
 * rock fractures rather than uniform geometric crystals or smooth spheres.
 */
function createNaturalBoulderGeometry(): THREE.BufferGeometry {
  const base = new THREE.IcosahedronGeometry(0.58, 1);
  const posAttr = base.getAttribute('position') as THREE.BufferAttribute;

  const cleavagePlanes: ReadonlyArray<{ nx: number; ny: number; nz: number; cut: number }> = [
    { nx: 0.72, ny: 0.56, nz: 0.41, cut: 0.46 },
    { nx: -0.68, ny: 0.48, nz: -0.55, cut: 0.48 },
    { nx: 0.25, ny: -0.84, nz: 0.48, cut: 0.44 },
    { nx: -0.44, ny: -0.35, nz: 0.83, cut: 0.47 },
  ];

  const seen = new Map<string, [number, number, number]>();
  for (let i = 0; i < posAttr.count; i++) {
    const ox = posAttr.getX(i);
    const oy = posAttr.getY(i);
    const oz = posAttr.getZ(i);
    const key = `${Math.round(ox * 1000)}_${Math.round(oy * 1000)}_${Math.round(oz * 1000)}`;
    let sculpted = seen.get(key);
    if (!sculpted) {
      let x = ox;
      let y = oy;
      let z = oz;

      // Apply oblique quarry cleavage flattening
      for (let p = 0; p < cleavagePlanes.length; p++) {
        const pl = cleavagePlanes[p];
        const proj = x * pl.nx + y * pl.ny + z * pl.nz;
        if (proj > pl.cut) {
          const excess = (proj - pl.cut) * 0.78;
          x -= pl.nx * excess;
          y -= pl.ny * excess;
          z -= pl.nz * excess;
        }
      }

      // Organic rocky crags and chipped shelves
      const r = Math.hypot(x, y, z) || 1;
      const nx = x / r;
      const ny = y / r;
      const nz = z / r;
      const crag =
        0.13 * Math.sin(nx * 4.7 + ny * 3.1 + 0.6) +
        0.09 * Math.cos(ny * 5.9 - nz * 4.3 + 1.9) +
        0.06 * Math.sin(nz * 6.8 + nx * 5.2);
      const bump = 1.0 + crag;

      sculpted = [x * bump * 1.04, y * bump * 0.98, z * bump * 0.88];
      seen.set(key, sculpted);
    }
    posAttr.setXYZ(i, sculpted[0], sculpted[1], sculpted[2]);
  }

  const flatGeo = base.toNonIndexed();
  base.dispose();
  flatGeo.computeVertexNormals();

  // Radial smooth outward vector for gap-free BackSide white-cyan anime glow silhouette
  const fPos = flatGeo.getAttribute('position') as THREE.BufferAttribute;
  const smoothDir = new Float32Array(fPos.count * 3);
  for (let i = 0; i < fPos.count; i++) {
    const x = fPos.getX(i);
    const y = fPos.getY(i);
    const z = fPos.getZ(i);
    const len = Math.hypot(x, y, z) || 1;
    smoothDir[i * 3] = x / len;
    smoothDir[i * 3 + 1] = y / len;
    smoothDir[i * 3 + 2] = z / len;
  }
  flatGeo.setAttribute('aSmoothDir', new THREE.BufferAttribute(smoothDir, 3));
  return flatGeo;
}

/* ---------------- 0. Center Puzzle Pokémon Sprite (No Glow, Compact Size) ---------------- */
const centerPokemonVert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const centerPokemonFrag = /* glsl */ `
  uniform sampler2D uTex;
  uniform float uHasTex;
  uniform float uAlpha;
  varying vec2 vUv;

  void main() {
    if (uAlpha <= 0.01) discard;
    if (uHasTex > 0.5) {
      vec4 tex = texture2D(uTex, vUv);
      if (tex.a <= 0.08) discard;
      gl_FragColor = vec4(tex.rgb, tex.a * uAlpha);
    } else {
      vec2 p = (vUv - 0.5) * 2.0;
      if (length(p) > 0.75) discard;
      gl_FragColor = vec4(0.14, 0.18, 0.24, uAlpha);
    }
  }
`;

const stoneTombDummyTex = (() => {
  const data = new Uint8Array([0, 0, 0, 0]);
  const t = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  t.needsUpdate = true;
  return t;
})();

function CenterTargetPokemon({
  pokemonId,
  height,
  unit,
  timeRef,
}: {
  pokemonId?: number;
  height: number;
  unit: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}) {
  const meshRef = useRef<THREE.Mesh | null>(null);
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const texture = usePokemonAttackTexture(pokemonId);

  const uniforms = useMemo(
    () => ({
      uTex: { value: texture ?? stoneTombDummyTex },
      uHasTex: { value: texture ? 1 : 0 },
      uAlpha: { value: 0 },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useLayoutEffect(() => {
    const mat = matRef.current;
    if (!mat) return;
    mat.uniforms.uTex.value = texture ?? stoneTombDummyTex;
    mat.uniforms.uHasTex.value = texture ? 1 : 0;
  }, [texture]);

  const baseSize = unit * 0.48;
  const baseY = Math.min(height * 0.06, unit * 0.08);

  useFrame(() => {
    const mesh = meshRef.current;
    const mat = matRef.current;
    if (!mesh || !mat) return;

    const t = timeRef.current.t;
    if (t < 0 || t > 0.88) {
      mat.uniforms.uAlpha.value = 0;
      mesh.visible = false;
      return;
    }

    if (texture && mat.uniforms.uTex.value !== texture) {
      mat.uniforms.uTex.value = texture;
      mat.uniforms.uHasTex.value = 1;
    } else if (!texture && mat.uniforms.uHasTex.value !== 0) {
      mat.uniforms.uTex.value = stoneTombDummyTex;
      mat.uniforms.uHasTex.value = 0;
    }

    mesh.visible = true;
    const popIn = clamp01(t / 0.055);
    const popEase = 1 - Math.pow(1 - popIn, 3);
    const fadeOut = 1 - clamp01((t - 0.68) / 0.18);

    let joltY = 0;
    let tilt = 0;
    for (let i = 0; i < IMPACT_BEATS.length; i++) {
      const age = t - IMPACT_BEATS[i];
      if (age >= 0 && age < 0.10) {
        const amp = Math.exp(-age * 22.0);
        joltY += Math.sin(age * 55.0) * 0.015 * unit * amp;
        tilt += (i % 2 === 0 ? 1 : -1) * 0.05 * amp;
      }
    }

    const sc = baseSize * (0.65 + 0.35 * popEase);
    mesh.position.set(0, baseY + joltY, 0.05);
    mesh.rotation.set(0, 0, tilt);
    mesh.scale.set(sc, sc, 1);
    mat.uniforms.uAlpha.value = popIn * fadeOut;
  });

  return (
    <mesh ref={meshRef} visible={false} renderOrder={2} frustumCulled={false}>
      <planeGeometry args={[1, 1]} />
      <shaderMaterial
        ref={matRef}
        vertexShader={centerPokemonVert}
        fragmentShader={centerPokemonFrag}
        transparent
        depthWrite={false}
        toneMapped={false}
        uniforms={uniforms}
      />
    </mesh>
  );
}

/* ---------------- Natural 3D Quarry Stone Shader (Per-Rock Organic Warp + Surface Relief + Cracks) ---------------- */
const stoneBodyVert = /* glsl */ `
  attribute vec4 aInstData; // x = alpha, y = slamFlash, z = seed, w = rimBoost

  varying vec3 vObjPos;
  varying vec3 vViewPos;
  varying vec3 vMvPos;
  varying vec3 vViewNormal;
  varying vec4 vInstData;

  vec3 deformNaturalRock(vec3 p, float seed) {
    float s1 = sin(seed * 3.17);
    float c1 = cos(seed * 4.91);
    vec3 w = p;
    // Asymmetric quarry shear & boulder lump variation so each radial rock looks naturally different
    w.x += 0.11 * sin(p.y * 3.8 + seed * 5.2) + 0.06 * s1 * p.y;
    w.y += 0.10 * cos(p.x * 4.1 - seed * 3.7) + 0.05 * c1 * p.z;
    w.z += 0.09 * sin(p.x * 3.4 + p.y * 3.2 + seed * 7.1);
    return w;
  }

  void main() {
    vInstData = aInstData;
    if (aInstData.x <= 0.002) {
      gl_Position = vec4(0.0, 0.0, -99.0, 1.0);
      vObjPos = vec3(0.0);
      vViewPos = vec3(0.0);
      vMvPos = vec3(0.0);
      vViewNormal = vec3(0.0, 0.0, 1.0);
      return;
    }

    #ifdef USE_INSTANCING
      mat4 instMat = instanceMatrix;
    #else
      mat4 instMat = mat4(1.0);
    #endif

    vec3 warped = deformNaturalRock(position, aInstData.z);

    vec3 col0 = instMat[0].xyz;
    vec3 col1 = instMat[1].xyz;
    vec3 col2 = instMat[2].xyz;
    vec3 invSq = vec3(
      1.0 / max(0.0001, dot(col0, col0)),
      1.0 / max(0.0001, dot(col1, col1)),
      1.0 / max(0.0001, dot(col2, col2))
    );
    vec3 worldNormal =
      col0 * (normal.x * invSq.x) +
      col1 * (normal.y * invSq.y) +
      col2 * (normal.z * invSq.z);

    vec4 mvPos = modelViewMatrix * instMat * vec4(warped, 1.0);
    vObjPos = warped;
    vMvPos = mvPos.xyz;
    vViewPos = -mvPos.xyz;
    vViewNormal = normalize(normalMatrix * worldNormal);

    gl_Position = projectionMatrix * mvPos;
  }
`;

const stoneBodyFrag = /* glsl */ `
  varying vec3 vObjPos;
  varying vec3 vViewPos;
  varying vec3 vMvPos;
  varying vec3 vViewNormal;
  varying vec4 vInstData;

  float hash31(vec3 p) {
    p = fract(p * vec3(127.1, 311.7, 74.7));
    p += dot(p, p.yzx + 45.32);
    return fract((p.x + p.y) * p.z);
  }

  float noise3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float n000 = hash31(i);
    float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
    float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
    float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
    float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
    float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
    float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
    float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
    float nx00 = mix(n000, n100, f.x);
    float nx10 = mix(n010, n110, f.x);
    float nx01 = mix(n001, n101, f.x);
    float nx11 = mix(n011, n111, f.x);
    return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
  }

  float fbm3(vec3 p) {
    float v = 0.0;
    float a = 0.55;
    for (int i = 0; i < 3; i++) {
      v += a * noise3(p);
      p = p * 2.15 + vec3(3.1, 1.7, 2.3);
      a *= 0.48;
    }
    return v;
  }

  void main() {
    float alpha = vInstData.x;
    if (alpha <= 0.002) discard;

    float flash = vInstData.y;
    float seed = vInstData.z;
    float rimBoost = vInstData.w;

    // Exact flat-shaded face normal after per-rock organic deformation
    vec3 dpdx = dFdx(vMvPos);
    vec3 dpdy = dFdy(vMvPos);
    vec3 triN = cross(dpdx, dpdy);
    float triLen = length(triN);
    vec3 baseN = triLen > 0.00001 ? triN / triLen : normalize(vViewNormal);
    vec3 N = normalize(mix(normalize(vViewNormal), baseN, 0.75));
    vec3 V = normalize(vViewPos);

    // 3D rocky mineral grain + strata + weathered pitting
    vec3 rockCoord = vObjPos * 5.8 + vec3(seed * 7.3, seed * 3.1, seed * 5.9);
    float grain = fbm3(rockCoord);
    float microPits = noise3(rockCoord * 3.6);
    float strata = fbm3(vec3(vObjPos.x * 2.4 + grain * 0.4, vObjPos.y * 8.5, vObjPos.z * 2.4));

    // Subtle micro-relief bump from surface grain
    float gdx = dFdx(grain);
    float gdy = dFdy(grain);
    N = normalize(N - vec3(gdx, gdy, 0.0) * 1.4);

    vec3 keyDir = normalize(vec3(-0.60, 0.74, 0.54));
    vec3 fillDir = normalize(vec3(0.55, -0.45, 0.40));
    float ndl = dot(N, keyDir);
    float fill = max(dot(N, fillDir), 0.0);
    float ndv = clamp(dot(N, V), 0.0, 1.0);

    // Natural lighting + soft cel step (never plastic smooth, preserves anime rock look)
    float shade = clamp(ndl * 0.56 + 0.48 + fill * 0.14 + (grain - 0.5) * 0.16, 0.0, 1.0);

    vec3 creviceShadow = vec3(0.19, 0.23, 0.21);
    vec3 weatheredSlate = vec3(0.41, 0.47, 0.43);
    vec3 warmMineral = vec3(0.49, 0.51, 0.45);
    vec3 sunlitChalk = vec3(0.74, 0.78, 0.76);
    vec3 darkCrackInk = vec3(0.08, 0.09, 0.10);
    vec3 whiteCyanAura = vec3(0.86, 0.98, 1.0);

    vec3 baseRock = mix(weatheredSlate, warmMineral, smoothstep(0.32, 0.74, strata));
    vec3 col = mix(creviceShadow, baseRock, smoothstep(0.18, 0.55, shade));
    col = mix(col, sunlitChalk, smoothstep(0.58, 0.88, shade));

    // Weathered rock pitting & darker lichen/mineral spots
    float pitMask = smoothstep(0.66, 0.92, microPits) * (1.0 - smoothstep(0.75, 0.95, shade));
    col = mix(col, creviceShadow * 0.85, pitMask * 0.42);

    // Jagged, organic wandering rock fracture cracks (perturbed by 3D rock noise!)
    float warpA = (grain - 0.5) * 0.16 + (microPits - 0.5) * 0.05;
    float warpB = (strata - 0.5) * 0.14;
    float crackA = abs(vObjPos.y * 0.70 + vObjPos.x * 0.52 + warpA - 0.04);
    float crackB = abs(vObjPos.x * 0.80 - vObjPos.y * 0.48 + warpB + 0.07);
    float cracks =
      (1.0 - smoothstep(0.008, 0.025, crackA)) * step(-0.36, vObjPos.x) * step(vObjPos.x, 0.36)
      + (1.0 - smoothstep(0.007, 0.022, crackB)) * step(-0.08, vObjPos.y) * step(vObjPos.y, 0.38) * 0.88;
    cracks = clamp(cracks, 0.0, 1.0);
    col = mix(col, darkCrackInk, cracks * 0.84);

    // Natural dark edge contour + white-cyan outer aura rim
    float inkOutline = smoothstep(0.28, 0.13, ndv);
    col = mix(col, darkCrackInk, inkOutline * 0.70);

    float fresnel = pow(1.0 - ndv, 2.7);
    col = mix(col, whiteCyanAura, fresnel * 0.40 * rimBoost);
    col += vec3(0.30, 0.40, 0.44) * flash;

    gl_FragColor = vec4(col, alpha);
  }
`;

const stoneAuraVert = /* glsl */ `
  attribute vec3 aSmoothDir;
  attribute vec4 aInstData;

  uniform float uExpand;

  varying vec3 vViewPos;
  varying vec3 vViewNormal;
  varying vec4 vInstData;

  vec3 deformNaturalRock(vec3 p, float seed) {
    float s1 = sin(seed * 3.17);
    float c1 = cos(seed * 4.91);
    vec3 w = p;
    w.x += 0.11 * sin(p.y * 3.8 + seed * 5.2) + 0.06 * s1 * p.y;
    w.y += 0.10 * cos(p.x * 4.1 - seed * 3.7) + 0.05 * c1 * p.z;
    w.z += 0.09 * sin(p.x * 3.4 + p.y * 3.2 + seed * 7.1);
    return w;
  }

  void main() {
    vInstData = aInstData;
    if (aInstData.x <= 0.002) {
      gl_Position = vec4(0.0, 0.0, -99.0, 1.0);
      vViewPos = vec3(0.0);
      vViewNormal = vec3(0.0, 0.0, 1.0);
      return;
    }

    #ifdef USE_INSTANCING
      mat4 instMat = instanceMatrix;
    #else
      mat4 instMat = mat4(1.0);
    #endif

    vec3 warped = deformNaturalRock(position, aInstData.z);

    vec3 col0 = instMat[0].xyz;
    vec3 col1 = instMat[1].xyz;
    vec3 col2 = instMat[2].xyz;
    vec3 invSq = vec3(
      1.0 / max(0.0001, dot(col0, col0)),
      1.0 / max(0.0001, dot(col1, col1)),
      1.0 / max(0.0001, dot(col2, col2))
    );
    vec3 worldNormal =
      col0 * (aSmoothDir.x * invSq.x) +
      col1 * (aSmoothDir.y * invSq.y) +
      col2 * (aSmoothDir.z * invSq.z);

    vec3 extruded = warped + aSmoothDir * (uExpand * (1.0 + 0.28 * aInstData.y));
    vec4 mvPos = modelViewMatrix * instMat * vec4(extruded, 1.0);
    vViewPos = -mvPos.xyz;
    vViewNormal = normalize(normalMatrix * worldNormal);

    gl_Position = projectionMatrix * mvPos;
  }
`;

const stoneAuraFrag = /* glsl */ `
  varying vec3 vViewPos;
  varying vec3 vViewNormal;
  varying vec4 vInstData;

  void main() {
    float alpha = vInstData.x;
    if (alpha <= 0.002) discard;

    float flash = vInstData.y;
    float rimBoost = vInstData.w;
    vec3 N = normalize(vViewNormal);
    vec3 V = normalize(vViewPos);
    float edgeFade = clamp(abs(dot(N, V)), 0.0, 1.0);
    float glow = smoothstep(0.03, 0.62, edgeFade) * (0.84 * rimBoost + 0.35 * flash);

    vec3 col = mix(vec3(0.62, 0.96, 1.0), vec3(1.0, 1.0, 1.0), 0.72);
    gl_FragColor = vec4(col, clamp(glow * alpha * 0.90, 0.0, 1.0));
  }
`;

interface RadialStoneSpec {
  startX: number;
  startY: number;
  startZ: number;
  domeX: number;
  domeY: number;
  domeZ: number;
  attackX: number;
  attackY: number;
  attackZ: number;
  delay: number;
  snapDur: number;
  attackStartT: number;
  slamT: number;
  dropT: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  restRot: [number, number, number];
  spinSpeed: [number, number, number];
  seed: number;
}

/* ---------------- 1. 7 Natural Radially-Arranged 3D Boulders ---------------- */
function RadialStoneTombCluster({
  trigger,
  width,
  height,
  unit,
  timeRef,
}: {
  trigger: number;
  width: number;
  height: number;
  unit: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}) {
  const solidRef = useRef<THREE.InstancedMesh | null>(null);
  const auraRef = useRef<THREE.InstancedMesh | null>(null);
  const bodyMatRef = useRef<THREE.ShaderMaterial | null>(null);
  const auraMatRef = useRef<THREE.ShaderMaterial | null>(null);

  const rockGeo = useMemo(() => createNaturalBoulderGeometry(), []);

  useEffect(() => {
    return () => {
      rockGeo.dispose();
    };
  }, [rockGeo]);

  const specs = useMemo<RadialStoneSpec[]>(() => {
    void trigger;
    const radialLayouts: ReadonlyArray<{
      ang: number;
      radX: number;
      radY: number;
      sx: number;
      sy: number;
      sz: number;
      tiltZ: number;
      attackLaneX: number;
      attackLaneY: number;
      attackZ: number;
    }> = [
      { ang: Math.PI * 0.98, radX: 0.34, radY: 0.25, sx: 0.32, sy: 0.46, sz: 0.28, tiltZ: 0.14, attackLaneX: -0.30, attackLaneY: -0.10, attackZ: 1.55 },
      { ang: Math.PI * 0.68, radX: 0.29, radY: 0.28, sx: 0.20, sy: 0.34, sz: 0.22, tiltZ: 0.98, attackLaneX: -0.22, attackLaneY: 0.12, attackZ: 1.40 },
      { ang: Math.PI * 0.34, radX: 0.28, radY: 0.30, sx: 0.28, sy: 0.35, sz: 0.25, tiltZ: -0.42, attackLaneX: 0.20, attackLaneY: 0.14, attackZ: 1.45 },
      { ang: -Math.PI * 0.02, radX: 0.35, radY: 0.24, sx: 0.30, sy: 0.43, sz: 0.27, tiltZ: -0.10, attackLaneX: 0.30, attackLaneY: -0.08, attackZ: 1.60 },
      { ang: -Math.PI * 0.22, radX: 0.24, radY: 0.16, sx: 0.23, sy: 0.27, sz: 0.22, tiltZ: -0.30, attackLaneX: 0.14, attackLaneY: -0.20, attackZ: 1.75 },
      { ang: -Math.PI * 0.50, radX: 0.16, radY: 0.26, sx: 0.26, sy: 0.44, sz: 0.24, tiltZ: 1.48, attackLaneX: 0.0, attackLaneY: -0.24, attackZ: 1.92 },
      { ang: -Math.PI * 0.76, radX: 0.27, radY: 0.31, sx: 0.22, sy: 0.36, sz: 0.21, tiltZ: 1.24, attackLaneX: -0.15, attackLaneY: -0.22, attackZ: 1.70 },
    ];

    const spanX = Math.min(width, unit * 1.48);
    const spanY = Math.min(height, unit * 1.38);

    return radialLayouts.map((cfg, idx) => {
      const rx = spanX * cfg.radX;
      const ry = spanY * cfg.radY;
      const dx = Math.cos(cfg.ang) * rx;
      const dy = Math.sin(cfg.ang) * ry + spanY * 0.04;
      const dz = -0.18 + (1 - Math.sin(cfg.ang)) * 0.22;
      const frustumScaleAtAtk = (5 - cfg.attackZ) / 5;
      const safeAtkW = width * 0.43 * frustumScaleAtAtk;
      const safeAtkH = height * 0.43 * frustumScaleAtAtk;

      return {
        startX: dx * 1.55,
        startY: dy * 1.55,
        startZ: -3.5 - (idx % 2) * 0.6,
        domeX: dx,
        domeY: dy,
        domeZ: dz,
        attackX: THREE.MathUtils.clamp(cfg.attackLaneX * spanX, -safeAtkW, safeAtkW),
        attackY: THREE.MathUtils.clamp(cfg.attackLaneY * spanY, -safeAtkH, safeAtkH),
        attackZ: cfg.attackZ,
        delay: idx * 0.018,
        snapDur: 0.10,
        attackStartT: 0.28 + idx * 0.036,
        slamT: IMPACT_BEATS[idx],
        dropT: 0.72 + (idx % 3) * 0.025,
        scaleX: unit * cfg.sx * 0.5,
        scaleY: unit * cfg.sy * 0.5,
        scaleZ: unit * cfg.sz * 0.5,
        restRot: [
          (Math.random() - 0.5) * 0.38,
          (Math.random() - 0.5) * 0.58,
          cfg.tiltZ,
        ],
        spinSpeed: [
          (idx % 2 === 0 ? 1 : -1) * 4.5,
          (idx % 3 === 0 ? -1 : 1) * 5.2,
          (Math.random() - 0.5) * 2.2,
        ],
        seed: 1.3 + idx * 2.47 + Math.random() * 0.5,
      };
    });
  }, [trigger, width, height, unit]);

  const instDataArray = useMemo(() => new Float32Array(STONE_COUNT * 4), []);
  const instAttr = useMemo(() => new THREE.InstancedBufferAttribute(instDataArray, 4), [instDataArray]);

  useEffect(() => {
    rockGeo.setAttribute('aInstData', instAttr);
  }, [rockGeo, instAttr]);

  const dummy = useMemo(() => new THREE.Object3D(), []);
  const uniformsBody = useMemo(() => ({}), []);
  const uniformsAura = useMemo(() => ({ uExpand: { value: 0.11 } }), []);

  useLayoutEffect(() => {
    dummy.position.set(0, 0, -99);
    dummy.scale.set(0.0001, 0.0001, 0.0001);
    dummy.updateMatrix();
    for (let i = 0; i < STONE_COUNT; i++) {
      solidRef.current?.setMatrixAt(i, dummy.matrix);
      auraRef.current?.setMatrixAt(i, dummy.matrix);
      instDataArray[i * 4] = 0;
      instDataArray[i * 4 + 1] = 0;
      instDataArray[i * 4 + 2] = 0;
      instDataArray[i * 4 + 3] = 1;
    }
    if (solidRef.current) solidRef.current.instanceMatrix.needsUpdate = true;
    if (auraRef.current) auraRef.current.instanceMatrix.needsUpdate = true;
    instAttr.needsUpdate = true;
  }, [trigger, dummy, instAttr, instDataArray]);

  useFrame(() => {
    const t = timeRef.current.t;
    const solidMesh = solidRef.current;
    const auraMesh = auraRef.current;
    if (!solidMesh || !auraMesh) return;

    const fadeOutGlobal =
      t <= DURATION - 0.18 ? 1 : 1 - clamp01((t - (DURATION - 0.18)) / 0.18);

    for (let i = 0; i < STONE_COUNT; i++) {
      const s = specs[i];
      const appearAge = t - s.delay;
      if (appearAge < 0 || t > DURATION || t < 0) {
        dummy.position.set(0, 0, -99);
        dummy.scale.set(0.0001, 0.0001, 0.0001);
        dummy.updateMatrix();
        solidMesh.setMatrixAt(i, dummy.matrix);
        auraMesh.setMatrixAt(i, dummy.matrix);
        instDataArray[i * 4] = 0;
        continue;
      }

      let px = s.domeX;
      let py = s.domeY;
      let pz = s.domeZ;
      let rx = s.restRot[0];
      let ry = s.restRot[1];
      let rz = s.restRot[2];
      let scaleMul = 1.0;
      let slamFlash = 0;

      if (t < s.attackStartT) {
        const snapK = clamp01(appearAge / s.snapDur);
        const snapEase = 1 - Math.pow(1 - snapK, 3.0);
        px = s.startX + (s.domeX - s.startX) * snapEase;
        py = s.startY + (s.domeY - s.startY) * snapEase;
        pz = s.startZ + (s.domeZ - s.startZ) * snapEase;

        const holdAge = Math.max(0, appearAge - s.snapDur);
        py += Math.sin(holdAge * 8.5 + s.seed) * 0.016 * unit;
        ry += Math.sin(holdAge * 3.8 + s.seed) * 0.08 + (1 - snapEase) * 0.8;
        scaleMul = 0.68 + 0.32 * snapEase;
      } else if (t < s.slamT) {
        const atkDur = Math.max(0.05, s.slamT - s.attackStartT);
        const f = clamp01((t - s.attackStartT) / atkDur);
        const accel = Math.pow(f, 1.85);
        px = s.domeX + (s.attackX - s.domeX) * accel;
        py = s.domeY + (s.attackY - s.domeY) * accel + Math.sin(f * Math.PI) * 0.07 * height;
        pz = s.domeZ + (s.attackZ - s.domeZ) * accel;
        rx = s.restRot[0] + f * s.spinSpeed[0] * 0.32;
        ry = s.restRot[1] + f * s.spinSpeed[1] * 0.32;
        rz = s.restRot[2] + f * s.spinSpeed[2] * 0.32;
        scaleMul = 1.0 + f * 0.16;
      } else if (t < s.dropT) {
        const slamAge = t - s.slamT;
        const bounce = Math.sin(slamAge * 38.0) * Math.exp(-slamAge * 14.0) * 0.045 * unit;
        px = s.attackX;
        py = s.attackY + bounce;
        pz = s.attackZ - Math.exp(-slamAge * 12.0) * 0.12;
        rx = s.restRot[0] + s.spinSpeed[0] * 0.32 + Math.sin(slamAge * 40.0) * Math.exp(-slamAge * 12.0) * 0.15;
        ry = s.restRot[1] + s.spinSpeed[1] * 0.32;
        rz = s.restRot[2] + s.spinSpeed[2] * 0.32;
        scaleMul = 1.16;
        slamFlash = Math.exp(-slamAge * 12.0);
      } else {
        const fallAge = t - s.dropT;
        px = s.attackX + Math.sin(s.seed) * fallAge * 0.25 * unit;
        py = s.attackY - 12.5 * fallAge * fallAge;
        pz = s.attackZ + fallAge * 0.9;
        rx = s.restRot[0] + s.spinSpeed[0] * 0.32 + fallAge * 2.3;
        ry = s.restRot[1] + s.spinSpeed[1] * 0.32 + fallAge * 1.8;
        rz = s.restRot[2] + s.spinSpeed[2] * 0.32 + fallAge * (i % 2 === 0 ? -1.5 : 1.5);
        scaleMul = 1.16;
      }

      const fadeIn = clamp01(appearAge / 0.025);
      dummy.position.set(px, py, pz);
      dummy.rotation.set(rx, ry, rz);
      dummy.scale.set(s.scaleX * scaleMul, s.scaleY * scaleMul, s.scaleZ * scaleMul);
      dummy.updateMatrix();
      solidMesh.setMatrixAt(i, dummy.matrix);
      auraMesh.setMatrixAt(i, dummy.matrix);

      instDataArray[i * 4] = fadeIn * fadeOutGlobal;
      instDataArray[i * 4 + 1] = slamFlash;
      instDataArray[i * 4 + 2] = s.seed;
      instDataArray[i * 4 + 3] = 0.88 + 0.18 * Math.sin(t * 9.0 + s.seed * 4.0);
    }

    solidMesh.instanceMatrix.needsUpdate = true;
    auraMesh.instanceMatrix.needsUpdate = true;
    instAttr.needsUpdate = true;
  });

  return (
    <>
      <instancedMesh ref={solidRef} args={[rockGeo, undefined, STONE_COUNT]} frustumCulled={false}>
        <shaderMaterial
          ref={bodyMatRef}
          vertexShader={stoneBodyVert}
          fragmentShader={stoneBodyFrag}
          transparent
          depthWrite
          toneMapped={false}
          uniforms={uniformsBody}
        />
      </instancedMesh>
      <instancedMesh ref={auraRef} args={[rockGeo, undefined, STONE_COUNT]} frustumCulled={false}>
        <shaderMaterial
          ref={auraMatRef}
          vertexShader={stoneAuraVert}
          fragmentShader={stoneAuraFrag}
          side={THREE.BackSide}
          transparent
          depthWrite={false}
          toneMapped={false}
          uniforms={uniformsAura}
        />
      </instancedMesh>
    </>
  );
}

/* ---------------- 2. Clean Screen-Impact Shockwave Rings (1 Draw Call) ---------------- */
const shockVert = /* glsl */ `
  attribute vec2 aLocal;
  attribute vec3 aCenter;
  attribute float aSlamT;
  attribute float aScale;

  uniform float uTime;

  varying vec2 vUv;
  varying float vK;

  void main() {
    float age = uTime - aSlamT;
    if (age < 0.0 || age > 0.26) {
      gl_Position = vec4(0.0, 0.0, -99.0, 1.0);
      vUv = vec2(0.0);
      vK = 1.0;
      return;
    }

    float k = clamp(age / 0.26, 0.0, 1.0);
    float grow = mix(0.24, 1.15, 1.0 - pow(1.0 - k, 2.2));
    vec3 worldPos = aCenter + vec3(aLocal.x * aScale * grow, aLocal.y * aScale * grow, 0.0);

    vUv = aLocal + 0.5;
    vK = k;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

const shockFrag = /* glsl */ `
  varying vec2 vUv;
  varying float vK;

  void main() {
    float fade = 1.0 - smoothstep(0.15, 1.0, vK);
    if (fade <= 0.004) discard;

    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;

    float ringR = 0.25 + vK * 0.66;
    float ring = exp(-pow((r - ringR) * 11.0, 2.0));
    vec3 col = mix(vec3(0.68, 0.96, 1.0), vec3(1.0, 1.0, 1.0), ring * 0.7);
    gl_FragColor = vec4(col, clamp(ring * 0.72 * fade, 0.0, 1.0));
  }
`;

function ScreenImpactShockwaves({
  trigger,
  width,
  height,
  unit,
  timeRef,
}: {
  trigger: number;
  width: number;
  height: number;
  unit: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}) {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);

  const geometry = useMemo(() => {
    void trigger;
    const attackTargets: ReadonlyArray<[number, number, number]> = [
      [-0.30, -0.10, 1.60],
      [-0.22, 0.12, 1.45],
      [0.20, 0.14, 1.50],
      [0.30, -0.08, 1.65],
      [0.14, -0.20, 1.80],
      [0.0, -0.24, 1.96],
      [-0.15, -0.22, 1.75],
    ];

    const totalV = STONE_COUNT * 4;
    const totalI = STONE_COUNT * 6;
    const pos = new Float32Array(totalV * 3);
    const aLocal = new Float32Array(totalV * 2);
    const aCenter = new Float32Array(totalV * 3);
    const aSlamT = new Float32Array(totalV);
    const aScale = new Float32Array(totalV);
    const indices = new Uint16Array(totalI);

    const corners: ReadonlyArray<[number, number]> = [
      [-0.5, -0.5],
      [0.5, -0.5],
      [0.5, 0.5],
      [-0.5, 0.5],
    ];

    const spanX = Math.min(width, unit * 1.48);
    const spanY = Math.min(height, unit * 1.38);

    for (let i = 0; i < STONE_COUNT; i++) {
      const cz = attackTargets[i][2];
      const frustumScaleAtAtk = (5 - cz) / 5;
      const safeAtkW = width * 0.43 * frustumScaleAtAtk;
      const safeAtkH = height * 0.43 * frustumScaleAtAtk;
      const cx = THREE.MathUtils.clamp(attackTargets[i][0] * spanX, -safeAtkW, safeAtkW);
      const cy = THREE.MathUtils.clamp(attackTargets[i][1] * spanY, -safeAtkH, safeAtkH);
      const sc = unit * 0.34;
      for (let c = 0; c < 4; c++) {
        const v = i * 4 + c;
        aLocal[v * 2] = corners[c][0];
        aLocal[v * 2 + 1] = corners[c][1];
        aCenter[v * 3] = cx;
        aCenter[v * 3 + 1] = cy;
        aCenter[v * 3 + 2] = cz;
        aSlamT[v] = IMPACT_BEATS[i];
        aScale[v] = sc;
      }
      const b = i * 4;
      const ib = i * 6;
      indices[ib] = b;
      indices[ib + 1] = b + 1;
      indices[ib + 2] = b + 2;
      indices[ib + 3] = b;
      indices[ib + 4] = b + 2;
      indices[ib + 5] = b + 3;
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aLocal', new THREE.BufferAttribute(aLocal, 2));
    g.setAttribute('aCenter', new THREE.BufferAttribute(aCenter, 3));
    g.setAttribute('aSlamT', new THREE.BufferAttribute(aSlamT, 1));
    g.setAttribute('aScale', new THREE.BufferAttribute(aScale, 1));
    g.setIndex(new THREE.BufferAttribute(indices, 1));
    return g;
  }, [trigger, width, height, unit]);

  useEffect(() => {
    return () => {
      geometry.dispose();
    };
  }, [geometry]);

  const uniforms = useMemo(() => ({ uTime: { value: 0 } }), []);

  useFrame(() => {
    if (!matRef.current) return;
    matRef.current.uniforms.uTime.value = timeRef.current.t;
  });

  return (
    <mesh geometry={geometry} frustumCulled={false}>
      <shaderMaterial
        ref={matRef}
        vertexShader={shockVert}
        fragmentShader={shockFrag}
        transparent
        depthWrite={false}
        toneMapped={false}
        uniforms={uniforms}
      />
    </mesh>
  );
}

/* ---------------- 3. Subtle White-Cyan Aura Dust Specks ---------------- */
const sparkVert = /* glsl */ `
  attribute vec3 aVel;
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
    vFade = (age < 0.0 || k > 1.0) ? 0.0 : pow(1.0 - k, 1.15);
    vRot = aRot + age * 7.0;

    float a = max(age, 0.0);
    vec3 p = position + aVel * (1.0 - exp(-2.0 * a)) / 2.0;

    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = aSize * uPx * (0.65 + 0.35 * vFade);
  }
`;

const sparkFrag = /* glsl */ `
  varying float vFade;
  varying float vRot;

  void main() {
    if (vFade <= 0.005) discard;
    vec2 p = (gl_PointCoord - 0.5) * 2.0;
    float c = cos(vRot);
    float s = sin(vRot);
    vec2 q = mat2(c, -s, s, c) * p;

    float shape = abs(q.x) * 1.2 + abs(q.y) * 1.2;
    if (shape > 0.95) discard;
    float core = smoothstep(0.95, 0.2, shape);
    vec3 col = mix(vec3(0.65, 0.95, 1.0), vec3(1.0, 1.0, 1.0), core);
    gl_FragColor = vec4(col, core * vFade * 0.92);
  }
`;

function CrystallineAuraSpecks({
  trigger,
  width,
  height,
  unit,
  timeRef,
}: {
  trigger: number;
  width: number;
  height: number;
  unit: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}) {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const { gl, size } = useThree();

  const geometry = useMemo(() => {
    void trigger;
    const pos = new Float32Array(SPARK_COUNT * 3);
    const vel = new Float32Array(SPARK_COUNT * 3);
    const birth = new Float32Array(SPARK_COUNT);
    const life = new Float32Array(SPARK_COUNT);
    const sizeAttr = new Float32Array(SPARK_COUNT);
    const rot = new Float32Array(SPARK_COUNT);

    const spanX = Math.min(width, unit * 1.48);
    const spanY = Math.min(height, unit * 1.38);

    for (let i = 0; i < SPARK_COUNT; i++) {
      const ang = (i / SPARK_COUNT) * Math.PI * 2 + Math.random() * 0.35;
      const radX = spanX * (0.15 + Math.random() * 0.26);
      const radY = spanY * (0.12 + Math.random() * 0.25);
      pos[i * 3] = Math.cos(ang) * radX;
      pos[i * 3 + 1] = Math.sin(ang) * radY + spanY * 0.03;
      pos[i * 3 + 2] = -0.3 + Math.random() * 1.4;
      vel[i * 3] = (Math.random() - 0.5) * 0.22 * unit;
      vel[i * 3 + 1] = (0.10 + Math.random() * 0.30) * unit;
      vel[i * 3 + 2] = (0.25 + Math.random() * 0.65) * unit;
      birth[i] = 0.02 + (i % 6) * 0.035;
      life[i] = 0.45 + Math.random() * 0.36;
      sizeAttr[i] = 3.8 + Math.random() * 4.5;
      rot[i] = Math.random() * Math.PI * 2;
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aVel', new THREE.BufferAttribute(vel, 3));
    g.setAttribute('aBirth', new THREE.BufferAttribute(birth, 1));
    g.setAttribute('aLife', new THREE.BufferAttribute(life, 1));
    g.setAttribute('aSize', new THREE.BufferAttribute(sizeAttr, 1));
    g.setAttribute('aRot', new THREE.BufferAttribute(rot, 1));
    return g;
  }, [trigger, width, height, unit]);

  useEffect(() => {
    return () => {
      geometry.dispose();
    };
  }, [geometry]);

  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uPx: { value: getResponsivePointRatio(gl, size) },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useFrame(() => {
    if (!matRef.current) return;
    matRef.current.uniforms.uTime.value = timeRef.current.t;
    matRef.current.uniforms.uPx.value = getResponsivePointRatio(gl, size);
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

/* ---------------- 4. Tectonic 3D Camera Wobble Rig ---------------- */
function SeismicCameraWobble({
  playing,
  timeRef,
}: {
  playing: boolean;
  timeRef: React.MutableRefObject<{ t: number }>;
}) {
  const { camera } = useThree();

  useEffect(() => {
    if (!playing) {
      camera.position.set(0, 0, 5);
      camera.rotation.set(0, 0, 0);
    }
  }, [playing, camera]);

  useFrame(() => {
    if (!playing) return;
    const t = timeRef.current.t;
    if (t < 0 || t >= DURATION) {
      camera.position.set(0, 0, 5);
      camera.rotation.set(0, 0, 0);
      return;
    }

    let shakeX = 0;
    let shakeY = 0;
    let shakeZ = 0;
    let roll = 0;
    for (let i = 0; i < IMPACT_BEATS.length; i++) {
      const age = t - IMPACT_BEATS[i];
      if (age >= 0 && age < 0.20) {
        const amp = Math.exp(-age * 17.0);
        const dir = i % 2 === 0 ? 1 : -1;
        shakeX += Math.sin(age * 66.0) * 0.095 * amp * dir;
        shakeY += Math.cos(age * 52.0) * 0.115 * amp;
        shakeZ += Math.sin(age * 48.0) * 0.06 * amp;
        roll += Math.sin(age * 44.0) * 0.022 * amp * dir;
      }
    }

    if (t > 0.72) {
      const collapseFade = 1.0 - clamp01((t - 0.72) / (DURATION - 0.72));
      shakeX += Math.sin(t * 42.0) * 0.03 * collapseFade;
      shakeY += Math.cos(t * 38.0) * 0.03 * collapseFade;
    }

    camera.position.set(shakeX, shakeY, 5 + shakeZ);
    camera.rotation.set(0, 0, roll);
  });

  return null;
}

/* ---------------- Main Stone Tomb Attack ---------------- */
export interface StoneTombAttackProps {
  trigger?: number;
  playing?: boolean;
  pokemonId?: number;
  onDone?: () => void;
}

export default function StoneTombAttack({
  trigger = 0,
  playing = true,
  pokemonId,
  onDone,
}: StoneTombAttackProps) {
  const { viewport } = useThree();
  const { width, height } = viewport;
  const unit = Math.min(width, height);

  const group = useRef<THREE.Group | null>(null);
  const timeRef = useRef({ t: -1 });
  const lastTriggerRef = useRef<number | null>(null);
  const startedFrameRef = useRef(false);
  const doneRef = useRef(false);
  const lastNowRef = useRef(0);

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
    <>
      <SeismicCameraWobble playing={playing} timeRef={timeRef} />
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
        <CenterTargetPokemon
          pokemonId={pokemonId}
          height={height}
          unit={unit}
          timeRef={timeRef}
        />
        <RadialStoneTombCluster
          trigger={trigger}
          width={width}
          height={height}
          unit={unit}
          timeRef={timeRef}
        />
        <ScreenImpactShockwaves
          trigger={trigger}
          width={width}
          height={height}
          unit={unit}
          timeRef={timeRef}
        />
        <CrystallineAuraSpecks
          trigger={trigger}
          width={width}
          height={height}
          unit={unit}
          timeRef={timeRef}
        />
      </group>
    </>
  );
}

export interface StoneTombCanvasOverlayProps {
  trigger: number;
  playing: boolean;
  pokemonId?: number;
  onDone: () => void;
}

export const StoneTombCanvasOverlay: React.FC<StoneTombCanvasOverlayProps> = ({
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
        <StoneTombAttack
          trigger={trigger}
          playing={playing}
          pokemonId={pokemonId}
          onDone={onDone}
        />
      </Canvas>
    </div>
  );
};
