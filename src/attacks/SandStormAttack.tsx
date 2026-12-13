import React from 'react';
// WaterStormCanvasOverlay inherits the shared pokemonSpriteTexture orientation analysis.
import { WaterStormCanvasOverlay, prewarmWaterStormAssets, type WaterStormCanvasOverlayProps } from './WaterStormAttack';

export type SandStormCanvasOverlayProps = WaterStormCanvasOverlayProps;
export const prewarmSandStormAssets = (pokemonId?: number) => prewarmWaterStormAssets(pokemonId);
export const SandStormCanvasOverlay: React.FC<SandStormCanvasOverlayProps> = (props) => (
  <WaterStormCanvasOverlay {...props} />
);
export default SandStormCanvasOverlay;
