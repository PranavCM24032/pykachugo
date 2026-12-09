import React, { useEffect, useState } from 'react';
import { MAX_POKEMON_ID } from '../../types/game';
import { getPokemonArtworkUrl } from '../../utils/puzzleUtils';

export type AdminPokemonPreviewSize = 'xs' | 'sm' | 'md';

interface AdminPokemonPreviewProps {
  pokemonId?: number | string | null;
  pokemonName?: string;
  size?: AdminPokemonPreviewSize;
  showEmpty?: boolean;
  className?: string;
}

const BOX_SIZE_CLASS: Record<AdminPokemonPreviewSize, string> = {
  xs: 'w-7 h-7 rounded-md',
  sm: 'w-8 h-8 rounded-lg',
  md: 'w-10 h-10 rounded-lg',
};

const IMG_SIZE_CLASS: Record<AdminPokemonPreviewSize, string> = {
  xs: 'w-5 h-5',
  sm: 'w-6 h-6',
  md: 'w-8 h-8',
};

const FALLBACK_SPRITE_SRC = '/assets/img/pikachu.png';

export function parsePreviewPokemonId(raw: number | string | null | undefined): number {
  const num = Math.floor(Number(raw));
  if (!Number.isSafeInteger(num) || num <= 0) return 0;
  return Math.min(MAX_POKEMON_ID, num);
}

export const AdminPokemonPreview: React.FC<AdminPokemonPreviewProps> = ({
  pokemonId,
  pokemonName,
  size = 'sm',
  showEmpty = false,
  className = '',
}) => {
  const normalizedId = parsePreviewPokemonId(pokemonId);
  const [fallbackActive, setFallbackActive] = useState(false);

  useEffect(() => {
    setFallbackActive(false);
  }, [normalizedId]);

  if (normalizedId <= 0) {
    if (!showEmpty) return null;
    return (
      <div
        className={`${BOX_SIZE_CLASS[size]} border border-slate-800 bg-[#090D16] flex items-center justify-center shrink-0 text-[10px] font-mono text-slate-500 ${className}`}
        title="No Pokémon sprite selected"
      >
        —
      </div>
    );
  }

  const primarySrc = getPokemonArtworkUrl(normalizedId);
  const src = fallbackActive ? FALLBACK_SPRITE_SRC : primarySrc;
  const isRemote = /^https?:\/\//i.test(src);
  const titleText = pokemonName
    ? `Pokémon #${normalizedId} (${pokemonName})`
    : `Pokémon #${normalizedId}`;

  return (
    <div
      className={`${BOX_SIZE_CLASS[size]} border border-slate-800 bg-[#090D16] flex items-center justify-center shrink-0 overflow-hidden ${className}`}
      title={titleText}
    >
      <img
        src={src}
        alt={titleText}
        loading="lazy"
        decoding="async"
        crossOrigin={isRemote ? 'anonymous' : undefined}
        onError={() => {
          if (!fallbackActive && src !== FALLBACK_SPRITE_SRC) {
            setFallbackActive(true);
          }
        }}
        className={`${IMG_SIZE_CLASS[size]} object-contain select-none`}
      />
    </div>
  );
};
