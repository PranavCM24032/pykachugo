export type ElementalAttackKind =
  | 'GRASS'
  | 'FIRE'
  | 'WATER'
  | 'GROUND'
  | 'ROCK'
  | 'STONE_TOMB'
  | 'GHOST'
  | 'PIKACHU'
  | 'FAIRY'
  | 'POKEMON_BREAK'
  | 'SHADOW_BALL'
  | 'LIGHTNING'
  | 'DARK_PULSE'
  | 'WATER_PULSE'
  | 'DAZZLING_GLEAM'
  | 'HURRICANE'
  | 'SCRATCH'
  | 'BULLET_SEED'
  | 'DRACO_METEOR'
  | 'SOLAR_BEAM'
  | 'ONE_M_VOLT'
  | 'FLAMETHROWER'
  | 'GMAX_WILDFIRE'
  | 'WATER_GUN'
  | 'ICE_SHARD'
  | 'AURORA_BEAM'
  | 'SMOKESCREEN'
  | 'FAIRY_STORM'
  | 'FIRE_STORM'
  | 'ICE_STORM'
  | 'LEAF_STORM'
  | 'WATER_STORM'
  | 'SAND_ATTACK'
  | 'SAND_STORM'
  | 'SCORCHING_SANDS'
  | 'POISON_JAB';

export interface AttackOptionMeta {
  id: number;
  code: string;
  element: ElementalAttackKind;
  typeName: string;
  moveName: string;
}

export const ATTACK_OPTION_LIST: AttackOptionMeta[] = [
  { id: 1, code: '01', element: 'FIRE', typeName: 'Fire', moveName: 'Ember' },
  { id: 2, code: '02', element: 'WATER', typeName: 'Water', moveName: 'Water Bubble Attack' },
  { id: 3, code: '03', element: 'PIKACHU', typeName: 'Electric', moveName: 'Electro Ball' },
  { id: 4, code: '04', element: 'GRASS', typeName: 'Grass', moveName: 'Leaf Blade' },
  { id: 5, code: '05', element: 'GROUND', typeName: 'Ground', moveName: 'Mud-Slap' },
  { id: 6, code: '06', element: 'ROCK', typeName: 'Rock', moveName: 'Rock Smash' },
  { id: 7, code: '07', element: 'GHOST', typeName: 'Ghost', moveName: 'Shadow Claw' },
  { id: 8, code: '08', element: 'FAIRY', typeName: 'Fairy', moveName: 'Moonblast' },
  { id: 9, code: '09', element: 'POKEMON_BREAK', typeName: 'Normal', moveName: 'Tackle' },
  { id: 10, code: '10', element: 'SHADOW_BALL', typeName: 'Ghost / Psychic', moveName: 'Shadow Ball' },
  { id: 11, code: '11', element: 'LIGHTNING', typeName: 'Electric', moveName: 'Thunderbolt Strike' },
  { id: 12, code: '12', element: 'DARK_PULSE', typeName: 'Dark', moveName: 'Dark Pulse' },
  { id: 13, code: '13', element: 'WATER_PULSE', typeName: 'Water', moveName: 'Water Pulse' },
  { id: 14, code: '14', element: 'DAZZLING_GLEAM', typeName: 'Fairy', moveName: 'Dazzling Gleam' },
  { id: 15, code: '15', element: 'HURRICANE', typeName: 'Flying', moveName: 'Hurricane' },
  { id: 16, code: '16', element: 'SCRATCH', typeName: 'Normal', moveName: 'Scratch' },
  { id: 17, code: '17', element: 'BULLET_SEED', typeName: 'Grass', moveName: 'Bullet Seed' },
  { id: 18, code: '18', element: 'STONE_TOMB', typeName: 'Rock', moveName: 'Stone Tomb' },
  { id: 19, code: '19', element: 'DRACO_METEOR', typeName: 'Dragon', moveName: 'Draco Meteor' },
  { id: 20, code: '20', element: 'SOLAR_BEAM', typeName: 'Grass', moveName: 'Solar Beam' },
  { id: 21, code: '21', element: 'ONE_M_VOLT', typeName: 'Electric', moveName: '1,000,000 Volt Thunderbolt' },
  { id: 22, code: '22', element: 'FLAMETHROWER', typeName: 'Fire / Dragon', moveName: 'Flamethrower (Mega X)' },
  { id: 23, code: '23', element: 'GMAX_WILDFIRE', typeName: 'Fire (G-Max)', moveName: 'G-Max Wildfire' },
  { id: 24, code: '24', element: 'WATER_GUN', typeName: 'Water', moveName: 'Water Gun' },
  { id: 25, code: '25', element: 'ICE_SHARD', typeName: 'Ice', moveName: 'Ice Shard' },
  { id: 26, code: '26', element: 'AURORA_BEAM', typeName: 'Ice', moveName: 'Aurora Beam' },
  { id: 27, code: '27', element: 'SMOKESCREEN', typeName: 'Normal', moveName: 'Smokescreen' },
  { id: 28, code: '28', element: 'FAIRY_STORM', typeName: 'Fairy', moveName: 'Fairy Wind Storm' },
  { id: 29, code: '29', element: 'FIRE_STORM', typeName: 'Fire', moveName: 'Fire Spin Vortex' },
  { id: 30, code: '30', element: 'ICE_STORM', typeName: 'Ice', moveName: 'Blizzard Vortex' },
  { id: 31, code: '31', element: 'LEAF_STORM', typeName: 'Grass', moveName: 'Leaf Storm' },
  { id: 32, code: '32', element: 'WATER_STORM', typeName: 'Water', moveName: 'Whirlpool Vortex' },
  { id: 33, code: '33', element: 'SAND_ATTACK', typeName: 'Ground', moveName: 'Sand Attack' },
  { id: 34, code: '34', element: 'SAND_STORM', typeName: 'Ground / Rock', moveName: 'Sandstorm Vortex' },
  { id: 35, code: '35', element: 'SCORCHING_SANDS', typeName: 'Ground / Fire', moveName: 'Scorching Sands' },
  { id: 36, code: '36', element: 'POISON_JAB', typeName: 'Poison', moveName: 'Poison Jab' },
];

export const ATTACK_ELEMENT_BY_ID: Record<number, ElementalAttackKind> = ATTACK_OPTION_LIST.reduce(
  (acc, item) => {
    acc[item.id] = item.element;
    return acc;
  },
  {} as Record<number, ElementalAttackKind>
);

export const MAX_ATTACK_ID = ATTACK_OPTION_LIST.length;

export function getAttackMetaById(attackId?: number | null): AttackOptionMeta | null {
  const n = Math.floor(Number(attackId || 0));
  if (n < 1 || n > MAX_ATTACK_ID) return null;
  return ATTACK_OPTION_LIST.find((a) => a.id === n) || null;
}

export function resolveMissionElement(
  mission: string | undefined | null,
  pokemonId?: number | null,
  puzzleLevel?: number | string | null,
  attackId?: number | null
): ElementalAttackKind {
  const numericAttackId = Math.floor(Number(attackId || 0));
  if (numericAttackId >= 1 && numericAttackId <= MAX_ATTACK_ID && ATTACK_ELEMENT_BY_ID[numericAttackId]) {
    return ATTACK_ELEMENT_BY_ID[numericAttackId];
  }

  const m = String(mission || '').trim().toUpperCase();
  if (
    m.includes('WATER_STORM') ||
    m.includes('WATER STORM') ||
    m.includes('WHIRLPOOL') ||
    m.includes('WATERSPOUT') ||
    m.includes('WATER SPOUT') ||
    m.includes('GYARADOS')
  ) {
    return 'WATER_STORM';
  }
  if (
    m.includes('POISON_JAB') ||
    m.includes('POISON JAB') ||
    m.includes('POISONJAB') ||
    m.includes('CROAGUNK') ||
    m.includes('TOXICROAK') ||
    m.includes('PRIMEAPE') ||
    m.includes('POISON')
  ) {
    return 'POISON_JAB';
  }
  if (
    m.includes('SCORCHING_SANDS') ||
    m.includes('SCORCHING SANDS') ||
    m.includes('SCORCHINGSANDS') ||
    m.includes('SCORCHING') ||
    m.includes('CINDERACE')
  ) {
    return 'SCORCHING_SANDS';
  }
  if (
    m.includes('SAND_STORM') ||
    m.includes('SAND STORM') ||
    m.includes('SANDSTORM') ||
    m.includes('TYRANITAR') ||
    m.includes('HIPPOWDON')
  ) {
    return 'SAND_STORM';
  }
  if (
    m.includes('LEAF_STORM') ||
    m.includes('LEAF STORM') ||
    m.includes('LEAFSTORM') ||
    m.includes('SCEPTILE') ||
    m.includes('SERPERIOR')
  ) {
    return 'LEAF_STORM';
  }
  if (
    m.includes('ICE_STORM') ||
    m.includes('ICE STORM') ||
    m.includes('BLIZZARD')
  ) {
    return 'ICE_STORM';
  }
  if (
    m.includes('FIRE_STORM') ||
    m.includes('FIRE STORM') ||
    m.includes('FIRE_SPIN') ||
    m.includes('FIRE SPIN') ||
    m.includes('FIRESPIN')
  ) {
    return 'FIRE_STORM';
  }
  if (
    m.includes('FAIRY_STORM') ||
    m.includes('FAIRY STORM') ||
    m.includes('FAIRY_WIND') ||
    m.includes('FAIRY WIND') ||
    m.includes('SYLVEON')
  ) {
    return 'FAIRY_STORM';
  }
  if (
    m.includes('SMOKESCREEN') ||
    m.includes('SMOKE_SCREEN') ||
    m.includes('SMOKE SCREEN') ||
    m.includes('SMOKE') ||
    m.includes('SMOG') ||
    m.includes('KOFFING') ||
    m.includes('WEEZING')
  ) {
    return 'SMOKESCREEN';
  }
  if (
    m.includes('AURORA_BEAM') ||
    m.includes('AURORA BEAM') ||
    m.includes('AURORABEAM') ||
    m.includes('DEWGONG') ||
    m.includes('FROSMOTH')
  ) {
    return 'AURORA_BEAM';
  }
  if (
    m.includes('ICE_SHARD') ||
    m.includes('ICE SHARD') ||
    m.includes('ICESHARD') ||
    m.includes('GLACEON') ||
    m.includes('ARTICUNO')
  ) {
    return 'ICE_SHARD';
  }
  if (
    m.includes('WATER_GUN') ||
    m.includes('WATER GUN') ||
    m.includes('WATERGUN') ||
    m.includes('DRIZZILE')
  ) {
    return 'WATER_GUN';
  }
  if (
    m.includes('WILDFIRE') ||
    m.includes('WILD_FIRE') ||
    m.includes('WILD FIRE') ||
    m.includes('GMAX_WILDFIRE') ||
    m.includes('G-MAX WILDFIRE') ||
    m.includes('GMAX_CHARIZARD')
  ) {
    return 'GMAX_WILDFIRE';
  }
  if (
    m.includes('FLAMETHROWER') ||
    m.includes('FLAME_THROWER') ||
    m.includes('FLAME THROWER') ||
    m.includes('CHARIZARD_X') ||
    m.includes('BLUE_FLAME')
  ) {
    return 'FLAMETHROWER';
  }
  if (
    m.includes('ONE_M_VOLT') ||
    m.includes('ONEMVOLT') ||
    m.includes('MILLION') ||
    m.includes('1000000') ||
    m.includes('1,000,000')
  ) {
    return 'ONE_M_VOLT';
  }
  if (m.includes('SOLAR_BEAM') || m.includes('SOLAR BEAM') || m.includes('SOLAR')) {
    return 'SOLAR_BEAM';
  }
  if (
    m.includes('DRACO_METEOR') ||
    m.includes('DRACO METEOR') ||
    m.includes('METEOR') ||
    m.includes('DRAGON')
  ) {
    return 'DRACO_METEOR';
  }
  if (m.includes('BULLET_SEED') || m.includes('BULLET SEED') || m.includes('SEED')) {
    return 'BULLET_SEED';
  }
  if (m.includes('SCRATCH')) {
    return 'SCRATCH';
  }
  if (m.includes('HURRICANE') || m.includes('FLYING')) {
    return 'HURRICANE';
  }
  if (m.includes('DAZZLING_GLEAM') || m.includes('DAZZLING GLEAM') || m.includes('GLEAM')) {
    return 'DAZZLING_GLEAM';
  }
  if (m.includes('WATER_PULSE') || m.includes('WATER PULSE')) {
    return 'WATER_PULSE';
  }
  if (m.includes('DARK_PULSE') || m.includes('DARK PULSE') || m.includes('DARK')) {
    return 'DARK_PULSE';
  }
  if (m.includes('LIGHTNING') || m.includes('THUNDER')) {
    return 'LIGHTNING';
  }
  const numericLevel = Number(puzzleLevel);
  if (numericLevel === 3 || m.includes('L3') || m.includes('PIKACHU') || m.includes('ELECTRIC')) {
    return Number(pokemonId) === 25 ? 'PIKACHU' : 'POKEMON_BREAK';
  }
  if (m.includes('SHADOW_BALL') || m.includes('PSYCHIC') || m.includes('MEWTWO')) {
    return 'SHADOW_BALL';
  }
  if (m.includes('GRASS')) return 'GRASS';
  if (m.includes('FIRE')) return 'FIRE';
  if (m.includes('WATER_BUBBLE') || m.includes('WATER BUBBLE') || m.includes('BUBBLE') || m.includes('WATER')) {
    return 'WATER';
  }
  if (
    m.includes('SAND_ATTACK') ||
    m.includes('SAND ATTACK') ||
    m.includes('SANDATTACK') ||
    m.includes('SANDSLASH') ||
    m.includes('SANDSHREW') ||
    m.includes('PIDGEOTTO') ||
    m.includes('SAND')
  ) {
    return 'SAND_ATTACK';
  }
  if (m.includes('GROUND')) return 'GROUND';
  if (
    m.includes('STONE_TOMB') ||
    m.includes('STONE TOMB') ||
    m.includes('ROCK_TOMB') ||
    m.includes('ROCK TOMB') ||
    m.includes('TOMB')
  ) {
    return 'STONE_TOMB';
  }
  if (m.includes('ROCK')) return 'ROCK';
  if (m.includes('GHOST')) return 'GHOST';
  if (m.includes('FAIRY') || m.includes('MOONBLAST')) return 'FAIRY';
  if (m.includes('NORMAL')) return 'SCRATCH';
  return Number(pokemonId) === 25 ? 'PIKACHU' : 'POKEMON_BREAK';
}
