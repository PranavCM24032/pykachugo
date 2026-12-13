import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  ChevronLeft,
  ChevronRight,
  Play,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  WrongAnswerGlassFx,
  preloadElementChunk,
  type ElementalAttackKind,
} from '../../attacks/WrongAnswerGlassFx';
import { playElementalErrorSound } from '../../services/audio';
import { CustomSelect } from '../ui/CustomSelect';
import { MAX_POKEMON_ID, type SelectOption } from '../../types/game';
import { AdminPokemonPreview } from './AdminPokemonPreview';

export interface AttackCatalogItem {
  num: number;
  code: string;
  element: ElementalAttackKind;
  typeName: string;
  moveName: string;
  styleNote: string;
  accentClass: string;
  badgeBgClass: string;
}

export const ATTACK_CATALOG: AttackCatalogItem[] = [
  {
    num: 1,
    code: '01',
    element: 'FIRE',
    typeName: 'Fire',
    moveName: 'Ember',
    styleNote: 'Surging fire embers & volumetric fire-cloud burst',
    accentClass: 'text-orange-300',
    badgeBgClass: 'bg-orange-500/15 border-orange-400/35 text-orange-200',
  },
  {
    num: 2,
    code: '02',
    element: 'WATER',
    typeName: 'Water',
    moveName: 'Water Bubble Attack',
    styleNote: 'Bubble stream volley & splash droplets on glass',
    accentClass: 'text-sky-300',
    badgeBgClass: 'bg-sky-500/15 border-sky-400/35 text-sky-200',
  },
  {
    num: 3,
    code: '03',
    element: 'PIKACHU',
    typeName: 'Electric',
    moveName: 'Electro Ball',
    styleNote: 'Plasma orb, braided lightning tail & electric arcs',
    accentClass: 'text-yellow-300',
    badgeBgClass: 'bg-yellow-500/15 border-yellow-400/35 text-yellow-200',
  },
  {
    num: 4,
    code: '04',
    element: 'GRASS',
    typeName: 'Grass',
    moveName: 'Leaf Blade',
    styleNote: 'Razor leaf swirl & twin crescent blade slashes',
    accentClass: 'text-emerald-300',
    badgeBgClass: 'bg-emerald-500/15 border-emerald-400/35 text-emerald-200',
  },
  {
    num: 5,
    code: '05',
    element: 'GROUND',
    typeName: 'Ground',
    moveName: 'Mud-Slap',
    styleNote: 'Ground.png splat bursts & dirt impact debris',
    accentClass: 'text-amber-300',
    badgeBgClass: 'bg-amber-600/15 border-amber-500/35 text-amber-200',
  },
  {
    num: 6,
    code: '06',
    element: 'ROCK',
    typeName: 'Rock',
    moveName: 'Rock Smash',
    styleNote: 'Rock.png impact shatter & cracked glass shards',
    accentClass: 'text-stone-200',
    badgeBgClass: 'bg-stone-500/20 border-stone-400/35 text-stone-200',
  },
  {
    num: 7,
    code: '07',
    element: 'GHOST',
    typeName: 'Ghost',
    moveName: 'Shadow Claw',
    styleNote: 'Phantom wisps & 4 jagged abyssal claw tears',
    accentClass: 'text-purple-300',
    badgeBgClass: 'bg-purple-500/15 border-purple-400/35 text-purple-200',
  },
  {
    num: 8,
    code: '08',
    element: 'FAIRY',
    typeName: 'Fairy',
    moveName: 'Moonblast',
    styleNote: 'White-pink flare orb, cosmic indigo shell, ice-cyan rim & star sparkles',
    accentClass: 'text-pink-300',
    badgeBgClass: 'bg-pink-500/15 border-pink-400/35 text-pink-200',
  },
  {
    num: 9,
    code: '09',
    element: 'POKEMON_BREAK',
    typeName: 'Normal',
    moveName: 'Tackle',
    styleNote: 'Quick Pokémon tackle lunge with a crisp impact crack (non-25)',
    accentClass: 'text-rose-300',
    badgeBgClass: 'bg-rose-500/15 border-rose-400/35 text-rose-200',
  },
  {
    num: 10,
    code: '10',
    element: 'SHADOW_BALL',
    typeName: 'Ghost / Psychic',
    moveName: 'Shadow Ball',
    styleNote: 'Dark purple swirl, bright center glow, ink wisps & magenta burst',
    accentClass: 'text-violet-300',
    badgeBgClass: 'bg-violet-500/15 border-violet-400/35 text-violet-200',
  },
  {
    num: 11,
    code: '11',
    element: 'LIGHTNING',
    typeName: 'Electric',
    moveName: 'Thunderbolt Strike',
    styleNote: 'Forked sky lightning bolts, vertical thunder pillar, flash & sparks',
    accentClass: 'text-amber-300',
    badgeBgClass: 'bg-amber-400/15 border-amber-400/40 text-amber-200',
  },
  {
    num: 12,
    code: '12',
    element: 'DARK_PULSE',
    typeName: 'Dark',
    moveName: 'Dark Pulse',
    styleNote: 'Simple anime perspective stream of interlocking pitch-black rings with neon magenta glow halos (1s)',
    accentClass: 'text-fuchsia-300',
    badgeBgClass: 'bg-fuchsia-500/15 border-fuchsia-400/40 text-fuchsia-200',
  },
  {
    num: 13,
    code: '13',
    element: 'WATER_PULSE',
    typeName: 'Water',
    moveName: 'Water Pulse',
    styleNote: 'Luminous cerulean bubble-packed water sphere, frothy white core, wispy spray arcs & ripple burst (1s)',
    accentClass: 'text-cyan-300',
    badgeBgClass: 'bg-cyan-500/15 border-cyan-400/40 text-cyan-200',
  },
  {
    num: 14,
    code: '14',
    element: 'DAZZLING_GLEAM',
    typeName: 'Fairy',
    moveName: 'Dazzling Gleam',
    styleNote: '0.3s radial glow, white-magenta flash wave, 0.5s hit-flash & 34 star sparkles',
    accentClass: 'text-pink-200',
    badgeBgClass: 'bg-pink-400/15 border-pink-300/40 text-pink-100',
  },
  {
    num: 15,
    code: '15',
    element: 'HURRICANE',
    typeName: 'Flying',
    moveName: 'Hurricane',
    styleNote: 'Natural S-swaying conical storm funnel, 3D helical wind ribbons, swirling mist collar & debris (1s)',
    accentClass: 'text-sky-200',
    badgeBgClass: 'bg-sky-500/15 border-sky-300/40 text-sky-100',
  },
  {
    num: 16,
    code: '16',
    element: 'SCRATCH',
    typeName: 'Normal',
    moveName: 'Scratch',
    styleNote: '3 randomized diagonal claw scratch lines with staggered slice & fade',
    accentClass: 'text-slate-200',
    badgeBgClass: 'bg-slate-400/15 border-slate-300/40 text-slate-100',
  },
  {
    num: 17,
    code: '17',
    element: 'BULLET_SEED',
    typeName: 'Grass',
    moveName: 'Bullet Seed',
    styleNote: 'Puzzle Pokémon at single side origin firing rapid golden-lime seed barrage',
    accentClass: 'text-lime-300',
    badgeBgClass: 'bg-lime-500/15 border-lime-400/40 text-lime-200',
  },
  {
    num: 18,
    code: '18',
    element: 'STONE_TOMB',
    typeName: 'Rock',
    moveName: 'Stone Tomb',
    styleNote: 'Center Pokémon + 7 radial 3D crystal boulders lunging onto screen with wobble',
    accentClass: 'text-cyan-200',
    badgeBgClass: 'bg-stone-600/25 border-cyan-300/45 text-stone-100',
  },
  {
    num: 19,
    code: '19',
    element: 'DRACO_METEOR',
    typeName: 'Dragon',
    moveName: 'Draco Meteor',
    styleNote: 'Magenta-orange sky orb launch, apex burst split, 8 parabolic meteors & ground shockwaves',
    accentClass: 'text-fuchsia-300',
    badgeBgClass: 'bg-purple-600/20 border-orange-400/50 text-fuchsia-200',
  },
  {
    num: 20,
    code: '20',
    element: 'SOLAR_BEAM',
    typeName: 'Grass',
    moveName: 'Solar Beam',
    styleNote: 'Radiant sunlight gather, golden-lime core charge & sweeping helical plasma beam (1s)',
    accentClass: 'text-lime-200',
    badgeBgClass: 'bg-emerald-600/20 border-amber-300/50 text-lime-100',
  },
  {
    num: 21,
    code: '21',
    element: 'ONE_M_VOLT',
    typeName: 'Electric',
    moveName: '1,000,000 Volt Thunderbolt',
    styleNote: '7-color 3D parabolic lightning streams, golden starburst & prismatic convergence blast (1s)',
    accentClass: 'text-amber-300',
    badgeBgClass: 'bg-amber-500/20 border-amber-400/60 text-amber-200',
  },
  {
    num: 22,
    code: '22',
    element: 'FLAMETHROWER',
    typeName: 'Fire / Dragon',
    moveName: 'Flamethrower (Mega X)',
    styleNote: 'Blue mouth ignition orb, cyan jaw wisps & roaring cobalt-white anime flame torrent (1s)',
    accentClass: 'text-cyan-300',
    badgeBgClass: 'bg-blue-600/25 border-cyan-400/60 text-cyan-100',
  },
  {
    num: 23,
    code: '23',
    element: 'GMAX_WILDFIRE',
    typeName: 'Fire (G-Max)',
    moveName: 'G-Max Wildfire',
    styleNote: 'Giant diving fire phoenix from top & blazing bottom wildfire pillars (1s)',
    accentClass: 'text-orange-300',
    badgeBgClass: 'bg-red-600/25 border-orange-400/60 text-amber-100',
  },
  {
    num: 24,
    code: '24',
    element: 'WATER_GUN',
    typeName: 'Water',
    moveName: 'Water Gun',
    styleNote: 'Spiky blue-cyan mouth starburst, perspective-flared cobalt/cyan jet & 3D white foam pressure rings (1s)',
    accentClass: 'text-sky-300',
    badgeBgClass: 'bg-sky-500/25 border-cyan-300/65 text-cyan-100',
  },
  {
    num: 25,
    code: '25',
    element: 'ICE_SHARD',
    typeName: 'Ice',
    moveName: 'Ice Shard',
    styleNote: 'Fanning faceted white & periwinkle crystal barrage, frost-comet tails & 4-point sparkles (1s)',
    accentClass: 'text-sky-200',
    badgeBgClass: 'bg-indigo-500/25 border-sky-200/70 text-sky-100',
  },
  {
    num: 26,
    code: '26',
    element: 'AURORA_BEAM',
    typeName: 'Ice',
    moveName: 'Aurora Beam',
    styleNote: 'Emerald-rimmed flaring iridescent beam, braided rainbow helix strands & sparkle burst (1s)',
    accentClass: 'text-emerald-200',
    badgeBgClass: 'bg-violet-500/25 border-emerald-300/75 text-emerald-100',
  },
  {
    num: 27,
    code: '27',
    element: 'SMOKESCREEN',
    typeName: 'Normal',
    moveName: 'Smokescreen',
    styleNote: 'Pressurized dark-charcoal & ash anime smoke blast cone, rolling cloud blanket & soot flecks (1s)',
    accentClass: 'text-slate-200',
    badgeBgClass: 'bg-zinc-600/30 border-slate-400/75 text-slate-100',
  },
  {
    num: 28,
    code: '28',
    element: 'FAIRY_STORM',
    typeName: 'Fairy',
    moveName: 'Fairy Wind Storm',
    styleNote: 'Rose-magenta & pearl-lavender conical vortex, center-eye Pokémon, glowing star sparkles & petals (1s)',
    accentClass: 'text-pink-200',
    badgeBgClass: 'bg-fuchsia-500/25 border-pink-300/75 text-pink-100',
  },
  {
    num: 29,
    code: '29',
    element: 'FIRE_STORM',
    typeName: 'Fire',
    moveName: 'Fire Spin Vortex',
    styleNote: 'Blazing crimson, molten orange & gold conical flame tornado with center-eye Pokémon & rising embers (1s)',
    accentClass: 'text-amber-200',
    badgeBgClass: 'bg-orange-500/25 border-amber-300/75 text-amber-100',
  },
  {
    num: 30,
    code: '30',
    element: 'ICE_STORM',
    typeName: 'Ice',
    moveName: 'Blizzard Vortex',
    styleNote: 'Arctic cyan, glacier-indigo & snow-white conical blizzard funnel with diamond ice shards & snowflakes (1s)',
    accentClass: 'text-cyan-200',
    badgeBgClass: 'bg-sky-500/25 border-cyan-300/75 text-cyan-100',
  },
  {
    num: 31,
    code: '31',
    element: 'LEAF_STORM',
    typeName: 'Grass',
    moveName: 'Leaf Storm',
    styleNote: 'Forest-emerald & sunlit lime conical leaf tornado with center-eye Pokémon & dense spinning razor leaves (1s)',
    accentClass: 'text-lime-200',
    badgeBgClass: 'bg-emerald-500/25 border-lime-300/75 text-lime-100',
  },
  {
    num: 32,
    code: '32',
    element: 'WATER_STORM',
    typeName: 'Water',
    moveName: 'Whirlpool Vortex',
    styleNote: 'Deep ocean-blue & seafoam-aqua conical waterspout, center-eye Pokémon, glossy bubbles & splash droplets (1s)',
    accentClass: 'text-sky-200',
    badgeBgClass: 'bg-blue-500/25 border-sky-300/75 text-sky-100',
  },
  {
    num: 33,
    code: '33',
    element: 'SAND_ATTACK',
    typeName: 'Ground',
    moveName: 'Sand Attack',
    styleNote: 'Billowing golden-tan anime sand clouds, swept dust plumes & flying grit pebbles (1s)',
    accentClass: 'text-amber-200',
    badgeBgClass: 'bg-amber-500/20 border-amber-300/70 text-amber-100',
  },
  {
    num: 34,
    code: '34',
    element: 'SAND_STORM',
    typeName: 'Ground / Rock',
    moveName: 'Sandstorm Vortex',
    styleNote: 'Real granular desert sandstorm vortex, blowing cross-wind sand sheets, quartz streaks & tumbling sandstone shards (1s)',
    accentClass: 'text-amber-200',
    badgeBgClass: 'bg-amber-500/25 border-amber-400/75 text-amber-100',
  },
  {
    num: 35,
    code: '35',
    element: 'SCORCHING_SANDS',
    typeName: 'Ground / Fire',
    moveName: 'Scorching Sands',
    styleNote: 'Leaping Pokémon hurling giant terracotta-gold molten-sand fireball, yellow anime speed streaks & scorching sand burst (1s)',
    accentClass: 'text-orange-200',
    badgeBgClass: 'bg-orange-500/25 border-amber-400/80 text-orange-100',
  },
  {
    num: 36,
    code: '36',
    element: 'POISON_JAB',
    typeName: 'Poison',
    moveName: 'Poison Jab',
    styleNote: 'Randomized POV lunge punching toward the viewer with organic violet plasma-flame flares, bubbling fist & fluid venom splatters (1s)',
    accentClass: 'text-fuchsia-200',
    badgeBgClass: 'bg-purple-600/25 border-fuchsia-400/80 text-fuchsia-100',
  },
];

const PREVIEW_POKEMON_PRESETS: Array<{ id: number; name: string }> = [
  { id: 453, name: 'Croagunk' },
  { id: 57, name: 'Primeape' },
  { id: 815, name: 'Cinderace' },
  { id: 248, name: 'Tyranitar' },
  { id: 28, name: 'Sandslash' },
  { id: 17, name: 'Pidgeotto' },
  { id: 130, name: 'Gyarados' },
  { id: 18, name: 'Pidgeot' },
  { id: 700, name: 'Sylveon' },
  { id: 254, name: 'Sceptile' },
  { id: 109, name: 'Koffing' },
  { id: 110, name: 'Weezing' },
  { id: 657, name: 'Frogadier' },
  { id: 430, name: 'Honchkrow' },
  { id: 87, name: 'Dewgong' },
  { id: 873, name: 'Frosmoth' },
  { id: 471, name: 'Glaceon' },
  { id: 144, name: 'Articuno' },
  { id: 184, name: 'Azumarill' },
  { id: 817, name: 'Drizzile' },
  { id: 10196, name: 'G-Max Charizard' },
  { id: 10034, name: 'Mega Charizard X' },
  { id: 25, name: 'Pikachu' },
  { id: 445, name: 'Garchomp' },
  { id: 6, name: 'Charizard' },
  { id: 9, name: 'Blastoise' },
  { id: 252, name: 'Treecko' },
  { id: 95, name: 'Onix' },
  { id: 150, name: 'Mewtwo' },
  { id: 94, name: 'Gengar' },
  { id: 448, name: 'Lucario' },
];

export const AdminAttackLabPanel: React.FC = () => {
  const [selectedCode, setSelectedCode] = useState<string>(ATTACK_CATALOG[0].code);
  const [burstKey, setBurstKey] = useState<number>(0);
  const [withSound, setWithSound] = useState<boolean>(true);
  const [previewPokemonId, setPreviewPokemonId] = useState<number>(6);
  const [previewPokemonInput, setPreviewPokemonInput] = useState<string>('6');
  const [stageWobble, setStageWobble] = useState<boolean>(false);
  const wobbleDelayRef = useRef<number | null>(null);
  const wobbleTimerRef = useRef<number | null>(null);

  const selectedIndex = useMemo(
    () => Math.max(0, ATTACK_CATALOG.findIndex((item) => item.code === selectedCode)),
    [selectedCode]
  );
  const selected = ATTACK_CATALOG[selectedIndex] || ATTACK_CATALOG[0];

  const selectOptions: SelectOption[] = useMemo(
    () =>
      ATTACK_CATALOG.map((item) => ({
        value: item.code,
        label: `#${item.code} ${item.typeName} — ${item.moveName}`,
      })),
    []
  );

  const clearWobbleTimers = useCallback(() => {
    if (wobbleDelayRef.current !== null) {
      window.clearTimeout(wobbleDelayRef.current);
      wobbleDelayRef.current = null;
    }
    if (wobbleTimerRef.current !== null) {
      window.clearTimeout(wobbleTimerRef.current);
      wobbleTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearWobbleTimers, [clearWobbleTimers]);

  // Preload active attack chunk immediately and adjacent prev/next items during idle time
  useEffect(() => {
    void preloadElementChunk(selected.element, previewPokemonId);
    const total = ATTACK_CATALOG.length;
    const prevItem = ATTACK_CATALOG[(selectedIndex - 1 + total) % total];
    const nextItem = ATTACK_CATALOG[(selectedIndex + 1) % total];
    let cancelled = false;
    const warmNeighbors = () => {
      if (cancelled) return;
      if (nextItem) void preloadElementChunk(nextItem.element, previewPokemonId);
      if (prevItem && prevItem !== nextItem) {
        void preloadElementChunk(prevItem.element, previewPokemonId);
      }
    };
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(warmNeighbors, { timeout: 1200 });
      return () => {
        cancelled = true;
        window.cancelIdleCallback(id);
      };
    }
    const timer = window.setTimeout(warmNeighbors, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [selected.element, selectedIndex, previewPokemonId]);

  const triggerAttack = useCallback(
    (item: AttackCatalogItem) => {
      setBurstKey((prev) => prev + 1);
      clearWobbleTimers();
      if (item.element === 'STONE_TOMB' || item.element === 'DRACO_METEOR') {
        setStageWobble(false);
        const delayMs = item.element === 'DRACO_METEOR' ? 640 : 330;
        const durMs = item.element === 'DRACO_METEOR' ? 410 : 660;
        wobbleDelayRef.current = window.setTimeout(() => {
          wobbleDelayRef.current = null;
          setStageWobble(true);
          wobbleTimerRef.current = window.setTimeout(() => {
            wobbleTimerRef.current = null;
            setStageWobble(false);
          }, durMs);
        }, delayMs);
      } else {
        setStageWobble(false);
      }
      if (withSound) {
        playElementalErrorSound(item.element, 0.34);
      }
    },
    [clearWobbleTimers, withSound]
  );

  const handleSelectCode = (code: string) => {
    setSelectedCode(code);
  };

  const handlePlay = () => {
    triggerAttack(selected);
  };

  const handleStep = (delta: number) => {
    const nextIdx = (selectedIndex + delta + ATTACK_CATALOG.length) % ATTACK_CATALOG.length;
    const nextItem = ATTACK_CATALOG[nextIdx];
    setSelectedCode(nextItem.code);
    triggerAttack(nextItem);
  };

  return (
    <div className="space-y-4">
      {/* Control Bar: Numbered Option List + Play Button */}
          <section className="rounded-xl border border-slate-800/80 bg-[#0E1420] p-3.5 sm:p-5">
        <div className="flex flex-col md:flex-row md:items-end gap-3">
          <div className="flex-1 min-w-0">
            <label
              htmlFor="adminAttackOptionSelect"
              className="block text-[11px] font-medium uppercase tracking-wider text-slate-400 mb-1.5"
            >
              Attack Option List (01 – {String(ATTACK_CATALOG.length).padStart(2, '0')})
            </label>
            <CustomSelect
              id="adminAttackOptionSelect"
              value={selected.code}
              onChange={handleSelectCode}
              options={selectOptions}
              placeholder="Select Attack"
              accent="blue"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleStep(-1)}
              className="h-11 sm:h-12 px-3 rounded-lg border border-slate-800 bg-[#070b14] hover:bg-slate-800/80 text-slate-300 hover:text-white transition-colors inline-flex items-center justify-center cursor-pointer"
              title="Previous attack"
              aria-label="Previous attack"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => handleStep(1)}
              className="h-11 sm:h-12 px-3 rounded-lg border border-slate-800 bg-[#070b14] hover:bg-slate-800/80 text-slate-300 hover:text-white transition-colors inline-flex items-center justify-center cursor-pointer"
              title="Next attack"
              aria-label="Next attack"
            >
              <ChevronRight className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => setWithSound((prev) => !prev)}
              className={`h-11 sm:h-12 px-3 sm:px-3.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                withSound
                  ? 'border-indigo-500/40 bg-indigo-500/10 text-indigo-200 hover:bg-indigo-500/20'
                  : 'border-slate-800 bg-[#070b14] text-slate-400 hover:text-slate-200'
              }`}
              title={withSound ? 'Sound FX enabled' : 'Sound FX muted'}
              aria-pressed={withSound}
            >
              {withSound ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
              <span className="hidden min-[380px]:inline">{withSound ? 'SFX On' : 'Muted'}</span>
            </button>

            <motion.button
              type="button"
              id="adminPlayAttackBtn"
              whileHover={{ scale: 1.03, y: -1 }}
              whileTap={{ scale: 0.96, y: 1 }}
              transition={{ type: 'spring', stiffness: 420, damping: 24 }}
              onClick={handlePlay}
              className="flex-1 sm:flex-none justify-center h-11 sm:h-12 px-4 sm:px-5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 transition-colors shadow-lg shadow-indigo-950/50 cursor-pointer whitespace-nowrap"
            >
              <Play className="w-4 h-4 fill-current" />
              <span>Play #{selected.code}</span>
            </motion.button>
          </div>
        </div>
      </section>

      {/* Full-Width Live Attack Stage */}
      <section
        aria-label="Attack Preview Stage"
        className={`rounded-xl border border-slate-800/80 bg-[#070b14] relative overflow-hidden min-h-[340px] sm:min-h-[460px] lg:min-h-[540px] flex flex-col justify-between select-none${
          stageWobble ? ' attack-stage-wobble' : ''
        }`}
      >
          {/* Subtle Stage Backdrop Grid */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-20"
            style={{
              backgroundImage:
                'radial-gradient(circle at 50% 50%, rgba(99, 102, 241, 0.18), transparent 68%), linear-gradient(rgba(148, 163, 184, 0.12) 1px, transparent 1px), linear-gradient(90deg, rgba(148, 163, 184, 0.12) 1px, transparent 1px)',
              backgroundSize: '100% 100%, 32px 32px, 32px 32px',
            }}
          />

          {/* Top Stage Label */}
          <div className="relative z-10 px-3 sm:px-4 py-2.5 sm:py-3 flex items-center justify-between gap-3 border-b border-slate-800/60 bg-[#090D16]/75">
            <div className="flex items-center gap-2.5 min-w-0">
              <AdminPokemonPreview pokemonId={previewPokemonId} size="sm" />
              <span
                className={`font-mono text-xs font-bold px-2 py-0.5 rounded border shrink-0 ${selected.badgeBgClass}`}
              >
                #{selected.code}
              </span>
              <div className="min-w-0">
                <div className="text-xs sm:text-sm font-semibold text-white truncate">
                  {selected.typeName} — {selected.moveName}
                </div>
                <div className="text-[11px] text-slate-400 truncate">{selected.styleNote}</div>
              </div>
            </div>

            <button
              type="button"
              onClick={handlePlay}
              className="h-8 px-3 rounded-md border border-indigo-500/40 bg-indigo-600/20 hover:bg-indigo-600/35 text-indigo-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>Play</span>
            </button>
          </div>

          {/* Center Interactive Target Zone */}
          <button
            type="button"
            onClick={handlePlay}
            aria-label={`Play attack ${selected.code} ${selected.typeName}`}
            className="relative flex-1 w-full flex flex-col items-center justify-center p-6 text-center cursor-pointer focus:outline-none group"
          >
            <motion.div
              whileHover={{ scale: 1.08 }}
              whileTap={{ scale: 0.94 }}
              transition={{ type: 'spring', stiffness: 400, damping: 22 }}
              className="w-20 h-20 rounded-full border border-slate-700/70 bg-slate-900/40 flex items-center justify-center group-hover:border-indigo-400/60 transition-colors"
            >
              <Sparkles className={`w-7 h-7 ${selected.accentClass} opacity-80`} />
            </motion.div>
            <p className="mt-3 text-xs text-slate-400 group-hover:text-slate-200 transition-colors">
              Click stage or press <span className="text-white font-medium">Play #{selected.code}</span> to trigger attack
            </p>
          </button>

          {/* Preview Pokémon Switcher for all attacks */}
          <div className="relative z-10 px-3 sm:px-4 py-2.5 border-t border-slate-800/60 bg-[#090D16]/85 flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AdminPokemonPreview pokemonId={previewPokemonId} size="sm" />
                <span className="text-[11px] text-slate-300 font-medium">
                  Preview Pokémon (ID #{previewPokemonId})
                </span>
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const parsed = Math.floor(Number(previewPokemonInput));
                  if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= MAX_POKEMON_ID) {
                    setPreviewPokemonId(parsed);
                    triggerAttack(selected);
                  }
                }}
                className="flex items-center gap-1.5"
              >
                <input
                  type="number"
                  min={1}
                  max={MAX_POKEMON_ID}
                  value={previewPokemonInput}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setPreviewPokemonInput(nextVal);
                    const parsed = Math.floor(Number(nextVal));
                    if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= MAX_POKEMON_ID) {
                      setPreviewPokemonId(parsed);
                    }
                  }}
                  aria-label="Custom Preview Pokémon ID"
                  placeholder="25"
                  className="w-32 h-8 bg-[#070b14] border border-slate-700 rounded-md px-2.5 text-xs font-mono text-white focus:outline-none focus:border-indigo-500"
                />
                <button
                  type="submit"
                  className="h-8 px-2.5 rounded-md bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
                >
                  Apply ID
                </button>
              </form>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 max-h-28 sm:max-h-none overflow-y-auto">
              {PREVIEW_POKEMON_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setPreviewPokemonId(p.id);
                    setPreviewPokemonInput(String(p.id));
                    triggerAttack(selected);
                  }}
                  className={`px-2 py-1 rounded text-[11px] font-mono border transition-colors cursor-pointer ${
                    previewPokemonId === p.id
                      ? 'bg-lime-500/20 border-lime-400/50 text-lime-200'
                      : 'bg-[#070b14] border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  #{p.id} {p.name}
                </button>
              ))}
            </div>
          </div>

          {/* Real WebGL Attack Overlay Mounted Inside Stage */}
          <WrongAnswerGlassFx
            active={true}
            burstKey={burstKey}
            element={selected.element}
            pokemonId={previewPokemonId}
            penaltyAmount={0}
          />
      </section>
    </div>
  );
};
