import React from 'react';
import {
  ConicalStormBase,
  type ConicalStormTheme,
  type StormOverlayProps,
  prewarmConicalStormAssets,
} from './ConicalStormBase';

/** Whirlpool Vortex (#32 Water) — Deep Ocean-Blue & Seafoam-Aqua Conical Waterspout */
export const GYARADOS_ID = 130;

const WATER_STORM_THEME: ConicalStormTheme = {
  cacheKey: 'WATER_STORM',
  defaultPokemonId: GYARADOS_ID,
  fallbackPokemonId: 9, // Blastoise
  mistPalettes: [
    { hi: 'rgba(32, 118, 198, 0.56)', mid: 'rgba(12, 58, 128, 0.48)', edge: 'rgba(6, 32, 82, 0.0)' },
    { hi: 'rgba(84, 196, 246, 0.60)', mid: 'rgba(32, 138, 212, 0.38)', edge: 'rgba(18, 92, 168, 0.0)' },
    { hi: 'rgba(228, 250, 255, 0.70)', mid: 'rgba(146, 232, 252, 0.34)', edge: 'rgba(92, 202, 244, 0.0)' },
  ],
  bodyStops: ['rgba(206, 246, 255, ', 'rgba(56, 174, 238, ', 'rgba(16, 74, 152, ', 'rgba(124, 218, 250, '],
  bodyAlphas: [0.30, 0.44, 0.46, 0.24],
  frontBrightRibbon: 'rgba(232, 252, 255, ',
  frontSoftRibbon: 'rgba(72, 204, 252, ',
  backRibbon: 'rgba(28, 118, 196, ',
  additiveFront: false,
  haloStops: ['rgba(226, 252, 255, ', 'rgba(98, 214, 252, ', 'rgba(28, 134, 214, 0)'],
  collarStops: ['rgba(224, 250, 255, ', 'rgba(68, 188, 244, ', 'rgba(20, 96, 176, 0)'],
  shearRing: 'rgba(196, 244, 255, ',
  debrisShape: 'droplet',
  debrisCount: 38,
  debrisColors: [
    'rgba(224, 252, 255, 0.94)',
    'rgba(104, 218, 255, 0.92)',
    'rgba(44, 168, 242, 0.88)',
    'rgba(176, 242, 255, 0.92)',
  ],
  spinBoost: 1.12,
};

export type WaterStormCanvasOverlayProps = StormOverlayProps;

export function prewarmWaterStormAssets(pokemonId?: number): Promise<void> {
  return prewarmConicalStormAssets(WATER_STORM_THEME, pokemonId);
}

export const WaterStormCanvasOverlay: React.FC<WaterStormCanvasOverlayProps> = (props) => (
  <ConicalStormBase {...props} theme={WATER_STORM_THEME} />
);

export default WaterStormCanvasOverlay;
