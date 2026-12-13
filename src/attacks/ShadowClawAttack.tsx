import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import * as THREE from 'three';
import { getSafeOverlayDpr, isSoftwareWebGl } from '../utils/webglCapabilities';
import { AttackClock } from './AttackClock';
import { AttackPokemonSprite } from './AttackPokemonSprite';

const HEAD_TIME = 0.13;
const DURATION = 0.74;

const clamp01 = (x: number) => Math.min(Math.max(x, 0), 1);
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

/* ---------------- Jagged Pitch-Black & Violet-Magenta Shadow Claw Tear ---------------- */
const clawVert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const clawFrag = /* glsl */ `
  varying vec2 vUv;
  uniform float uHead, uFade, uBend, uSeed, uTime;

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

  float fbmStreak(vec2 p) {
    float v = 0.0;
    v += 0.55 * noise2(p);
    v += 0.30 * noise2(p * vec2(2.1, 2.3) + vec2(7.3, 13.1));
    v += 0.15 * noise2(p * vec2(4.3, 4.7) + vec2(19.7, 3.7));
    return v;
  }

  void main() {
    float x = vUv.x;
    if (x > uHead || uFade <= 0.005) discard;

    // Slight natural claw arc
    float curveCenter = uBend * sin(x * 3.14159);
    float y = (vUv.y - 0.5 - curveCenter) * 2.0;

    // Sharp razor-tapered needle tips at both ends, bold jagged middle
    float headSoft = smoothstep(uHead, max(uHead - 0.14, 0.0), x);
    float taper = pow(clamp(sin(3.14159 * pow(x, 0.88)), 0.0, 1.0), 0.72);
    float tipSharpen = smoothstep(0.0, 0.08, x) * smoothstep(1.0, 0.86, x);
    float env = mix(0.22, 1.0, uFade) * taper * (0.4 + 0.6 * headSoft);
    env = max(env, 0.0001);

    // High-frequency longitudinal brush/claw-tear streaks (creates torn ink & splintered edges)
    float streakFine = fbmStreak(vec2(x * 4.2 + uSeed, y * 17.5 + uSeed * 0.7));
    float streakCoarse = fbmStreak(vec2(x * 1.9 - uSeed * 0.5, y * 8.0 - uTime * 2.2));
    float jagEdge = (streakFine - 0.5) * 0.58 + (streakCoarse - 0.5) * 0.34;

    // Distance normalized to envelope width
    float dCore = abs(y) / (env * 0.34);
    float dJagged = dCore + jagEdge * (0.85 + 0.65 * dCore);

    // Main pitch-black torn gash
    float blackBody = 1.0 - smoothstep(0.62, 0.92, dJagged);
    // Detached parallel black ink slivers along the edges of the tear
    float sliverNoise = noise2(vec2(x * 13.5 + uSeed * 2.1, y * 34.0));
    float sliverBand = smoothstep(0.75, 1.15, dCore) * (1.0 - smoothstep(1.35, 2.05, dCore));
    float blackSlivers = sliverBand * smoothstep(0.66, 0.82, sliverNoise) * smoothstep(0.06, 0.22, x);

    float blackMask = clamp(blackBody + blackSlivers * 0.92, 0.0, 1.0) * tipSharpen;

    // Streaky purple & hot neon-magenta energy streaks hugging & flaring past the black tear
    float auraNoise = fbmStreak(vec2(x * 3.4 - uTime * 3.5 + uSeed, y * 13.5 + uSeed * 1.3));
    float auraWidth = env * (0.72 + 0.42 * auraNoise);
    float dAura = abs(y) / max(auraWidth, 0.0001);

    float purpleStreak = exp(-pow(max(dAura - 0.25, 0.0), 1.75) * 3.4) * (0.45 + 0.95 * auraNoise);
    float magentaRim = exp(-pow((dJagged - 0.96) * 3.8, 2.0)) * (0.65 + 0.65 * streakCoarse);
    float hotPinkHighlight = exp(-pow((dJagged - 0.88) * 7.5, 2.0)) * smoothstep(0.42, 0.78, streakFine);

    vec3 deepPurple = vec3(0.48, 0.12, 0.92);
    vec3 vividMagenta = vec3(0.95, 0.22, 0.95);
    vec3 hotWhitePink = vec3(1.45, 0.78, 1.55);
    vec3 pitchVoid = vec3(0.012, 0.002, 0.028);

    vec3 glowCol = (deepPurple * purpleStreak * 1.25
                 + vividMagenta * magentaRim * 1.65
                 + hotWhitePink * hotPinkHighlight * 1.35) * 1.35;

    // Pitch-black shadow core punches crisply in front of the glowing purple/magenta streaks
    vec3 col = mix(glowCol, pitchVoid, clamp(blackMask * 0.98, 0.0, 0.98));

    float glowAlpha = clamp(purpleStreak * 0.88 + magentaRim * 0.95 + hotPinkHighlight * 0.8, 0.0, 1.0);
    float alpha = clamp(max(blackMask * 0.98, glowAlpha), 0.0, 1.0) * uFade * smoothstep(0.0, 0.04, x);

    gl_FragColor = vec4(col, alpha);
  }
`;

interface ClawTalonSpec {
  start: THREE.Vector3;
  end: THREE.Vector3;
  delay: number;
  thickness: number;
  bend: number;
  seed: number;
}

interface ClawTalonProps {
  spec: ClawTalonSpec;
  timeRef: React.MutableRefObject<{ t: number }>;
}

function ClawTalon({ spec, timeRef }: ClawTalonProps) {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const length = spec.start.distanceTo(spec.end);
  const angle = Math.atan2(spec.end.y - spec.start.y, spec.end.x - spec.start.x);
  const mid = useMemo(
    () => spec.start.clone().add(spec.end).multiplyScalar(0.5),
    [spec.start, spec.end]
  );

  const uniforms = useMemo(
    () => ({
      uHead: { value: 0 },
      uFade: { value: 1 },
      uBend: { value: spec.bend },
      uSeed: { value: spec.seed },
      uTime: { value: 0 },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useLayoutEffect(() => {
    uniforms.uBend.value = spec.bend;
    uniforms.uSeed.value = spec.seed;
    uniforms.uHead.value = 0;
    uniforms.uFade.value = 0;
  }, [spec.bend, spec.seed, uniforms]);

  useFrame(() => {
    if (!matRef.current) return;
    const localT = timeRef.current.t - spec.delay;
    const u = matRef.current.uniforms;
    if (localT < 0) {
      u.uHead.value = 0;
      u.uFade.value = 0;
      return;
    }
    u.uTime.value = localT;
    u.uHead.value = easeOut(clamp01(localT / HEAD_TIME));
    // Hold razor-sharp briefly, then quickly dissolve away
    u.uFade.value = 1 - clamp01((localT - 0.24) / 0.34);
  });

  return (
    <mesh position={[mid.x, mid.y, 0.2]} rotation={[0, 0, angle]}>
      <planeGeometry args={[length, spec.thickness]} />
      <shaderMaterial
        ref={matRef}
        vertexShader={clawVert}
        fragmentShader={clawFrag}
        transparent
        depthWrite={false}
        toneMapped={false}
        uniforms={uniforms}
      />
    </mesh>
  );
}

/* ---------------- Flying Black Ink & Violet-Magenta Claw Splinters ---------------- */
interface SplinterParticle {
  x0: number;
  y0: number;
  vx: number;
  vy: number;
  angle: number;
  len: number;
  wid: number;
  birth: number;
  life: number;
  color: THREE.Color;
}

interface ClawSplintersProps {
  talons: ClawTalonSpec[];
  unit: number;
  trigger: number;
  playing: boolean;
  timeRef: React.MutableRefObject<{ t: number }>;
}

function ClawSplinters({ talons, unit, trigger, playing, timeRef }: ClawSplintersProps) {
  const meshRef = useRef<THREE.InstancedMesh | null>(null);
  const idleClearedRef = useRef(false);
  const perTalon = 18;
  const count = talons.length * perTalon;

  const dummy = useMemo(() => new THREE.Object3D(), []);
  const geom = useMemo(() => new THREE.PlaneGeometry(1, 1), []);
  const mat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: '#ffffff',
        transparent: true,
        depthWrite: false,
        toneMapped: false,
      }),
    []
  );

  const splinterSeeds = useMemo(() => {
    void trigger;
    return Array.from({ length: count }, () => ({
      f: 0.14 + Math.random() * 0.72,
      sideSign: Math.random() < 0.5 ? -1 : 1,
      lateralMul: 0.015 + Math.random() * 0.04,
      spreadOff: 0.14 + Math.random() * 0.48,
      spdMul: 0.28 + Math.random() * 0.58,
      colorIdx: Math.random() < 0.42 ? (Math.random() < 0.5 ? 0 : 1) : 2 + Math.floor(Math.random() * 3),
      lenMul: 0.045 + Math.random() * 0.085,
      widMul: 0.005 + Math.random() * 0.009,
      life: 0.24 + Math.random() * 0.24,
    }));
  }, [trigger, count]);

  const particles = useMemo<SplinterParticle[]>(() => {
    const out: SplinterParticle[] = [];
    const palette = [
      new THREE.Color('#07010f'), // Pitch black torn splinter
      new THREE.Color('#0c0218'), // Deep void sliver
      new THREE.Color('#9333ea'), // Vivid purple streak
      new THREE.Color('#e879f9'), // Hot neon magenta shard
      new THREE.Color('#f5d0fe'), // Bright pink-violet spark
    ];

    talons.forEach((talon, ti) => {
      const dir = new THREE.Vector2(talon.end.x - talon.start.x, talon.end.y - talon.start.y);
      const len = dir.length();
      if (len > 1e-5) dir.divideScalar(len);
      else dir.set(1, 0);
      const nrm = new THREE.Vector2(-dir.y, dir.x);
      const baseAngle = Math.atan2(dir.y, dir.x);

      for (let j = 0; j < perTalon; j++) {
        const s = splinterSeeds[ti * perTalon + j];
        const along = talon.start.clone().lerp(talon.end, s.f);
        const bendShift = talon.bend * Math.sin(s.f * Math.PI) * talon.thickness * 0.45;
        const lateral = s.lateralMul * unit * s.sideSign + bendShift;
        const spreadAngle = baseAngle + s.sideSign * s.spreadOff;
        const speed = s.spdMul * unit;

        out.push({
          x0: along.x + nrm.x * lateral,
          y0: along.y + nrm.y * lateral,
          vx: Math.cos(spreadAngle) * speed,
          vy: Math.sin(spreadAngle) * speed,
          angle: spreadAngle,
          len: unit * s.lenMul,
          wid: unit * s.widMul,
          birth: talon.delay + (1 - Math.pow(1 - s.f, 1 / 3)) * HEAD_TIME,
          life: s.life,
          color: palette[s.colorIdx],
        });
      }
    });
    return out;
  }, [splinterSeeds, talons, unit]);

  useLayoutEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    particles.forEach((p, idx) => {
      mesh.setColorAt(idx, p.color);
    });
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [particles]);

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
        }
        mesh.instanceMatrix.needsUpdate = true;
      }
      return;
    }
    idleClearedRef.current = false;

    for (let i = 0; i < count; i++) {
      const p = particles[i];
      const age = t - p.birth;
      if (age < 0 || age >= p.life) {
        dummy.scale.set(0, 0, 0);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        continue;
      }

      const k = age / p.life;
      const easeDrag = (1 - Math.exp(-4.2 * age)) / 4.2;
      const fade = Math.pow(1 - k, 1.35);

      dummy.position.set(p.x0 + p.vx * easeDrag, p.y0 + p.vy * easeDrag, 0.25);
      dummy.rotation.set(0, 0, p.angle);
      dummy.scale.set(p.len * (0.65 + 0.55 * (1 - k)), p.wid * fade, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  });

  return <instancedMesh ref={meshRef} args={[geom, mat, count]} frustumCulled={false} />;
}

/* ---------------- Main Shadow Claw Attack ---------------- */
export interface ShadowClawAttackProps {
  trigger?: number;
  playing?: boolean;
  pokemonId?: number;
  onDone?: () => void;
}

export default function ShadowClawAttack({
  trigger = 0,
  playing = true,
  pokemonId,
  onDone,
}: ShadowClawAttackProps) {
  const { viewport } = useThree();
  const { width, height } = viewport;
  const unit = Math.min(width, height);
  const group = useRef<THREE.Group | null>(null);
  const timeRef = useRef({ t: -1 });
  const lastTriggerRef = useRef<number | null>(null);
  const lastAngleRef = useRef<number | null>(null);
  const startedFrameRef = useRef(false);
  const doneRef = useRef(false);
  const lastNowRef = useRef(0);

  const clawSpec = useMemo(() => {
    void trigger;
    let angle = (Math.random() < 0.5 ? 1 : -1) * (0.62 + Math.random() * 0.82);
    if (Math.random() < 0.5) angle += Math.PI;
    if (lastAngleRef.current !== null) {
      for (let attempt = 0; attempt < 6; attempt++) {
        const diff = Math.abs(
          Math.atan2(Math.sin(angle - lastAngleRef.current), Math.cos(angle - lastAngleRef.current))
        );
        if (diff >= 0.75) break;
        angle = (Math.random() < 0.5 ? 1 : -1) * (0.62 + Math.random() * 0.82);
        if (Math.random() < 0.5) angle += Math.PI;
      }
    }
    lastAngleRef.current = angle;

    const bendSign = Math.random() < 0.5 ? 1 : -1;
    const bendAmp = (0.045 + Math.random() * 0.04) * bendSign;

    const specs = [
      { idx: -1, lenMul: 0.78, thickMul: 0.72, delay: 0.018, alongShift: -0.05 },
      { idx: 0, lenMul: 1.0, thickMul: 1.08, delay: 0.0, alongShift: 0.0 },
      { idx: 1, lenMul: 0.82, thickMul: 0.76, delay: 0.032, alongShift: 0.045 },
    ].map((s) => ({
      ...s,
      spanFill: (0.76 + Math.random() * 0.1) * s.lenMul,
      seed: Math.random() * 100,
    }));

    return {
      angle,
      cxRatio: (Math.random() - 0.5) * 0.16,
      cyRatio: (Math.random() - 0.5) * 0.16,
      bendAmp,
      specs,
    };
  }, [trigger]);

  const clawSetup = useMemo(() => {
    const dirX = Math.cos(clawSpec.angle);
    const dirY = Math.sin(clawSpec.angle);
    const perpX = -dirY;
    const perpY = dirX;

    const cx = clawSpec.cxRatio * Math.min(width, unit * 1.48);
    const cy = clawSpec.cyRatio * Math.min(height, unit * 1.38);
    const spacing = Math.min(unit * 0.135, width * 0.135);
    const safeW = Math.max(0.2, width * 0.44);
    const safeH = Math.max(0.2, height * 0.41);

    const talons: ClawTalonSpec[] = clawSpec.specs.map((s) => {
      const off = s.idx * spacing;
      const ox = cx + perpX * off + dirX * (s.alongShift * unit);
      const oy = cy + perpY * off + dirY * (s.alongShift * unit);

      const maxPosX = dirX > 1e-4 ? (safeW - ox) / dirX : dirX < -1e-4 ? (-safeW - ox) / dirX : Infinity;
      const maxNegX = dirX > 1e-4 ? (ox + safeW) / dirX : dirX < -1e-4 ? (safeW - ox) / -dirX : Infinity;
      const maxPosY = dirY > 1e-4 ? (safeH - oy) / dirY : dirY < -1e-4 ? (-safeH - oy) / dirY : Infinity;
      const maxNegY = dirY > 1e-4 ? (oy + safeH) / dirY : dirY < -1e-4 ? (safeH - oy) / -dirY : Infinity;

      const availHalf = Math.max(0.15, Math.min(maxPosX, maxNegX, maxPosY, maxNegY));
      const halfLen = availHalf * s.spanFill;

      return {
        start: new THREE.Vector3(ox - dirX * halfLen, oy - dirY * halfLen, 0),
        end: new THREE.Vector3(ox + dirX * halfLen, oy + dirY * halfLen, 0),
        delay: s.delay,
        thickness: unit * 0.22 * s.thickMul,
        bend: clawSpec.bendAmp,
        seed: s.seed,
      };
    });

    return { talons, cx, cy, dirX, dirY };
  }, [clawSpec, width, height, unit]);

  const pokeStrike = useMemo(() => {
    const safeX = Math.max(0.08, width * 0.5 - unit * 0.2);
    const safeY = Math.max(0.08, height * 0.5 - unit * 0.2);
    const px = THREE.MathUtils.clamp(clawSetup.cx - clawSetup.dirX * unit * 0.26, -safeX, safeX);
    const py = THREE.MathUtils.clamp(clawSetup.cy - clawSetup.dirY * unit * 0.16 - height * 0.08, -safeY, safeY);
    const dx = clawSetup.cx - px;
    const dy = clawSetup.cy - py;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const facingRight = Math.abs(dx) > 0.02 ? dx >= 0 : clawSetup.dirX >= 0;
    return { px, py, ux, uy, facingRight };
  }, [clawSetup.cx, clawSetup.cy, clawSetup.dirX, clawSetup.dirY, width, height, unit]);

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
        x={pokeStrike.px}
        y={pokeStrike.py}
        z={-0.12}
        size={unit * 0.32}
        castDirX={pokeStrike.ux}
        castDirY={pokeStrike.uy}
        castPeakFrac={0.18}
        facingRight={pokeStrike.facingRight}
      />
      {clawSetup.talons.map((talon, idx) => (
        <ClawTalon key={idx} spec={talon} timeRef={timeRef} />
      ))}
      <ClawSplinters
        talons={clawSetup.talons}
        unit={unit}
        trigger={trigger}
        playing={playing}
        timeRef={timeRef}
      />
    </group>
  );
}

export interface ShadowClawCanvasOverlayProps {
  trigger: number;
  playing: boolean;
  pokemonId?: number;
  onDone: () => void;
  onWebGLUnavailable?: () => void;
}

export const ShadowClawCanvasOverlay: React.FC<ShadowClawCanvasOverlayProps> = ({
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
        <ShadowClawAttack trigger={trigger} playing={playing} pokemonId={pokemonId} onDone={onDone} />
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
