import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import * as THREE from 'three';
import { getSafeOverlayDpr, isSoftwareWebGl } from '../utils/webglCapabilities';
import { AttackClock, getResponsivePointRatio } from './AttackClock';
import { AttackPokemonSprite } from './AttackPokemonSprite';
import { computeThreeCastOrigin, usePokemonAttackMetrics } from './pokemonSpriteTexture';

const DURATION = 0.68;

/* ---------------- 1. Punchy 3D Pokémon Soap Bubbles (Fast Depth -> Solid Glass Pop) ---------------- */
const soapBubbleVert = /* glsl */ `
  attribute vec3 aStart;
  attribute vec3 aHit;
  attribute float aDelay;
  attribute float aFlight;
  attribute float aHold;
  attribute float aPopDur;
  attribute float aSize;
  attribute float aSeed;

  uniform float uTime;

  varying vec2 vUv;
  varying float vPhase; // 0..1 flight, 1..2 impact squish, 2..3 crisp pop
  varying float vAlpha;
  varying float vSeed;

  void main() {
    vUv = uv;
    vSeed = aSeed;

    float localT = uTime - aDelay;
    float total = aFlight + aHold + aPopDur;
    if (localT < 0.0 || localT >= total) {
      vPhase = 9.0;
      vAlpha = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float f = clamp(localT / aFlight, 0.0, 1.0);
    // Aggressive depth-rush acceleration so bubbles snap onto the CRT glass
    float zEase = pow(f, 1.65);

    vec3 pos = mix(aStart, aHit, zEase);
    // Tight energetic wobble during rapid flight
    pos.x += sin(localT * 24.0 + aSeed * 11.3) * 0.022 * f;
    pos.y += cos(localT * 21.0 + aSeed * 7.9) * 0.022 * f;

    float scale = mix(0.16, 1.0, zEase);
    float squish = 0.0;

    if (localT < aFlight) {
      vPhase = f;
      vAlpha = smoothstep(0.0, 0.14, f);
      squish = sin(localT * 28.0 + aSeed * 6.28) * 0.05;
    } else if (localT < aFlight + aHold) {
      float sq = (localT - aFlight) / max(aHold, 0.001);
      vPhase = 1.0 + sq;
      // Snappy glass impact squash
      scale *= 1.0 + 0.16 * sin(sq * 3.14159);
      squish = 0.11 * sin(sq * 3.14159);
      vAlpha = 1.0;
    } else {
      float pt = (localT - aFlight - aHold) / aPopDur;
      vPhase = 2.0 + pt;
      scale *= 1.0 + pt * 0.34;
      squish = 0.0;
      vAlpha = 1.0 - pt;
    }

    vec2 localPos = position.xy * aSize * scale;
    localPos.x *= 1.0 + squish;
    localPos.y *= 1.0 - squish * 0.85;

    vec3 worldPos = pos + vec3(localPos, 0.0);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

const soapBubbleFrag = /* glsl */ `
  uniform float uTime;

  varying vec2 vUv;
  varying float vPhase;
  varying float vAlpha;
  varying float vSeed;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbmSwirl(vec2 p) {
    float v = 0.0;
    float a = 0.58;
    mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
    for (int i = 0; i < 2; i++) {
      v += a * noise2(p);
      p = rot * p * 2.05 + vec2(1.7, 9.2);
      a *= 0.45;
    }
    return v;
  }

  void main() {
    if (vAlpha <= 0.004 || vPhase >= 3.0) discard;

    vec2 p = (vUv - 0.5) * 2.0;
    float ang = atan(p.y, p.x);

    if (vPhase < 2.0) {
      // Snappy membrane tension wobble
      float wob = 1.0
        + 0.032 * sin(ang * 2.0 + uTime * 16.0 + vSeed * 8.1)
        + 0.020 * cos(ang * 3.0 - uTime * 20.0 + vSeed * 5.3);
      vec2 q = p / wob;
      float r = length(q);
      if (r > 1.0) discard;

      // Crisp spherical normal & strong Fresnel shell
      float z = sqrt(max(0.0, 1.0 - r * r));
      vec3 N = normalize(vec3(q.x, q.y, z));
      float fresnel = pow(1.0 - clamp(z, 0.0, 1.0), 1.85);

      // Swirling soap-film interference bands (real soap bubble colors: cyan, magenta, violet, gold)
      vec2 flowCoord = N.xy * 2.3 + vec2(vSeed * 4.3, vSeed * 2.1)
                     + vec2(uTime * 0.75, -uTime * 0.55);
      vec2 curlOffset = vec2(
        fbmSwirl(flowCoord + vec2(1.3, 4.7)),
        fbmSwirl(flowCoord + vec2(8.1, 2.4))
      );
      float swirl = fbmSwirl(flowCoord * 1.45 + curlOffset * 2.1);

      float filmPath = 1.25 + r * 2.85 + swirl * 3.2 - q.y * 0.55 + fract(vSeed) * 6.2831;
      vec3 rawSpec = 0.5 + 0.5 * cos(filmPath * 3.25 + vec3(0.0, 2.0944, 4.1888));
      // Boost chromatic separation so magenta, gold, emerald, cyan, and violet pop vividly
      vec3 spectrum = smoothstep(0.08, 0.92, rawSpec) * 1.28;

      // Solid glossy bubble volume tinted with swirling soap-rainbow colors (never washed-out blue)
      float bodyDepth = mix(0.24, 0.58, pow(r, 1.3));
      float outerEdge = exp(-pow((r - 0.945) * 28.0, 2.0));
      float innerRim = smoothstep(0.50, 0.95, r) * smoothstep(1.0, 0.91, r);

      vec3 bodyTint = mix(vec3(0.18, 0.48, 0.78), spectrum, 0.72);
      vec3 rimSpectrum = 0.5 + 0.5 * cos((ang * 1.5 + filmPath * 1.15) + vec3(0.0, 2.0944, 4.1888));
      rimSpectrum = smoothstep(0.06, 0.94, rimSpectrum) * 1.38;

      // Bold anime/3D specular highlight dot + upper curved dome reflection + bottom bounce
      float lightTilt = (fract(vSeed * 3.17) - 0.5) * 0.36;
      vec3 L1 = normalize(vec3(-0.46 + lightTilt, 0.56, 0.68));
      vec3 L2 = normalize(vec3(0.48 - lightTilt, -0.48, 0.73));
      float specMain = pow(max(0.0, dot(N, L1)), 36.0);
      float specCore = pow(max(0.0, dot(N, L1)), 92.0);
      float specBounce = pow(max(0.0, dot(N, L2)), 44.0) * 0.62;

      float arcR = exp(-pow((r - 0.76) * 15.0, 2.0));
      float arcAng = smoothstep(0.12, 0.85, dot(normalize(q + 0.0001), normalize(vec2(-0.55 + lightTilt, 0.72))));
      float domeArc = arcR * arcAng * 0.85;

      vec3 shellCol = bodyTint * (bodyDepth * 0.82)
                    + spectrum * (fresnel * 1.12 + innerRim * 0.92)
                    + rimSpectrum * (outerEdge * 1.48);

      vec3 whiteGlint = vec3(1.22, 1.28, 1.36) * (specMain * 0.92 + specCore * 0.75 + domeArc + specBounce);
      vec3 col = shellCol + whiteGlint;

      float alpha = clamp(
        bodyDepth * 0.56
        + fresnel * 0.76
        + innerRim * 0.58
        + outerEdge * 0.98
        + specMain * 0.92
        + domeArc * 0.80
        + specBounce * 0.58,
        0.0,
        1.0
      ) * vAlpha;

      gl_FragColor = vec4(col * alpha, alpha);
    } else {
      // Crisp punchy Pokémon Bubble POP shockwave + colorful soap membrane burst
      float pt = vPhase - 2.0;
      float r = length(p);
      if (r > 1.0) discard;

      float ringR = mix(0.66, 0.99, pt);
      float ring = exp(-pow((r - ringR) * 24.0, 2.0));
      float flash = exp(-r * r * 7.5) * pow(1.0 - pt, 2.2) * 0.68;
      float tearNoise = noise2(vec2(ang * 4.0 + vSeed * 9.0, pt * 3.5 + vSeed));
      float tearMask = mix(1.0, smoothstep(pt * 0.85 - 0.18, pt * 0.85 + 0.18, tearNoise), pt * 0.85);

      vec3 popSpectrum = smoothstep(0.08, 0.92, 0.5 + 0.5 * cos(ang * 2.0 + vSeed * 4.0 + vec3(0.0, 2.0944, 4.1888))) * 1.35;
      vec3 col = popSpectrum * 1.15 + vec3(1.15, 1.25, 1.35) * flash;
      float a = clamp(ring * tearMask + flash, 0.0, 1.0) * vAlpha;
      gl_FragColor = vec4(col * a, a);
    }
  }
`;

interface BubbleSpec {
  startX: number;
  startY: number;
  hitX: number;
  hitY: number;
  delay: number;
  flight: number;
  hold: number;
  popDur: number;
  sizeWorld: number;
  seed: number;
}

interface BubbleSwarmProps {
  bubbles: BubbleSpec[];
  trigger: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}

function BubbleSwarm({ bubbles, trigger, timeRef }: BubbleSwarmProps) {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const count = bubbles.length;

  const geometry = useMemo(() => {
    const quadPos = new Float32Array([
      -0.5, -0.5, 0,
       0.5, -0.5, 0,
       0.5,  0.5, 0,
      -0.5,  0.5, 0,
    ]);
    const quadUv = new Float32Array([
      0, 0,
      1, 0,
      1, 1,
      0, 1,
    ]);
    const quadIdx = [0, 1, 2, 0, 2, 3];

    const start = new Float32Array(count * 3);
    const hit = new Float32Array(count * 3);
    const delay = new Float32Array(count);
    const flight = new Float32Array(count);
    const hold = new Float32Array(count);
    const popDur = new Float32Array(count);
    const size = new Float32Array(count);
    const seed = new Float32Array(count);

    bubbles.forEach((b, i) => {
      start[i * 3] = b.startX;
      start[i * 3 + 1] = b.startY;
      start[i * 3 + 2] = 0.05;

      hit[i * 3] = b.hitX;
      hit[i * 3 + 1] = b.hitY;
      hit[i * 3 + 2] = 0.2;

      delay[i] = b.delay;
      flight[i] = b.flight;
      hold[i] = b.hold;
      popDur[i] = b.popDur;
      size[i] = b.sizeWorld;
      seed[i] = b.seed;
    });

    const g = new THREE.InstancedBufferGeometry();
    g.instanceCount = count;
    g.setIndex(quadIdx);
    g.setAttribute('position', new THREE.BufferAttribute(quadPos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(quadUv, 2));
    g.setAttribute('aStart', new THREE.InstancedBufferAttribute(start, 3));
    g.setAttribute('aHit', new THREE.InstancedBufferAttribute(hit, 3));
    g.setAttribute('aDelay', new THREE.InstancedBufferAttribute(delay, 1));
    g.setAttribute('aFlight', new THREE.InstancedBufferAttribute(flight, 1));
    g.setAttribute('aHold', new THREE.InstancedBufferAttribute(hold, 1));
    g.setAttribute('aPopDur', new THREE.InstancedBufferAttribute(popDur, 1));
    g.setAttribute('aSize', new THREE.InstancedBufferAttribute(size, 1));
    g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 1));
    return g;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trigger, bubbles]);

  useEffect(() => {
    return () => {
      geometry.dispose();
    };
  }, [geometry]);

  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
    }),
    []
  );

  useFrame(() => {
    if (!matRef.current) return;
    matRef.current.uniforms.uTime.value = timeRef.current.t;
  });

  return (
    <mesh geometry={geometry} frustumCulled={false}>
      <shaderMaterial
        ref={matRef}
        vertexShader={soapBubbleVert}
        fragmentShader={soapBubbleFrag}
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
        toneMapped={false}
        uniforms={uniforms}
      />
    </mesh>
  );
}

/* ---------------- 2. Snappy Hit Sparkles & Soap Spray Droplets ---------------- */
const popMistVert = /* glsl */ `
  attribute vec2 aVel;
  attribute float aBirth;
  attribute float aLife;
  attribute float aSize;
  attribute float aKind; // 0 = crisp 4-point Pokémon hit sparkle, 1 = water splash droplet
  attribute float aTint;

  uniform float uTime, uPx;
  varying float vFade;
  varying float vKind;
  varying float vTint;

  void main() {
    float age = uTime - aBirth;
    float k = age / aLife;
    vFade = (age < 0.0 || k > 1.0) ? 0.0 : sin(min(k * 6.0, 1.5708)) * pow(1.0 - k, 1.3);
    vKind = aKind;
    vTint = aTint;

    float a = max(age, 0.0);
    vec3 p = position;
    p.xy += aVel * (1.0 - exp(-6.0 * a)) / 6.0;
    p.y -= 0.18 * a * a;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = aSize * (0.72 + 0.35 * (1.0 - k)) * uPx;
  }
`;

const popMistFrag = /* glsl */ `
  varying float vFade;
  varying float vKind;
  varying float vTint;

  void main() {
    if (vFade <= 0.005) discard;
    vec2 p = (gl_PointCoord - 0.5) * 2.0;

    vec3 tintCol = smoothstep(
      0.08,
      0.92,
      0.5 + 0.5 * cos(vTint * 6.2831 + vec3(0.0, 2.0944, 4.1888))
    ) * 1.28;

    if (vKind < 0.5) {
      float starH = exp(-abs(p.y) * 12.0) * exp(-abs(p.x) * 2.6);
      float starV = exp(-abs(p.x) * 12.0) * exp(-abs(p.y) * 2.6);
      float r = length(p);
      float core = exp(-r * r * 14.0);
      float val = clamp(starH + starV + core, 0.0, 1.0);
      vec3 col = mix(tintCol, vec3(1.25, 1.38, 1.5), 0.55) * 1.4;
      float a = val * vFade;
      gl_FragColor = vec4(col * a, a);
    } else {
      float r = length(p);
      if (r > 1.0) discard;
      float drop = smoothstep(1.0, 0.2, r);
      vec3 col = mix(tintCol, vec3(1.15, 1.32, 1.48), 0.42) * 1.22;
      float a = drop * vFade * 0.88;
      gl_FragColor = vec4(col * a, a);
    }
  }
`;

interface BubbleImpactSparklesProps {
  bubbles: BubbleSpec[];
  unit: number;
  trigger: number;
  timeRef: React.MutableRefObject<{ t: number }>;
}

function BubbleImpactSparkles({ bubbles, unit, trigger, timeRef }: BubbleImpactSparklesProps) {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const { gl, size: canvasSize } = useThree();
  const perBubble = 6; // 2 crisp star flashes + 4 fast water spray droplets
  const count = bubbles.length * perBubble;

  const sparkleSeeds = useMemo(() => {
    void trigger;
    return Array.from({ length: count }, (_, idx) => {
      const j = idx % perBubble;
      const isGlint = j < 2;
      return {
        ang: (j / perBubble) * Math.PI * 2 + (Math.random() - 0.5) * 0.8,
        spawnFrac: 0.65 + Math.random() * 0.35,
        spdMul: isGlint ? 0.16 + Math.random() * 0.24 : 0.26 + Math.random() * 0.48,
        birthOff: Math.random() * 0.02,
        life: isGlint ? 0.16 + Math.random() * 0.1 : 0.18 + Math.random() * 0.14,
        size: isGlint ? 14 + Math.random() * 12 : 4.5 + Math.random() * 5.5,
        kind: isGlint ? 0 : 1,
        tint: Math.random(),
      };
    });
  }, [trigger, count]);

  const geometry = useMemo(() => {
    const pos = new Float32Array(count * 3);
    const vel = new Float32Array(count * 2);
    const birth = new Float32Array(count);
    const life = new Float32Array(count);
    const size = new Float32Array(count);
    const kind = new Float32Array(count);
    const tint = new Float32Array(count);

    bubbles.forEach((b, bi) => {
      const popTime = b.delay + b.flight + b.hold * 0.7;
      const rimRadius = b.sizeWorld * 0.42;
      for (let j = 0; j < perBubble; j++) {
        const idx = bi * perBubble + j;
        const s = sparkleSeeds[idx];
        const spawnR = rimRadius * s.spawnFrac;

        pos[idx * 3] = b.hitX + Math.cos(s.ang) * spawnR;
        pos[idx * 3 + 1] = b.hitY + Math.sin(s.ang) * spawnR;
        pos[idx * 3 + 2] = 0.25;

        const spd = s.spdMul * unit;
        vel[idx * 2] = Math.cos(s.ang) * spd;
        vel[idx * 2 + 1] = Math.sin(s.ang) * spd;
        birth[idx] = popTime + s.birthOff;
        life[idx] = s.life;
        size[idx] = s.size;
        kind[idx] = s.kind;
        tint[idx] = s.tint;
      }
    });

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aVel', new THREE.BufferAttribute(vel, 2));
    g.setAttribute('aBirth', new THREE.BufferAttribute(birth, 1));
    g.setAttribute('aLife', new THREE.BufferAttribute(life, 1));
    g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    g.setAttribute('aKind', new THREE.BufferAttribute(kind, 1));
    g.setAttribute('aTint', new THREE.BufferAttribute(tint, 1));
    return g;
  }, [sparkleSeeds, bubbles, count, unit]);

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
        vertexShader={popMistVert}
        fragmentShader={popMistFrag}
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
        toneMapped={false}
        uniforms={uniforms}
      />
    </points>
  );
}

/* ---------------- Main Bubble Attack ---------------- */
export interface BubbleAttackProps {
  trigger?: number;
  playing?: boolean;
  pokemonId?: number;
  onDone?: () => void;
}

export default function BubbleAttack({
  trigger = 0,
  playing = true,
  pokemonId,
  onDone,
}: BubbleAttackProps) {
  const { viewport } = useThree();
  const { width, height } = viewport;
  const unit = Math.min(width, height);
  const group = useRef<THREE.Group | null>(null);
  const timeRef = useRef({ t: -1 });
  const lastTriggerRef = useRef<number | null>(null);
  const startedFrameRef = useRef(false);
  const doneRef = useRef(false);
  const lastNowRef = useRef(0);

  const bubbleSetup = useMemo(() => {
    void trigger;
    const count = Math.floor(14 + Math.random() * 14);
    const castRight = Math.random() < 0.5;
    const pocketNx = (castRight ? 1 : -1) * (0.08 + Math.random() * 0.22);
    const pocketNy = (Math.random() - 0.5) * 0.26;

    const seeds = Array.from({ length: count }, () => {
      const hitNx = THREE.MathUtils.clamp(
        pocketNx + (Math.random() - 0.5) * 0.44,
        castRight ? -0.06 : -0.45,
        castRight ? 0.45 : 0.06
      );
      const hitNy = THREE.MathUtils.clamp(pocketNy + (Math.random() - 0.5) * 0.54, -0.42, 0.42);

      const startJitterX = (Math.random() - 0.5) * 0.08;
      const startJitterY = (Math.random() - 0.5) * 0.08;

      const sizeRoll = Math.random();
      const sizeMul =
        sizeRoll < 0.16
          ? 0.14 + Math.random() * 0.045
          : sizeRoll < 0.68
            ? 0.085 + Math.random() * 0.05
            : 0.048 + Math.random() * 0.035;

      return {
        hitNx,
        hitNy,
        startJitterX,
        startJitterY,
        delay: Math.random() * 0.19,
        flight: 0.085 + Math.random() * 0.055,
        hold: 0.03 + Math.random() * 0.04,
        popDur: 0.085 + Math.random() * 0.045,
        sizeMul,
        seed: Math.random() * 100,
      };
    });

    return { castRight, pocketNx, pocketNy, seeds };
  }, [trigger]);

  const pokeSize = unit * 0.3;
  const pokeMetrics = usePokemonAttackMetrics(pokemonId);

  const casterState = useMemo(() => {
    const spanX = Math.min(width, unit * 1.48);
    const spanY = Math.min(height, unit * 1.38);
    const safePokeX = Math.max(0.05, width * 0.5 - unit * 0.2);
    const pokeX = THREE.MathUtils.clamp(
      (bubbleSetup.castRight ? -1 : 1) * Math.min(width * 0.22, unit * 0.28),
      -safePokeX,
      safePokeX
    );
    const pokeY = -height * 0.14;
    const pocketX = THREE.MathUtils.clamp(bubbleSetup.pocketNx * spanX, -width * 0.36, width * 0.36);
    const pocketY = THREE.MathUtils.clamp(bubbleSetup.pocketNy * spanY, -height * 0.34, height * 0.34);
    const dx = pocketX - pokeX;
    const dy = pocketY - pokeY;
    const len = Math.hypot(dx, dy) || 1;
    const dirX = dx / len;
    const dirY = dy / len;
    const facingRight = dx >= 0;
    const mouth = computeThreeCastOrigin(
      pokeX,
      pokeY,
      pokeSize,
      facingRight,
      pokeMetrics,
      dirX,
      dirY,
      true
    );
    return { pokeX, pokeY, dirX, dirY, facingRight, mouth };
  }, [bubbleSetup, width, height, unit, pokeSize, pokeMetrics]);

  const bubbles = useMemo<BubbleSpec[]>(() => {
    const spanX = Math.min(width, unit * 1.48);
    const spanY = Math.min(height, unit * 1.38);
    const maxX = Math.max(0.1, width * 0.5 - unit * 0.14);
    const maxY = Math.max(0.1, height * 0.5 - unit * 0.14);
    return bubbleSetup.seeds.map((s) => {
      const hitX = THREE.MathUtils.clamp(s.hitNx * spanX, -maxX, maxX);
      const hitY = THREE.MathUtils.clamp(s.hitNy * spanY, -maxY, maxY);
      return {
        startX: THREE.MathUtils.clamp(
          casterState.mouth.x + s.startJitterX * spanX,
          -maxX,
          maxX
        ),
        startY: THREE.MathUtils.clamp(
          casterState.mouth.y + s.startJitterY * spanY,
          -maxY,
          maxY
        ),
        hitX,
        hitY,
        delay: s.delay,
        flight: s.flight,
        hold: s.hold,
        popDur: s.popDur,
        sizeWorld: unit * s.sizeMul,
        seed: s.seed,
      };
    });
  }, [bubbleSetup.seeds, casterState.mouth.x, casterState.mouth.y, width, height, unit]);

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
        x={casterState.pokeX}
        y={casterState.pokeY}
        z={0.12}
        size={pokeSize}
        castDirX={casterState.dirX}
        castDirY={casterState.dirY}
        castPeakFrac={0.2}
        facingRight={casterState.facingRight}
      />
      <BubbleSwarm bubbles={bubbles} trigger={trigger} timeRef={timeRef} />
      <BubbleImpactSparkles bubbles={bubbles} unit={unit} trigger={trigger} timeRef={timeRef} />
    </group>
  );
}

export interface WaterBubbleCanvasOverlayProps {
  trigger: number;
  playing: boolean;
  pokemonId?: number;
  onDone: () => void;
  onWebGLUnavailable?: () => void;
}

export const WaterBubbleCanvasOverlay: React.FC<WaterBubbleCanvasOverlayProps> = ({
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
        <BubbleAttack trigger={trigger} playing={playing} pokemonId={pokemonId} onDone={onDone} />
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
