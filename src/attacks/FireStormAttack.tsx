import React from 'react';
import {
  ConicalStormBase,
  type ConicalStormTheme,
  type StormOverlayProps,
  prewarmConicalStormAssets,
} from './ConicalStormBase';

/** Fire Spin Vortex (#29 Fire) — Blazing Crimson, Molten Orange & Gold Flame Tornado */
export const CHARIZARD_ID = 6;

const FIRE_STORM_THEME: ConicalStormTheme = {
  cacheKey: 'FIRE_STORM',
  defaultPokemonId: CHARIZARD_ID,
  fallbackPokemonId: 146, // Moltres
  mistPalettes: [
    { hi: 'rgba(196, 56, 24, 0.56)', mid: 'rgba(92, 24, 16, 0.48)', edge: 'rgba(42, 14, 12, 0.0)' },
    { hi: 'rgba(255, 138, 34, 0.62)', mid: 'rgba(226, 68, 18, 0.40)', edge: 'rgba(166, 36, 12, 0.0)' },
    { hi: 'rgba(255, 246, 178, 0.72)', mid: 'rgba(255, 178, 56, 0.34)', edge: 'rgba(255, 112, 24, 0.0)' },
  ],
  bodyStops: ['rgba(255, 214, 124, ', 'rgba(255, 116, 28, ', 'rgba(132, 30, 18, ', 'rgba(255, 162, 54, '],
  bodyAlphas: [0.30, 0.46, 0.46, 0.26],
  frontBrightRibbon: 'rgba(255, 242, 172, ',
  frontSoftRibbon: 'rgba(255, 126, 32, ',
  backRibbon: 'rgba(196, 58, 22, ',
  additiveFront: true,
  haloStops: ['rgba(255, 244, 192, ', 'rgba(255, 148, 48, ', 'rgba(220, 62, 16, 0)'],
  collarStops: ['rgba(255, 228, 140, ', 'rgba(255, 112, 28, ', 'rgba(176, 34, 12, 0)'],
  shearRing: 'rgba(255, 196, 92, ',
  debrisShape: 'ember',
  debrisCount: 38,
  debrisColors: [
    'rgba(255, 246, 186, 0.96)',
    'rgba(255, 178, 52, 0.95)',
    'rgba(255, 96, 28, 0.92)',
    'rgba(255, 222, 120, 0.94)',
  ],
  spinBoost: 1.18,
  disableHalo: true,
};

export type FireStormCanvasOverlayProps = StormOverlayProps;

export function prewarmFireStormAssets(pokemonId?: number): Promise<void> {
  return prewarmConicalStormAssets(FIRE_STORM_THEME, pokemonId);
}

export const FireStormCanvasOverlay: React.FC<FireStormCanvasOverlayProps> = (props) => (
  <ConicalStormBase {...props} theme={FIRE_STORM_THEME} />
);

export default FireStormCanvasOverlay;
