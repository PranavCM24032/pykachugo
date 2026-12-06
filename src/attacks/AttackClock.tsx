import React, { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';

export const UNIFIED_ATTACK_DURATION = 1.0;

export function getResponsivePointRatio(
  gl: THREE.WebGLRenderer,
  size: { width: number; height: number }
): number {
  const minDim = Math.max(180, Math.min(size.width || 520, size.height || 520));
  const responsiveScale = Math.min(1.6, Math.max(0.56, minDim / 520));
  return gl.getPixelRatio() * responsiveScale;
}

export interface AttackClockProps {
  groupRef: React.RefObject<THREE.Group | null>;
  timeRef: React.MutableRefObject<{ t: number }>;
  startedFrameRef: React.MutableRefObject<boolean>;
  doneRef: React.MutableRefObject<boolean>;
  lastNowRef: React.MutableRefObject<number>;
  duration: number;
  playing?: boolean;
  onDone?: () => void;
}

/**
 * Deterministic frame-0 clock driver rendered as the FIRST child inside an attack <group>.
 * Maps every attack's internal [0 .. duration] timeline uniformly onto UNIFIED_ATTACK_DURATION (1.05s)
 * so every elemental attack finishes in the exact same real-time window.
 */
export const AttackClock: React.FC<AttackClockProps> = ({
  groupRef,
  timeRef,
  startedFrameRef,
  doneRef,
  lastNowRef,
  duration,
  playing = true,
  onDone,
}) => {
  const { gl, scene, camera, invalidate } = useThree();
  const playingRef = useRef(playing);
  const smoothedDtRef = useRef(1 / 60);
  playingRef.current = playing;

  useEffect(() => {
    const grp = groupRef.current;
    const prevTime = timeRef.current.t;
    if (!playingRef.current) {
      timeRef.current.t = -1;
    }
    if (grp) {
      grp.visible = true;
    }
    try {
      gl.compile(scene, camera);
    } catch {
      // ignore shader precompile errors on restricted contexts
    }
    if (grp) {
      grp.visible = playingRef.current && timeRef.current.t < duration;
    }
    if (!playingRef.current) {
      timeRef.current.t = -1;
      try {
        gl.setRenderTarget(null);
        gl.clear();
      } catch {
        // ignore clear errors
      }
      invalidate();
    } else {
      timeRef.current.t = prevTime;
    }
    // Compile once per mounted WebGL context
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gl, scene, camera]);

  useEffect(() => {
    if (playing) {
      if (groupRef.current) groupRef.current.visible = true;
      invalidate();
      return;
    }
    timeRef.current.t = -1;
    startedFrameRef.current = false;
    doneRef.current = false;
    lastNowRef.current = 0;
    smoothedDtRef.current = 1 / 60;
    if (groupRef.current) groupRef.current.visible = false;
    try {
      gl.setRenderTarget(null);
      gl.clear();
    } catch {
      // ignore clear errors
    }
    invalidate();
  }, [playing, gl, invalidate, groupRef, timeRef, startedFrameRef, doneRef, lastNowRef]);

  useFrame((_, dt) => {
    const r = timeRef.current;
    if (!playingRef.current) {
      r.t = -1;
      if (groupRef.current) groupRef.current.visible = false;
      return;
    }

    const now = typeof performance !== 'undefined' ? performance.now() : 0;
    const timeScale = duration > 0 ? duration / UNIFIED_ATTACK_DURATION : 1;

    if (r.t < duration) {
      if (!startedFrameRef.current) {
        startedFrameRef.current = true;
        smoothedDtRef.current = 1 / 60;
        r.t = 0.008 * timeScale;
        lastNowRef.current = now;
      } else {
        const rawDt =
          now > 0 && lastNowRef.current > 0 ? (now - lastNowRef.current) / 1000 : dt;
        lastNowRef.current = now;
        const clampedDt = Math.min(Math.max(rawDt, 0.001), 0.036);
        // Smooth out single-frame GC/compositor spikes while staying responsive
        smoothedDtRef.current = smoothedDtRef.current * 0.35 + clampedDt * 0.65;
        r.t += smoothedDtRef.current * timeScale;
      }

      if (r.t >= duration && !doneRef.current) {
        doneRef.current = true;
        if (groupRef.current) groupRef.current.visible = false;
        onDone?.();
        return;
      }
    }

    if (groupRef.current) groupRef.current.visible = r.t >= 0 && r.t < duration;
  });

  return null;
};
