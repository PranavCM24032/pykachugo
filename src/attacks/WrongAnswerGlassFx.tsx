import React, {
  Component,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { isWebGlAvailable } from '../utils/webglCapabilities';
import { preloadModuleOnce, preloadSingleImageAsync } from '../services/assetPreloader';
import { getPokemonArtworkUrl } from '../services/gameBackend';
import { preloadPokemonTexture, resolveEffectivePokemonId } from './pokemonSpriteTexture';
import { type ElementalAttackKind, resolveMissionElement } from '../utils/elementResolver';

export { resolveMissionElement, type ElementalAttackKind };

interface AttackOverlayComponentProps {
  trigger: number;
  playing: boolean;
  pokemonId?: number;
  onDone: () => void;
  onWebGLUnavailable?: () => void;
}

type LazyAttackComponent = React.LazyExoticComponent<
  React.ComponentType<AttackOverlayComponentProps>
>;

/** Each attack element lives in its own dedicated .tsx module and is loaded lazily. */
const loadLeafBlade = () => preloadModuleOnce('fx:grass', () => import('./SlashAttack'));
const loadEmber = () => preloadModuleOnce('fx:fire', () => import('./EmberAttack'));
const loadWaterBubble = () => preloadModuleOnce('fx:water', () => import('./WaterBubbleAttack'));
const loadMud = () => preloadModuleOnce('fx:ground', () => import('./MudAttack'));
const loadRockBreak = () => preloadModuleOnce('fx:rock', () => import('./RockBreakAttack'));
const loadShadowClaw = () => preloadModuleOnce('fx:ghost', () => import('./ShadowClawAttack'));
const loadPikachuElectric = () =>
  preloadModuleOnce('fx:pikachu', () => import('./PikachuElectricAttack'));
const loadFairyMoonblast = () =>
  preloadModuleOnce('fx:fairy', () => import('./FairyMoonblastAttack'));
const loadPokemonBreak = () =>
  preloadModuleOnce('fx:pokemonBreak', () => import('./PokemonGlassBreakAttack'));
const loadShadowBall = () => preloadModuleOnce('fx:shadowBall', () => import('./ShadowBallAttack'));
const loadLightning = () => preloadModuleOnce('fx:lightning', () => import('./LightningAttack'));
const loadDarkPulse = () => preloadModuleOnce('fx:darkPulse', () => import('./DarkPulseAttack'));
const loadWaterPulse = () => preloadModuleOnce('fx:waterPulse', () => import('./WaterPulseAttack'));
const loadDazzlingGleam = () =>
  preloadModuleOnce('fx:dazzlingGleam', () => import('./DazzlingGleamAttack'));
const loadHurricane = () => preloadModuleOnce('fx:hurricane', () => import('./HurricaneAttack'));
const loadScratch = () => preloadModuleOnce('fx:scratch', () => import('./ScratchAttack'));
const loadBulletSeed = () => preloadModuleOnce('fx:bulletSeed', () => import('./BulletSeedAttack'));
const loadStoneTomb = () => preloadModuleOnce('fx:stoneTomb', () => import('./StoneTombAttack'));
const loadDracoMeteor = () =>
  preloadModuleOnce('fx:dracoMeteor', () => import('./DracoMeteorAttack'));
const loadSolarBeam = () => preloadModuleOnce('fx:solarBeam', () => import('./SolarBeamAttack'));
const loadOneMVolt = () => preloadModuleOnce('fx:oneMVolt', () => import('./OneMVoltAttack'));
const loadFlamethrower = () =>
  preloadModuleOnce('fx:flamethrower', () => import('./FlamethrowerAttack'));
const loadGMaxWildfire = () =>
  preloadModuleOnce('fx:gmaxWildfire', () => import('./GMaxWildfireAttack'));
const loadWaterGun = () => preloadModuleOnce('fx:waterGun', () => import('./WaterGunAttack'));
const loadIceShard = () => preloadModuleOnce('fx:iceShard', () => import('./IceShardAttack'));
const loadAuroraBeam = () => preloadModuleOnce('fx:auroraBeam', () => import('./AuroraBeamAttack'));
const loadSmokescreen = () =>
  preloadModuleOnce('fx:smokescreen', () => import('./SmokescreenAttack'));
const loadFairyStorm = () => preloadModuleOnce('fx:fairyStorm', () => import('./FairyStormAttack'));
const loadFireStorm = () => preloadModuleOnce('fx:fireStorm', () => import('./FireStormAttack'));
const loadIceStorm = () => preloadModuleOnce('fx:iceStorm', () => import('./IceStormAttack'));
const loadLeafStorm = () => preloadModuleOnce('fx:leafStorm', () => import('./LeafStormAttack'));
const loadWaterStorm = () => preloadModuleOnce('fx:waterStorm', () => import('./WaterStormAttack'));
const loadSandAttack = () => preloadModuleOnce('fx:sandAttack', () => import('./SandAttack'));
const loadSandStorm = () => preloadModuleOnce('fx:sandStorm', () => import('./SandStormAttack'));
const loadScorchingSands = () =>
  preloadModuleOnce('fx:scorchingSands', () => import('./ScorchingSandsAttack'));
const loadPoisonJab = () =>
  preloadModuleOnce('fx:poisonJab', () => import('./PoisonJabAttack'));

const OVERLAY_COMPONENTS: Record<ElementalAttackKind, LazyAttackComponent> = {
  GRASS: lazy(() => loadLeafBlade().then((m) => ({ default: m.LeafBladeCanvasOverlay }))),
  FIRE: lazy(() => loadEmber().then((m) => ({ default: m.EmberCanvasOverlay }))),
  WATER: lazy(() => loadWaterBubble().then((m) => ({ default: m.WaterBubbleCanvasOverlay }))),
  GROUND: lazy(() => loadMud().then((m) => ({ default: m.MudCanvasOverlay }))),
  ROCK: lazy(() => loadRockBreak().then((m) => ({ default: m.RockBreakCanvasOverlay }))),
  STONE_TOMB: lazy(() => loadStoneTomb().then((m) => ({ default: m.StoneTombCanvasOverlay }))),
  GHOST: lazy(() => loadShadowClaw().then((m) => ({ default: m.ShadowClawCanvasOverlay }))),
  PIKACHU: lazy(() =>
    loadPikachuElectric().then((m) => ({ default: m.PikachuElectricCanvasOverlay }))
  ),
  FAIRY: lazy(() => loadFairyMoonblast().then((m) => ({ default: m.FairyMoonblastCanvasOverlay }))),
  POKEMON_BREAK: lazy(() =>
    loadPokemonBreak().then((m) => ({ default: m.PokemonGlassBreakCanvasOverlay }))
  ),
  SHADOW_BALL: lazy(() => loadShadowBall().then((m) => ({ default: m.ShadowBallCanvasOverlay }))),
  LIGHTNING: lazy(() => loadLightning().then((m) => ({ default: m.LightningCanvasOverlay }))),
  DARK_PULSE: lazy(() => loadDarkPulse().then((m) => ({ default: m.DarkPulseCanvasOverlay }))),
  WATER_PULSE: lazy(() => loadWaterPulse().then((m) => ({ default: m.WaterPulseCanvasOverlay }))),
  DAZZLING_GLEAM: lazy(() =>
    loadDazzlingGleam().then((m) => ({ default: m.DazzlingGleamCanvasOverlay }))
  ),
  HURRICANE: lazy(() => loadHurricane().then((m) => ({ default: m.HurricaneCanvasOverlay }))),
  SCRATCH: lazy(() => loadScratch().then((m) => ({ default: m.ScratchCanvasOverlay }))),
  BULLET_SEED: lazy(() => loadBulletSeed().then((m) => ({ default: m.BulletSeedCanvasOverlay }))),
  DRACO_METEOR: lazy(() =>
    loadDracoMeteor().then((m) => ({ default: m.DracoMeteorCanvasOverlay }))
  ),
  SOLAR_BEAM: lazy(() => loadSolarBeam().then((m) => ({ default: m.SolarBeamCanvasOverlay }))),
  ONE_M_VOLT: lazy(() => loadOneMVolt().then((m) => ({ default: m.OneMVoltCanvasOverlay }))),
  FLAMETHROWER: lazy(() =>
    loadFlamethrower().then((m) => ({ default: m.FlamethrowerCanvasOverlay }))
  ),
  GMAX_WILDFIRE: lazy(() =>
    loadGMaxWildfire().then((m) => ({ default: m.GMaxWildfireCanvasOverlay }))
  ),
  WATER_GUN: lazy(() => loadWaterGun().then((m) => ({ default: m.WaterGunCanvasOverlay }))),
  ICE_SHARD: lazy(() => loadIceShard().then((m) => ({ default: m.IceShardCanvasOverlay }))),
  AURORA_BEAM: lazy(() => loadAuroraBeam().then((m) => ({ default: m.AuroraBeamCanvasOverlay }))),
  SMOKESCREEN: lazy(() => loadSmokescreen().then((m) => ({ default: m.SmokescreenCanvasOverlay }))),
  FAIRY_STORM: lazy(() => loadFairyStorm().then((m) => ({ default: m.FairyStormCanvasOverlay }))),
  FIRE_STORM: lazy(() => loadFireStorm().then((m) => ({ default: m.FireStormCanvasOverlay }))),
  ICE_STORM: lazy(() => loadIceStorm().then((m) => ({ default: m.IceStormCanvasOverlay }))),
  LEAF_STORM: lazy(() => loadLeafStorm().then((m) => ({ default: m.LeafStormCanvasOverlay }))),
  WATER_STORM: lazy(() => loadWaterStorm().then((m) => ({ default: m.WaterStormCanvasOverlay }))),
  SAND_ATTACK: lazy(() => loadSandAttack().then((m) => ({ default: m.SandAttackCanvasOverlay }))),
  SAND_STORM: lazy(() => loadSandStorm().then((m) => ({ default: m.SandStormCanvasOverlay }))),
  SCORCHING_SANDS: lazy(() =>
    loadScorchingSands().then((m) => ({ default: m.ScorchingSandsCanvasOverlay }))
  ),
  POISON_JAB: lazy(() =>
    loadPoisonJab().then((m) => ({ default: m.PoisonJabCanvasOverlay }))
  ),
};

/** 2D Canvas attacks that run cleanly without WebGL support. */
const NON_WEBGL_ELEMENTS: ReadonlySet<ElementalAttackKind> = new Set([
  'SCRATCH',
  'DRACO_METEOR',
  'SOLAR_BEAM',
  'FLAMETHROWER',
  'GMAX_WILDFIRE',
  'WATER_GUN',
  'ICE_SHARD',
  'AURORA_BEAM',
  'DARK_PULSE',
  'WATER_PULSE',
  'HURRICANE',
  'FAIRY_STORM',
  'FIRE_STORM',
  'ICE_STORM',
  'LEAF_STORM',
  'WATER_STORM',
  'SAND_STORM',
  'SCORCHING_SANDS',
  'POISON_JAB',
  'SMOKESCREEN',
]);

function canRenderElement(element: ElementalAttackKind, webglAvailable: boolean): boolean {
  return webglAvailable || NON_WEBGL_ELEMENTS.has(element);
}

function isReducedMotionPreferred(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

const prewarmedElementPromises = new Map<string, Promise<void>>();

export function preloadElementChunk(
  element: ElementalAttackKind,
  pokemonId?: number
): Promise<void> {
  if (typeof window === 'undefined' || !canRenderElement(element, isWebGlAvailable())) {
    return Promise.resolve();
  }
  if (isReducedMotionPreferred()) return Promise.resolve();

  const effectivePid = resolveEffectivePokemonId(pokemonId);
  const cacheKey = `${element}:${effectivePid}`;
  const cached = prewarmedElementPromises.get(cacheKey);
  if (cached) return cached;

  // Always start downloading & decoding the Pokémon artwork in parallel with the JS chunk
  const warmSprite = preloadSingleImageAsync(getPokemonArtworkUrl(effectivePid), 2200).then(
    () => undefined
  );
  const warmTexture = (): Promise<void> =>
    preloadPokemonTexture(pokemonId).then(() => undefined);

  let task: Promise<void>;
  switch (element) {
    case 'GRASS':
      task = Promise.all([loadLeafBlade(), warmTexture()]).then(() => undefined);
      break;
    case 'FIRE':
      task = Promise.all([loadEmber(), warmTexture()]).then(() => undefined);
      break;
    case 'WATER':
      task = Promise.all([loadWaterBubble(), warmTexture()]).then(() => undefined);
      break;
    case 'GROUND':
      task = Promise.all([
        loadMud().then((m) => m.prewarmMudSplatAssets()),
        warmTexture(),
      ]).then(() => undefined);
      break;
    case 'ROCK':
      task = Promise.all([
        loadRockBreak().then((m) => m.prewarmRockBreakAssets()),
        warmTexture(),
      ]).then(() => undefined);
      break;
    case 'STONE_TOMB':
      task = Promise.all([
        loadStoneTomb().then((m) => m.prewarmStoneTombAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'GHOST':
      task = Promise.all([loadShadowClaw(), warmTexture()]).then(() => undefined);
      break;
    case 'FAIRY':
      task = Promise.all([loadFairyMoonblast(), warmTexture()]).then(() => undefined);
      break;
    case 'POKEMON_BREAK':
      task = Promise.all([
        loadPokemonBreak().then((m) => m.prewarmPokemonBreakAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'SHADOW_BALL':
      task = Promise.all([loadShadowBall(), warmTexture()]).then(() => undefined);
      break;
    case 'LIGHTNING':
      task = Promise.all([loadLightning(), warmTexture()]).then(() => undefined);
      break;
    case 'DARK_PULSE':
      task = Promise.all([
        loadDarkPulse().then((m) => m.prewarmDarkPulseAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'WATER_PULSE':
      task = Promise.all([
        loadWaterPulse().then((m) => m.prewarmWaterPulseAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'DAZZLING_GLEAM':
      task = Promise.all([loadDazzlingGleam(), warmTexture()]).then(() => undefined);
      break;
    case 'HURRICANE':
      task = Promise.all([
        loadHurricane().then((m) => m.prewarmHurricaneAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'FAIRY_STORM':
      task = Promise.all([
        loadFairyStorm().then((m) => m.prewarmFairyStormAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'FIRE_STORM':
      task = Promise.all([
        loadFireStorm().then((m) => m.prewarmFireStormAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'ICE_STORM':
      task = Promise.all([
        loadIceStorm().then((m) => m.prewarmIceStormAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'LEAF_STORM':
      task = Promise.all([
        loadLeafStorm().then((m) => m.prewarmLeafStormAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'WATER_STORM':
      task = Promise.all([
        loadWaterStorm().then((m) => m.prewarmWaterStormAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'SAND_ATTACK':
      task = Promise.all([
        loadSandAttack().then((m) => m.prewarmSandAttackAssets(pokemonId)),
        warmTexture(),
      ]).then(() => undefined);
      break;
    case 'SAND_STORM':
      task = Promise.all([
        loadSandStorm().then((m) => m.prewarmSandStormAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'SCORCHING_SANDS':
      task = Promise.all([
        loadScorchingSands().then((m) => m.prewarmScorchingSandsAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'POISON_JAB':
      task = Promise.all([
        loadPoisonJab().then((m) => m.prewarmPoisonJabAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'SCRATCH':
      task = Promise.all([loadScratch(), warmSprite]).then(() => undefined);
      break;
    case 'BULLET_SEED':
      task = Promise.all([
        loadBulletSeed().then((m) => m.prewarmBulletSeedAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'DRACO_METEOR':
      task = Promise.all([
        loadDracoMeteor().then((m) => m.prewarmDracoMeteorAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'SOLAR_BEAM':
      task = Promise.all([
        loadSolarBeam().then((m) => m.prewarmSolarBeamAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'ONE_M_VOLT':
      task = Promise.all([
        loadOneMVolt().then((m) => m.prewarmOneMVoltAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'FLAMETHROWER':
      task = Promise.all([
        loadFlamethrower().then((m) => m.prewarmFlamethrowerAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'GMAX_WILDFIRE':
      task = Promise.all([
        loadGMaxWildfire().then((m) => m.prewarmGMaxWildfireAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'WATER_GUN':
      task = Promise.all([
        loadWaterGun().then((m) => m.prewarmWaterGunAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'ICE_SHARD':
      task = Promise.all([
        loadIceShard().then((m) => m.prewarmIceShardAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'AURORA_BEAM':
      task = Promise.all([
        loadAuroraBeam().then((m) => m.prewarmAuroraBeamAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'SMOKESCREEN':
      task = Promise.all([
        loadSmokescreen().then((m) => m.prewarmSmokescreenAssets(pokemonId)),
        warmSprite,
      ]).then(() => undefined);
      break;
    case 'PIKACHU':
    default:
      task = Promise.all([loadPikachuElectric(), warmTexture()]).then(() => undefined);
      break;
  }

  const guarded = task.catch(() => {
    prewarmedElementPromises.delete(cacheKey);
  });
  prewarmedElementPromises.set(cacheKey, guarded);
  return guarded;
}

/**
 * Quietly prewarms unique attack JS chunks + sprites in small idle batches so
 * every attack animation plays instantaneously without blocking UI or Supabase RPCs.
 */
export function preloadCatalogAttackChunks(
  targets: Array<{ element: ElementalAttackKind; pokemonId?: number }>,
  batchSize = 3
): () => void {
  if (typeof window === 'undefined' || targets.length === 0 || isReducedMotionPreferred()) {
    return () => {};
  }
  const nav = navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } };
  if (nav.connection?.saveData) return () => {};

  const effType = String(nav.connection?.effectiveType || '').toLowerCase();
  const isSlowNet = effType === 'slow-2g' || effType === '2g';
  const effectiveBatch = isSlowNet ? 1 : Math.max(1, batchSize);
  const webglOk = isWebGlAvailable();

  const seen = new Set<string>();
  const queue: Array<{ element: ElementalAttackKind; pokemonId?: number }> = [];
  for (const item of targets) {
    if (!canRenderElement(item.element, webglOk)) continue;
    const key = `${item.element}:${resolveEffectivePokemonId(item.pokemonId)}`;
    if (seen.has(key) || prewarmedElementPromises.has(key)) continue;
    seen.add(key);
    queue.push(item);
  }
  if (queue.length === 0) return () => {};

  let cancelled = false;
  let timerId: number | null = null;
  let idleId: number | null = null;
  let idx = 0;

  const scheduleNext = (delayMs: number) => {
    if (cancelled || idx >= queue.length) return;
    if (typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(
        () => {
          idleId = null;
          runBatch();
        },
        { timeout: delayMs }
      );
    } else {
      timerId = window.setTimeout(() => {
        timerId = null;
        runBatch();
      }, delayMs);
    }
  };

  const runBatch = () => {
    if (cancelled || idx >= queue.length) return;
    const slice = queue.slice(idx, idx + effectiveBatch);
    idx += effectiveBatch;
    void Promise.allSettled(
      slice.map((t) => preloadElementChunk(t.element, t.pokemonId))
    ).finally(() => {
      scheduleNext(isSlowNet ? 800 : 280);
    });
  };

  scheduleNext(isSlowNet ? 600 : 180);

  return () => {
    cancelled = true;
    if (timerId !== null) window.clearTimeout(timerId);
    if (idleId !== null && typeof window.cancelIdleCallback === 'function') {
      window.cancelIdleCallback(idleId);
    }
  };
}

interface OverlayErrorBoundaryProps {
  onError: () => void;
  children: React.ReactNode;
}

interface OverlayErrorBoundaryState {
  hasError: boolean;
}

class OverlayErrorBoundary extends Component<
  OverlayErrorBoundaryProps,
  OverlayErrorBoundaryState
> {
  state: OverlayErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): OverlayErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('Attack overlay failed to render', error, info.componentStack);
    this.props.onError();
  }

  render(): React.ReactNode {
    return this.state.hasError ? null : this.props.children;
  }
}

interface WrongAnswerGlassFxProps {
  active: boolean;
  burstKey: number;
  element: ElementalAttackKind;
  pokemonId?: number;
  penaltyAmount?: number;
}

const ELEMENT_BADGE_STYLE: Record<
  ElementalAttackKind,
  { badgeText: string; badgeBg: string; badgeBorder: string }
> = {
  GRASS: { badgeText: 'text-emerald-200', badgeBg: 'bg-emerald-950/90', badgeBorder: 'border-emerald-400/70' },
  FIRE: { badgeText: 'text-orange-200', badgeBg: 'bg-orange-950/90', badgeBorder: 'border-orange-400/70' },
  WATER: { badgeText: 'text-sky-200', badgeBg: 'bg-sky-950/90', badgeBorder: 'border-sky-400/70' },
  GROUND: { badgeText: 'text-amber-200', badgeBg: 'bg-amber-950/90', badgeBorder: 'border-amber-400/70' },
  ROCK: { badgeText: 'text-stone-200', badgeBg: 'bg-stone-950/90', badgeBorder: 'border-stone-400/70' },
  STONE_TOMB: { badgeText: 'text-cyan-100', badgeBg: 'bg-stone-950/90', badgeBorder: 'border-cyan-300/75' },
  GHOST: { badgeText: 'text-purple-200', badgeBg: 'bg-purple-950/90', badgeBorder: 'border-purple-400/70' },
  PIKACHU: { badgeText: 'text-yellow-200', badgeBg: 'bg-yellow-950/90', badgeBorder: 'border-yellow-400/75' },
  FAIRY: { badgeText: 'text-pink-200', badgeBg: 'bg-pink-950/90', badgeBorder: 'border-pink-400/70' },
  POKEMON_BREAK: { badgeText: 'text-rose-200', badgeBg: 'bg-rose-950/90', badgeBorder: 'border-rose-400/75' },
  SHADOW_BALL: { badgeText: 'text-violet-200', badgeBg: 'bg-violet-950/90', badgeBorder: 'border-violet-400/75' },
  LIGHTNING: { badgeText: 'text-amber-200', badgeBg: 'bg-amber-950/90', badgeBorder: 'border-amber-400/80' },
  DARK_PULSE: { badgeText: 'text-fuchsia-200', badgeBg: 'bg-fuchsia-950/90', badgeBorder: 'border-fuchsia-500/75' },
  WATER_PULSE: { badgeText: 'text-cyan-200', badgeBg: 'bg-cyan-950/90', badgeBorder: 'border-cyan-400/80' },
  DAZZLING_GLEAM: { badgeText: 'text-pink-100', badgeBg: 'bg-pink-950/90', badgeBorder: 'border-pink-300/85' },
  HURRICANE: { badgeText: 'text-sky-100', badgeBg: 'bg-slate-900/90', badgeBorder: 'border-sky-300/80' },
  SCRATCH: { badgeText: 'text-slate-100', badgeBg: 'bg-slate-900/90', badgeBorder: 'border-slate-300/80' },
  BULLET_SEED: { badgeText: 'text-lime-200', badgeBg: 'bg-emerald-950/90', badgeBorder: 'border-lime-400/80' },
  DRACO_METEOR: { badgeText: 'text-fuchsia-200', badgeBg: 'bg-purple-950/90', badgeBorder: 'border-orange-400/80' },
  SOLAR_BEAM: { badgeText: 'text-lime-100', badgeBg: 'bg-emerald-950/90', badgeBorder: 'border-amber-300/85' },
  ONE_M_VOLT: { badgeText: 'text-amber-200', badgeBg: 'bg-slate-950/95', badgeBorder: 'border-amber-400/90' },
  FLAMETHROWER: { badgeText: 'text-cyan-100', badgeBg: 'bg-blue-950/95', badgeBorder: 'border-cyan-400/85' },
  GMAX_WILDFIRE: { badgeText: 'text-amber-100', badgeBg: 'bg-red-950/95', badgeBorder: 'border-orange-400/90' },
  WATER_GUN: { badgeText: 'text-cyan-100', badgeBg: 'bg-sky-950/95', badgeBorder: 'border-cyan-300/90' },
  ICE_SHARD: { badgeText: 'text-sky-100', badgeBg: 'bg-indigo-950/95', badgeBorder: 'border-sky-200/90' },
  AURORA_BEAM: { badgeText: 'text-emerald-100', badgeBg: 'bg-violet-950/95', badgeBorder: 'border-emerald-300/90' },
  SMOKESCREEN: { badgeText: 'text-slate-200', badgeBg: 'bg-zinc-950/95', badgeBorder: 'border-slate-400/80' },
  FAIRY_STORM: { badgeText: 'text-pink-100', badgeBg: 'bg-fuchsia-950/95', badgeBorder: 'border-pink-300/90' },
  FIRE_STORM: { badgeText: 'text-amber-100', badgeBg: 'bg-red-950/95', badgeBorder: 'border-orange-400/90' },
  ICE_STORM: { badgeText: 'text-cyan-100', badgeBg: 'bg-sky-950/95', badgeBorder: 'border-cyan-300/90' },
  LEAF_STORM: { badgeText: 'text-lime-100', badgeBg: 'bg-emerald-950/95', badgeBorder: 'border-emerald-400/90' },
  WATER_STORM: { badgeText: 'text-sky-100', badgeBg: 'bg-blue-950/95', badgeBorder: 'border-sky-400/90' },
  SAND_ATTACK: { badgeText: 'text-amber-100', badgeBg: 'bg-amber-950/95', badgeBorder: 'border-amber-300/85' },
  SAND_STORM: { badgeText: 'text-amber-100', badgeBg: 'bg-amber-950/95', badgeBorder: 'border-amber-400/90' },
  SCORCHING_SANDS: { badgeText: 'text-orange-100', badgeBg: 'bg-orange-950/95', badgeBorder: 'border-amber-400/95' },
  POISON_JAB: { badgeText: 'text-fuchsia-100', badgeBg: 'bg-purple-950/95', badgeBorder: 'border-fuchsia-400/95' },
};

function formatPenaltyAmount(val: number): string {
  return String(Math.round(val * 100) / 100);
}

interface ActiveOverlayState {
  element: ElementalAttackKind | null;
  trigger: number;
  playing: boolean;
}

const IDLE_OVERLAY: ActiveOverlayState = { element: null, trigger: 0, playing: false };

export const WrongAnswerGlassFx: React.FC<WrongAnswerGlassFxProps> = ({
  active,
  burstKey,
  element,
  pokemonId,
  penaltyAmount = 0,
}) => {
  const badgeTimerRef = useRef<number | null>(null);
  const overlaySafetyTimerRef = useRef<number | null>(null);
  const lastBurstKeyRef = useRef<number>(0);
  const elementRef = useRef<ElementalAttackKind>(element);
  elementRef.current = element;

  const [webglAvailable, setWebglAvailable] = useState<boolean>(() => isWebGlAvailable());
  const [penaltyBadge, setPenaltyBadge] = useState<{
    key: number;
    amount: number;
    element: ElementalAttackKind;
  } | null>(null);
  const [overlayState, setOverlayState] = useState<ActiveOverlayState>(IDLE_OVERLAY);

  const stopPlaying = useCallback(() => {
    if (overlaySafetyTimerRef.current !== null) {
      window.clearTimeout(overlaySafetyTimerRef.current);
      overlaySafetyTimerRef.current = null;
    }
    setOverlayState((prev) => (prev.playing ? { ...prev, playing: false } : prev));
  }, []);

  const handleWebGLUnavailable = useCallback(() => {
    setWebglAvailable(false);
    setOverlayState((prev) => (prev.playing ? { ...prev, playing: false } : prev));
  }, []);

  useEffect(() => {
    if (!active || !canRenderElement(element, webglAvailable) || isReducedMotionPreferred()) {
      return;
    }
    preloadElementChunk(element, pokemonId);
  }, [active, element, pokemonId, webglAvailable]);

  useEffect(() => {
    if (active) return;
    if (badgeTimerRef.current !== null) {
      window.clearTimeout(badgeTimerRef.current);
      badgeTimerRef.current = null;
    }
    if (overlaySafetyTimerRef.current !== null) {
      window.clearTimeout(overlaySafetyTimerRef.current);
      overlaySafetyTimerRef.current = null;
    }
    lastBurstKeyRef.current = burstKey;
    setPenaltyBadge(null);
    setOverlayState(IDLE_OVERLAY);
  }, [active, burstKey]);

  useEffect(() => {
    if (!active || burstKey <= 0 || burstKey === lastBurstKeyRef.current) return;
    lastBurstKeyRef.current = burstKey;

    const currentElement = elementRef.current;

    if (badgeTimerRef.current !== null) {
      window.clearTimeout(badgeTimerRef.current);
      badgeTimerRef.current = null;
    }
    if (penaltyAmount > 0) {
      setPenaltyBadge({ key: burstKey, amount: penaltyAmount, element: currentElement });
      badgeTimerRef.current = window.setTimeout(() => {
        badgeTimerRef.current = null;
        setPenaltyBadge(null);
      }, 920);
    }

    if (isReducedMotionPreferred() || !canRenderElement(currentElement, webglAvailable)) {
      return;
    }

    if (overlaySafetyTimerRef.current !== null) {
      window.clearTimeout(overlaySafetyTimerRef.current);
      overlaySafetyTimerRef.current = null;
    }

    setOverlayState({ element: currentElement, trigger: burstKey, playing: true });

    overlaySafetyTimerRef.current = window.setTimeout(
      () => {
        overlaySafetyTimerRef.current = null;
        setOverlayState((prev) =>
          prev.trigger === burstKey && prev.playing ? { ...prev, playing: false } : prev
        );
      },
      currentElement === 'ONE_M_VOLT' ? 4000 : 3000
    );
  }, [active, burstKey, penaltyAmount, webglAvailable]);

  useEffect(() => {
    return () => {
      if (badgeTimerRef.current !== null) window.clearTimeout(badgeTimerRef.current);
      if (overlaySafetyTimerRef.current !== null) window.clearTimeout(overlaySafetyTimerRef.current);
    };
  }, []);

  const badgeStyle = penaltyBadge ? ELEMENT_BADGE_STYLE[penaltyBadge.element] : null;
  const ActiveOverlay = OVERLAY_COMPONENTS[element];
  const isCurrentActive = overlayState.element === element;

  return (
    <>
      <AnimatePresence>
        {active && penaltyBadge && badgeStyle && (
          <motion.div
            key={penaltyBadge.key}
            aria-hidden="true"
            initial={{ opacity: 0, y: 10, scale: 0.86 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -14, scale: 0.94 }}
            transition={{ type: 'spring', stiffness: 400, damping: 24, mass: 0.75 }}
            className="wrong-penalty-float pointer-events-none absolute inset-x-0 top-12 sm:top-14 z-[125] flex justify-center px-3"
          >
            <span
              className={`font-pixel tabular-nums text-[10px] sm:text-xs tracking-wider px-3 py-1.5 rounded-md border shadow-[0_6px_24px_rgba(0,0,0,0.65)] ${badgeStyle.badgeBg} ${badgeStyle.badgeBorder} ${badgeStyle.badgeText}`}
            >
              <span className="font-mono font-bold tabular-nums text-[12px] sm:text-sm">
                -{formatPenaltyAmount(penaltyBadge.amount)}
              </span>{' '}
              PTS
            </span>
          </motion.div>
        )}
      </AnimatePresence>
      {active && canRenderElement(element, webglAvailable) && !isReducedMotionPreferred() && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[120] overflow-hidden [contain:layout_paint]"
        >
          <OverlayErrorBoundary key={`${element}:${overlayState.trigger}`} onError={stopPlaying}>
            <Suspense fallback={null}>
              <ActiveOverlay
                trigger={isCurrentActive ? overlayState.trigger : 0}
                playing={isCurrentActive ? overlayState.playing : false}
                pokemonId={pokemonId}
                onDone={stopPlaying}
                onWebGLUnavailable={handleWebGLUnavailable}
              />
            </Suspense>
          </OverlayErrorBoundary>
        </div>
      )}
    </>
  );
};
