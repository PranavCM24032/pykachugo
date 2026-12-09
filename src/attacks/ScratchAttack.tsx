import React, { useEffect, useMemo, useRef } from 'react';
import { getPokemonArtworkUrl } from '../services/gameBackend';
import {
  computePokemonFlipX,
  KNOWN_RIGHT_FACING_POKEMON_IDS,
  resolveEffectivePokemonId,
  usePokemonAttackMetrics,
} from './pokemonSpriteTexture';

const SCRATCH_DURATION_MS = 1050;

interface ScratchVariant {
  posIdx: number;
  angleIdx: number;
  scaleIdx: number;
  reverseOrder: boolean;
}

function pickRandomVariant(prev: ScratchVariant | null): ScratchVariant {
  let next: ScratchVariant;
  let attempts = 0;
  do {
    next = {
      posIdx: Math.floor(Math.random() * 8),
      angleIdx: Math.floor(Math.random() * 8),
      scaleIdx: Math.floor(Math.random() * 4),
      reverseOrder: Math.random() < 0.5,
    };
    attempts += 1;
  } while (
    prev &&
    attempts < 6 &&
    next.posIdx === prev.posIdx &&
    next.angleIdx === prev.angleIdx
  );
  return next;
}

export interface ScratchAttackProps {
  trigger: number;
  playing: boolean;
  pokemonId?: number;
  onDone: () => void;
}

export const ScratchAttack: React.FC<ScratchAttackProps> = ({
  trigger,
  playing,
  pokemonId,
  onDone,
}) => {
  const doneCalledForTriggerRef = useRef<number>(-1);
  const lastVariantRef = useRef<ScratchVariant | null>(null);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  const variant = useMemo<ScratchVariant>(() => {
    const picked = pickRandomVariant(lastVariantRef.current);
    lastVariantRef.current = picked;
    return picked;
    // Re-roll randomized position, diagonal angle, direction, scale, and stagger on every trigger
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trigger]);

  useEffect(() => {
    if (!playing || trigger <= 0) return;

    doneCalledForTriggerRef.current = -1;
    const timer = window.setTimeout(() => {
      if (doneCalledForTriggerRef.current !== trigger) {
        doneCalledForTriggerRef.current = trigger;
        onDoneRef.current();
      }
    }, SCRATCH_DURATION_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [trigger, playing]);

  const handleTrackAnimationEnd = (e: React.AnimationEvent<HTMLDivElement>) => {
    if (e.animationName !== 'scratch-slash-reveal') return;
    const targetTrack = e.currentTarget;
    const isLastTrack = variant.reverseOrder
      ? targetTrack.classList.contains('scratch-line-track--1')
      : targetTrack.classList.contains('scratch-line-track--3');
    if (!isLastTrack) return;

    if (doneCalledForTriggerRef.current !== trigger) {
      doneCalledForTriggerRef.current = trigger;
      onDoneRef.current();
    }
  };

  if (!playing || trigger <= 0) {
    return null;
  }

  const clusterClass = [
    'scratch-attack-cluster',
    `scratch-pos-${variant.posIdx}`,
    `scratch-angle-${variant.angleIdx}`,
    `scratch-scale-${variant.scaleIdx}`,
    variant.reverseOrder ? 'scratch-order-rev' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const effectiveId = resolveEffectivePokemonId(pokemonId);
  const pokeMetrics = usePokemonAttackMetrics(effectiveId);
  const slashFacesRight = variant.angleIdx < 4;
  const sourceFacesRight =
    pokeMetrics?.sourceFacesRight ?? KNOWN_RIGHT_FACING_POKEMON_IDS.has(effectiveId);
  const pokeFlipX = computePokemonFlipX(slashFacesRight, sourceFacesRight);
  const spriteClass = [
    'scratch-pokemon-sprite',
    pokeFlipX < 0 ? 'scratch-pokemon-sprite--mirrored' : '',
    slashFacesRight ? 'scratch-pokemon-sprite--dir-right' : 'scratch-pokemon-sprite--dir-left',
  ]
    .filter(Boolean)
    .join(' ');

  const artworkUrl = getPokemonArtworkUrl(effectiveId);

  return (
    <div key={trigger} className="scratch-attack-stage">
      <img
        src={artworkUrl}
        crossOrigin={/^https?:\/\//i.test(artworkUrl) ? 'anonymous' : undefined}
        alt=""
        draggable={false}
        decoding="async"
        className={spriteClass}
      />
      <div className={clusterClass}>
        <div
          className="scratch-line-track scratch-line-track--1"
          onAnimationEnd={handleTrackAnimationEnd}
        >
          <div className="scratch-line-blade" />
        </div>
        <div className="scratch-line-track scratch-line-track--2">
          <div className="scratch-line-blade" />
        </div>
        <div
          className="scratch-line-track scratch-line-track--3"
          onAnimationEnd={handleTrackAnimationEnd}
        >
          <div className="scratch-line-blade" />
        </div>
      </div>
    </div>
  );
};

export interface ScratchCanvasOverlayProps {
  trigger: number;
  playing: boolean;
  pokemonId?: number;
  onDone: () => void;
  onWebGLUnavailable?: () => void;
}

export const ScratchCanvasOverlay: React.FC<ScratchCanvasOverlayProps> = ({
  trigger,
  playing,
  pokemonId,
  onDone,
}) => {
  return (
    <div
      aria-hidden="true"
      className={`absolute inset-0 w-full h-full pointer-events-none z-[120] transition-opacity duration-150 ease-out ${
        playing ? 'opacity-100 visible' : 'opacity-0 invisible'
      }`}
    >
      <ScratchAttack trigger={trigger} playing={playing} pokemonId={pokemonId} onDone={onDone} />
    </div>
  );
};
