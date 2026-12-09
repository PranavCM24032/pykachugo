import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import * as THREE from 'three';
import { getSafeOverlayDpr, isSoftwareWebGl } from '../utils/webglCapabilities';
import { AttackClock, getResponsivePointRatio } from './AttackClock';
import { AttackPokemonSprite } from './AttackPokemonSprite';

const HEAD_TIME = 0.16;
const DURATION = 0.9;

const clamp01 = (x: number) => Math.min(Math.max(x, 0), 1);
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

/* ---------------- Blade ---------------- */
const bladeVert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const bladeFrag = /* glsl */ `
  varying vec2 vUv;
  uniform float uHead, uFade;
  uniform vec3 uColor;
  void main() {
    float x = vUv.x;
    float y = (vUv.y - 0.5) * 2.0;
    float inside = step(x, uHead);

    float prof = pow(clamp(sin(3.14159 * pow(x, 0.85)), 0.0, 1.0), 0.9);
    float w = prof * mix(0.2, 1.0, uFade);
    w *= 0.35 + 0.65 * smoothstep(uHead, uHead - 0.08, x);
    w = max(w, 0.0001);
    float d = abs(y) / w;

    float core = exp(-d * d * 55.0);
    float glow = exp(-d * d * 5.0) * 0.55;
    vec3 col = uColor * glow * 2.2 + vec3(1.0) * core * 2.5;
    float a = clamp(core + glow, 0.0, 1.0) * inside * uFade;
    gl_FragColor = vec4(col * a, a);
  }
`;

interface BladeProps {
  start: THREE.Vector3;
  end: THREE.Vector3;
  color: string;
  thickness: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}

function Blade({ start, end, color, thickness, timeRef }: BladeProps) {
  const mat = useRef<THREE.ShaderMaterial | null>(null);
  const length = start.distanceTo(end);
  const angle = Math.atan2(end.y - start.y, end.x - start.x);
  const mid = useMemo(() => start.clone().add(end).multiplyScalar(0.5), [start, end]);
  const uniforms = useMemo(
    () => ({
      uHead: { value: 0 },
      uFade: { value: 0 },
      uColor: { value: new THREE.Color(color) },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useLayoutEffect(() => {
    uniforms.uColor.value.set(color);
  }, [color, uniforms]);

  useFrame(() => {
    if (!mat.current) return;
    const t = timeRef.current.t;
    const u = mat.current.uniforms;
    if (t < 0 || t >= DURATION) {
      u.uFade.value = 0;
      u.uHead.value = 0;
      return;
    }
    const fadeIn = clamp01(t / 0.032);
    u.uHead.value = easeOut(clamp01(t / HEAD_TIME));
    u.uFade.value = (1 - clamp01((t - 0.25) / 0.35)) * fadeIn;
  });

  return (
    <mesh position={[mid.x, mid.y, 0]} rotation={[0, 0, angle]}>
      <planeGeometry args={[length, thickness]} />
      <shaderMaterial
        ref={mat}
        vertexShader={bladeVert}
        fragmentShader={bladeFrag}
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
        toneMapped={false}
        uniforms={uniforms}
      />
    </mesh>
  );
}

/* ---------------- Impact: glow burst + shards ---------------- */
const impactFrag = /* glsl */ `
  varying vec2 vUv;
  uniform float uT, uSeed;
  uniform vec3 uColor;
  float h(float n) { return fract(sin(n * 127.1 + uSeed * 17.3) * 43758.5453); }
  void main() {
    float t = uT;
    if (t < 0.0) { gl_FragColor = vec4(0.0); return; }
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    float life = clamp(t / 0.5, 0.0, 1.0);

    float pop = 0.55 + 0.45 * clamp(t / 0.08, 0.0, 1.0);
    float glow = exp(-r * r * 4.0 / (pop * pop)) * pow(1.0 - life, 0.8);
    float core = exp(-r * r * 110.0) * pow(1.0 - life, 2.0);

    float ext = clamp(t / 0.08, 0.0, 1.0);
    ext = 1.0 - pow(1.0 - ext, 3.0);
    float shards = 0.0;
    for (int i = 0; i < 18; i++) {
      float fi = float(i);
      float ang = h(fi) * 6.2832;
      vec2 dir = vec2(cos(ang), sin(ang));
      float st = mix(0.03, 0.25, h(fi + 40.0)) * ext;
      float len = mix(0.3, 0.95, h(fi + 80.0)) * ext;
      float s = clamp(dot(p, dir), st, max(len, st + 0.001));
      float d = length(p - dir * s);
      float along = (s - st) / max(len - st, 0.001);
      float wd = 0.016 * (1.0 - along) + 0.002;
      shards += smoothstep(wd, 0.0, d) * (1.0 - along * 0.4);
    }
    shards *= 1.0 - clamp((t - 0.06) / 0.3, 0.0, 1.0);

    vec3 col = uColor * glow * 1.3
             + vec3(1.0) * core * 1.2
             + vec3(0.8, 1.0, 1.0) * shards * 2.6;
    float a = clamp(glow + core + shards, 0.0, 1.0);
    gl_FragColor = vec4(col * a, a);
  }
`;

interface ImpactProps {
  pos: THREE.Vector3;
  color: string;
  size: number;
  tImpact: number;
  trigger: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}

function Impact({ pos, color, size, tImpact, trigger, timeRef }: ImpactProps) {
  const mat = useRef<THREE.ShaderMaterial | null>(null);
  const seed = useMemo(() => {
    void trigger;
    return Math.random() * 100;
  }, [trigger]);
  const uniforms = useMemo(
    () => ({
      uT: { value: -1 },
      uSeed: { value: seed },
      uColor: { value: new THREE.Color(color) },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useLayoutEffect(() => {
    uniforms.uSeed.value = seed;
    uniforms.uColor.value.set(color);
    uniforms.uT.value = -1;
  }, [seed, color, uniforms]);

  useFrame(() => {
    if (!mat.current) return;
    mat.current.uniforms.uT.value = timeRef.current.t - tImpact;
  });

  return (
    <mesh position={[pos.x, pos.y, 0.2]}>
      <planeGeometry args={[size, size]} />
      <shaderMaterial
        ref={mat}
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
        toneMapped={false}
        vertexShader={bladeVert}
        fragmentShader={impactFrag}
        uniforms={uniforms}
      />
    </mesh>
  );
}

/* ---------------- Sparks ---------------- */
const sparkVert = /* glsl */ `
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
    vFade = (age < 0.0 || k > 1.0) ? 0.0 : pow(1.0 - k, 1.5);
    vHot = 1.0 - k;
    float safeAge = max(age, 0.0);
    vec3 p = position;
    p.xy += aVel * (1.0 - exp(-3.0 * safeAge)) / 3.0;
    p.y  -= 1.2 * safeAge * safeAge;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = aSize * uPx * vFade;
  }
`;

const sparkFrag = /* glsl */ `
  varying float vFade;
  varying float vHot;
  uniform vec3 uColor;
  void main() {
    if (vFade <= 0.0) discard;
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float a = smoothstep(1.0, 0.0, d);
    a *= a;
    vec3 col = mix(uColor, vec3(1.0), clamp(vHot * a, 0.0, 1.0)) * (1.5 + a * 2.0);
    gl_FragColor = vec4(col * a * vFade, a * vFade);
  }
`;

interface SparksProps {
  start: THREE.Vector2;
  end: THREE.Vector2;
  color: string;
  count: number;
  size: number;
  speed: number;
  life: number;
  spread: number;
  fMin?: number;
  fMax?: number;
  trigger: number;
  timeRef: React.MutableRefObject<{ t: number }>;
  unit: number;
}

function Sparks({
  start,
  end,
  color,
  count,
  size,
  speed,
  life,
  spread,
  fMin = 0,
  fMax = 1,
  trigger,
  timeRef,
  unit,
}: SparksProps) {
  const mat = useRef<THREE.ShaderMaterial | null>(null);
  const { gl, size: canvasSize } = useThree();

  const geometry = useMemo(() => {
    const pos = new Float32Array(count * 3);
    const vel = new Float32Array(count * 2);
    const birth = new Float32Array(count);
    const lifeA = new Float32Array(count);
    const sizeA = new Float32Array(count);
    const dir = end.clone().sub(start);
    const len = dir.length();
    if (len > 1e-5) dir.divideScalar(len);
    else dir.set(1, 0);
    const nrm = new THREE.Vector2(-dir.y, dir.x);

    for (let i = 0; i < count; i++) {
      const f = fMin + Math.random() * (fMax - fMin);
      const along = start.clone().lerp(end, f);
      const off = (Math.random() - 0.5) * unit * spread;
      pos[i * 3] = along.x + nrm.x * off;
      pos[i * 3 + 1] = along.y + nrm.y * off;
      pos[i * 3 + 2] = 0.1;

      const side = Math.random() < 0.5 ? -1 : 1;
      const a = (Math.random() - 0.5) * 1.4;
      const v = new THREE.Vector2()
        .addScaledVector(nrm, side * Math.cos(a))
        .addScaledVector(dir, Math.sin(a) + 0.4);
      const s = (0.25 + Math.pow(Math.random(), 2) * 0.75) * speed * unit;
      vel[i * 2] = v.x * s;
      vel[i * 2 + 1] = v.y * s;

      birth[i] = (1 - Math.pow(1 - f, 1 / 3)) * HEAD_TIME;
      lifeA[i] = life * (0.5 + Math.random() * 0.7);
      sizeA[i] = size * (0.4 + Math.random() * 0.9);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aVel', new THREE.BufferAttribute(vel, 2));
    g.setAttribute('aBirth', new THREE.BufferAttribute(birth, 1));
    g.setAttribute('aLife', new THREE.BufferAttribute(lifeA, 1));
    g.setAttribute('aSize', new THREE.BufferAttribute(sizeA, 1));
    return g;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trigger, count, unit, start.x, start.y, end.x, end.y]);

  useEffect(() => {
    return () => {
      geometry.dispose();
    };
  }, [geometry]);

  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uPx: { value: getResponsivePointRatio(gl, canvasSize) },
      uColor: { value: new THREE.Color(color) },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useLayoutEffect(() => {
    uniforms.uColor.value.set(color);
  }, [color, uniforms]);

  useFrame(() => {
    if (!mat.current) return;
    mat.current.uniforms.uTime.value = timeRef.current.t;
    mat.current.uniforms.uPx.value = getResponsivePointRatio(gl, canvasSize);
  });

  return (
    <points geometry={geometry} frustumCulled={false}>
      <shaderMaterial
        ref={mat}
        vertexShader={sparkVert}
        fragmentShader={sparkFrag}
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
        toneMapped={false}
        uniforms={uniforms}
      />
    </points>
  );
}

/* ---------------- Main ---------------- */
export interface SlashAttackProps {
  trigger?: number;
  playing?: boolean;
  pokemonId?: number;
  from?: [number, number];
  to?: [number, number];
  color?: string;
  thickness?: number;
  impact?: number;
  onDone?: () => void;
}

export default function SlashAttack({
  trigger = 0,
  playing = true,
  pokemonId,
  from,
  to,
  color = '#5cff4a',
  thickness = 1,
  impact = 0.5,
  onDone,
}: SlashAttackProps) {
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

  const slashSpec = useMemo(() => {
    // Roll random direction and placement once per trigger so viewport resizes never re-roll mid-slash
    let angle = Math.random() * Math.PI * 2;
    if (lastAngleRef.current !== null) {
      for (let attempt = 0; attempt < 6; attempt++) {
        const diff = Math.abs(
          Math.atan2(Math.sin(angle - lastAngleRef.current), Math.cos(angle - lastAngleRef.current))
        );
        if (diff >= 0.75) break;
        angle = Math.random() * Math.PI * 2;
      }
    }
    lastAngleRef.current = angle;

    return {
      angle,
      spanFill: 0.78 + Math.random() * 0.14,
      cxRatio: (Math.random() - 0.5) * 0.16,
      cyRatio: (Math.random() - 0.5) * 0.16,
    };
  }, [trigger]);

  const randomSlash = useMemo(() => {
    const safeW = Math.max(0.2, width * 0.44);
    const safeH = Math.max(0.2, height * 0.41);
    const cx = slashSpec.cxRatio * width;
    const cy = slashSpec.cyRatio * height;
    const cosA = Math.cos(slashSpec.angle);
    const sinA = Math.sin(slashSpec.angle);

    // Compute maximum ray distance from (cx, cy) to the safe box in both directions
    const maxPosX = cosA > 1e-4 ? (safeW - cx) / cosA : cosA < -1e-4 ? (-safeW - cx) / cosA : Infinity;
    const maxNegX = cosA > 1e-4 ? (cx + safeW) / cosA : cosA < -1e-4 ? (safeW - cx) / -cosA : Infinity;
    const maxPosY = sinA > 1e-4 ? (safeH - cy) / sinA : sinA < -1e-4 ? (-safeH - cy) / sinA : Infinity;
    const maxNegY = sinA > 1e-4 ? (cy + safeH) / sinA : sinA < -1e-4 ? (safeH - cy) / -sinA : Infinity;

    const availHalf = Math.max(0.15, Math.min(maxPosX, maxNegX, maxPosY, maxNegY));
    const halfLen = availHalf * slashSpec.spanFill;
    const dx = cosA * halfLen;
    const dy = sinA * halfLen;

    return {
      sx: cx - dx,
      sy: cy - dy,
      ex: cx + dx,
      ey: cy + dy,
    };
  }, [slashSpec, width, height]);

  const start = useMemo(
    () =>
      from
        ? new THREE.Vector3(from[0] * width * 0.5 * 0.85, from[1] * height * 0.5 * 0.85, 0)
        : new THREE.Vector3(randomSlash.sx, randomSlash.sy, 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [from?.[0], from?.[1], width, height, randomSlash.sx, randomSlash.sy]
  );
  const end = useMemo(
    () =>
      to
        ? new THREE.Vector3(to[0] * width * 0.5 * 0.85, to[1] * height * 0.5 * 0.85, 0)
        : new THREE.Vector3(randomSlash.ex, randomSlash.ey, 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [to?.[0], to?.[1], width, height, randomSlash.ex, randomSlash.ey]
  );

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

  const s2 = useMemo(() => new THREE.Vector2(start.x, start.y), [start]);
  const e2 = useMemo(() => new THREE.Vector2(end.x, end.y), [end]);
  const hit = useMemo(() => start.clone().lerp(end, impact), [start, end, impact]);
  const tImpact = (1 - Math.pow(1 - impact, 1 / 3)) * HEAD_TIME;

  const pokeSlash = useMemo(() => {
    const safeX = Math.max(0.05, width * 0.5 - unit * 0.18);
    const safeY = Math.max(0.05, height * 0.5 - unit * 0.18);
    const slashDx = hit.x - start.x;
    const slashDy = hit.y - start.y;
    const slashLen = Math.hypot(slashDx, slashDy) || 1;
    const sux = slashDx / slashLen;
    const suy = slashDy / slashLen;
    const px = THREE.MathUtils.clamp(start.x - sux * unit * 0.14, -safeX, safeX);
    const py = THREE.MathUtils.clamp(start.y - suy * unit * 0.1 - height * 0.08, -safeY, safeY);
    const dx = hit.x - px;
    const dy = hit.y - py;
    const len = Math.hypot(dx, dy) || 1;
    const facingRight = Math.abs(dx) > 0.02 ? dx >= 0 : sux >= 0;
    return { px, py, ux: dx / len, uy: dy / len, facingRight };
  }, [start.x, start.y, hit.x, hit.y, width, height, unit]);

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
        x={pokeSlash.px}
        y={pokeSlash.py}
        z={-0.12}
        size={unit * 0.32}
        castDirX={pokeSlash.ux}
        castDirY={pokeSlash.uy}
        castPeakFrac={0.18}
        facingRight={pokeSlash.facingRight}
      />
      <Blade start={start} end={end} color={color} thickness={unit * 0.082 * thickness} timeRef={timeRef} />
      <Impact pos={hit} color={color} size={unit * 0.56} tImpact={tImpact} trigger={trigger} timeRef={timeRef} />
      <Sparks
        start={s2}
        end={e2}
        color={color}
        trigger={trigger}
        timeRef={timeRef}
        unit={unit}
        count={18}
        size={9}
        speed={0.45}
        life={0.48}
        spread={0.02}
        fMin={0.25}
        fMax={0.75}
      />
      <Sparks
        start={s2}
        end={e2}
        color="#ffffff"
        trigger={trigger}
        timeRef={timeRef}
        unit={unit}
        count={36}
        size={4.2}
        speed={0.72}
        life={0.38}
        spread={0.015}
        fMin={0.35}
        fMax={0.65}
      />
    </group>
  );
}

export interface LeafBladeCanvasOverlayProps {
  trigger: number;
  playing: boolean;
  pokemonId?: number;
  onDone: () => void;
  onWebGLUnavailable?: () => void;
}

export const LeafBladeCanvasOverlay: React.FC<LeafBladeCanvasOverlayProps> = ({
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
        <SlashAttack trigger={trigger} playing={playing} pokemonId={pokemonId} onDone={onDone} />
        {!softwareGl && (
          <EffectComposer multisampling={0}>
            <Bloom
              mipmapBlur
              levels={4}
              intensity={0.62}
              luminanceThreshold={0.28}
              luminanceSmoothing={0.55}
            />
          </EffectComposer>
        )}
      </Canvas>
    </div>
  );
};
