import React, {
  Suspense,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import { Maximize2, Minimize2, Pause, Play, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import * as THREE from 'three';
import { getPokemonArtworkUrl } from '../services/gameBackend';
import { preloadSingleImageAsync } from '../services/assetPreloader';
import { getSafeOverlayDpr, isSoftwareWebGl } from '../utils/webglCapabilities';
import {
  analyzePokemonArtwork,
  computePokemonTextureFlipBool,
  KNOWN_RIGHT_FACING_POKEMON_IDS,
  resolveEffectivePokemonId,
} from './pokemonSpriteTexture';

// ============================================================================
// Types & Timeline Configuration (2.0s preview duration)
// ============================================================================

export type AttackPhase =
  | 'charging'
  | 'expansion'
  | 'discharge'
  | 'convergence'
  | 'dissipation';

export interface AttackPhaseInfo {
  id: AttackPhase;
  label: string;
  start: number;
  end: number;
}

export const TOTAL_ATTACK_DURATION = 2.0;

export const ATTACK_PHASES: readonly AttackPhaseInfo[] = [
  { id: 'charging', label: 'Charging', start: 0.0, end: 0.35 },
  { id: 'expansion', label: 'Expansion', start: 0.35, end: 0.85 },
  { id: 'discharge', label: 'Full Discharge', start: 0.85, end: 1.25 },
  { id: 'convergence', label: 'Convergence Surge', start: 1.25, end: 1.65 },
  { id: 'dissipation', label: 'Dissipation', start: 1.65, end: 2.0 },
] as const;

export interface LightningStreamSpec {
  id: string;
  name: string;
  color: string;
  glowColor: string;
  angle: number;
  thickness: number;
  seed: number;
  pulseSpeed: number;
  branchCount: number;
}

export interface AttackTimelineState {
  elapsed: number;
  continuousTime: number;
  phase: AttackPhase;
  phaseLabel: string;
  phaseProgress: number;
  totalProgress: number;
  chargeIntensity: number;
  boltExtension: number;
  boltPower: number;
  convergence: number;
  convergenceFlash: number;
  branchIntensity: number;
  shockwaveProgress: number;
  shakeIntensity: number;
  chromaticOffset: number;
  bloomStrength: number;
  srcNormX: number;
  srcNormY: number;
  srcZ: number;
  destNormX: number;
  destNormY: number;
  destZ: number;
  runId: number;
}

export interface AttackEndpoints {
  srcNormX: number;
  srcNormY: number;
  srcZ: number;
  destNormX: number;
  destNormY: number;
  destZ: number;
}

export function prewarmOneMVoltAssets(pokemonId?: number): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  const targetUrl = getPokemonArtworkUrl(resolveEffectivePokemonId(pokemonId));
  return Promise.all([
    preloadSingleImageAsync(targetUrl, 2200),
    preloadSingleImageAsync('/assets/img/pikachu.png', 1500),
  ]).then(() => undefined);
}

// ============================================================================
// Coordinate & 3D Parabolic Path Helpers
// ============================================================================

export function generateRandomAttackEndpoints(): AttackEndpoints {
  const srcOnLeft = Math.random() < 0.5;
  const srcNormX = srcOnLeft ? 0.18 + Math.random() * 0.24 : 0.58 + Math.random() * 0.24;
  const srcNormY = 0.2 + Math.random() * 0.16;
  const destNormX = srcOnLeft ? 0.52 + Math.random() * 0.3 : 0.18 + Math.random() * 0.3;
  const destNormY = 0.72 + Math.random() * 0.14;

  return {
    srcNormX,
    srcNormY,
    srcZ: -0.25,
    destNormX,
    destNormY,
    destZ: 1.6,
  };
}

export function computeSourceAndDestPositions(
  aspect: number,
  fov: number,
  camZ: number,
  srcNormX: number,
  srcNormY: number,
  srcZ: number,
  destNormX: number,
  destNormY: number,
  destZ: number,
  outSrc: THREE.Vector3,
  outDst: THREE.Vector3
): number {
  const safeAspect = Math.max(0.35, aspect || 1);
  const halfTan = Math.tan(THREE.MathUtils.degToRad(fov) * 0.5);

  const srcDist = Math.max(1.5, camZ - srcZ);
  const srcHalfH = srcDist * halfTan;
  const srcHalfW = srcHalfH * safeAspect;
  outSrc.set((srcNormX * 2 - 1) * srcHalfW, (1 - srcNormY * 2) * srcHalfH, srcZ);

  const dstDist = Math.max(1.5, camZ - destZ);
  const dstHalfH = dstDist * halfTan;
  const dstHalfW = dstHalfH * safeAspect;
  outDst.set((destNormX * 2 - 1) * dstHalfW, (1 - destNormY * 2) * dstHalfH, destZ);

  return THREE.MathUtils.clamp(Math.min(safeAspect / 1.15, 1.0), 0.58, 1.05);
}

export function computeParabolicApex(
  srcPos: THREE.Vector3,
  dstPos: THREE.Vector3,
  streamIndex: number,
  totalStreams: number,
  scaleFactor: number,
  outApex: THREE.Vector3
): THREE.Vector3 {
  const denom = Math.max(1, totalStreams - 1);
  const normIdx = (streamIndex / denom) * 2.0 - 1.0;

  const diffX = dstPos.x - srcPos.x;
  const diffY = dstPos.y - srcPos.y;
  const lenXY = Math.max(0.001, Math.hypot(diffX, diffY));
  const rightPerpX = -diffY / lenXY;
  const rightPerpY = diffX / lenXY;

  const lateralSpread = normIdx * 1.72 * scaleFactor;
  const verticalLift = (0.72 + (1.0 - Math.abs(normIdx)) * 0.68) * scaleFactor;
  const forwardArchZ = (1.15 + Math.cos(normIdx * 1.25) * 1.35) * scaleFactor;

  return outApex.set(
    rightPerpX * lateralSpread,
    rightPerpY * lateralSpread + verticalLift,
    forwardArchZ
  );
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

// ============================================================================
// Procedural Web Audio Engine
// ============================================================================

class ThunderboltAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private humOsc: OscillatorNode | null = null;
  private humOsc2: OscillatorNode | null = null;
  private humGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = true;
  private lastPhase: AttackPhase | null = null;
  private convergenceTriggered = false;
  private crackleCooldown = 0;

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (!muted) {
      this.ensureContext();
      if (this.ctx?.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
    }
    if (this.masterGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.42, now, 0.04);
    }
  }

  public resetSequence(): void {
    this.lastPhase = null;
    this.convergenceTriggered = false;
    this.crackleCooldown = 0;
  }

  private ensureContext(): void {
    if (this.ctx || typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.42;
      master.connect(ctx.destination);

      const humGain = ctx.createGain();
      humGain.gain.value = 0;

      const humFilter = ctx.createBiquadFilter();
      humFilter.type = 'lowpass';
      humFilter.frequency.value = 340;
      humFilter.Q.value = 2.4;

      const osc1 = ctx.createOscillator();
      osc1.type = 'sawtooth';
      osc1.frequency.value = 60;

      const osc2 = ctx.createOscillator();
      osc2.type = 'triangle';
      osc2.frequency.value = 120.5;

      osc1.connect(humFilter);
      osc2.connect(humFilter);
      humFilter.connect(humGain);
      humGain.connect(master);

      osc1.start();
      osc2.start();

      const length = Math.floor(ctx.sampleRate * 1.5);
      const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }

      this.ctx = ctx;
      this.masterGain = master;
      this.humGain = humGain;
      this.humOsc = osc1;
      this.humOsc2 = osc2;
      this.noiseBuffer = buffer;
    } catch {
      // AudioContext blocked or unavailable
    }
  }

  private triggerThunderclap(): void {
    if (this.muted || !this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;

    const subOsc = this.ctx.createOscillator();
    const subGain = this.ctx.createGain();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(150, now);
    subOsc.frequency.exponentialRampToValueAtTime(34, now + 0.55);
    subGain.gain.setValueAtTime(0.001, now);
    subGain.gain.linearRampToValueAtTime(0.85, now + 0.02);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.9);
    subOsc.connect(subGain);
    subGain.connect(this.masterGain);
    subOsc.start(now);
    subOsc.stop(now + 0.95);

    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(980, now);
    filter.frequency.exponentialRampToValueAtTime(160, now + 0.75);
    filter.Q.value = 0.85;

    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(0.001, now);
    nGain.gain.linearRampToValueAtTime(0.7, now + 0.02);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.85);

    noise.connect(filter);
    filter.connect(nGain);
    nGain.connect(this.masterGain);
    noise.start(now);
    noise.stop(now + 0.9);
  }

  private triggerSparkSnap(intensity: number): void {
    if (this.muted || !this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const hp = this.ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.setValueAtTime(1900 + Math.random() * 2800, now);
    hp.Q.value = 2.6;

    const gain = this.ctx.createGain();
    const peak = 0.12 + intensity * 0.22;
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(peak, now + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06 + Math.random() * 0.05);

    src.connect(hp);
    hp.connect(gain);
    gain.connect(this.masterGain);

    const offset = Math.random() * 0.8;
    src.start(now, offset, 0.12);
  }

  public update(state: AttackTimelineState, dt: number): void {
    if (this.muted || !this.ctx || !this.humGain || !this.humOsc || !this.humOsc2) {
      return;
    }

    const now = this.ctx.currentTime;
    const pitchLift = state.chargeIntensity * 65 + state.boltPower * 90;
    this.humOsc.frequency.setTargetAtTime(58 + pitchLift * 0.55, now, 0.04);
    this.humOsc2.frequency.setTargetAtTime(118 + pitchLift * 1.15, now, 0.04);

    const targetHum =
      state.phase === 'charging'
        ? 0.12 + state.phaseProgress * 0.22
        : state.phase === 'dissipation'
          ? 0.28 * (1 - state.phaseProgress)
          : 0.36;

    this.humGain.gain.setTargetAtTime(targetHum, now, 0.04);

    if (state.phase !== this.lastPhase) {
      if (state.phase === 'expansion') {
        this.triggerSparkSnap(0.95);
      } else if (state.phase === 'discharge') {
        this.triggerThunderclap();
      }
      this.lastPhase = state.phase;
    }

    if (!this.convergenceTriggered && state.convergenceFlash >= 0.45) {
      this.convergenceTriggered = true;
      this.triggerThunderclap();
    }

    this.crackleCooldown -= dt;
    if (this.crackleCooldown <= 0) {
      this.crackleCooldown = 0.065 * (0.65 + Math.random() * 0.7);
      const crackleAmp = Math.max(state.chargeIntensity * 0.45, state.boltPower);
      if (crackleAmp > 0.15) {
        this.triggerSparkSnap(crackleAmp);
      }
    }
  }

  public dispose(): void {
    try {
      this.humOsc?.stop();
      this.humOsc2?.stop();
      void this.ctx?.close();
    } catch {
      // ignore close errors
    }
    this.ctx = null;
    this.masterGain = null;
    this.humGain = null;
    this.humOsc = null;
    this.humOsc2 = null;
    this.noiseBuffer = null;
  }
}

// ============================================================================
// AttackController Context
// ============================================================================

export interface AttackContextValue {
  timelineRef: React.MutableRefObject<AttackTimelineState>;
  stepTimeline: (dt: number) => void;
  phase: AttackPhase;
  phaseLabel: string;
  playing: boolean;
  muted: boolean;
  looping: boolean;
  runId: number;
  replayAttack: () => void;
  togglePlay: () => void;
  toggleMute: () => void;
  toggleLoop: () => void;
}

const AttackContext = createContext<AttackContextValue | null>(null);

export const useAttackController = (): AttackContextValue => {
  const ctx = useContext(AttackContext);
  if (!ctx) {
    throw new Error('useAttackController must be used inside <AttackController>');
  }
  return ctx;
};

function computeTimelineAt(
  elapsed: number,
  continuousTime: number,
  runId: number,
  endpoints: AttackEndpoints
): AttackTimelineState {
  const clamped = Math.min(Math.max(elapsed, 0), TOTAL_ATTACK_DURATION);

  let phaseInfo = ATTACK_PHASES[0];
  for (let i = 0; i < ATTACK_PHASES.length; i++) {
    const info = ATTACK_PHASES[i];
    if (clamped >= info.start && (clamped < info.end || i === ATTACK_PHASES.length - 1)) {
      phaseInfo = info;
      break;
    }
  }

  const phaseSpan = Math.max(0.001, phaseInfo.end - phaseInfo.start);
  const phaseProgress = clamp01((clamped - phaseInfo.start) / phaseSpan);
  const totalProgress = clamp01(clamped / TOTAL_ATTACK_DURATION);

  // Map normalized elapsed time onto the canonical 2.0s envelope curves.
  const t = totalProgress * 2.0;

  let chargeIntensity = 0;
  let boltExtension = 0;
  let boltPower = 0;
  let convergence = 0;
  let convergenceFlash = 0;
  let branchIntensity = 0;
  let shockwaveProgress = 0;
  let shakeIntensity = 0;
  let chromaticOffset = 0;
  let bloomStrength = 0.65;

  if (t < 0.35) {
    // Charging phase (0.00 - 0.525s real time)
    const p = smoothstep(0.0, 0.35, t);
    chargeIntensity = 0.25 + p * 0.75;
    boltExtension = smoothstep(0.2, 0.35, t) * 0.14;
    boltPower = smoothstep(0.2, 0.35, t) * 0.35;
    convergence = 0;
    convergenceFlash = 0;
    branchIntensity = smoothstep(0.22, 0.35, t) * 0.25;
    shockwaveProgress = 0;
    shakeIntensity = p * 0.16;
    chromaticOffset = 0.05 * p;
    bloomStrength = 0.62 + p * 0.35;
  } else if (t < 0.85) {
    // Expansion phase (0.525 - 1.275s real time)
    const p = smoothstep(0.35, 0.85, t);
    chargeIntensity = 0.95 + Math.sin(p * Math.PI) * 0.15;
    boltExtension = 0.14 + Math.pow(p, 0.78) * 0.86;
    boltPower = 0.35 + p * 0.65;
    convergence = smoothstep(0.55, 0.85, t) * 0.35;
    convergenceFlash = smoothstep(0.76, 0.85, t) * 0.4;
    branchIntensity = 0.3 + p * 0.65;
    shockwaveProgress = smoothstep(0.78, 0.85, t) * 0.12;
    shakeIntensity = 0.22 + p * 0.42;
    chromaticOffset = 0.14 + p * 0.28;
    bloomStrength = 0.85 + p * 0.3;
  } else if (t < 1.25) {
    // Full 3D parabolic bridge + impact burst (1.275 - 1.875s real time)
    const p = (t - 0.85) / 0.4;
    chargeIntensity = 0.92;
    boltExtension = 1.0;
    boltPower = 1.0 + Math.sin(p * Math.PI) * 0.18;
    convergence = 0.35 + smoothstep(0.85, 1.2, t) * 0.65;
    convergenceFlash = 0.4 + smoothstep(0.85, 1.05, t) * 0.6;
    branchIntensity = 0.92;
    shockwaveProgress = clamp01(p * 0.65);
    shakeIntensity = 0.55 + Math.exp(-p * 2.5) * 0.35;
    chromaticOffset = 0.42;
    bloomStrength = 1.12;
  } else if (t < 1.65) {
    // Peak convergence surge at bottom destination (1.875 - 2.475s real time)
    const p = (t - 1.25) / 0.4;
    const pulse = 0.9 + 0.1 * Math.sin(continuousTime * 36.0);
    chargeIntensity = (0.82 - p * 0.22) * pulse;
    boltExtension = 1.0;
    boltPower = (0.98 - p * 0.12) * pulse;
    convergence = 1.0;
    convergenceFlash = (0.95 - p * 0.15) * pulse;
    branchIntensity = 0.72 * (1 - p * 0.35);
    shockwaveProgress = 0.65 + p * 0.35;
    shakeIntensity = 0.45 * (1 - p * 0.4);
    chromaticOffset = 0.3 * (1 - p * 0.35);
    bloomStrength = 1.05 - p * 0.15;
  } else {
    // Clean dissipation back to transparent stage (2.475 - 3.000s real time)
    const p = smoothstep(1.65, 2.0, t);
    const remain = 1.0 - p;
    chargeIntensity = 0.6 * Math.pow(remain, 1.35);
    boltExtension = 1.0;
    boltPower = 0.86 * Math.pow(remain, 1.45);
    convergence = 1.0;
    convergenceFlash = 0.8 * Math.pow(remain, 1.3);
    branchIntensity = 0.45 * Math.pow(remain, 1.6);
    shockwaveProgress = 0;
    shakeIntensity = 0.2 * remain;
    chromaticOffset = 0.16 * remain;
    bloomStrength = 0.5 + 0.4 * remain;
  }

  return {
    elapsed: clamped,
    continuousTime,
    phase: phaseInfo.id,
    phaseLabel: phaseInfo.label,
    phaseProgress,
    totalProgress,
    chargeIntensity,
    boltExtension,
    boltPower,
    convergence,
    convergenceFlash,
    branchIntensity,
    shockwaveProgress,
    shakeIntensity,
    chromaticOffset,
    bloomStrength,
    srcNormX: endpoints.srcNormX,
    srcNormY: endpoints.srcNormY,
    srcZ: endpoints.srcZ,
    destNormX: endpoints.destNormX,
    destNormY: endpoints.destNormY,
    destZ: endpoints.destZ,
    runId,
  };
}

export interface AttackControllerProps {
  children: React.ReactNode;
  trigger?: number;
  externalPlaying?: boolean;
  loop?: boolean;
  speedMultiplier?: number;
  onComplete?: () => void;
}

export const AttackController: React.FC<AttackControllerProps> = ({
  children,
  trigger,
  externalPlaying,
  loop = true,
  speedMultiplier = 1,
  onComplete,
}) => {
  const initialEndpointsRef = useRef<AttackEndpoints | null>(null);
  if (!initialEndpointsRef.current) {
    initialEndpointsRef.current = generateRandomAttackEndpoints();
  }

  const [phase, setPhase] = useState<AttackPhase>('charging');
  const [phaseLabel, setPhaseLabel] = useState<string>(ATTACK_PHASES[0].label);
  const [playing, setPlaying] = useState<boolean>(externalPlaying ?? true);
  const [muted, setMuted] = useState<boolean>(true);
  const [looping, setLooping] = useState<boolean>(loop);
  const [runId, setRunId] = useState<number>(1);

  const audioRef = useRef<ThunderboltAudioEngine | null>(null);
  if (!audioRef.current) {
    audioRef.current = new ThunderboltAudioEngine();
  }

  const endpointsRef = useRef<AttackEndpoints>(initialEndpointsRef.current);
  const timelineRef = useRef<AttackTimelineState>(
    computeTimelineAt(0.0, 0.0, 1, endpointsRef.current)
  );
  const playingRef = useRef(externalPlaying ?? playing);
  const loopingRef = useRef(loop);
  const speedRef = useRef(speedMultiplier);
  const onCompleteRef = useRef(onComplete);
  const lastPhaseRef = useRef<AttackPhase>(timelineRef.current.phase);
  const lastTriggerRef = useRef<number | undefined>(trigger);

  playingRef.current = externalPlaying ?? playing;
  loopingRef.current = loop && looping;
  speedRef.current = Math.max(0.25, speedMultiplier);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    setLooping(loop);
  }, [loop]);

  useEffect(() => {
    if (externalPlaying !== undefined) {
      setPlaying(externalPlaying);
      playingRef.current = externalPlaying;
    }
  }, [externalPlaying]);

  useEffect(() => {
    const initial = computeTimelineAt(0.0, 0.0, 1, endpointsRef.current);
    timelineRef.current = initial;
    lastPhaseRef.current = initial.phase;
    setPhase(initial.phase);
    setPhaseLabel(initial.phaseLabel);

    const engine = audioRef.current;
    return () => {
      engine?.dispose();
    };
  }, []);

  useEffect(() => {
    if (trigger === undefined || trigger === lastTriggerRef.current) return;
    lastTriggerRef.current = trigger;
    endpointsRef.current = generateRandomAttackEndpoints();
    const nextId = timelineRef.current.runId + 1;
    const reset = computeTimelineAt(
      0,
      timelineRef.current.continuousTime,
      nextId,
      endpointsRef.current
    );
    timelineRef.current = reset;
    lastPhaseRef.current = reset.phase;
    audioRef.current?.resetSequence();
    setPhase(reset.phase);
    setPhaseLabel(reset.phaseLabel);
    setRunId(nextId);
  }, [trigger]);

  const stepTimeline = useCallback((dt: number) => {
    const clampedDt = Math.min(Math.max(dt, 0), 0.05);
    const cur = timelineRef.current;
    const nextContinuous = cur.continuousTime + clampedDt;

    if (!playingRef.current) {
      cur.continuousTime = nextContinuous;
      return;
    }

    let nextElapsed = cur.elapsed + clampedDt * speedRef.current;
    let nextRunId = cur.runId;

    if (nextElapsed >= TOTAL_ATTACK_DURATION) {
      if (loopingRef.current) {
        nextElapsed = nextElapsed % TOTAL_ATTACK_DURATION;
        nextRunId += 1;
        endpointsRef.current = generateRandomAttackEndpoints();
        audioRef.current?.resetSequence();
      } else {
        nextElapsed = TOTAL_ATTACK_DURATION;
        playingRef.current = false;
        setPlaying(false);
        const doneState = computeTimelineAt(
          nextElapsed,
          nextContinuous,
          nextRunId,
          endpointsRef.current
        );
        timelineRef.current = doneState;
        onCompleteRef.current?.();
        return;
      }
    }

    const nextState = computeTimelineAt(
      nextElapsed,
      nextContinuous,
      nextRunId,
      endpointsRef.current
    );
    timelineRef.current = nextState;
    audioRef.current?.update(nextState, clampedDt * speedRef.current);

    if (nextState.phase !== lastPhaseRef.current) {
      lastPhaseRef.current = nextState.phase;
      setPhase(nextState.phase);
      setPhaseLabel(nextState.phaseLabel);
    }
    if (nextRunId !== cur.runId) {
      setRunId(nextRunId);
    }
  }, []);

  const replayAttack = useCallback(() => {
    endpointsRef.current = generateRandomAttackEndpoints();
    const nextId = timelineRef.current.runId + 1;
    const reset = computeTimelineAt(
      0,
      timelineRef.current.continuousTime,
      nextId,
      endpointsRef.current
    );
    timelineRef.current = reset;
    lastPhaseRef.current = reset.phase;
    playingRef.current = true;
    audioRef.current?.resetSequence();
    setPlaying(true);
    setPhase(reset.phase);
    setPhaseLabel(reset.phaseLabel);
    setRunId(nextId);
  }, []);

  const togglePlay = useCallback(() => {
    setPlaying((prev) => {
      const next = !prev;
      if (next && timelineRef.current.elapsed >= TOTAL_ATTACK_DURATION - 0.02) {
        endpointsRef.current = generateRandomAttackEndpoints();
        const nextId = timelineRef.current.runId + 1;
        const reset = computeTimelineAt(
          0,
          timelineRef.current.continuousTime,
          nextId,
          endpointsRef.current
        );
        timelineRef.current = reset;
        lastPhaseRef.current = reset.phase;
        setPhase(reset.phase);
        setPhaseLabel(reset.phaseLabel);
        setRunId(nextId);
      }
      playingRef.current = next;
      return next;
    });
  }, []);

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      audioRef.current?.setMuted(next);
      return next;
    });
  }, []);

  const toggleLoop = useCallback(() => {
    setLooping((prev) => {
      const next = !prev;
      loopingRef.current = next;
      return next;
    });
  }, []);

  const value = useMemo<AttackContextValue>(
    () => ({
      timelineRef,
      stepTimeline,
      phase,
      phaseLabel,
      playing,
      muted,
      looping,
      runId,
      replayAttack,
      togglePlay,
      toggleMute,
      toggleLoop,
    }),
    [
      stepTimeline,
      phase,
      phaseLabel,
      playing,
      muted,
      looping,
      runId,
      replayAttack,
      togglePlay,
      toggleMute,
      toggleLoop,
    ]
  );

  return <AttackContext.Provider value={value}>{children}</AttackContext.Provider>;
};

// ============================================================================
// Lightning Stream Specs
// ============================================================================

export const LIGHTNING_STREAM_SPECS: readonly LightningStreamSpec[] = [
  {
    id: 'pink-red',
    name: 'Crimson Pink',
    color: '#ff2468',
    glowColor: '#ff5286',
    angle: (140 * Math.PI) / 180,
    thickness: 0.11,
    seed: 1.37,
    pulseSpeed: 21.5,
    branchCount: 4,
  },
  {
    id: 'magenta',
    name: 'Magenta',
    color: '#e61cff',
    glowColor: '#f368ff',
    angle: (184 * Math.PI) / 180,
    thickness: 0.115,
    seed: 2.81,
    pulseSpeed: 24.0,
    branchCount: 4,
  },
  {
    id: 'purple',
    name: 'Violet Purple',
    color: '#8b2cf5',
    glowColor: '#a855f7',
    angle: (228 * Math.PI) / 180,
    thickness: 0.11,
    seed: 4.19,
    pulseSpeed: 19.8,
    branchCount: 4,
  },
  {
    id: 'electric-blue',
    name: 'Electric Blue',
    color: '#2563ff',
    glowColor: '#4fa3ff',
    angle: (272 * Math.PI) / 180,
    thickness: 0.105,
    seed: 5.63,
    pulseSpeed: 26.5,
    branchCount: 3,
  },
  {
    id: 'golden-yellow',
    name: 'Golden Yellow',
    color: '#ffd919',
    glowColor: '#fff05c',
    angle: (72 * Math.PI) / 180,
    thickness: 0.12,
    seed: 7.09,
    pulseSpeed: 23.0,
    branchCount: 4,
  },
  {
    id: 'emerald-green',
    name: 'Emerald Green',
    color: '#22ff44',
    glowColor: '#52ff7a',
    angle: (10 * Math.PI) / 180,
    thickness: 0.115,
    seed: 8.57,
    pulseSpeed: 20.6,
    branchCount: 4,
  },
  {
    id: 'cyan',
    name: 'Electric Cyan',
    color: '#00eeff',
    glowColor: '#66f7ff',
    angle: (322 * Math.PI) / 180,
    thickness: 0.115,
    seed: 9.91,
    pulseSpeed: 25.2,
    branchCount: 4,
  },
] as const;

// ============================================================================
// Shared Scratch Vectors (zero per-frame allocations)
// ============================================================================

const _srcPos = new THREE.Vector3();
const _dstPos = new THREE.Vector3();
const _tangent = new THREE.Vector3();
const _normalVec = new THREE.Vector3();
const _binormalVec = new THREE.Vector3();
const _radialDir = new THREE.Vector3();
const _refUp = new THREE.Vector3(0, 0, 1);
const _boltStart = new THREE.Vector3();
const _apex = new THREE.Vector3();
const _tipPos = new THREE.Vector3();
const _lightPos = new THREE.Vector3();
const _lookTarget = new THREE.Vector3(0, 0, 0);

// ============================================================================
// LightningBolt
// ============================================================================

const SPINE_STEPS = 32;
const POINT_COUNT = SPINE_STEPS + 1;
const RADIAL_MAIN = 8;
const RADIAL_CORE = 6;

function seededRandom(seed: number): () => number {
  let s = Math.floor(seed * 99991) % 2147483647 || 1337;
  if (s < 0) s += 2147483647;
  return () => {
    s = (s * 48271) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function buildKinkSet(maxOffset: number, seed: number): THREE.Vector3[] {
  const rand = seededRandom(seed);
  const offsets: THREE.Vector3[] = Array.from({ length: POINT_COUNT }, () => new THREE.Vector3());

  const displace = (i0: number, i1: number, amp: number) => {
    if (i1 - i0 <= 1) return;
    const mid = Math.floor((i0 + i1) * 0.5);
    const angle = rand() * Math.PI * 2;
    const mag = (0.38 + rand() * 0.62) * amp;
    const sign = rand() > 0.25 ? 1 : -1;
    offsets[mid].set(
      Math.cos(angle) * mag * sign,
      Math.sin(angle) * mag * 0.8,
      (rand() - 0.5) * mag * 0.65
    );
    displace(i0, mid, amp * 0.57);
    displace(mid, i1, amp * 0.57);
  };

  displace(0, SPINE_STEPS, maxOffset);
  return offsets;
}

function buildStaticJaggedPolyline(
  start: THREE.Vector3,
  end: THREE.Vector3,
  generations: number,
  maxOffset: number,
  rand: () => number
): THREE.Vector3[] {
  let pts: THREE.Vector3[] = [start.clone(), end.clone()];
  const dir = new THREE.Vector3().subVectors(end, start).normalize();
  const up = Math.abs(dir.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const perpA = new THREE.Vector3().crossVectors(dir, up).normalize();
  const perpB = new THREE.Vector3().crossVectors(dir, perpA).normalize();

  let offsetScale = maxOffset;
  for (let g = 0; g < generations; g++) {
    const next: THREE.Vector3[] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
      const angle = rand() * Math.PI * 2;
      const mag = (0.35 + rand() * 0.65) * offsetScale;
      const sign = rand() > 0.2 ? 1 : -1;
      mid.addScaledVector(perpA, Math.cos(angle) * mag * sign);
      mid.addScaledVector(perpB, Math.sin(angle) * mag * 0.65);
      next.push(a, mid);
    }
    next.push(pts[pts.length - 1]);
    pts = next;
    offsetScale *= 0.56;
  }

  return pts;
}

function createEmptyTubeGeometry(pointCount: number, radialSegments: number): THREE.BufferGeometry {
  const ringVerts = radialSegments + 1;
  const vertCount = pointCount * ringVerts;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices: number[] = [];

  for (let i = 0; i < pointCount; i++) {
    const u = i / Math.max(1, pointCount - 1);
    for (let j = 0; j <= radialSegments; j++) {
      const idx = i * ringVerts + j;
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = j / radialSegments;
    }
  }

  for (let i = 0; i < pointCount - 1; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * ringVerts + j;
      const b = (i + 1) * ringVerts + j;
      const c = (i + 1) * ringVerts + (j + 1);
      const d = i * ringVerts + (j + 1);
      indices.push(a, b, d, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  const normAttr = new THREE.BufferAttribute(normals, 3);
  normAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', posAttr);
  geo.setAttribute('normal', normAttr);
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function updateTubeFromSpine(
  geo: THREE.BufferGeometry,
  points: THREE.Vector3[],
  baseRadius: number,
  tipScale: number,
  radialSegments: number,
  swellSeed: number
): void {
  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  const normAttr = geo.attributes.normal as THREE.BufferAttribute;
  const posArr = posAttr.array as Float32Array;
  const normArr = normAttr.array as Float32Array;

  const count = points.length;
  const ringVerts = radialSegments + 1;

  for (let i = 0; i < count; i++) {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(count - 1, i + 1)];
    _tangent.subVectors(next, prev);
    if (_tangent.lengthSq() < 1e-6) {
      _tangent.set(0, 0, 1);
    } else {
      _tangent.normalize();
    }

    if (Math.abs(_tangent.dot(_refUp)) > 0.94) {
      _normalVec.set(1, 0, 0).cross(_tangent).normalize();
    } else {
      _normalVec.copy(_refUp).cross(_tangent).normalize();
    }
    _binormalVec.crossVectors(_tangent, _normalVec).normalize();

    const u = i / Math.max(1, count - 1);
    const ripple =
      1.0 +
      0.2 * Math.sin(u * 18.0 + swellSeed * 5.1) +
      0.12 * Math.cos(u * 35.0 - swellSeed * 2.9);
    const startFade = Math.min(1, u * 8.5 + 0.35);
    const radius = baseRadius * (1.0 + (tipScale - 1.0) * Math.pow(u, 0.78)) * ripple * startFade;

    const pt = points[i];
    for (let j = 0; j <= radialSegments; j++) {
      const theta = (j / radialSegments) * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      _radialDir
        .set(0, 0, 0)
        .addScaledVector(_normalVec, cosT)
        .addScaledVector(_binormalVec, sinT)
        .normalize();

      const idx3 = (i * ringVerts + j) * 3;
      posArr[idx3] = pt.x + _radialDir.x * radius;
      posArr[idx3 + 1] = pt.y + _radialDir.y * radius;
      posArr[idx3 + 2] = pt.z + _radialDir.z * radius;

      normArr[idx3] = _radialDir.x;
      normArr[idx3 + 1] = _radialDir.y;
      normArr[idx3 + 2] = _radialDir.z;
    }
  }

  posAttr.needsUpdate = true;
  normAttr.needsUpdate = true;
}

function populateStaticTube(
  points: THREE.Vector3[],
  baseRadius: number,
  tipScale: number,
  radialSegments: number,
  swellSeed: number
): THREE.BufferGeometry {
  const geo = createEmptyTubeGeometry(points.length, radialSegments);
  updateTubeFromSpine(geo, points, baseRadius, tipScale, radialSegments, swellSeed);
  return geo;
}

const BOLT_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vViewPos;

  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewPos = -mvPos.xyz;
    vNormal = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const BOLT_ENVELOPE_FRAG = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vViewPos;
  uniform float uTime;
  uniform float uSeed;
  uniform float uExtension;
  uniform float uPower;
  uniform float uPulseSpeed;
  uniform float uLayerMode;
  uniform vec3 uColor;
  uniform vec3 uGlowColor;

  void main() {
    float u = vUv.x;
    if (u > uExtension || uPower <= 0.01) discard;

    vec3 viewDir = normalize(vViewPos);
    float facing = abs(dot(normalize(vNormal), viewDir));

    float tipMask = 1.0 - smoothstep(max(0.0, uExtension - 0.08), uExtension + 0.005, u);
    float rootBoost = smoothstep(0.0, 0.06, u);

    float stream1 = 0.5 + 0.5 * sin(u * 26.0 - uTime * uPulseSpeed + uSeed * 9.0);
    float stream2 = 0.5 + 0.5 * cos(u * 48.0 - uTime * (uPulseSpeed * 1.6) - uSeed * 4.0);
    float flicker = 0.85 + 0.15 * sin(uTime * 48.0 + uSeed * 19.0);

    if (uLayerMode < 0.5) {
      float softShell = pow(facing, 1.65);
      float alpha = softShell * tipMask * (0.3 + 0.22 * stream1) * uPower * flicker;
      vec3 col = uGlowColor * (1.25 + 0.55 * stream2);
      gl_FragColor = vec4(col * alpha, alpha);
    } else if (uLayerMode < 1.5) {
      float edge = pow(facing, 0.85);
      float serrated = 0.72 + 0.28 * sin(vUv.y * 18.84 + u * 40.0 - uTime * 34.0);
      float coreMix = pow(facing, 3.2) * (0.5 + 0.5 * stream1);
      vec3 col = mix(uColor * 1.48, vec3(2.4, 2.4, 2.4), coreMix * 0.52);
      float alpha = edge * serrated * tipMask * rootBoost * (0.74 + 0.26 * stream2) * uPower * flicker;
      gl_FragColor = vec4(col * alpha, alpha);
    } else {
      float hot = pow(facing, 0.55);
      float pulseCore = 0.85 + 0.15 * stream1;
      vec3 col = mix(uColor, vec3(3.6, 3.55, 3.45), 0.88) * pulseCore;
      float alpha = hot * tipMask * rootBoost * uPower * flicker;
      gl_FragColor = vec4(col * alpha, alpha);
    }
  }
`;

const ENDPOINT_FLARE_FRAG = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime;
  uniform float uSeed;
  uniform float uPower;
  uniform vec3 uColor;

  void main() {
    if (uPower <= 0.02) discard;
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    float ang = atan(p.y, p.x);
    float wobble = sin(ang * 3.0 + uTime * 4.2 + uSeed) * 0.035
                 + sin(ang * 6.0 - uTime * 3.1 + uSeed * 1.7) * 0.022
                 + sin(ang * 9.0 + uTime * 2.4 - uSeed * 0.6) * 0.012;
    float sphereRadius = 0.72 + wobble;
    float sphereR = r / sphereRadius;
    if (sphereR > 1.08) discard;

    float silhouette = 1.0 - smoothstep(0.88, 1.08, sphereR);
    float depth = sqrt(max(0.0, 1.0 - min(sphereR, 1.0) * min(sphereR, 1.0)));
    vec3 normal = normalize(vec3(p / sphereRadius, depth));
    vec3 lightDir = normalize(vec3(-0.42, 0.58, 0.82));
    float diffuse = max(dot(normal, lightDir), 0.0);
    float rim = exp(-pow((sphereR - 0.82) / 0.13, 2.0));
    float core = exp(-sphereR * sphereR * 8.0);
    float filamentWave = 0.5 + 0.5 * sin(ang * 4.0 + sphereR * 13.0 - uTime * 7.0 + uSeed);
    float filament = pow(filamentWave, 12.0) * (1.0 - smoothstep(0.32, 0.92, sphereR));
    float halo = exp(-sphereR * sphereR * 2.2);

    vec3 col = uColor * (0.5 + diffuse * 0.9 + rim * 0.7 + halo * 0.25)
             + vec3(2.2, 2.15, 2.0) * core
             + vec3(1.15, 1.05, 0.82) * filament * 0.65;
    float alpha = clamp(
      (silhouette * (0.38 + diffuse * 0.4 + rim * 0.3) + core * 0.55 + filament * 0.2) * uPower,
      0.0,
      1.0
    );
    if (alpha < 0.005) discard;
    gl_FragColor = vec4(col * alpha, alpha);
  }
`;

export interface LightningBoltProps {
  spec: LightningStreamSpec;
  streamIndex: number;
  totalStreams: number;
}

export const LightningBolt: React.FC<LightningBoltProps> = ({
  spec,
  streamIndex,
  totalStreams,
}) => {
  const { timelineRef } = useAttackController();
  const { size } = useThree();

  const pointLightRef = useRef<THREE.PointLight>(null);
  const flareMeshRef = useRef<THREE.Mesh>(null);
  const branchGroupRef = useRef<THREE.Group>(null);

  const colorObj = useMemo(() => new THREE.Color(spec.color), [spec.color]);
  const glowColorObj = useMemo(() => new THREE.Color(spec.glowColor), [spec.glowColor]);

  const built = useMemo(() => {
    const kinkA = buildKinkSet(0.55, spec.seed * 31.7);
    const kinkB = buildKinkSet(0.55, spec.seed * 31.7 + 107.3);

    const liveSpine = Array.from({ length: POINT_COUNT }, () => new THREE.Vector3());

    const outerGlowGeo = createEmptyTubeGeometry(POINT_COUNT, RADIAL_MAIN);
    const bodyGeo = createEmptyTubeGeometry(POINT_COUNT, RADIAL_MAIN);
    const coreGeo = createEmptyTubeGeometry(POINT_COUNT, RADIAL_CORE);

    const branchRand = seededRandom(spec.seed * 73.1 + 9.4);
    const branchGeos: {
      glowGeo: THREE.BufferGeometry;
      coreGeo: THREE.BufferGeometry;
      threshold: number;
      anchorIdx: number;
    }[] = [];

    for (let b = 0; b < spec.branchCount; b++) {
      const tNorm = 0.2 + (b / Math.max(1, spec.branchCount)) * 0.62;
      const anchorIdx = Math.min(POINT_COUNT - 3, Math.max(3, Math.floor(tNorm * POINT_COUNT)));
      const side = b % 2 === 0 ? 1 : -1;
      const forkAngle = spec.angle + side * (0.45 + branchRand() * 0.58);
      const forkLen = 0.72 + branchRand() * 0.85;
      const localOrigin = new THREE.Vector3(0, 0, 0);
      const localEnd = new THREE.Vector3(
        Math.cos(forkAngle) * forkLen,
        Math.sin(forkAngle) * forkLen,
        (branchRand() - 0.35) * 0.45
      );

      const branchPts = buildStaticJaggedPolyline(localOrigin, localEnd, 3, 0.16, branchRand);
      const glowGeo = populateStaticTube(branchPts, spec.thickness * 0.52, 0.18, 6, b + spec.seed);
      const coreGeo = populateStaticTube(
        branchPts,
        spec.thickness * 0.18,
        0.14,
        5,
        b + spec.seed + 1
      );
      branchGeos.push({ glowGeo, coreGeo, threshold: tNorm, anchorIdx });
    }

    const flareGeo = new THREE.PlaneGeometry(1, 1);

    const createBoltMat = (layerMode: number) =>
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uSeed: { value: spec.seed },
          uExtension: { value: 0 },
          uPower: { value: 0 },
          uPulseSpeed: { value: spec.pulseSpeed },
          uLayerMode: { value: layerMode },
          uColor: { value: colorObj },
          uGlowColor: { value: glowColorObj },
        },
        vertexShader: BOLT_VERT,
        fragmentShader: BOLT_ENVELOPE_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        toneMapped: false,
      });

    const outerGlowMat = createBoltMat(0);
    const bodyMat = createBoltMat(1);
    const coreMat = createBoltMat(2);
    const branchGlowMat = createBoltMat(1);
    const branchCoreMat = createBoltMat(2);

    const flareMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSeed: { value: spec.seed },
        uPower: { value: 0 },
        uColor: { value: colorObj },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: ENDPOINT_FLARE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });

    return {
      kinkA,
      kinkB,
      liveSpine,
      outerGlowGeo,
      bodyGeo,
      coreGeo,
      branchGeos,
      flareGeo,
      outerGlowMat,
      bodyMat,
      coreMat,
      branchGlowMat,
      branchCoreMat,
      flareMat,
    };
  }, [spec, colorObj, glowColorObj]);

  useEffect(() => {
    return () => {
      built.outerGlowGeo.dispose();
      built.bodyGeo.dispose();
      built.coreGeo.dispose();
      built.branchGeos.forEach((b) => {
        b.glowGeo.dispose();
        b.coreGeo.dispose();
      });
      built.flareGeo.dispose();
      built.outerGlowMat.dispose();
      built.bodyMat.dispose();
      built.coreMat.dispose();
      built.branchGlowMat.dispose();
      built.branchCoreMat.dispose();
      built.flareMat.dispose();
    };
  }, [built]);

  useFrame(({ camera }) => {
    const s = timelineRef.current;
    const t = s.continuousTime;
    const aspect = size.width / Math.max(1, size.height);
    const persp = camera as THREE.PerspectiveCamera;

    const scaleFactor = computeSourceAndDestPositions(
      aspect,
      persp.fov || 47,
      persp.position.z || 8.4,
      s.srcNormX,
      s.srcNormY,
      s.srcZ,
      s.destNormX,
      s.destNormY,
      s.destZ,
      _srcPos,
      _dstPos
    );

    const streamPulse =
      0.86 + 0.14 * Math.sin(t * (spec.pulseSpeed * 0.72) + spec.seed * 4.3);
    const power = s.boltPower * streamPulse;
    const ext = s.boltExtension;
    const conv = s.convergence;

    const updateUniforms = (mat: THREE.ShaderMaterial, p: number) => {
      mat.uniforms.uTime.value = t;
      mat.uniforms.uExtension.value = ext;
      mat.uniforms.uPower.value = p;
    };

    updateUniforms(built.outerGlowMat, power);
    updateUniforms(built.bodyMat, power);
    updateUniforms(built.coreMat, power);
    updateUniforms(built.branchGlowMat, s.branchIntensity * streamPulse);
    updateUniforms(built.branchCoreMat, s.branchIntensity * streamPulse);

    if (power > 0.01) {
      _boltStart.set(
        _srcPos.x + Math.cos(spec.angle) * 0.24 * scaleFactor,
        _srcPos.y + Math.sin(spec.angle) * 0.22 * scaleFactor,
        _srcPos.z + 0.08
      );

      computeParabolicApex(_boltStart, _dstPos, streamIndex, totalStreams, scaleFactor, _apex);
      _apex.multiplyScalar(1.0 - conv * 0.16);

      const activeKink =
        Math.floor(t * 28.0 + spec.seed * 5.0) % 2 === 0 ? built.kinkA : built.kinkB;

      for (let i = 0; i < POINT_COUNT; i++) {
        const u = i / SPINE_STEPS;
        const inv = 1.0 - u;
        const para = 4.0 * u * inv;

        const pt = built.liveSpine[i];
        pt.set(
          _boltStart.x * inv + _dstPos.x * u + _apex.x * para,
          _boltStart.y * inv + _dstPos.y * u + _apex.y * para,
          _boltStart.z * inv + _dstPos.z * u + _apex.z * para
        );

        const kinkWeight = scaleFactor * Math.sin(u * Math.PI) * 0.85;
        pt.addScaledVector(activeKink[i], kinkWeight);
      }

      const tipTaper = THREE.MathUtils.lerp(1.32, 0.92, conv);
      updateTubeFromSpine(
        built.outerGlowGeo,
        built.liveSpine,
        spec.thickness * 2.55 * scaleFactor,
        tipTaper * 1.08,
        RADIAL_MAIN,
        spec.seed
      );
      updateTubeFromSpine(
        built.bodyGeo,
        built.liveSpine,
        spec.thickness * 1.08 * scaleFactor,
        tipTaper,
        RADIAL_MAIN,
        spec.seed * 1.7
      );
      updateTubeFromSpine(
        built.coreGeo,
        built.liveSpine,
        spec.thickness * 0.32 * scaleFactor,
        tipTaper * 0.82,
        RADIAL_CORE,
        spec.seed * 2.3
      );

      const tipU = THREE.MathUtils.clamp(ext, 0, 1);
      const tipInv = 1.0 - tipU;
      const tipPara = 4.0 * tipU * tipInv;
      _tipPos.set(
        _boltStart.x * tipInv + _dstPos.x * tipU + _apex.x * tipPara,
        _boltStart.y * tipInv + _dstPos.y * tipU + _apex.y * tipPara,
        _boltStart.z * tipInv + _dstPos.z * tipU + _apex.z * tipPara
      );
    }

    if (branchGroupRef.current) {
      const bChildren = branchGroupRef.current.children;
      for (let i = 0; i < built.branchGeos.length; i++) {
        const pair = bChildren[i];
        const bMeta = built.branchGeos[i];
        if (pair) {
          const thresholdReached = ext >= bMeta.threshold;
          const branchBlink = Math.sin(t * 40.0 + i * 2.7 + spec.seed) > -0.4;
          pair.visible = s.branchIntensity > 0.04 && thresholdReached && branchBlink;
          if (pair.visible) {
            pair.position.copy(built.liveSpine[bMeta.anchorIdx]);
            pair.scale.setScalar(scaleFactor * (1.0 - conv * 0.25));
          }
        }
      }
    }

    const tipVisible = ext > 0.1 && power > 0.02;
    const tipFadeAtDst = ext > 0.9 ? 1.0 - s.convergenceFlash * 0.45 : 1.0;
    built.flareMat.uniforms.uTime.value = t;
    built.flareMat.uniforms.uPower.value = tipVisible ? power * tipFadeAtDst : 0;
    if (flareMeshRef.current) {
      flareMeshRef.current.visible = tipVisible;
      flareMeshRef.current.position.copy(_tipPos);
      const fScale = (1.15 + 0.35 * Math.sin(t * 36.0 + spec.seed)) * scaleFactor;
      flareMeshRef.current.scale.set(fScale, fScale, 1);
      flareMeshRef.current.quaternion.copy(camera.quaternion);
    }

    if (pointLightRef.current) {
      _lightPos.copy(_tipPos);
      pointLightRef.current.position.copy(_lightPos);
      pointLightRef.current.intensity = power * 7.5;
    }
  });

  return (
    <group name={`LightningStream-${spec.id}`}>
      <mesh
        geometry={built.outerGlowGeo}
        material={built.outerGlowMat}
        frustumCulled={false}
        renderOrder={4}
      />
      <mesh
        geometry={built.bodyGeo}
        material={built.bodyMat}
        frustumCulled={false}
        renderOrder={5}
      />
      <mesh
        geometry={built.coreGeo}
        material={built.coreMat}
        frustumCulled={false}
        renderOrder={6}
      />

      <group ref={branchGroupRef}>
        {built.branchGeos.map((branch, bIdx) => (
          <group key={bIdx}>
            <mesh geometry={branch.glowGeo} material={built.branchGlowMat} renderOrder={5} />
            <mesh geometry={branch.coreGeo} material={built.branchCoreMat} renderOrder={6} />
          </group>
        ))}
      </group>

      <mesh
        ref={flareMeshRef}
        geometry={built.flareGeo}
        material={built.flareMat}
        renderOrder={7}
      />

      <pointLight ref={pointLightRef} color={spec.color} intensity={0} distance={20} decay={1.5} />
    </group>
  );
};

// ============================================================================
// LightningSystem
// ============================================================================

const SHARD_COUNT = 8;

function createZigzagShardGeometry(): THREE.ShapeGeometry {
  const s = new THREE.Shape();
  s.moveTo(-0.04, 0);
  s.lineTo(0.28, 0.08);
  s.lineTo(0.18, 0.02);
  s.lineTo(0.55, 0.07);
  s.lineTo(0.32, -0.02);
  s.lineTo(0.45, -0.08);
  s.lineTo(0.08, -0.04);
  s.closePath();
  return new THREE.ShapeGeometry(s);
}

export const LightningSystem: React.FC = () => {
  const { timelineRef } = useAttackController();
  const { size, camera } = useThree();
  const shardsRef = useRef<THREE.Group>(null);

  const shardAssets = useMemo(() => {
    const geo = createZigzagShardGeometry();
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.8, 2.35, 0.35),
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    return { geo, mat };
  }, []);

  useEffect(() => {
    return () => {
      shardAssets.geo.dispose();
      shardAssets.mat.dispose();
    };
  }, [shardAssets]);

  useFrame(() => {
    const s = timelineRef.current;
    if (!shardsRef.current) return;

    const show = s.boltPower > 0.15;
    shardsRef.current.visible = show;
    if (!show) return;

    const aspect = size.width / Math.max(1, size.height);
    const persp = camera as THREE.PerspectiveCamera;
    const scaleFactor = computeSourceAndDestPositions(
      aspect,
      persp.fov || 47,
      persp.position.z || 8.4,
      s.srcNormX,
      s.srcNormY,
      s.srcZ,
      s.destNormX,
      s.destNormY,
      s.destZ,
      _srcPos,
      _dstPos
    );

    const t = s.continuousTime;
    shardAssets.mat.opacity = Math.min(1, s.boltPower * 1.1);

    const children = shardsRef.current.children;
    for (let i = 0; i < children.length; i++) {
      const shard = children[i];
      const baseAngle = (i / SHARD_COUNT) * Math.PI * 2 + 0.35;
      const snap = Math.floor(t * 20.0 + i * 2.1);
      const radius = (0.75 + ((snap * 0.37) % 0.85)) * scaleFactor;
      const angle = baseAngle + Math.sin(snap * 3.1) * 0.25;
      const origin = i % 2 === 0 ? _srcPos : _dstPos;
      shard.position.set(
        origin.x + Math.cos(angle) * radius,
        origin.y + Math.sin(angle) * radius,
        origin.z + 0.25
      );
      shard.rotation.set(0, 0, angle);
      const sc = (0.65 + ((snap * 0.53) % 0.7)) * scaleFactor * s.boltPower;
      shard.scale.set(sc, sc, 1);
    }
  });

  return (
    <group name="MainLightningSystem">
      {LIGHTNING_STREAM_SPECS.map((spec, idx) => (
        <LightningBolt
          key={spec.id}
          spec={spec}
          streamIndex={idx}
          totalStreams={LIGHTNING_STREAM_SPECS.length}
        />
      ))}

      <group ref={shardsRef}>
        {Array.from({ length: SHARD_COUNT }).map((_, i) => (
          <mesh key={i} geometry={shardAssets.geo} material={shardAssets.mat} renderOrder={6} />
        ))}
      </group>
    </group>
  );
};

// ============================================================================
// ElectricParticles
// ============================================================================

const PARTICLE_COUNT = 640;

const PARTICLE_VERT = /* glsl */ `
  attribute float aSeed;
  attribute float aRole; // 0 = gather at upper source, 1 = burst at bottom dest, 2 = 3D parabolic path rider
  attribute float aStreamIdx;
  attribute vec3 aColor;

  varying vec3 vColor;
  varying float vAlpha;
  varying vec2 vDir;
  varying float vRole;

  uniform float uTime;
  uniform float uCharge;
  uniform float uExtension;
  uniform float uPower;
  uniform float uConvergence;
  uniform float uConvergenceFlash;
  uniform float uPixelRatio;
  uniform float uScale;
  uniform vec3 uSrcPos;
  uniform vec3 uDstPos;

  void main() {
    vColor = aColor;
    vRole = aRole;
    vec3 pos = vec3(0.0);
    vec3 vel = vec3(1.0, 0.0, 0.0);
    float size = 12.0;
    float alpha = 0.0;

    if (aRole < 0.5) {
      float speed = 1.6 + aSeed * 1.8;
      float cycle = fract(uTime * speed + aSeed * 7.31);
      float r = mix(1.55, 0.18, cycle) * uScale;
      float ang = aSeed * 62.8318 + uTime * (3.2 + aSeed * 2.4) + cycle * 4.5;
      pos = uSrcPos + vec3(
        cos(ang) * r,
        sin(ang) * r * 0.92 + sin(cycle * 6.28 + aSeed) * 0.16,
        cos(ang * 2.0 + aSeed) * 0.35
      );
      vec3 toSrc = uSrcPos - pos;
      vel = length(toSrc) > 0.001 ? normalize(toSrc) : vec3(0.0, -1.0, 0.0);
      alpha = sin(cycle * 3.14159) * (0.35 + uCharge * 0.85);
      size = 11.0 + aSeed * 12.0;
    } else if (aRole < 1.5) {
      float cycle = fract(uTime * (1.95 + aSeed * 1.35) + aSeed * 19.7);
      float ang = aSeed * 62.8318 + floor(aSeed * 17.0);
      float elev = (fract(aSeed * 43.17) - 0.5) * 1.4;
      float rad = (0.18 + cycle * 2.55) * uScale;
      vec3 radialOut = vec3(
        cos(ang) * rad,
        sin(ang) * rad + elev * cycle * 0.7,
        cycle * 1.1 - 0.3
      );
      pos = uDstPos + radialOut;
      vec3 outVel = vec3(cos(ang) * 2.55 * uScale, sin(ang) * 2.55 * uScale + elev * 0.7, 1.1);
      vel = length(outVel) > 0.001 ? normalize(outVel) : vec3(1.0, 0.0, 0.0);
      alpha = (1.0 - cycle) * smoothstep(0.0, 0.1, cycle) * (uConvergenceFlash * 1.1);
      size = 15.0 + (1.0 - cycle) * 18.0;
    } else {
      float cycle = fract(uTime * (2.2 + aSeed * 1.5) + aSeed * 31.1);
      float travel = cycle * uExtension;
      float idx = floor(mod(aStreamIdx, 7.0));
      float normIdx = (idx / 6.0) * 2.0 - 1.0;

      vec2 diff = uDstPos.xy - uSrcPos.xy;
      float lenXY = max(0.001, length(diff));
      vec2 rightPerp = vec2(-diff.y / lenXY, diff.x / lenXY);

      float lateralSpread = normIdx * 1.72 * uScale;
      float verticalLift = (0.72 + (1.0 - abs(normIdx)) * 0.68) * uScale;
      float forwardArchZ = (1.15 + cos(normIdx * 1.25) * 1.35) * uScale;

      vec3 apex = vec3(
        rightPerp.x * lateralSpread,
        rightPerp.y * lateralSpread + verticalLift,
        forwardArchZ
      ) * (1.0 - uConvergence * 0.16);

      float inv = 1.0 - travel;
      float para = 4.0 * travel * inv;
      pos = uSrcPos * inv + uDstPos * travel + apex * para;

      float jitterFade = sin(travel * 3.14159);
      pos.x += sin(cycle * 22.0 + aSeed * 15.0) * 0.16 * jitterFade;
      pos.y += cos(cycle * 25.0 + aSeed * 9.0) * 0.16 * jitterFade;

      // Exact tangent along the 3D parabolic lightning path
      vec3 tangent = (uDstPos - uSrcPos) + 4.0 * (1.0 - 2.0 * travel) * apex;
      vel = length(tangent) > 0.001 ? normalize(tangent) : vec3(0.0, -1.0, 0.0);

      alpha = sin(cycle * 3.14159) * step(0.05, uExtension) * uPower;
      size = 16.0 + aSeed * 18.0;
    }

    vAlpha = clamp(alpha, 0.0, 1.0);
    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    vec4 clipPos = projectionMatrix * mvPos;
    vec4 clipNext = projectionMatrix * (modelViewMatrix * vec4(pos + vel * 0.12, 1.0));
    vec2 ndcCur = clipPos.xy / max(0.0001, clipPos.w);
    vec2 ndcNext = clipNext.xy / max(0.0001, clipNext.w);
    vec2 screenDelta = ndcNext - ndcCur;
    // Flip Y because gl_PointCoord.y grows downward while NDC Y grows upward
    vec2 ptDelta = vec2(screenDelta.x, -screenDelta.y);
    vDir = length(ptDelta) > 0.00001 ? normalize(ptDelta) : vec2(1.0, 0.0);

    gl_Position = clipPos;
    float distScale = 6.8 / max(1.5, -mvPos.z);
    gl_PointSize = min(size * distScale * uPixelRatio, 46.0);
  }
`;

const PARTICLE_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  varying vec2 vDir;
  varying float vRole;

  void main() {
    if (vAlpha <= 0.01) discard;
    vec2 p = (gl_PointCoord - 0.5) * 2.0;

    // Rotate point coordinates into particle velocity space (+x = arrow tip, y = wing width)
    vec2 fwd = vDir;
    vec2 side = vec2(-fwd.y, fwd.x);
    float x = dot(p, fwd);
    float y = abs(dot(p, side));

    if (vRole < 0.5) {
      // Gathering sparks: sleek small glowing energy darts pointing inward
      float dartW = mix(0.28, 0.02, clamp((x + 0.5) / 1.15, 0.0, 1.0));
      float body = exp(-pow(y / max(0.04, dartW), 2.0)) * smoothstep(-0.75, -0.1, x) * (1.0 - smoothstep(0.45, 0.85, x));
      float tip = exp(-(pow((x - 0.25) / 0.28, 2.0) + pow(y / 0.22, 2.0)));
      float alpha = clamp((body * 0.72 + tip * 0.95) * vAlpha, 0.0, 1.0);
      if (alpha < 0.01) discard;
      vec3 col = mix(vColor * 1.45, vec3(3.0, 2.95, 2.65), clamp(tip * 0.85, 0.0, 1.0));
      gl_FragColor = vec4(col * alpha, alpha);
      return;
    }

    // Outgoing energy points (role 1 burst & role 2 parabolic riders): crisp glowing arrow + swept chevron wings + tail
    // 1. Sharp triangular spearhead from x = -0.08 to tip at x = 0.92
    float headT = clamp((0.92 - x) / 1.0, 0.0, 1.0);
    float headHalfW = headT * 0.62;
    // Slight swept-back chevron notch behind the wings
    float notchBack = -0.18 + y * 0.42;
    float inHead = smoothstep(headHalfW + 0.08, headHalfW - 0.05, y)
                 * smoothstep(notchBack - 0.08, notchBack + 0.06, x)
                 * (1.0 - smoothstep(0.86, 0.96, x));

    // 2. Soft luminous glow around the chevron wings
    float wingGlow = exp(-pow(max(0.0, y - headHalfW * 0.72) / 0.16, 2.0))
                   * smoothstep(notchBack - 0.26, notchBack + 0.08, x)
                   * (1.0 - smoothstep(0.82, 1.0, x));

    // 3. Tapered energy shaft/tail trailing behind the arrowhead (x = -0.96 .. 0.42)
    float tailT = clamp((x + 0.96) / 1.38, 0.0, 1.0);
    float tailW = mix(0.03, 0.17, tailT);
    float shaft = exp(-pow(y / max(0.03, tailW), 2.0))
                * smoothstep(-0.98, -0.35, x)
                * (1.0 - smoothstep(0.35, 0.72, x));

    // 4. White-hot inner arrow core
    float coreHead = smoothstep(headHalfW * 0.48 + 0.05, headHalfW * 0.48 - 0.03, y)
                   * smoothstep(notchBack + 0.02, notchBack + 0.14, x)
                   * (1.0 - smoothstep(0.76, 0.9, x));
    float coreShaft = exp(-pow(y / max(0.02, tailW * 0.42), 2.0))
                    * smoothstep(-0.62, 0.0, x)
                    * (1.0 - smoothstep(0.45, 0.82, x));
    float core = clamp(coreHead + coreShaft * 0.85, 0.0, 1.0);

    float shape = clamp(inHead * 0.95 + shaft * 0.72 + wingGlow * 0.48, 0.0, 1.0);
    float alpha = shape * vAlpha;
    if (alpha < 0.01) discard;

    vec3 col = mix(vColor * 1.55, vec3(3.2, 3.12, 2.85), core * 0.88);
    gl_FragColor = vec4(col * alpha, alpha);
  }
`;

export const ElectricParticles: React.FC = () => {
  const { timelineRef } = useAttackController();
  const { size, camera } = useThree();
  const matRef = useRef<THREE.ShaderMaterial>(null);

  const { geometry, material } = useMemo(() => {
    const geo = new THREE.BufferGeometry();
    const positions = new Float32Array(PARTICLE_COUNT * 3);
    const seeds = new Float32Array(PARTICLE_COUNT);
    const roles = new Float32Array(PARTICLE_COUNT);
    const streamIndices = new Float32Array(PARTICLE_COUNT);
    const colors = new Float32Array(PARTICLE_COUNT * 3);

    const streamColors = LIGHTNING_STREAM_SPECS.map((s) => new THREE.Color(s.color));
    const goldColor = new THREE.Color('#ffe047');

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const seed = (Math.sin(i * 127.1 + 31.7) * 43758.5453) % 1;
      seeds[i] = Math.abs(seed);

      let role = 2;
      if (i < 160) role = 0;
      else if (i < 340) role = 1;
      else role = 2;
      roles[i] = role;

      const sIdx = i % LIGHTNING_STREAM_SPECS.length;
      streamIndices[i] = sIdx;

      const c = role === 2 ? streamColors[sIdx] : goldColor;
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }

    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    geo.setAttribute('aRole', new THREE.BufferAttribute(roles, 1));
    geo.setAttribute('aStreamIdx', new THREE.BufferAttribute(streamIndices, 1));
    geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uCharge: { value: 0 },
        uExtension: { value: 0 },
        uPower: { value: 0 },
        uConvergence: { value: 0 },
        uConvergenceFlash: { value: 0 },
        uPixelRatio: { value: 1 },
        uScale: { value: 1 },
        uSrcPos: { value: new THREE.Vector3(-2, 1.4, -0.25) },
        uDstPos: { value: new THREE.Vector3(1.2, -1.5, 2.0) },
      },
      vertexShader: PARTICLE_VERT,
      fragmentShader: PARTICLE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });

    return { geometry: geo, material: mat };
  }, []);

  useEffect(() => {
    return () => {
      geometry.dispose();
      material.dispose();
    };
  }, [geometry, material]);

  useFrame(({ gl }) => {
    const s = timelineRef.current;
    if (!matRef.current) return;

    const aspect = size.width / Math.max(1, size.height);
    const persp = camera as THREE.PerspectiveCamera;
    const scaleFactor = computeSourceAndDestPositions(
      aspect,
      persp.fov || 47,
      persp.position.z || 8.4,
      s.srcNormX,
      s.srcNormY,
      s.srcZ,
      s.destNormX,
      s.destNormY,
      s.destZ,
      _srcPos,
      _dstPos
    );

    matRef.current.uniforms.uTime.value = s.continuousTime;
    matRef.current.uniforms.uCharge.value = s.chargeIntensity;
    matRef.current.uniforms.uExtension.value = s.boltExtension;
    matRef.current.uniforms.uPower.value = s.boltPower;
    matRef.current.uniforms.uConvergence.value = s.convergence;
    matRef.current.uniforms.uConvergenceFlash.value = s.convergenceFlash;
    matRef.current.uniforms.uPixelRatio.value = Math.min(2, gl.getPixelRatio());
    matRef.current.uniforms.uScale.value = scaleFactor;
    matRef.current.uniforms.uSrcPos.value.copy(_srcPos);
    matRef.current.uniforms.uDstPos.value.copy(_dstPos);
  });

  return (
    <points geometry={geometry} frustumCulled={false} renderOrder={7}>
      <primitive object={material} ref={matRef} attach="material" />
    </points>
  );
};

// ============================================================================
// EnergyCore
// ============================================================================

const STARBURST_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const STARBURST_FRAG = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime;
  uniform float uCharge;
  uniform float uPower;
  uniform float uExpansion;

  float hash11(float p) {
    p = fract(p * 0.1031);
    p *= p + 33.33;
    p *= p + p;
    return fract(p);
  }

  float spikeWave(float angle, float freq, float phase) {
    float a = angle * freq + phase;
    return abs(fract(a / 6.2831853) * 2.0 - 1.0);
  }

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;

    float ang = atan(p.y, p.x);

    float s1 = spikeWave(ang, 28.0, uTime * 3.8);
    float s2 = spikeWave(ang, 17.0, -uTime * 5.2 + 1.3);
    float s3 = spikeWave(ang, 43.0, uTime * 8.4 + 2.7);
    float jaggedRadius = 0.44 + 0.16 * pow(s1, 1.35) + 0.11 * pow(s2, 1.8) + 0.08 * s3;
    jaggedRadius *= (0.42 + 0.58 * uExpansion);

    float spikeMask = 1.0 - smoothstep(jaggedRadius - 0.035, jaggedRadius + 0.02, r);
    float softCorona = exp(-pow(r / (0.34 + 0.24 * uExpansion), 2.0));

    float rayBand = pow(max(0.0, cos(ang * 12.0 + sin(uTime * 11.0) * 0.4)), 14.0);
    float vertStreak = pow(max(0.0, abs(cos(ang - 1.5708))), 18.0);
    float streakEnergy = (rayBand * 0.45 + vertStreak * 0.85) * exp(-r * 2.3) * (0.3 + 0.7 * uPower);

    float innerCore = exp(-pow(r / 0.24, 2.2));
    float flicker = 0.92 + 0.08 * sin(uTime * 42.0 + hash11(floor(uTime * 24.0)) * 6.28);

    vec3 golden = vec3(1.55, 1.28, 0.22);
    vec3 warmWhite = vec3(2.45, 2.38, 1.85);
    vec3 pureWhite = vec3(3.1, 3.05, 2.75);

    vec3 col = mix(golden, warmWhite, clamp(innerCore * 1.15 + spikeMask * 0.25, 0.0, 1.0));
    col = mix(col, pureWhite, clamp(pow(innerCore, 1.5) * 0.9, 0.0, 1.0));
    col += warmWhite * streakEnergy * 1.1;

    float alpha = clamp(
      (spikeMask * 0.92 + softCorona * 0.55 + streakEnergy * 0.75) *
        (0.18 + uCharge * 0.85) *
        flicker,
      0.0,
      1.0
    );

    if (alpha < 0.004) discard;
    gl_FragColor = vec4(col * alpha, alpha);
  }
`;

const CONVERGENCE_SINGULARITY_FRAG = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime;
  uniform float uFlash;

  void main() {
    if (uFlash <= 0.01) discard;
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;

    float ang = atan(p.y, p.x);

    float sector = fract((ang + 3.14159265) / 6.2831853 + uTime * 0.65);
    vec3 prism = 0.5 + 0.5 * cos(6.2831853 * (sector + vec3(0.0, 0.33, 0.67)));
    prism = mix(prism, vec3(1.0, 0.95, 0.5), 0.22);

    float spikes =
      pow(abs(cos(ang * 7.0 + uTime * 7.0)), 6.0) * 0.8 +
      pow(abs(cos(ang * 14.0 - uTime * 11.0)), 12.0) * 0.55 +
      pow(abs(cos(ang * 2.0)), 18.0) * 0.65;

    float core = exp(-pow(r / 0.16, 2.0));
    float midGlow = exp(-pow(r / 0.38, 2.0));
    float rayGlow = spikes * exp(-r * 2.45);
    float flicker = 0.9 + 0.1 * sin(uTime * 48.0);

    float intensity = (core * 1.6 + midGlow * 0.8 + rayGlow * 1.15) * uFlash * flicker;
    vec3 col = mix(prism * 1.85, vec3(3.6, 3.55, 3.45), clamp(core * 1.35 + midGlow * 0.35, 0.0, 1.0));
    float alpha = clamp(intensity, 0.0, 1.0);
    if (alpha < 0.005) discard;

    gl_FragColor = vec4(col * alpha, alpha);
  }
`;

const SHOCKWAVE_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SHOCKWAVE_FRAG = /* glsl */ `
  varying vec2 vUv;
  uniform float uProgress;
  uniform float uTime;
  uniform vec3 uColor;

  void main() {
    if (uProgress <= 0.001 || uProgress >= 0.999) discard;
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    float ang = atan(p.y, p.x);

    float ringR = 0.08 + uProgress * 0.88;
    float jitter = sin(ang * 14.0 + uTime * 28.0) * 0.015;
    float width = mix(0.055, 0.018, uProgress);
    float ring = exp(-pow((r - (ringR + jitter)) / width, 2.0));

    float fade = (1.0 - uProgress) * smoothstep(0.0, 0.12, uProgress);
    float alpha = ring * fade * 0.95;
    if (alpha < 0.005) discard;

    vec3 col = mix(uColor, vec3(2.8, 2.7, 2.2), ring * 0.55);
    gl_FragColor = vec4(col * alpha, alpha);
  }
`;

function createOrbitalArcGeometry(radius: number, seed: number): THREE.TubeGeometry {
  const pts: THREE.Vector3[] = [];
  const steps = 28;
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const j1 = Math.sin(a * 5 + seed * 7.1) * 0.08;
    const j2 = Math.cos(a * 11 - seed * 3.7) * 0.05;
    const r = radius + j1 + j2;
    const z = Math.sin(a * 3 + seed * 4.3) * 0.18;
    pts.push(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, z));
  }
  const curve = new THREE.CatmullRomCurve3(pts, true, 'catmullrom', 0.15);
  return new THREE.TubeGeometry(curve, 56, 0.016, 6, true);
}

export const EnergyCore: React.FC = () => {
  const { timelineRef } = useAttackController();
  const { size } = useThree();

  const starburstMeshRef = useRef<THREE.Mesh>(null);
  const haloMeshRef = useRef<THREE.Mesh>(null);
  const orbitalGroupRef = useRef<THREE.Group>(null);
  const coreLightRef = useRef<THREE.PointLight>(null);

  const convBurstRef = useRef<THREE.Mesh>(null);
  const shock1Ref = useRef<THREE.Mesh>(null);
  const shock2Ref = useRef<THREE.Mesh>(null);
  const convLightRef = useRef<THREE.PointLight>(null);

  const resources = useMemo(() => {
    const quadGeo = new THREE.PlaneGeometry(1, 1);

    const starburstMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uCharge: { value: 0 },
        uPower: { value: 0 },
        uExpansion: { value: 0.35 },
      },
      vertexShader: STARBURST_VERT,
      fragmentShader: STARBURST_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });

    const outerHaloMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uCharge: { value: 0 },
        uPower: { value: 0 },
        uExpansion: { value: 0.35 },
      },
      vertexShader: STARBURST_VERT,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        uniform float uTime;
        uniform float uCharge;
        uniform float uPower;
        uniform float uExpansion;

        void main() {
          vec2 p = (vUv - 0.5) * 2.0;
          float r = length(p);
          if (r > 1.0) discard;
          float glow = exp(-pow(r / (0.28 + 0.24 * uExpansion), 2.0));
          float pulse = 0.9 + 0.1 * sin(uTime * 28.0);
          vec3 col = mix(vec3(1.25, 0.88, 0.12), vec3(2.2, 2.05, 1.35), exp(-r * 4.5));
          float alpha = glow * (0.14 + uCharge * 0.42 + uPower * 0.28) * pulse;
          gl_FragColor = vec4(col * alpha, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });

    const convBurstMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uFlash: { value: 0 },
      },
      vertexShader: STARBURST_VERT,
      fragmentShader: CONVERGENCE_SINGULARITY_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });

    const shockMat1 = new THREE.ShaderMaterial({
      uniforms: {
        uProgress: { value: 0 },
        uTime: { value: 0 },
        uColor: { value: new THREE.Color('#ffd838') },
      },
      vertexShader: SHOCKWAVE_VERT,
      fragmentShader: SHOCKWAVE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });

    const shockMat2 = new THREE.ShaderMaterial({
      uniforms: {
        uProgress: { value: 0 },
        uTime: { value: 0 },
        uColor: { value: new THREE.Color('#7dd3fc') },
      },
      vertexShader: SHOCKWAVE_VERT,
      fragmentShader: SHOCKWAVE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });

    const orbitalGeos = [
      createOrbitalArcGeometry(0.82, 1.1),
      createOrbitalArcGeometry(0.98, 2.7),
      createOrbitalArcGeometry(0.72, 4.3),
    ];

    const orbitalMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.4, 2.1, 0.6),
      transparent: true,
      opacity: 0.75,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });

    return {
      quadGeo,
      starburstMat,
      outerHaloMat,
      convBurstMat,
      shockMat1,
      shockMat2,
      orbitalGeos,
      orbitalMat,
    };
  }, []);

  useEffect(() => {
    return () => {
      resources.quadGeo.dispose();
      resources.starburstMat.dispose();
      resources.outerHaloMat.dispose();
      resources.convBurstMat.dispose();
      resources.shockMat1.dispose();
      resources.shockMat2.dispose();
      resources.orbitalGeos.forEach((g) => g.dispose());
      resources.orbitalMat.dispose();
    };
  }, [resources]);

  useFrame(({ camera }) => {
    const s = timelineRef.current;
    const t = s.continuousTime;
    const aspect = size.width / Math.max(1, size.height);
    const persp = camera as THREE.PerspectiveCamera;

    const scaleFactor = computeSourceAndDestPositions(
      aspect,
      persp.fov || 47,
      persp.position.z || 8.4,
      s.srcNormX,
      s.srcNormY,
      s.srcZ,
      s.destNormX,
      s.destNormY,
      s.destZ,
      _srcPos,
      _dstPos
    );

    const coreExpansion = Math.min(1, 0.25 + s.chargeIntensity * 0.65 + s.boltPower * 0.22);

    resources.starburstMat.uniforms.uTime.value = t;
    resources.starburstMat.uniforms.uCharge.value = s.chargeIntensity;
    resources.starburstMat.uniforms.uPower.value = s.boltPower;
    resources.starburstMat.uniforms.uExpansion.value = coreExpansion;

    resources.outerHaloMat.uniforms.uTime.value = t;
    resources.outerHaloMat.uniforms.uCharge.value = s.chargeIntensity;
    resources.outerHaloMat.uniforms.uPower.value = s.boltPower;
    resources.outerHaloMat.uniforms.uExpansion.value = coreExpansion;

    if (starburstMeshRef.current) {
      starburstMeshRef.current.position.set(_srcPos.x, _srcPos.y, _srcPos.z - 0.16);
      const burstScale = (1.6 + coreExpansion * 1.85) * scaleFactor;
      starburstMeshRef.current.scale.set(burstScale, burstScale, 1);
      starburstMeshRef.current.quaternion.copy(camera.quaternion);
    }

    if (haloMeshRef.current) {
      haloMeshRef.current.position.set(_srcPos.x, _srcPos.y, _srcPos.z - 0.22);
      const haloScale = (2.6 + coreExpansion * 2.5) * scaleFactor;
      haloMeshRef.current.scale.set(haloScale, haloScale, 1);
      haloMeshRef.current.quaternion.copy(camera.quaternion);
    }

    if (orbitalGroupRef.current) {
      orbitalGroupRef.current.position.copy(_srcPos);
      const arcVis = Math.min(1, s.chargeIntensity * 1.15);
      orbitalGroupRef.current.visible = arcVis > 0.03;
      const children = orbitalGroupRef.current.children;
      if (children[0]) {
        children[0].rotation.set(t * 5.2, t * 3.8, t * 1.8);
        children[0].scale.setScalar((0.65 + coreExpansion * 0.45) * scaleFactor);
      }
      if (children[1]) {
        children[1].rotation.set(-t * 4.6, t * 5.9, -t * 2.5);
        children[1].scale.setScalar((0.7 + coreExpansion * 0.5) * scaleFactor);
      }
      if (children[2]) {
        children[2].rotation.set(t * 6.4, -t * 4.1, t * 4.8);
        children[2].scale.setScalar((0.58 + coreExpansion * 0.4) * scaleFactor);
      }
      resources.orbitalMat.opacity = arcVis * (0.45 + 0.55 * Math.abs(Math.sin(t * 32.0)));
    }

    if (coreLightRef.current) {
      coreLightRef.current.position.set(_srcPos.x, _srcPos.y, _srcPos.z + 0.8);
      coreLightRef.current.intensity = 2.0 + s.chargeIntensity * 12.0;
    }

    resources.convBurstMat.uniforms.uTime.value = t;
    resources.convBurstMat.uniforms.uFlash.value = s.convergenceFlash;
    if (convBurstRef.current) {
      convBurstRef.current.visible = s.convergenceFlash > 0.02;
      convBurstRef.current.position.copy(_dstPos);
      const cScale = (1.65 + s.convergenceFlash * 2.35 + Math.sin(t * 36.0) * 0.1) * scaleFactor;
      convBurstRef.current.scale.set(cScale, cScale, 1);
      convBurstRef.current.quaternion.copy(camera.quaternion);
    }

    if (convLightRef.current) {
      convLightRef.current.position.set(_dstPos.x, _dstPos.y, _dstPos.z + 0.35);
      convLightRef.current.intensity = s.convergenceFlash * 22.0;
    }

    const p1 = s.shockwaveProgress;
    const p2 = p1 > 0 ? Math.max(0, (p1 - 0.18) / 0.82) : 0;
    resources.shockMat1.uniforms.uProgress.value = p1;
    resources.shockMat1.uniforms.uTime.value = t;
    resources.shockMat2.uniforms.uProgress.value = p2;
    resources.shockMat2.uniforms.uTime.value = t;

    if (shock1Ref.current) {
      shock1Ref.current.visible = p1 > 0.005;
      shock1Ref.current.position.copy(_dstPos);
      shock1Ref.current.scale.setScalar(5.8 * scaleFactor);
      shock1Ref.current.quaternion.copy(camera.quaternion);
    }
    if (shock2Ref.current) {
      shock2Ref.current.visible = p2 > 0.005;
      shock2Ref.current.position.set(_dstPos.x, _dstPos.y, _dstPos.z + 0.08);
      shock2Ref.current.scale.setScalar(7.2 * scaleFactor);
      shock2Ref.current.quaternion.copy(camera.quaternion);
    }
  });

  return (
    <group name="EnergyCoreGroup">
      <mesh
        ref={haloMeshRef}
        geometry={resources.quadGeo}
        material={resources.outerHaloMat}
        renderOrder={1}
      />

      <mesh
        ref={starburstMeshRef}
        geometry={resources.quadGeo}
        material={resources.starburstMat}
        renderOrder={2}
      />

      <group ref={orbitalGroupRef}>
        <mesh geometry={resources.orbitalGeos[0]} material={resources.orbitalMat} />
        <mesh geometry={resources.orbitalGeos[1]} material={resources.orbitalMat} />
        <mesh geometry={resources.orbitalGeos[2]} material={resources.orbitalMat} />
      </group>

      <mesh
        ref={convBurstRef}
        geometry={resources.quadGeo}
        material={resources.convBurstMat}
        renderOrder={7}
      />
      <pointLight ref={convLightRef} color="#ffffff" intensity={0} distance={24} decay={1.4} />

      <mesh
        ref={shock1Ref}
        geometry={resources.quadGeo}
        material={resources.shockMat1}
        renderOrder={5}
      />
      <mesh
        ref={shock2Ref}
        geometry={resources.quadGeo}
        material={resources.shockMat2}
        renderOrder={5}
      />

      <pointLight ref={coreLightRef} color="#ffd447" intensity={3} distance={28} decay={1.4} />
    </group>
  );
};

// ============================================================================
// Pikachu Reveal Sprite
// ============================================================================

const SPRITE_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SPRITE_FRAG = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D uMap;
  uniform float uHasMap;
  uniform float uFlipX;
  uniform float uTime;
  uniform float uCharge;
  uniform float uPower;
  uniform vec2 uTexel;

  void main() {
    if (uHasMap < 0.5) discard;
    vec2 suv = vec2(mix(vUv.x, 1.0 - vUv.x, uFlipX), vUv.y);
    vec4 tex = texture2D(uMap, suv);
    if (tex.a < 0.06) discard;

    float aUp = texture2D(uMap, clamp(suv + vec2(0.0, uTexel.y), 0.0, 1.0)).a;
    float aDn = texture2D(uMap, clamp(suv - vec2(0.0, uTexel.y), 0.0, 1.0)).a;
    float aLf = texture2D(uMap, clamp(suv - vec2(uTexel.x, 0.0), 0.0, 1.0)).a;
    float aRt = texture2D(uMap, clamp(suv + vec2(uTexel.x, 0.0), 0.0, 1.0)).a;
    float rim = clamp((1.0 - min(min(aUp, aDn), min(aLf, aRt))) * tex.a, 0.0, 1.0);

    float pulse = 0.88 + 0.12 * sin(uTime * 34.0);
    vec3 rimGlow = vec3(1.55, 1.25, 0.25) * rim * (0.25 + uCharge * 0.75 + uPower * 0.45) * pulse;
    vec3 baseCol = tex.rgb * (1.0 + uCharge * 0.16);

    gl_FragColor = vec4(baseCol + rimGlow, tex.a);
  }
`;

export interface PikachuProps {
  pokemonId?: number;
}

export const Pikachu: React.FC<PikachuProps> = ({ pokemonId = 25 }) => {
  const { timelineRef } = useAttackController();
  const { size } = useThree();
  const groupRef = useRef<THREE.Group>(null);
  const meshRef = useRef<THREE.Mesh>(null);
  const aspectRef = useRef(1);
  const sourceFacesRightRef = useRef<boolean>(
    KNOWN_RIGHT_FACING_POKEMON_IDS.has(resolveEffectivePokemonId(pokemonId))
  );

  const { geometry, material } = useMemo(() => {
    const geo = new THREE.PlaneGeometry(1.55, 1.55);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: null },
        uHasMap: { value: 0 },
        uFlipX: { value: 0 },
        uTime: { value: 0 },
        uCharge: { value: 0 },
        uPower: { value: 0 },
        uTexel: { value: new THREE.Vector2(1 / 256, 1 / 256) },
      },
      vertexShader: SPRITE_VERT,
      fragmentShader: SPRITE_FRAG,
      transparent: true,
      depthWrite: true,
      toneMapped: false,
    });
    return { geometry: geo, material: mat };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let activeTexture: THREE.Texture | null = null;
    let remoteLoaded = false;

    const applyImage = (img: HTMLImageElement, isRemote: boolean) => {
      if (cancelled) return;
      if (!isRemote && remoteLoaded) return;
      if (isRemote) remoteLoaded = true;

      const tex = new THREE.Texture(img);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      tex.needsUpdate = true;

      const activeId = isRemote ? resolveEffectivePokemonId(pokemonId) : 25;
      const metrics = analyzePokemonArtwork(img, activeId);
      sourceFacesRightRef.current = metrics.sourceFacesRight;

      const prevTex = activeTexture;
      activeTexture = tex;
      aspectRef.current =
        Math.max(1, img.naturalWidth || 256) / Math.max(1, img.naturalHeight || 256);

      material.uniforms.uMap.value = tex;
      material.uniforms.uHasMap.value = 1;
      material.uniforms.uTexel.value.set(
        3.0 / Math.max(1, img.naturalWidth || 256),
        3.0 / Math.max(1, img.naturalHeight || 256)
      );

      if (prevTex) prevTex.dispose();
    };

    const localImg = new Image();
    localImg.onload = () => applyImage(localImg, false);
    localImg.src = '/assets/img/pikachu.png';

    const targetUrl = getPokemonArtworkUrl(resolveEffectivePokemonId(pokemonId));
    const remoteImg = new Image();
    remoteImg.crossOrigin = 'anonymous';
    remoteImg.onload = () => applyImage(remoteImg, true);
    remoteImg.src = targetUrl;

    return () => {
      cancelled = true;
      material.uniforms.uMap.value = null;
      material.uniforms.uHasMap.value = 0;
      if (activeTexture) activeTexture.dispose();
    };
  }, [pokemonId, material]);

  useEffect(() => {
    return () => {
      geometry.dispose();
      material.dispose();
    };
  }, [geometry, material]);

  useFrame(({ camera }) => {
    const s = timelineRef.current;
    const t = s.continuousTime;
    const aspect = size.width / Math.max(1, size.height);
    const persp = camera as THREE.PerspectiveCamera;

    const scaleFactor = computeSourceAndDestPositions(
      aspect,
      persp.fov || 47,
      persp.position.z || 8.4,
      s.srcNormX,
      s.srcNormY,
      s.srcZ,
      s.destNormX,
      s.destNormY,
      s.destZ,
      _srcPos,
      _dstPos
    );

    const dx = _dstPos.x - _srcPos.x;
    const dy = _dstPos.y - _srcPos.y;
    const facingRight = dx >= 0;

    material.uniforms.uFlipX.value = computePokemonTextureFlipBool(
      facingRight,
      sourceFacesRightRef.current
    )
      ? 1.0
      : 0.0;
    material.uniforms.uTime.value = t;
    material.uniforms.uCharge.value = s.chargeIntensity;
    material.uniforms.uPower.value = s.boltPower;

    if (groupRef.current && meshRef.current) {
      const hoverY = Math.sin(t * 7.5) * 0.03;
      const jitter = s.phase === 'discharge' || s.convergenceFlash > 0.35 ? 0.014 : 0.005;

      groupRef.current.position.set(
        _srcPos.x + Math.sin(t * 53.0) * jitter,
        _srcPos.y + hoverY + Math.cos(t * 47.0) * jitter,
        _srcPos.z
      );
      groupRef.current.quaternion.copy(camera.quaternion);

      const rawTilt = Math.atan2(dy, Math.max(0.35, Math.abs(dx)));
      const clampedTilt = THREE.MathUtils.clamp(rawTilt * 0.34, -0.38, -0.1);
      const aimRoll = facingRight ? clampedTilt : -clampedTilt;
      groupRef.current.rotateZ(aimRoll);

      const breathe =
        (0.95 + Math.sin(t * 10.0) * 0.025 + s.chargeIntensity * 0.07) * scaleFactor;
      const asp = aspectRef.current;
      meshRef.current.scale.set(
        (asp >= 1 ? 1.0 : asp) * breathe,
        (asp >= 1 ? 1.0 / asp : 1.0) * breathe,
        1
      );
    }
  });

  return (
    <group ref={groupRef} name="PikachuRevealSprite">
      <mesh ref={meshRef} geometry={geometry} material={material} renderOrder={3} />
    </group>
  );
};

// ============================================================================
// PostProcessing
// ============================================================================

export const PostProcessing: React.FC = () => {
  const { timelineRef } = useAttackController();
  const bloomRef = useRef<React.ComponentRef<typeof Bloom>>(null);
  const softwareGl = useMemo(() => isSoftwareWebGl(), []);

  useFrame(() => {
    const s = timelineRef.current;
    if (bloomRef.current) {
      (bloomRef.current as { intensity: number }).intensity = s.bloomStrength * 0.72;
    }
  });

  if (softwareGl) {
    return null;
  }

  return (
    <EffectComposer multisampling={0} enableNormalPass={false}>
      <Bloom
        ref={bloomRef}
        mipmapBlur
        luminanceThreshold={0.55}
        luminanceSmoothing={0.35}
        intensity={0.72}
        radius={0.68}
      />
    </EffectComposer>
  );
};

// ============================================================================
// Scene
// ============================================================================

const CameraRigAndTicker: React.FC = () => {
  const { timelineRef, stepTimeline } = useAttackController();
  const { camera, size } = useThree();
  const keyLightRef = useRef<THREE.DirectionalLight>(null);

  useFrame((_, delta) => {
    stepTimeline(delta);
    const s = timelineRef.current;
    const t = s.continuousTime;

    const aspect = size.width / Math.max(1, size.height);
    const isPortrait = aspect < 1;

    const baseZ = isPortrait ? THREE.MathUtils.lerp(9.8, 8.8, aspect) : 8.4;
    const baseFov = isPortrait ? 52 : 47;

    const pushBack = s.boltPower * 0.2;
    const shake = s.shakeIntensity * 0.12;
    const shakeX = (Math.sin(t * 62.0) * 0.6 + Math.cos(t * 97.0) * 0.4) * shake;
    const shakeY = (Math.cos(t * 69.0) * 0.6 + Math.sin(t * 89.0) * 0.4) * shake;
    const shakeRoll = Math.sin(t * 49.0) * s.shakeIntensity * 0.014;

    camera.position.set(shakeX, shakeY, baseZ + pushBack);
    camera.lookAt(_lookTarget);
    camera.rotation.z += shakeRoll;

    const persp = camera as THREE.PerspectiveCamera;
    const targetFov = baseFov + s.boltPower * 2.0;
    if (Math.abs(persp.fov - targetFov) > 0.05) {
      persp.fov = targetFov;
      persp.updateProjectionMatrix();
    }

    if (keyLightRef.current) {
      keyLightRef.current.intensity = 1.6 + s.chargeIntensity * 1.4;
    }
  });

  return (
    <>
      <ambientLight intensity={0.45} color="#7ea6e0" />
      <hemisphereLight args={['#a5c8ff', '#172033', 0.65]} />
      <directionalLight
        ref={keyLightRef}
        position={[1.8, 2.8, 6.2]}
        intensity={2.0}
        color="#fff6cc"
      />
      <directionalLight position={[-3.5, 2.0, -2.5]} intensity={1.35} color="#38bdf8" />
    </>
  );
};

export interface SceneProps {
  active?: boolean;
  pokemonId?: number;
  onWebGLUnavailable?: () => void;
}

export const Scene: React.FC<SceneProps> = ({
  active = true,
  pokemonId = 25,
  onWebGLUnavailable,
}) => {
  const [webglUnsupported, setWebglUnsupported] = useState(false);
  const onWebGLUnavailableRef = useRef(onWebGLUnavailable);
  onWebGLUnavailableRef.current = onWebGLUnavailable;

  const dpr = useMemo(() => getSafeOverlayDpr(), []);
  const softwareGl = useMemo(() => isSoftwareWebGl(), []);

  useEffect(() => {
    try {
      const probe = document.createElement('canvas');
      const gl = probe.getContext('webgl2') || probe.getContext('webgl');
      if (!gl) {
        setWebglUnsupported(true);
        onWebGLUnavailableRef.current?.();
      } else {
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
    } catch {
      setWebglUnsupported(true);
      onWebGLUnavailableRef.current?.();
    }
  }, []);

  const handleCreated = useCallback(({ gl }: { gl: THREE.WebGLRenderer }) => {
    gl.toneMapping = THREE.ACESFilmicToneMapping;
    gl.toneMappingExposure = 1.06;
    gl.setClearColor(0x000000, 0);

    const canvas = gl.domElement;
    const onLost = (e: Event) => {
      e.preventDefault();
      if (!canvas.isConnected) return;
      onWebGLUnavailableRef.current?.();
    };
    canvas.addEventListener('webglcontextlost', onLost, false);
  }, []);

  if (webglUnsupported) {
    return null;
  }

  return (
    <div className="relative w-full h-full overflow-hidden select-none bg-transparent">
      <Canvas
        dpr={dpr}
        frameloop={active ? 'always' : 'demand'}
        camera={{ position: [0, 0, 8.4], fov: 47, near: 0.1, far: 120 }}
        gl={{
          antialias: !softwareGl,
          powerPreference: 'high-performance',
          alpha: true,
          premultipliedAlpha: true,
          stencil: false,
        }}
        onCreated={handleCreated}
        className="w-full h-full block"
      >
        <Suspense fallback={null}>
          <CameraRigAndTicker />
          <EnergyCore />
          <Pikachu pokemonId={pokemonId} />
          <LightningSystem />
          <ElectricParticles />
          <PostProcessing />
        </Suspense>
      </Canvas>
    </div>
  );
};

// ============================================================================
// Overlay & Standalone Experience
// ============================================================================

export interface MillionVoltThunderboltOverlayProps {
  trigger: number;
  playing: boolean;
  onDone: () => void;
  onWebGLUnavailable?: () => void;
  previewMode?: boolean;
  pokemonId?: number;
}

export const MillionVoltThunderboltOverlay: React.FC<MillionVoltThunderboltOverlayProps> = ({
  trigger,
  playing,
  onDone,
  onWebGLUnavailable,
  pokemonId = 25,
}) => {
  return (
    <div
      aria-hidden="true"
      className={`absolute inset-0 w-full h-full pointer-events-none [&_*]:!pointer-events-none z-[120] transition-opacity duration-200 ${
        playing ? 'opacity-100 visible' : 'opacity-0 invisible'
      }`}
    >
      <AttackController
        trigger={trigger}
        externalPlaying={playing}
        loop={false}
        speedMultiplier={2.0}
        onComplete={onDone}
      >
        <Scene active={playing} pokemonId={pokemonId} onWebGLUnavailable={onWebGLUnavailable} />
      </AttackController>
    </div>
  );
};

export const OneMVoltCanvasOverlay = MillionVoltThunderboltOverlay;

export const AttackUI: React.FC = () => {
  const { phaseLabel, playing, muted, replayAttack, togglePlay, toggleMute } =
    useAttackController();

  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const handleToggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen restricted inside sandboxed iframe
    }
  }, []);

  return (
    <div className="pointer-events-none fixed inset-0 z-10 flex flex-col justify-between p-4 sm:p-6">
      <div className="flex items-start justify-between gap-4">
        <header className="select-none">
          <h1 className="text-xl sm:text-3xl font-extrabold tracking-wider text-amber-300 leading-none drop-shadow-[0_2px_14px_rgba(250,204,21,0.45)]">
            1,000,000 VOLT
          </h1>
          <div className="mt-1 flex items-center gap-2.5">
            <span className="text-xs sm:text-sm font-bold tracking-[0.28em] text-white/95 uppercase">
              THUNDERBOLT
            </span>
            <span className="h-3 w-px bg-white/25" aria-hidden="true" />
            <span className="text-[11px] sm:text-xs font-mono font-medium tracking-wide text-sky-200/80">
              {phaseLabel}
            </span>
          </div>
        </header>

        <div className="pointer-events-auto flex items-center gap-2">
          <button
            type="button"
            onClick={toggleMute}
            aria-label={muted ? 'Enable attack audio' : 'Mute attack audio'}
            title={muted ? 'Enable Sound' : 'Mute Sound'}
            className="min-w-[44px] min-h-[44px] px-3 rounded-xl bg-slate-950/85 border border-white/15 hover:border-amber-300/60 text-slate-100 flex items-center justify-center gap-2 text-xs font-semibold transition-colors cursor-pointer"
          >
            {muted ? (
              <VolumeX className="w-4 h-4 text-slate-400" />
            ) : (
              <Volume2 className="w-4 h-4 text-amber-300" />
            )}
            <span className="hidden sm:inline">{muted ? 'Sound Off' : 'Sound On'}</span>
          </button>

          <button
            type="button"
            onClick={handleToggleFullscreen}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
            className="min-w-[44px] min-h-[44px] rounded-xl bg-slate-950/85 border border-white/15 hover:border-amber-300/60 text-slate-100 flex items-center justify-center transition-colors cursor-pointer"
          >
            {isFullscreen ? (
              <Minimize2 className="w-4 h-4 text-amber-300" />
            ) : (
              <Maximize2 className="w-4 h-4 text-slate-200" />
            )}
          </button>
        </div>
      </div>

      <div className="flex items-end justify-end">
        <div className="pointer-events-auto flex items-center gap-2">
          <button
            type="button"
            onClick={togglePlay}
            aria-label={playing ? 'Pause sequence' : 'Resume sequence'}
            className="min-w-[44px] min-h-[44px] px-3.5 rounded-xl bg-slate-950/85 border border-white/15 hover:border-white/35 text-slate-100 flex items-center justify-center gap-2 text-xs font-semibold transition-colors cursor-pointer"
          >
            {playing ? (
              <Pause className="w-4 h-4 text-slate-200" />
            ) : (
              <Play className="w-4 h-4 text-amber-300" />
            )}
            <span>{playing ? 'Pause' : 'Play'}</span>
          </button>

          <button
            type="button"
            onClick={replayAttack}
            className="min-h-[44px] px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 flex items-center justify-center gap-2 text-xs sm:text-sm font-bold tracking-wide transition-colors cursor-pointer shadow-lg shadow-amber-500/20"
          >
            <RotateCcw className="w-4 h-4" />
            <span>Replay Attack</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export interface ThunderboltExperienceProps {
  pokemonId?: number;
}

export const ThunderboltExperience: React.FC<ThunderboltExperienceProps> = ({ pokemonId = 25 }) => {
  return (
    <AttackController>
      <main className="relative w-screen h-[100dvh] overflow-hidden bg-transparent">
        <Scene pokemonId={pokemonId} />
        <AttackUI />
      </main>
    </AttackController>
  );
};

export default ThunderboltExperience;
