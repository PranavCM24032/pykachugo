import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import * as THREE from 'three';
import { getSafeOverlayDpr, isSoftwareWebGl } from '../utils/webglCapabilities';
import { AttackClock } from './AttackClock';
import { AttackPokemonSprite } from './AttackPokemonSprite';
import { computeThreeCastOrigin, usePokemonAttackMetrics } from './pokemonSpriteTexture';

/**
 * Dazzling Gleam Visual Timeline (0.0s -> 1.0s):
 * - 0.0s–0.3s (Charge): Radial glow (#FFFFFF core -> #FF80DF outer tint) expanding around caster.
 * - 0.3s–0.6s (Flash/Wave): Additive white/magenta screen flash & prismatic beam wave sweeping across foes.
 * - 0.3s–1.0s (Sparkles): 34 twinkling 4-pointed star particles (#FFF0FA, #AEE2FF, #FFE680) across target area.
 * - 0.5s      (Impact): Brief white/pink hit-flash on affected targets.
 */
const CHARGE_END = 0.3;
const WAVE_END = 0.6;
const IMPACT_AT = 0.5;
const DURATION = 1.0;
const clamp01 = (x: number) => Math.min(Math.max(x, 0), 1);

const quadVert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/* ---------------- 1. Caster Radial Charge Glow (#FFFFFF core, #FF80DF outer tint + subtle prism halo) ---------------- */
const gleamChargeFrag = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime, uSeed;

  void main() {
    float t = uTime;
    if (t < 0.0 || t > 0.38) discard;

    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.2) discard;
    float ang = atan(p.y, p.x);

    float chargeProg = clamp(t / 0.30, 0.0, 1.0);
    float ease = 1.0 - pow(1.0 - chargeProg, 2.2);
    float fade = clamp(t / 0.04, 0.0, 1.0) * (1.0 - smoothstep(0.28, 0.38, t));

    // Radial starburst rays gathering around caster before erupting at 0.3s
    float spikes = pow(0.5 + 0.5 * sin(ang * 10.0 + uSeed - t * 9.0), 4.0);
    float subSpikes = pow(0.5 + 0.5 * cos(ang * 16.0 - uSeed + t * 6.0), 5.0);
    float beamShape = (spikes * 0.65 + subSpikes * 0.45) * smoothstep(0.10, 0.45, r) * (1.0 - smoothstep(0.45, 0.98 * (0.35 + 0.65 * ease), r));

    // Expanding radial orb: #FFFFFF core -> #FF80DF outer magenta tint
    float coreRadius = 0.14 + 0.24 * ease;
    float whiteCore = exp(-pow(r / coreRadius, 2.0));
    float pinkOuter = exp(-pow(r / (coreRadius * 2.15), 1.8));
    // Soft Gardevoir-style rainbow prism ring near the outer boundary
    float prismRing = exp(-pow((r - (0.24 + 0.58 * ease)) / 0.11, 2.0)) * 0.45;
    vec3 prismTint = vec3(
      0.95 + 0.35 * sin(ang * 2.0 + 0.0),
      0.82 + 0.35 * sin(ang * 2.0 + 2.094),
      0.98 + 0.35 * sin(ang * 2.0 + 4.188)
    );

    vec3 pureWhite = vec3(1.85, 1.85, 1.88); // #FFFFFF HDR core
    vec3 outerPink = vec3(1.45, 0.50, 1.22); // #FF80DF HDR tint

    vec3 col = outerPink * (pinkOuter * 1.15 + beamShape * 0.72)
             + prismTint * prismRing * 0.58
             + pureWhite * (whiteCore * 1.35 + beamShape * 0.42);

    float alpha = clamp(pinkOuter * 0.90 + whiteCore * 0.95 + beamShape * 0.72 + prismRing * 0.5, 0.0, 1.0) * fade;
    if (alpha <= 0.004) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

/* ---------------- 2. Additive White/Magenta Flash Wave + Prismatic Light Burst (0.3s -> 0.6s) ---------------- */
const gleamWaveFlashFrag = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime, uDirX, uDirY, uSeed;

  void main() {
    float t = uTime;
    if (t < 0.28 || t > 0.64) discard;

    float k = clamp((t - 0.30) / 0.30, 0.0, 1.0);
    float fade = clamp((t - 0.28) / 0.045, 0.0, 1.0) * (1.0 - smoothstep(0.50, 0.63, t));

    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    float ang = atan(p.y, p.x);

    // Sweeping translucent magenta-white dome wave surging from caster across opponents (image_ebd73825.png)
    vec2 sweepCenter = vec2(-uDirX, -uDirY) * (0.45 - k * 0.65);
    float domeDist = length(p - sweepCenter);
    float waveFront = 0.28 + k * 1.55;
    float waveEdge = exp(-pow((domeDist - waveFront) / 0.14, 2.0));
    float domeFill = (1.0 - smoothstep(waveFront * 0.72, waveFront + 0.06, domeDist)) * 0.52;

    // Multi-hue radiant prism streaks bursting out (image_98465b49.png)
    float streakA = pow(0.5 + 0.5 * sin(ang * 18.0 + uSeed - k * 4.0), 4.0);
    float streakB = pow(0.5 + 0.5 * cos(ang * 29.0 - uSeed * 1.4 + k * 3.0), 5.0);
    float rays = (streakA * 0.72 + streakB * 0.55) * smoothstep(0.12, 0.42, domeDist) * (1.0 - smoothstep(waveFront * 0.78, waveFront + 0.32, domeDist));

    vec3 prismCol = vec3(
      1.15 + 0.42 * sin(ang * 5.0 + 0.0),
      0.85 + 0.48 * sin(ang * 5.0 + 2.094),
      1.28 + 0.38 * sin(ang * 5.0 + 4.188)
    );
    vec3 whiteCore = vec3(1.75, 1.72, 1.80);
    vec3 magentaTint = vec3(1.48, 0.48, 1.24); // #FF80DF

    // Brief full-screen additive flash crest peaking around 0.34s–0.44s
    float screenFlash = exp(-pow((k - 0.25) / 0.22, 2.0)) * 0.44 * (1.0 - r * 0.35);

    vec3 col = magentaTint * (domeFill * 0.95 + screenFlash * 0.65)
             + prismCol * rays * 0.88
             + whiteCore * (waveEdge * 1.18 + screenFlash * 0.85);

    float alpha = clamp(domeFill * 0.68 + waveEdge * 0.92 + rays * 0.75 + screenFlash, 0.0, 0.95) * fade;
    if (alpha <= 0.004) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

/* ---------------- 3. Brief White/Pink Hit-Flash on Affected Targets (centered at t = 0.5s) ---------------- */
const impactHitFlashFrag = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime;

  void main() {
    float dt = uTime - 0.50;
    if (dt < -0.05 || dt > 0.17) discard;

    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;

    float env = exp(-pow(dt / 0.065, 2.0));
    float core = exp(-r * r * 6.5);
    float ring = exp(-pow((r - (0.28 + max(dt, 0.0) * 2.4)) / 0.09, 2.0));

    vec3 whiteCol = vec3(1.92, 1.88, 1.96);
    vec3 pinkCol = vec3(1.52, 0.52, 1.25); // #FF80DF
    vec3 col = mix(pinkCol, whiteCol, clamp(core * 1.2, 0.0, 1.0)) * (core + ring * 0.65);

    float alpha = clamp((core * 0.95 + ring * 0.72) * env, 0.0, 1.0);
    if (alpha <= 0.004) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

/* ---------------- 4. 34 Twinkling Four-Pointed Star Sparkles (0.3s -> 1.0s) ---------------- */
const sparkleVert = /* glsl */ `
  varying vec2 vUv;
  varying float vFade;
  varying vec3 vColor;
  attribute float aFade;
  attribute vec3 aCol;

  void main() {
    vUv = uv;
    vFade = aFade;
    vColor = aCol;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  }
`;

const sparkleFrag = /* glsl */ `
  varying vec2 vUv;
  varying float vFade;
  varying vec3 vColor;

  void main() {
    if (vFade <= 0.01) discard;
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;

    // Crisp 4-pointed twinkling diamond star silhouette
    float hArm = exp(-abs(p.y) * 12.0) * exp(-abs(p.x) * 2.5);
    float vArm = exp(-abs(p.x) * 12.0) * exp(-abs(p.y) * 2.5);
    float core = exp(-r * r * 8.5);
    float shape = clamp(hArm + vArm + core * 0.85, 0.0, 1.0);

    vec3 col = mix(vColor * 1.35, vec3(1.92, 1.90, 1.96), core * 0.75);
    gl_FragColor = vec4(col, shape * vFade);
  }
`;

interface SparkleNode {
  x0: number;
  y0: number;
  vx: number;
  vy: number;
  baseSize: number;
  birth: number;
  life: number;
  twinklePhase: number;
  rotSpeed: number;
}

function DazzlingSparkles({
  targetPos,
  unit,
  trigger,
  playing,
  timeRef,
}: {
  targetPos: THREE.Vector2;
  unit: number;
  trigger: number;
  playing: boolean;
  timeRef: React.MutableRefObject<{ t: number }>;
}) {
  const meshRef = useRef<THREE.InstancedMesh | null>(null);
  const idleClearedRef = useRef(false);
  // 34 twinkling four-pointed stars (within requested 25–40 count)
  const count = 34;
  const dummy = useMemo(() => new THREE.Object3D(), []);

  const { geom, fadeAttr, colAttr } = useMemo(() => {
    const g = new THREE.PlaneGeometry(1, 1);
    const fades = new Float32Array(count);
    const cols = new Float32Array(count * 3);
    const fAttr = new THREE.InstancedBufferAttribute(fades, 1);
    const cAttr = new THREE.InstancedBufferAttribute(cols, 3);
    g.setAttribute('aFade', fAttr);
    g.setAttribute('aCol', cAttr);
    return { geom: g, fadeAttr: fAttr, colAttr: cAttr };
  }, []);

  const mat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: sparkleVert,
        fragmentShader: sparkleFrag,
        transparent: true,
        depthWrite: false,
        toneMapped: false,
        blending: THREE.AdditiveBlending,
      }),
    []
  );

  const sparkleSeeds = useMemo(() => {
    void trigger;
    // Exact spec palette: #FFF0FA (pearl pink-white), #AEE2FF (sky blue), #FFE680 (soft gold)
    const palette = [
      new THREE.Color('#FFF0FA'),
      new THREE.Color('#AEE2FF'),
      new THREE.Color('#FFE680'),
    ];

    return Array.from({ length: count }, (_, idx) => {
      const ang = (idx / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.5;
      const spreadR = 0.05 + Math.random() * 0.36;
      return {
        ang,
        spreadR,
        driftSpd: 0.06 + Math.random() * 0.22,
        sizeMul: 0.042 + Math.random() * 0.056,
        birth: CHARGE_END + Math.random() * 0.22,
        life: 0.42 + Math.random() * 0.26,
        twinklePhase: Math.random() * Math.PI * 2,
        rotSpeed: (Math.random() - 0.5) * 1.4,
        color: palette[idx % palette.length],
      };
    });
  }, [trigger]);

  const nodes = useMemo<SparkleNode[]>(() => {
    return sparkleSeeds.map((s, idx) => {
      colAttr.setXYZ(idx, s.color.r, s.color.g, s.color.b);
      const r0 = unit * s.spreadR;
      const spd = unit * s.driftSpd;
      return {
        x0: targetPos.x + Math.cos(s.ang) * r0,
        y0: targetPos.y + Math.sin(s.ang) * r0,
        vx: Math.cos(s.ang) * spd,
        vy: Math.sin(s.ang) * spd + 0.04 * unit,
        baseSize: unit * s.sizeMul,
        birth: s.birth,
        life: s.life,
        twinklePhase: s.twinklePhase,
        rotSpeed: s.rotSpeed,
      };
    });
  }, [sparkleSeeds, targetPos, unit, colAttr]);

  useLayoutEffect(() => {
    colAttr.needsUpdate = true;
  }, [nodes, colAttr]);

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
      const n = nodes[i];
      const age = t - n.birth;
      if (age < 0 || age >= n.life || t > DURATION) {
        dummy.scale.set(0, 0, 0);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        fadeAttr.setX(i, 0);
        continue;
      }

      const k = age / n.life;
      const drift = (1 - Math.exp(-3.0 * age)) / 3.0;
      const twinkle = 0.55 + 0.45 * Math.sin(t * 24.0 + n.twinklePhase);
      const scaleEnv = Math.sin(Math.min(1, k * 1.1) * Math.PI) * (0.7 + 0.3 * twinkle);
      const fade = Math.pow(1 - k, 1.25) * twinkle * (1.0 - clamp01((t - 0.85) / 0.15));

      dummy.position.set(n.x0 + n.vx * drift, n.y0 + n.vy * drift, 0.27);
      dummy.rotation.set(0, 0, age * n.rotSpeed);
      const sc = Math.max(0.001, n.baseSize * scaleEnv);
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

/* ---------------- Main Dazzling Gleam Attack Overlay ---------------- */
export interface DazzlingGleamAttackProps {
  trigger?: number;
  playing?: boolean;
  pokemonId?: number;
  onDone?: () => void;
}

export default function DazzlingGleamAttack({
  trigger = 0,
  playing = true,
  pokemonId,
  onDone,
}: DazzlingGleamAttackProps) {
  const { viewport } = useThree();
  const { width, height } = viewport;
  const unit = Math.min(width, height);
  const group = useRef<THREE.Group | null>(null);
  const chargeMeshRef = useRef<THREE.Mesh | null>(null);
  const waveMeshRef = useRef<THREE.Mesh | null>(null);
  const hitMeshRef = useRef<THREE.Mesh | null>(null);
  const chargeMatRef = useRef<THREE.ShaderMaterial | null>(null);
  const waveMatRef = useRef<THREE.ShaderMaterial | null>(null);
  const hitMatRef = useRef<THREE.ShaderMaterial | null>(null);
  const timeRef = useRef({ t: -1 });
  const lastTriggerRef = useRef<number | null>(null);
  const startedFrameRef = useRef(false);
  const doneRef = useRef(false);
  const lastNowRef = useRef(0);

  const setupNorm = useMemo(() => {
    void trigger;
    const ang = Math.random() * Math.PI * 2;
    return {
      casterNx: -Math.cos(ang) * 0.22,
      casterNy: -Math.sin(ang) * 0.18,
      targetNx: Math.cos(ang) * 0.12 + (Math.random() - 0.5) * 0.08,
      targetNy: Math.sin(ang) * 0.1 + (Math.random() - 0.5) * 0.08,
      seed: Math.random() * 100,
    };
  }, [trigger]);

  const setup = useMemo(() => {
    const spanX = Math.min(width, unit * 1.48);
    const spanY = Math.min(height, unit * 1.38);
    const maxX = Math.max(0.1, width * 0.5 - unit * 0.22);
    const maxY = Math.max(0.1, height * 0.5 - unit * 0.22);
    const casterPos = new THREE.Vector2(
      THREE.MathUtils.clamp(setupNorm.casterNx * spanX, -maxX, maxX),
      THREE.MathUtils.clamp(setupNorm.casterNy * spanY, -maxY, maxY)
    );
    const targetPos = new THREE.Vector2(
      THREE.MathUtils.clamp(setupNorm.targetNx * spanX, -maxX, maxX),
      THREE.MathUtils.clamp(setupNorm.targetNy * spanY, -maxY, maxY)
    );
    const dx = targetPos.x - casterPos.x;
    const dy = targetPos.y - casterPos.y;
    const len = Math.hypot(dx, dy) || 1;
    return {
      casterPos,
      targetPos,
      dirX: dx / len,
      dirY: dy / len,
      seed: setupNorm.seed,
    };
  }, [setupNorm, width, height, unit]);

  const chargeUniforms = useMemo(
    () => ({
      uTime: { value: -1 },
      uSeed: { value: setup.seed },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const waveUniforms = useMemo(
    () => ({
      uTime: { value: -1 },
      uDirX: { value: setup.dirX },
      uDirY: { value: setup.dirY },
      uSeed: { value: setup.seed },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const hitUniforms = useMemo(
    () => ({
      uTime: { value: -1 },
    }),
    []
  );

  useLayoutEffect(() => {
    chargeUniforms.uSeed.value = setup.seed;
    waveUniforms.uSeed.value = setup.seed;
    waveUniforms.uDirX.value = setup.dirX;
    waveUniforms.uDirY.value = setup.dirY;
  }, [setup, chargeUniforms, waveUniforms]);

  useLayoutEffect(() => {
    if (!playing || trigger <= 0) {
      lastTriggerRef.current = null;
      timeRef.current.t = -1;
      startedFrameRef.current = false;
      doneRef.current = false;
      lastNowRef.current = 0;
      if (group.current) group.current.visible = false;
      if (chargeMatRef.current) chargeMatRef.current.uniforms.uTime.value = -1;
      if (waveMatRef.current) waveMatRef.current.uniforms.uTime.value = -1;
      if (hitMatRef.current) hitMatRef.current.uniforms.uTime.value = -1;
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
      if (chargeMeshRef.current) chargeMeshRef.current.visible = false;
      if (waveMeshRef.current) waveMeshRef.current.visible = false;
      if (hitMeshRef.current) hitMeshRef.current.visible = false;
      if (chargeMatRef.current) chargeMatRef.current.uniforms.uTime.value = -1;
      if (waveMatRef.current) waveMatRef.current.uniforms.uTime.value = -1;
      if (hitMatRef.current) hitMatRef.current.uniforms.uTime.value = -1;
      return;
    }

    if (chargeMeshRef.current && chargeMatRef.current) {
      chargeMeshRef.current.visible = t <= 0.36;
      chargeMatRef.current.uniforms.uTime.value = t;
    }
    if (waveMeshRef.current && waveMatRef.current) {
      waveMeshRef.current.visible = t >= 0.28 && t <= 0.66;
      waveMatRef.current.uniforms.uTime.value = t;
    }
    if (hitMeshRef.current && hitMatRef.current) {
      hitMeshRef.current.visible = t >= 0.44 && t <= 0.72;
      hitMatRef.current.uniforms.uTime.value = t;
    }
  });

  // Expose timeline landmarks for reference clarity
  void CHARGE_END;
  void WAVE_END;
  void IMPACT_AT;

  const pokeSize = unit * 0.3;
  const pokeMetrics = usePokemonAttackMetrics(pokemonId);
  const facingRight = setup.dirX >= 0;
  const castOrigin = useMemo(
    () =>
      computeThreeCastOrigin(
        setup.casterPos.x,
        setup.casterPos.y,
        pokeSize,
        facingRight,
        pokeMetrics,
        setup.dirX,
        setup.dirY,
        false
      ),
    [setup.casterPos.x, setup.casterPos.y, pokeSize, facingRight, pokeMetrics, setup.dirX, setup.dirY]
  );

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
        x={setup.casterPos.x}
        y={setup.casterPos.y}
        z={0.12}
        size={pokeSize}
        castDirX={setup.dirX}
        castDirY={setup.dirY}
        castPeakFrac={0.28}
        facingRight={facingRight}
      />

      {/* 0.0s–0.3s: Expanding Radial Caster Glow (#FFFFFF core, #FF80DF outer tint) */}
      <mesh ref={chargeMeshRef} position={[castOrigin.x, castOrigin.y, 0.21]}>
        <planeGeometry args={[unit * 1.15, unit * 1.15]} />
        <shaderMaterial
          ref={chargeMatRef}
          vertexShader={quadVert}
          fragmentShader={gleamChargeFrag}
          transparent
          depthWrite={false}
          toneMapped={false}
          blending={THREE.AdditiveBlending}
          uniforms={chargeUniforms}
        />
      </mesh>

      {/* 0.3s–0.6s: Additive White/Magenta Flash Wave & Prismatic Light Burst Sweeping Across Viewport */}
      <mesh ref={waveMeshRef} position={[0, 0, 0.23]}>
        <planeGeometry args={[width * 1.2, height * 1.2]} />
        <shaderMaterial
          ref={waveMatRef}
          vertexShader={quadVert}
          fragmentShader={gleamWaveFlashFrag}
          transparent
          depthWrite={false}
          toneMapped={false}
          blending={THREE.AdditiveBlending}
          uniforms={waveUniforms}
        />
      </mesh>

      {/* 0.5s: Brief White/Pink Hit-Flash on Affected Targets */}
      <mesh ref={hitMeshRef} position={[setup.targetPos.x, setup.targetPos.y, 0.25]}>
        <planeGeometry args={[unit * 0.92, unit * 0.92]} />
        <shaderMaterial
          ref={hitMatRef}
          vertexShader={quadVert}
          fragmentShader={impactHitFlashFrag}
          transparent
          depthWrite={false}
          toneMapped={false}
          blending={THREE.AdditiveBlending}
          uniforms={hitUniforms}
        />
      </mesh>

      {/* 0.3s–1.0s: 34 Twinkling Four-Pointed Star Sparkles (#FFF0FA, #AEE2FF, #FFE680) */}
      <DazzlingSparkles
        targetPos={setup.targetPos}
        unit={unit}
        trigger={trigger}
        playing={playing}
        timeRef={timeRef}
      />
    </group>
  );
}

export interface DazzlingGleamCanvasOverlayProps {
  trigger: number;
  playing: boolean;
  pokemonId?: number;
  onDone: () => void;
  onWebGLUnavailable?: () => void;
}

export const DazzlingGleamCanvasOverlay: React.FC<DazzlingGleamCanvasOverlayProps> = ({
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
        <DazzlingGleamAttack trigger={trigger} playing={playing} pokemonId={pokemonId} onDone={onDone} />
        {!softwareGl && (
          <EffectComposer multisampling={0}>
            <Bloom
              mipmapBlur
              levels={4}
              intensity={0.62}
              luminanceThreshold={0.98}
              luminanceSmoothing={0.25}
            />
          </EffectComposer>
        )}
      </Canvas>
    </div>
  );
};
