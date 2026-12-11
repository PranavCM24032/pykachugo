import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import * as THREE from 'three';
import { getSafeOverlayDpr, isSoftwareWebGl } from '../utils/webglCapabilities';
import { AttackClock } from './AttackClock';
import { AttackPokemonSprite } from './AttackPokemonSprite';
import { computeThreeCastOrigin, usePokemonAttackMetrics } from './pokemonSpriteTexture';

const FLIGHT_TIME = 0.12;
const DURATION = 0.72;
const clamp01 = (x: number) => Math.min(Math.max(x, 0), 1);

const quadVert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/* ---------------- Anime Moonblast Sphere: White Core -> Pink Flares -> Deep Indigo-Violet Shell -> Ice-Cyan Rim ---------------- */
const moonOrbFrag = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime, uFlight, uFade, uSeed;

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
    v += 0.30 * noise2(p * 2.15 + vec2(5.2, 1.3));
    v += 0.16 * noise2(p * 4.4 + vec2(9.7, 4.1));
    return v;
  }

  void main() {
    if (uFade <= 0.005) discard;

    vec2 p = (vUv - 0.5) * 2.45;
    float r = length(p);
    if (r > 1.22) discard;

    float sphereR = 0.78;
    float rs = r / sphereR;
    float ang = atan(p.y, p.x);

    // 3D spherical projection for swirling internal nebula & curling cyan surface wisps
    float z = sqrt(max(0.0, 1.0 - min(rs * rs, 1.0)));
    vec2 spUv = (p / sphereR) / (0.62 + 0.38 * z);

    // Swirling radial plasma arms flaring from white center into cosmic indigo-violet shell
    float swirlAng = ang + rs * 1.9 - uTime * 3.8 + uSeed;
    float rays = fbm(vec2(cos(swirlAng) * 2.2 + rs * 2.6, sin(swirlAng) * 2.2 - uTime * 1.8));
    float nebula = fbm(spUv * 3.1 + vec2(uTime * 1.6 + uSeed, -uTime * 1.1));
    float fineWisps = fbm(spUv * 6.2 - vec2(uTime * 2.2, uSeed * 0.7));

    float insideBall = 1.0 - smoothstep(0.95, 1.01, rs);

    // Exact anime Moonblast palette from reference frames:
    vec3 pureWhite = vec3(1.85, 1.86, 1.92);
    vec3 neonPink = vec3(1.42, 0.42, 1.08);
    vec3 softMagenta = vec3(1.05, 0.32, 0.96);
    vec3 royalIndigo = vec3(0.24, 0.14, 0.72);
    vec3 deepCosmicViolet = vec3(0.14, 0.07, 0.44);
    vec3 iceCyan = vec3(0.45, 1.38, 1.72);
    vec3 skyCyan = vec3(0.22, 0.92, 1.48);

    // Deep indigo-violet outer body with subtle brighter violet nebula clouds
    vec3 shellCol = mix(deepCosmicViolet, royalIndigo, clamp(nebula * 1.35, 0.0, 1.0));
    shellCol += softMagenta * smoothstep(0.48, 0.85, fineWisps) * 0.42;

    // Pink-magenta inner aura & flaring plasma tendrils radiating out from core
    float radialPinkMask = exp(-pow(rs / 0.62, 2.0)) * (0.65 + 0.55 * rays);
    float flareArms = exp(-pow(rs / 0.76, 1.8)) * smoothstep(0.38, 0.78, rays) * 0.95;
    vec3 col = mix(shellCol, neonPink, clamp(radialPinkMask + flareArms * 0.65, 0.0, 1.0));

    // Blazing pure-white core with irregular starburst rays
    float coreJitter = (rays - 0.5) * 0.18;
    float whiteCore = exp(-pow((rs + coreJitter) / 0.28, 2.1));
    col = mix(col, pureWhite, clamp(whiteCore * 1.18, 0.0, 1.0));

    // Signature bright ice-cyan / sky-blue spherical outer rim + curling cyan energy wisps
    float rimSharp = exp(-pow((rs - 0.945) * 14.0, 2.0));
    float cyanWispArc = exp(-pow((rs - 0.88) * 9.0, 2.0)) * smoothstep(0.45, 0.82, fbm(vec2(ang * 3.5 + uTime * 5.0, rs * 4.0)));
    col = mix(col, skyCyan, clamp(rimSharp * 0.75 + cyanWispArc * 0.55, 0.0, 1.0));
    col += iceCyan * rimSharp * 0.95;

    // Outer ice-cyan glow halo breathing softly past the sphere rim
    float outerCyanHalo = exp(-pow(max(rs - 0.94, 0.0) * 5.4, 2.0)) * (1.0 - smoothstep(1.02, 1.35, rs));
    vec3 haloCol = skyCyan * outerCyanHalo * 0.92;

    vec3 finalCol = mix(haloCol, col, insideBall);
    if (insideBall < 0.98) {
      finalCol += haloCol * (1.0 - insideBall * 0.4);
    }

    float finalAlpha = clamp(max(insideBall * 0.96, outerCyanHalo * 0.82), 0.0, 1.0) * uFade;
    gl_FragColor = vec4(finalCol, finalAlpha);
  }
`;

/* ---------------- Expanding Ice-Cyan Moonblast Magic Shockwave Ring ---------------- */
const moonShockFrag = /* glsl */ `
  varying vec2 vUv;
  uniform float uT, uSeed;

  void main() {
    if (uT < 0.0 || uT > 0.54) discard;
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;

    float k = clamp(uT / 0.54, 0.0, 1.0);
    float ease = 1.0 - pow(1.0 - k, 2.5);
    float ringR = 0.24 + 0.72 * ease;
    float fade = pow(1.0 - k, 1.35);

    // Crisp luminous cyan ring matching Gardevoir's Moonblast frame
    float ring = exp(-pow((r - ringR) * 24.0, 2.0));
    float wideHalo = exp(-pow((r - ringR) * 8.5, 2.0)) * 0.42;
    float ang = atan(p.y, p.x);
    float shimmer = 0.82 + 0.18 * sin(ang * 6.0 + uSeed - uT * 10.0);

    vec3 iceCyan = vec3(0.45, 1.38, 1.75);
    vec3 paleWhiteCyan = vec3(1.45, 1.72, 1.85);
    vec3 col = mix(iceCyan, paleWhiteCyan, ring * 0.7);
    float a = clamp((ring + wideHalo) * shimmer, 0.0, 1.0) * fade;
    gl_FragColor = vec4(col, a);
  }
`;

/* ---------------- White 4-Point Diamond Stars & Cyan/Pink Fairy Orbs ---------------- */
const starVert = /* glsl */ `
  varying vec2 vUv;
  varying float vFade;
  varying vec3 vColor;
  varying float vShape;
  attribute float aFade;
  attribute vec3 aCol;
  attribute float aShape;

  void main() {
    vUv = uv;
    vFade = aFade;
    vColor = aCol;
    vShape = aShape;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  }
`;

const starFrag = /* glsl */ `
  varying vec2 vUv;
  varying float vFade;
  varying vec3 vColor;
  varying float vShape;

  void main() {
    if (vFade <= 0.01) discard;
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;

    // 4-point anime star sparkle vs soft glowing cyan/pink orb motes
    float starSpike = exp(-abs(p.x) * 11.0) * exp(-abs(p.y) * 2.8)
                    + exp(-abs(p.y) * 11.0) * exp(-abs(p.x) * 2.8);
    float centerGlow = exp(-r * r * 7.5);
    float starVal = clamp(starSpike * 0.95 + centerGlow * 0.72, 0.0, 1.0);
    float orbVal = exp(-r * r * 4.5);

    float shape = mix(starVal, orbVal, vShape);
    vec3 col = mix(vColor, vec3(1.85, 1.88, 1.95), centerGlow * (1.0 - vShape * 0.55));
    gl_FragColor = vec4(col, shape * vFade);
  }
`;

interface MoonSparkNode {
  x0: number;
  y0: number;
  vx: number;
  vy: number;
  size: number;
  birth: number;
  life: number;
  twinkleOffset: number;
}

function MoonStarBurst({
  impactPos,
  unit,
  trigger,
  playing,
  timeRef,
}: {
  impactPos: THREE.Vector2;
  unit: number;
  trigger: number;
  playing: boolean;
  timeRef: React.MutableRefObject<{ t: number }>;
}) {
  const meshRef = useRef<THREE.InstancedMesh | null>(null);
  const idleClearedRef = useRef(false);
  const count = 46;
  const dummy = useMemo(() => new THREE.Object3D(), []);

  const { geom, fadeAttr, colAttr, shapeAttr } = useMemo(() => {
    const g = new THREE.PlaneGeometry(1, 1);
    const fades = new Float32Array(count);
    const cols = new Float32Array(count * 3);
    const shapes = new Float32Array(count);
    const fAttr = new THREE.InstancedBufferAttribute(fades, 1);
    const cAttr = new THREE.InstancedBufferAttribute(cols, 3);
    const sAttr = new THREE.InstancedBufferAttribute(shapes, 1);
    g.setAttribute('aFade', fAttr);
    g.setAttribute('aCol', cAttr);
    g.setAttribute('aShape', sAttr);
    return { geom: g, fadeAttr: fAttr, colAttr: cAttr, shapeAttr: sAttr };
  }, []);

  const mat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: starVert,
        fragmentShader: starFrag,
        transparent: true,
        depthWrite: false,
        toneMapped: false,
        blending: THREE.AdditiveBlending,
      }),
    []
  );

  const sparkSeeds = useMemo(() => {
    void trigger;
    const palette = [
      new THREE.Color(1.75, 1.82, 1.92), // Pure white diamond star
      new THREE.Color(0.45, 1.42, 1.80), // Electric sky-cyan sparkle
      new THREE.Color(0.72, 1.55, 1.85), // Pale ice-blue mote
      new THREE.Color(1.48, 0.58, 1.18), // Pink-magenta accent glint
    ];

    return Array.from({ length: count }, (_, idx) => {
      const isOrb = idx % 3 === 1 ? 1.0 : 0.0;
      const col = isOrb > 0.5 ? palette[1 + (idx % 2)] : palette[idx % 4 === 3 ? 3 : 0];
      return {
        ang: (idx / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.45,
        startRMul: 0.06 + Math.random() * 0.2,
        spdMul: 0.28 + Math.random() * 0.62,
        isOrb,
        col,
        sizeMul: isOrb > 0.5 ? 0.024 + Math.random() * 0.022 : 0.042 + Math.random() * 0.048,
        birth: FLIGHT_TIME * (0.65 + Math.random() * 0.7),
        life: 0.3 + Math.random() * 0.3,
        twinkleOffset: Math.random() * 12,
      };
    });
  }, [trigger, count]);

  const sparks = useMemo<MoonSparkNode[]>(() => {
    return sparkSeeds.map((s, idx) => {
      colAttr.setXYZ(idx, s.col.r, s.col.g, s.col.b);
      shapeAttr.setX(idx, s.isOrb);
      const startR = unit * s.startRMul;
      const spd = unit * s.spdMul;
      return {
        x0: impactPos.x + Math.cos(s.ang) * startR,
        y0: impactPos.y + Math.sin(s.ang) * startR,
        vx: Math.cos(s.ang) * spd,
        vy: Math.sin(s.ang) * spd,
        size: unit * s.sizeMul,
        birth: s.birth,
        life: s.life,
        twinkleOffset: s.twinkleOffset,
      };
    });
  }, [sparkSeeds, impactPos, unit, colAttr, shapeAttr]);

  useLayoutEffect(() => {
    colAttr.needsUpdate = true;
    shapeAttr.needsUpdate = true;
  }, [sparks, colAttr, shapeAttr]);

  useEffect(() => {
    return () => {
      geom.dispose();
      mat.dispose();
    };
  }, [geom, mat]);

  useFrame(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const t = timeRef.current.t;
    if (!playing || t < 0) {
      if (!idleClearedRef.current) {
        idleClearedRef.current = true;
        dummy.scale.set(0, 0, 0);
        dummy.updateMatrix();
        for (let i = 0; i < count; i++) {
          mesh.setMatrixAt(i, dummy.matrix);
          fadeAttr.setX(i, 0);
        }
        mesh.instanceMatrix.needsUpdate = true;
        fadeAttr.needsUpdate = true;
      }
      return;
    }
    idleClearedRef.current = false;

    for (let i = 0; i < count; i++) {
      const s = sparks[i];
      const age = t - s.birth;
      if (age < 0 || age >= s.life) {
        dummy.scale.set(0, 0, 0);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        fadeAttr.setX(i, 0);
        continue;
      }

      const k = age / s.life;
      const dragPos = (1 - Math.exp(-3.6 * age)) / 3.6;
      const twinkle = 0.65 + 0.35 * Math.sin(t * 28 + s.twinkleOffset);
      const fade = Math.pow(1 - k, 1.3) * twinkle;

      dummy.position.set(s.x0 + s.vx * dragPos, s.y0 + s.vy * dragPos, 0.25);
      // Keep 4-point stars upright like anime sparkles!
      dummy.rotation.set(0, 0, 0);
      const sc = s.size * (0.75 + 0.35 * Math.sin(k * Math.PI));
      dummy.scale.set(sc, sc, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      fadeAttr.setX(i, fade);
    }
    mesh.instanceMatrix.needsUpdate = true;
    fadeAttr.needsUpdate = true;
  });

  return <instancedMesh ref={meshRef} args={[geom, mat, count]} frustumCulled={false} />;
}

/* ---------------- Main Fairy Moonblast Attack ---------------- */
export interface FairyMoonblastAttackProps {
  trigger?: number;
  playing?: boolean;
  pokemonId?: number;
  onDone?: () => void;
}

export default function FairyMoonblastAttack({
  trigger = 0,
  playing = true,
  pokemonId,
  onDone,
}: FairyMoonblastAttackProps) {
  const { viewport } = useThree();
  const { width, height } = viewport;
  const unit = Math.min(width, height);
  const group = useRef<THREE.Group | null>(null);
  const orbMeshRef = useRef<THREE.Mesh | null>(null);
  const orbMatRef = useRef<THREE.ShaderMaterial | null>(null);
  const shockMatRef = useRef<THREE.ShaderMaterial | null>(null);
  const timeRef = useRef({ t: -1 });
  const lastTriggerRef = useRef<number | null>(null);
  const startedFrameRef = useRef(false);
  const doneRef = useRef(false);
  const lastNowRef = useRef(0);

  const setupNorm = useMemo(() => {
    void trigger;
    return {
      startNx: (Math.random() - 0.5) * 0.14,
      startNy: (Math.random() - 0.5) * 0.12,
      targetNx: (Math.random() - 0.5) * 0.34,
      targetNy: (Math.random() - 0.5) * 0.28,
      seed: Math.random() * 100,
    };
  }, [trigger]);

  const setup = useMemo(() => {
    const spanX = Math.min(width, unit * 1.48);
    const spanY = Math.min(height, unit * 1.38);
    const maxStartX = Math.max(0.1, width * 0.5 - unit * 0.22);
    const maxStartY = Math.max(0.1, height * 0.5 - unit * 0.22);
    const maxTargetX = Math.max(0.1, width * 0.5 - unit * 0.28);
    const maxTargetY = Math.max(0.1, height * 0.5 - unit * 0.28);
    const startPos = new THREE.Vector2(
      THREE.MathUtils.clamp(setupNorm.startNx * spanX, -maxStartX, maxStartX),
      THREE.MathUtils.clamp(setupNorm.startNy * spanY, -maxStartY, maxStartY)
    );
    const targetPos = new THREE.Vector2(
      THREE.MathUtils.clamp(setupNorm.targetNx * spanX, -maxTargetX, maxTargetX),
      THREE.MathUtils.clamp(setupNorm.targetNy * spanY, -maxTargetY, maxTargetY)
    );
    const dx = targetPos.x - startPos.x;
    const dy = targetPos.y - startPos.y;
    const len = Math.hypot(dx, dy) || 1;
    return {
      startPos,
      targetPos,
      dirX: dx / len,
      dirY: dy / len,
      quadSize: unit * 0.88,
      shockSize: unit * 1.24,
      seed: setupNorm.seed,
    };
  }, [setupNorm, width, height, unit]);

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

  const shockUniforms = useMemo(
    () => ({
      uT: { value: -1 },
      uSeed: { value: setup.seed },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useLayoutEffect(() => {
    orbUniforms.uSeed.value = setup.seed;
    shockUniforms.uSeed.value = setup.seed;
    shockUniforms.uT.value = -1;
  }, [setup.seed, orbUniforms, shockUniforms]);

  useLayoutEffect(() => {
    if (!playing || trigger <= 0) {
      lastTriggerRef.current = null;
      timeRef.current.t = -1;
      startedFrameRef.current = false;
      doneRef.current = false;
      lastNowRef.current = 0;
      if (group.current) group.current.visible = false;
      if (orbMatRef.current) orbMatRef.current.uniforms.uFade.value = 0;
      if (shockMatRef.current) shockMatRef.current.uniforms.uT.value = -1;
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
  const orbOrigin = useMemo(
    () =>
      computeThreeCastOrigin(
        setup.startPos.x,
        setup.startPos.y,
        pokeSize,
        facingRight,
        pokeMetrics,
        setup.dirX,
        setup.dirY,
        true
      ),
    [setup.startPos.x, setup.startPos.y, pokeSize, facingRight, pokeMetrics, setup.dirX, setup.dirY]
  );

  // Runs AFTER <AttackClock /> because children subscribe before parent in React
  useFrame(() => {
    const t = timeRef.current.t;
    if (!playing || t < 0 || t >= DURATION) {
      if (orbMatRef.current) orbMatRef.current.uniforms.uFade.value = 0;
      if (shockMatRef.current) shockMatRef.current.uniforms.uT.value = -1;
      return;
    }

    const flight = clamp01(t / FLIGHT_TIME);
    const proj = Math.pow(flight, 1.55);
    const impactAge = Math.max(0, t - FLIGHT_TIME);
    const expandBurst =
      t >= FLIGHT_TIME ? 1.0 + 0.2 * Math.sin(Math.min(1, impactAge / 0.16) * Math.PI * 0.5) : 1.0;
    const scale = (0.14 + 0.86 * proj) * expandBurst;
    const entryFade = clamp01(t / 0.035);
    const fade = entryFade * (1.0 - clamp01((t - 0.28) / (DURATION - 0.28)));

    const px = orbOrigin.x + (setup.targetPos.x - orbOrigin.x) * proj;
    const py = orbOrigin.y + (setup.targetPos.y - orbOrigin.y) * proj;

    if (orbMeshRef.current) {
      orbMeshRef.current.position.set(px, py, 0.22);
      orbMeshRef.current.scale.set(scale, scale, 1);
    }
    if (orbMatRef.current) {
      orbMatRef.current.uniforms.uTime.value = t;
      orbMatRef.current.uniforms.uFlight.value = flight;
      orbMatRef.current.uniforms.uFade.value = Math.pow(fade, 1.2);
    }
    if (shockMatRef.current) {
      shockMatRef.current.uniforms.uT.value = t - FLIGHT_TIME;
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
        castPeakFrac={0.16}
        facingRight={facingRight}
      />
      <mesh position={[setup.targetPos.x, setup.targetPos.y, 0.2]}>
        <planeGeometry args={[setup.shockSize, setup.shockSize]} />
        <shaderMaterial
          ref={shockMatRef}
          vertexShader={quadVert}
          fragmentShader={moonShockFrag}
          transparent
          depthWrite={false}
          toneMapped={false}
          blending={THREE.AdditiveBlending}
          uniforms={shockUniforms}
        />
      </mesh>
      <mesh ref={orbMeshRef}>
        <planeGeometry args={[setup.quadSize, setup.quadSize]} />
        <shaderMaterial
          ref={orbMatRef}
          vertexShader={quadVert}
          fragmentShader={moonOrbFrag}
          transparent
          depthWrite={false}
          toneMapped={false}
          uniforms={orbUniforms}
        />
      </mesh>
      <MoonStarBurst
        impactPos={setup.targetPos}
        unit={unit}
        trigger={trigger}
        playing={playing}
        timeRef={timeRef}
      />
    </group>
  );
}

export interface FairyMoonblastCanvasOverlayProps {
  trigger: number;
  playing: boolean;
  pokemonId?: number;
  onDone: () => void;
  onWebGLUnavailable?: () => void;
}

export const FairyMoonblastCanvasOverlay: React.FC<FairyMoonblastCanvasOverlayProps> = ({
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
        <FairyMoonblastAttack trigger={trigger} playing={playing} pokemonId={pokemonId} onDone={onDone} />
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
