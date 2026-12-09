import React, { useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import {
  computePokemonTextureFlipBool,
  KNOWN_RIGHT_FACING_POKEMON_IDS,
  resolveEffectivePokemonId,
  usePokemonAttackMetrics,
  usePokemonAttackTexture,
} from './pokemonSpriteTexture';

const spriteVert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// Crisp artwork shader with ZERO glow and smooth alpha cut so blooms never halo the sprite
const spriteFrag = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D uMap;
  uniform float uAlpha;
  uniform float uHasMap;
  uniform float uFlipX;

  void main() {
    if (uHasMap < 0.5 || uAlpha <= 0.004) discard;
    vec2 uvSample = vec2(uFlipX > 0.5 ? (1.0 - vUv.x) : vUv.x, vUv.y);
    vec4 tex = texture2D(uMap, uvSample);
    if (tex.a <= 0.05) discard;
    float a = tex.a * uAlpha;
    vec3 crisp = min(tex.rgb, vec3(0.95));
    gl_FragColor = vec4(crisp, a);
  }
`;

const sharedDummyTex = (() => {
  const data = new Uint8Array([0, 0, 0, 0]);
  const t = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  t.needsUpdate = true;
  return t;
})();

const clamp01 = (x: number) => Math.min(Math.max(x, 0), 1);
const smoothstep01 = (a: number, b: number, x: number) => {
  const u = clamp01((x - a) / Math.max(0.0001, b - a));
  return u * u * (3 - 2 * u);
};

export interface AttackPokemonSpriteProps {
  pokemonId?: number;
  timeRef: React.MutableRefObject<{ t: number }>;
  duration: number;
  x?: number;
  y?: number;
  z?: number;
  size: number;
  castDirX?: number;
  castDirY?: number;
  castPeakFrac?: number;
  /** Desired attack direction in world space (true = face right toward target). Takes precedence over flipX. */
  facingRight?: boolean;
  /** Legacy desired-facing boolean kept for callers; combined with sprite sourceFacesRight orientation. */
  flipX?: boolean;
  maxOpacity?: number;
}

/**
 * Shared crisp, glow-free puzzle Pokémon sprite layer for elemental attacks.
 * Automatically respects each Pokémon's native artwork orientation (`sourceFacesRight`),
 * applies a smooth cubic entrance, synchronized lunge/tilt toward impact, and smooth dissolve.
 */
export const AttackPokemonSprite: React.FC<AttackPokemonSpriteProps> = ({
  pokemonId,
  timeRef,
  duration,
  x = 0,
  y = 0,
  z = 0.12,
  size,
  castDirX = 0,
  castDirY = 0,
  castPeakFrac = 0.2,
  facingRight,
  flipX,
  maxOpacity = 0.96,
}) => {
  const meshRef = useRef<THREE.Mesh | null>(null);
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const effectiveId = resolveEffectivePokemonId(pokemonId);
  const tex = usePokemonAttackTexture(effectiveId);
  const metrics = usePokemonAttackMetrics(effectiveId);

  const desiredFacingRight =
    facingRight !== undefined
      ? facingRight
      : flipX !== undefined
        ? flipX
        : castDirX >= 0;

  const sourceFacesRight =
    metrics?.sourceFacesRight ?? KNOWN_RIGHT_FACING_POKEMON_IDS.has(effectiveId);
  const shouldFlipTex = computePokemonTextureFlipBool(desiredFacingRight, sourceFacesRight);

  const uniforms = useMemo(
    () => ({
      uMap: { value: tex ?? sharedDummyTex },
      uAlpha: { value: 0 },
      uHasMap: { value: tex ? 1 : 0 },
      uFlipX: { value: shouldFlipTex ? 1 : 0 },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useLayoutEffect(() => {
    const mat = matRef.current;
    if (!mat) return;
    mat.uniforms.uMap.value = tex ?? sharedDummyTex;
    mat.uniforms.uHasMap.value = tex ? 1 : 0;
  }, [tex]);

  useLayoutEffect(() => {
    const mat = matRef.current;
    if (!mat) return;
    mat.uniforms.uFlipX.value = shouldFlipTex ? 1 : 0;
  }, [shouldFlipTex]);

  useFrame(() => {
    const mesh = meshRef.current;
    const mat = matRef.current;
    if (!mesh || !mat) return;
    const t = timeRef.current.t;
    if (t < 0 || t >= duration || !tex) {
      mesh.visible = false;
      mat.uniforms.uAlpha.value = 0;
      return;
    }
    if (mat.uniforms.uMap.value !== tex) {
      mat.uniforms.uMap.value = tex;
      mat.uniforms.uHasMap.value = 1;
    }
    mat.uniforms.uFlipX.value = shouldFlipTex ? 1 : 0;

    const k = clamp01(t / Math.max(0.05, duration));
    const inEase = 1 - Math.pow(1 - clamp01(k / 0.085), 3);
    const outFade = 1 - smoothstep01(0.68, 0.96, k);
    const alpha = clamp01(inEase * outFade) * maxOpacity;

    if (alpha <= 0.004) {
      mesh.visible = false;
      mat.uniforms.uAlpha.value = 0;
      return;
    }

    const peak = clamp01(castPeakFrac);
    const lunge = Math.exp(-Math.pow((k - peak) / 0.14, 2));
    const lungeDist = size * 0.18;
    const px = x + castDirX * lungeDist * (lunge - 0.28 * (1 - inEase));
    const py = y + castDirY * lungeDist * (lunge - 0.28 * (1 - inEase));
    const s = size * (0.76 + 0.24 * inEase + 0.08 * lunge);

    // Subtle synchronized lean toward the cast vector so shots feel physically projected
    const aimMag = Math.hypot(castDirX, castDirY);
    let aimRoll = 0;
    if (aimMag > 0.05) {
      const tiltPitch = THREE.MathUtils.clamp(
        Math.atan2(castDirY, Math.max(0.25, Math.abs(castDirX))) * 0.22,
        -0.22,
        0.22
      );
      aimRoll = (desiredFacingRight ? 1 : -1) * tiltPitch * (0.35 + 0.65 * lunge);
    }

    mesh.visible = true;
    mesh.position.set(px, py, z);
    mesh.rotation.set(0, 0, aimRoll);
    mesh.scale.set(s, s, 1);
    mat.uniforms.uAlpha.value = alpha;
  });

  return (
    <mesh ref={meshRef} visible={false} position={[x, y, z]} frustumCulled={false}>
      <planeGeometry args={[1, 1]} />
      <shaderMaterial
        ref={matRef}
        vertexShader={spriteVert}
        fragmentShader={spriteFrag}
        transparent
        depthWrite={false}
        toneMapped={false}
        uniforms={uniforms}
      />
    </mesh>
  );
};

