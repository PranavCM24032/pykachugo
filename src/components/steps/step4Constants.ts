export type RevealBeat = 'drop1' | 'drop2' | 'open' | 'exit' | 'emerge';

// Closed-form timings keep the impact and single rebound frame-rate independent.
export const BALL_DROP_HEIGHT = 2.85;
export const BALL_GRAVITY = 9.81;
export const BALL_RESTITUTION = 0.42;
export const BALL_DROP_1_S = Math.sqrt((2 * BALL_DROP_HEIGHT) / BALL_GRAVITY);
export const BALL_BOUNCE_VELOCITY = BALL_GRAVITY * BALL_DROP_1_S * BALL_RESTITUTION;
export const BALL_DROP_2_S = BALL_DROP_1_S + (2 * BALL_BOUNCE_VELOCITY) / BALL_GRAVITY;
export const BALL_REVEAL_BEAT_S = 1.6;
