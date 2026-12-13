import React from 'react';
// FireStormCanvasOverlay inherits the shared pokemonSpriteTexture orientation analysis.
import { FireStormCanvasOverlay, prewarmFireStormAssets, type FireStormCanvasOverlayProps } from './FireStormAttack';

export type ScorchingSandsCanvasOverlayProps = FireStormCanvasOverlayProps;
export const prewarmScorchingSandsAssets = prewarmFireStormAssets;
export const ScorchingSandsCanvasOverlay: React.FC<ScorchingSandsCanvasOverlayProps> = (props) => (
  <FireStormCanvasOverlay {...props} />
);
export default ScorchingSandsCanvasOverlay;
