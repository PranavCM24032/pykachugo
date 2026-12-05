export type SoundName =
  | 'click'
  | 'ok'
  | 'cancel'
  | 'toggle'
  | 'keystroke'
  | 'scanFound'
  | 'materialize'
  | 'success'
  | 'error'
  | 'victory'
  | 'scanStart'
  | 'penaltyReset'
  | 'hintStart'
  | 'hintReveal'
  | 'submit'
  | 'powerUp'
  | 'victoryLong'
  | 'hologram'
  | 'pokeballDrop'
  | 'pokeballOpen'
  | 'pokemonBounce'
  | 'pokemonHop'
  | 'finalCelebration'
  | 'penalty'
  | 'penaltyComplete'
  | string;

const CATCH_FEMALE_VOICE_NAMES = [
  'female', 'zira', 'susan', 'hazel', 'catherine', 'linda', 'heera',
  'victoria', 'samantha', 'karen', 'moira', 'fiona', 'tessa', 'stephanie',
  'alva', 'ayanda', 'agnes', 'allison', 'ava', 'helena', 'jennifer', 'kathy',
  'siri', 'cortana', 'sonia', 'aria', 'jenny', 'hoda', 'martha', 'nicky',
  'libby', 'sara', 'natasha', 'xiaoxiao', 'ting-ting', 'yuna', 'zhiyu',
  'google us english', 'google uk english female', 'joanna', 'amy', 'emma', 'michelle',
  'swara', 'lekha', 'kalpana', 'neerja', 'aditi', 'kajal', 'ananya',
  'claire', 'serena', 'kate', 'veena', 'monica', 'laura', 'anna', 'nora',
  'maisie', 'abbie', 'bella', 'sonia', 'hollie', 'charlotte', 'clara',
];

const CATCH_MALE_VOICE_NAMES = [
  'male', 'google uk english male', 'david', 'mark', 'guy', 'george', 'james', 'daniel', 'richard',
  'fred', 'liam', 'thomas', 'ravi', 'prabhat', 'rishi',
  'brian', 'andrew', 'eddie', 'matthew', 'steven', 'paul', 'peter', 'sean',
  'lee', 'aaron', 'charles', 'william', 'alex', 'oliver', 'ryan', 'tom',
  'chris', 'christopher', 'eric', 'steffan', 'davis', 'tony', 'jason', 'brandon', 'jacob',
  'arthur', 'bruce', 'gordon', 'henry', 'roger', 'yannick', 'malcolm', 'jamie', 'evan', 'nathan',
  'reed', 'rocko', 'eddy', 'grandpa', 'ralph', 'junior',
];

const CATCH_FEMALE_VETO = -10000;
const CATCH_VOICE_STORE_KEY = 'pykachu.catchVoice.v3';
const CELEBRATION_TOTAL_SECONDS = 15;
const CELEBRATION_LEAD = 0.08;
const CELEBRATION_FADE_IN = 0.25;
const CELEBRATION_AUDIO_URL = '/assets/sound.mp3';
const BGM_URL = 'https://play.pokemonshowdown.com/audio/music/battle-trainer.mp3';

let audioContext: AudioContext | null = null;
let isMutedState = false;
let soundEnabled = true;
let audioInitialized = false;
let lastUiSoundKey = '';
let lastUiSoundTime = 0;

let catchVoice: SpeechSynthesisVoice | null = null;
let catchVoiceChecked = false;
let catchVoiceIsMale = false;
let catchSpeakTimer: ReturnType<typeof setTimeout> | null = null;
let catchRevealTimer: ReturnType<typeof setTimeout> | null = null;
let speechUnlocked = false;

const celebrationNoiseBuffers = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>();
let celebrationAudioBuffer: AudioBuffer | null = null;
let celebrationAudioPromise: Promise<AudioBuffer | null> | null = null;
let celebrationAudioFailed = false;
let celebrationAudioEl: HTMLAudioElement | null = null;
let celebrationRenderedBuffer: AudioBuffer | null = null;
let celebrationRenderPromise: Promise<AudioBuffer | null> | null = null;

let bgMusicEl: HTMLAudioElement | null = null;
let bgMusicPausedByLockdown = false;
let bgMusicDesiredActive = false;
let synthBgmTimer: ReturnType<typeof setInterval> | null = null;
let synthBgmStep = 0;

function scoreCatchVoice(v: SpeechSynthesisVoice): number {
  const name = (v.name || '').toLowerCase();
  const lang = (v.lang || '').toLowerCase();
  if (CATCH_FEMALE_VOICE_NAMES.some((k) => name.includes(k))) return CATCH_FEMALE_VETO;

  let score = 0;
  if (name.includes('male')) score += 600;
  if (CATCH_MALE_VOICE_NAMES.some((k) => name.includes(k))) score += 350;
  if (/^en[-_]?/i.test(lang)) score += 40;
  if (/^en[-_]us/i.test(lang)) score += 12;
  else if (/^en[-_]gb/i.test(lang)) score += 10;
  else if (/^en[-_](au|ca|in)/i.test(lang)) score += 6;
  if (name.includes('natural')) score += 20;
  if (name.includes('google')) score += 12;
  if (v.localService) score += 4;
  if (/espeak|-x-[a-z]+#/.test(name)) score -= 80;
  return score;
}

function isMaleLabelledVoice(v: SpeechSynthesisVoice | null): boolean {
  const name = (v?.name || '').toLowerCase();
  if (CATCH_FEMALE_VOICE_NAMES.some((k) => name.includes(k))) return false;
  return name.includes('male') || CATCH_MALE_VOICE_NAMES.some((k) => name.includes(k));
}

function readStoredCatchVoiceName(): string {
  try {
    return window.localStorage.getItem(CATCH_VOICE_STORE_KEY) || '';
  } catch {
    return '';
  }
}

function storeCatchVoiceName(voice: SpeechSynthesisVoice | null): void {
  try {
    if (voice && voice.name) window.localStorage.setItem(CATCH_VOICE_STORE_KEY, voice.name);
  } catch {
    // ignore private mode
  }
}

function pickCatchVoice(
  voices: SpeechSynthesisVoice[]
): { voice: SpeechSynthesisVoice | null; isMale: boolean } | null {
  if (!voices || !voices.length) return null;
  const english = voices.filter((v) => /^en([-_]|$)/i.test(v.lang || ''));
  const pool = english.length ? english : voices;

  const stored = readStoredCatchVoiceName().toLowerCase();
  if (stored) {
    const remembered = pool.find((v) => (v.name || '').toLowerCase() === stored && !CATCH_FEMALE_VOICE_NAMES.some((k) => stored.includes(k)));
    if (remembered) {
      return {
        voice: remembered,
        isMale: isMaleLabelledVoice(remembered),
      };
    }
  }

  const ranked = pool
    .map((v, i) => ({ v, i, s: scoreCatchVoice(v) }))
    .filter((e) => e.s !== CATCH_FEMALE_VETO)
    .sort((a, b) => b.s - a.s || a.i - b.i);

  if (ranked.length) {
    const voice = ranked[0].v;
    return {
      voice,
      isMale: isMaleLabelledVoice(voice),
    };
  }

  const fallback = pool[0] || null;
  return { voice: fallback, isMale: isMaleLabelledVoice(fallback) };
}

function refreshCatchVoice(): void {
  if (typeof window === 'undefined' || !window.speechSynthesis) return;
  const voices = window.speechSynthesis.getVoices();
  if (!voices || !voices.length) return;

  const picked = pickCatchVoice(voices);
  if (!picked) return;

  catchVoice = picked.voice;
  catchVoiceIsMale = picked.isMale;
  catchVoiceChecked = !!catchVoice;

  if (catchVoice && catchVoiceIsMale) {
    storeCatchVoiceName(catchVoice);
  } else if (readStoredCatchVoiceName()) {
    try {
      window.localStorage.removeItem(CATCH_VOICE_STORE_KEY);
    } catch {
      // ignore
    }
  }
}

function playWhosThatPokemonMysterySting(): void {
  if (!soundEnabled || isMutedState || !audioContext) return;
  try {
    if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
    const ctx = audioContext;
    const now = ctx.currentTime;

    const master = ctx.createGain();
    master.gain.setValueAtTime(0.0001, now);
    master.gain.exponentialRampToValueAtTime(0.18, now + 0.02);
    master.gain.setValueAtTime(0.18, now + 0.72);
    master.gain.exponentialRampToValueAtTime(0.0001, now + 1.05);

    // Classic 90s TV broadcast warmth
    const tv = ctx.createBiquadFilter();
    tv.type = 'bandpass';
    tv.frequency.value = 1450;
    tv.Q.value = 0.75;
    tv.connect(master);
    master.connect(ctx.destination);

    // Snappy brass stab helper (detuned sawtooth pair + punchy lowpass)
    const brassHit = (freq: number, at: number, dur: number, level: number) => {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(1100, at);
      lp.frequency.exponentialRampToValueAtTime(3200, at + 0.045);
      lp.frequency.exponentialRampToValueAtTime(1600, at + dur);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(level, at + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur);

      const o1 = ctx.createOscillator();
      const o2 = ctx.createOscillator();
      o1.type = 'sawtooth';
      o2.type = 'square';
      o1.frequency.value = freq;
      o2.frequency.value = freq * 1.005;
      o1.connect(lp);
      o2.connect(lp);
      lp.connect(g);
      g.connect(tv);
      o1.start(at);
      o2.start(at);
      o1.stop(at + dur + 0.02);
      o2.stop(at + dur + 0.02);
    };

    // Punchy "Who's That Pokémon?" / "Kaun Hai Yeh Pokémon?" motif:
    // Ba-da-da-DUM! (D4 -> E4 -> F#4 -> A4!)
    brassHit(293.66, now, 0.11, 0.28);
    brassHit(329.63, now + 0.12, 0.11, 0.28);
    brassHit(369.99, now + 0.24, 0.12, 0.32);
    brassHit(440.0, now + 0.39, 0.38, 0.42);
    brassHit(587.33, now + 0.39, 0.38, 0.24);

    // Snare + bass punch under the sting
    const nLen = 0.12;
    const nBuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * nLen), ctx.sampleRate);
    const nd = nBuf.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;

    [0, 0.39].forEach((offset, idx) => {
      const src = ctx.createBufferSource();
      src.buffer = nBuf;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 1800;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(idx === 1 ? 0.22 : 0.14, now + offset);
      ng.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.11);
      src.connect(hp);
      hp.connect(ng);
      ng.connect(tv);
      src.start(now + offset);
    });
  } catch (e) {
    console.warn('Mystery sting failed:', e);
  }
}

function playPokemonRevealFanfare(): void {
  if (!soundEnabled || isMutedState || !audioContext) return;
  try {
    if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
    const ctx = audioContext;
    const now = ctx.currentTime;

    const master = ctx.createGain();
    master.gain.setValueAtTime(0.0001, now);
    master.gain.exponentialRampToValueAtTime(0.2, now + 0.02);
    master.gain.setValueAtTime(0.18, now + 0.85);
    master.gain.exponentialRampToValueAtTime(0.0001, now + 1.45);

    const tv = ctx.createBiquadFilter();
    tv.type = 'bandpass';
    tv.frequency.value = 1550;
    tv.Q.value = 0.8;
    tv.connect(master);
    master.connect(ctx.destination);

    // Triumphant "It's [Pokemon]! / Yeh Hai [Pokemon]!" brass resolve (D5 -> G5!)
    const hitNote = (freq: number, at: number, dur: number, level: number, type: OscillatorType = 'sawtooth') => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(level, at + 0.014);
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      osc.connect(g);
      g.connect(tv);
      osc.start(at);
      osc.stop(at + dur + 0.02);
    };

    hitNote(587.33, now, 0.12, 0.25);
    hitNote(659.25, now + 0.12, 0.12, 0.26);
    // Final bright major triumph chord
    [783.99, 987.77, 1174.66, 1567.98].forEach((freq, idx) => {
      hitNote(freq, now + 0.25, 0.65, idx === 0 ? 0.28 : 0.18, idx % 2 === 0 ? 'sawtooth' : 'triangle');
    });

    // Sparkle cascade on reveal
    [1318.51, 1567.98, 1975.53, 2349.32, 2637.02].forEach((freq, idx) => {
      hitNote(freq, now + 0.28 + idx * 0.075, 0.22, 0.08, 'sine');
    });
  } catch (e) {
    console.warn('Reveal fanfare failed:', e);
  }
}

function unlockCatchVoice(): void {
  if (typeof window === 'undefined' || !window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
  if (speechUnlocked) return;
  speechUnlocked = true;
  try {
    const warm = new SpeechSynthesisUtterance(' ');
    warm.volume = 0;
    window.speechSynthesis.speak(warm);
  } catch {
    // ignore
  }
}

let catchVoiceCleanup: (() => void) | null = null;

export function clearPendingCatchSpeech(): void {
  if (catchVoiceCleanup) {
    const cleanup = catchVoiceCleanup;
    catchVoiceCleanup = null;
    cleanup();
  }
  if (catchSpeakTimer) {
    clearTimeout(catchSpeakTimer);
    catchSpeakTimer = null;
  }
  if (catchRevealTimer) {
    clearTimeout(catchRevealTimer);
    catchRevealTimer = null;
  }
}

export function stopCatchVoice(): void {
  clearPendingCatchSpeech();
  if (typeof window !== 'undefined' && window.speechSynthesis) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
}

function formatPokemonSpeechName(raw: string): string {
  if (!raw) return 'one';
  const cleaned = String(raw).trim().replace(/[-_]+/g, ' ');
  return cleaned
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

export function speakCatch(pokemonName: string, announce = true): void {
  if (!soundEnabled || isMutedState) return;
  clearPendingCatchSpeech();

  // Stage 1: "Who's That Pokémon?" / "Kaun Hai Yeh Pokémon?" mystery brass TV sting (at silhouette)
  playWhosThatPokemonMysterySting();

  const name = String(pokemonName || '').trim();
  const line = name ? formatPokemonSpeechName(name) : 'Pikachu';

  if (!announce || typeof window === 'undefined' || !window.speechSynthesis || !window.SpeechSynthesisUtterance) {
    // Still play Stage 2 reveal brass fanfare when the full-color Pokémon emerges
    catchRevealTimer = setTimeout(() => {
      playPokemonRevealFanfare();
    }, 980);
    return;
  }

  const scheduleRevealAnnouncement = () => {
    const triggerReveal = () => {
      catchRevealTimer = null;
      playPokemonRevealFanfare();
      if (!soundEnabled || isMutedState) return;
      try {
        const synth = window.speechSynthesis;
        if (synth.paused) {
          try {
            synth.resume();
          } catch {
            // ignore
          }
        }
        const pitchVal = catchVoiceIsMale ? 0.92 : 0.6;
        const rateVal = catchVoiceIsMale ? 1.08 : 1.04;
        const langTag =
          catchVoice && /^en/i.test(catchVoice.lang || '') ? catchVoice.lang : 'en-US';

        const utter = new SpeechSynthesisUtterance(`Gotcha! You caught ${line}!`);
        if (catchVoice) utter.voice = catchVoice;
        utter.lang = langTag;
        utter.pitch = pitchVal;
        utter.rate = rateVal;
        utter.volume = 1.0;
        synth.speak(utter);
      } catch (e) {
        console.warn('Catch announcement failed:', e);
      }
    };

    // Wait ~950ms for the "Who's That Pokémon?" mystery brass sting to finish on the silhouette,
    // then hit the reveal fanfare + "Gotcha! You caught <Pokemon>!" as the Pokémon emerges in color
    catchRevealTimer = setTimeout(triggerReveal, 950);
  };

  refreshCatchVoice();

  if (!catchVoice) {
    let scheduled = false;
    let voiceWaitTimer: ReturnType<typeof setTimeout> | null = null;
    const cleanupVoiceWait = () => {
      if (voiceWaitTimer) {
        clearTimeout(voiceWaitTimer);
        voiceWaitTimer = null;
      }
      if (typeof window.speechSynthesis.removeEventListener === 'function') {
        window.speechSynthesis.removeEventListener('voiceschanged', once);
      }
    };
    const once = () => {
      if (scheduled) return;
      scheduled = true;
      if (catchVoiceCleanup === cleanupVoiceWait) catchVoiceCleanup = null;
      cleanupVoiceWait();
      refreshCatchVoice();
      scheduleRevealAnnouncement();
    };
    catchVoiceCleanup = cleanupVoiceWait;
    voiceWaitTimer = setTimeout(once, 400);
    catchSpeakTimer = voiceWaitTimer;
    if (typeof window.speechSynthesis.addEventListener === 'function') {
      window.speechSynthesis.addEventListener('voiceschanged', once, { once: true });
    }
  } else {
    scheduleRevealAnnouncement();
  }
}

export function initAudio(): () => void {
  if (audioInitialized) return () => {};
  audioInitialized = true;

  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    audioContext = new AudioCtx();

    if (!catchVoiceChecked) refreshCatchVoice();
    if (typeof window !== 'undefined' && window.speechSynthesis && typeof window.speechSynthesis.addEventListener === 'function') {
      window.speechSynthesis.addEventListener('voiceschanged', refreshCatchVoice);
    }

    const unlockAudio = () => {
      if (audioContext && audioContext.state === 'suspended') {
        audioContext.resume().catch(() => {});
      }
      unlockCatchVoice();
    };

    document.addEventListener('pointerdown', unlockAudio, { passive: true });
    document.addEventListener('touchstart', unlockAudio, { passive: true });
    document.addEventListener('keydown', unlockAudio, { passive: true });

    return () => {
      document.removeEventListener('pointerdown', unlockAudio);
      document.removeEventListener('touchstart', unlockAudio);
      document.removeEventListener('keydown', unlockAudio);
      if (typeof window !== 'undefined' && window.speechSynthesis && typeof window.speechSynthesis.removeEventListener === 'function') {
        window.speechSynthesis.removeEventListener('voiceschanged', refreshCatchVoice);
      }
    };
  } catch (e) {
    console.warn('Web Audio API not supported:', e);
    soundEnabled = false;
    return () => {};
  }
}

function noiseCache(ctx: BaseAudioContext): Map<string, AudioBuffer> {
  let cache = celebrationNoiseBuffers.get(ctx);
  if (!cache) {
    cache = new Map();
    celebrationNoiseBuffers.set(ctx, cache);
  }
  return cache;
}

function getCelebrationNoiseBuffer(ctx: BaseAudioContext, seconds: number, tag: string): AudioBuffer {
  const cache = noiseCache(ctx);
  const key = `${tag}:${seconds}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  cache.set(key, buf);
  return buf;
}

function buildClapBuffer(ctx: BaseAudioContext): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.max(1, Math.floor(sr * 0.035));
  const buf = ctx.createBuffer(1, len, sr);
  const d = buf.getChannelData(0);
  const fc = 2100;
  const f = 2 * Math.sin((Math.PI * fc) / sr);
  const damp = 1.1;
  let low = 0;
  let band = 0;
  for (let i = 0; i < len; i++) {
    const x = Math.random() * 2 - 1;
    const high = x - low - damp * band;
    band += f * high;
    low += f * band;
    const t = i / len;
    const env = t < 0.03 ? t / 0.03 : Math.pow(1 - (t - 0.03) / 0.97, 2.6);
    d[i] = band * env;
  }
  return buf;
}

function getCelebrationClap(ctx: BaseAudioContext): AudioBuffer {
  const cache = noiseCache(ctx);
  const key = 'clap:2100:35ms';
  const hit = cache.get(key);
  if (hit) return hit;
  const buf = buildClapBuffer(ctx);
  cache.set(key, buf);
  return buf;
}

function loadCelebrationAudio(): Promise<AudioBuffer | null> {
  if (celebrationAudioPromise) return celebrationAudioPromise;
  if (!audioContext) return Promise.resolve(null);
  const ctx = audioContext;
  celebrationAudioPromise = fetch(CELEBRATION_AUDIO_URL)
    .then((res) => {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.arrayBuffer();
    })
    .then((data) => ctx.decodeAudioData(data))
    .then((buf) => {
      celebrationAudioBuffer = buf;
      celebrationAudioFailed = false;
      return buf;
    })
    .catch((err) => {
      console.warn('Celebration track failed to load; using synth cue:', err);
      celebrationAudioFailed = true;
      celebrationAudioPromise = null;
      return null;
    });
  return celebrationAudioPromise;
}

function scheduleFinalCelebrationSting(ctx: BaseAudioContext, startTime: number, volume: number): void {
  const master = ctx.createGain();
  master.gain.value = Math.max(0, Math.min(1, volume ?? 1));
  master.connect(ctx.destination);

  const t0 = startTime + 0.02;
  master.gain.setValueAtTime(1, t0);
  master.gain.setValueAtTime(1, t0 + 13.6);
  master.gain.linearRampToValueAtTime(0, t0 + CELEBRATION_TOTAL_SECONDS);

  const cannonPop = (at: number, level: number) => {
    const crack = ctx.createBufferSource();
    crack.buffer = getCelebrationNoiseBuffer(ctx, 0.3, 'crack');
    const crackHp = ctx.createBiquadFilter();
    crackHp.type = 'highpass';
    crackHp.frequency.value = 1800;
    const crackG = ctx.createGain();
    crackG.gain.setValueAtTime(0.0001, at);
    crackG.gain.exponentialRampToValueAtTime(0.5 * level, at + 0.004);
    crackG.gain.exponentialRampToValueAtTime(0.001, at + 0.14);
    crack.connect(crackHp);
    crackHp.connect(crackG);
    crackG.connect(master);
    crack.start(at);
    crack.stop(at + 0.2);

    const pop = ctx.createOscillator();
    const popG = ctx.createGain();
    pop.type = 'sine';
    pop.frequency.setValueAtTime(190, at);
    pop.frequency.exponentialRampToValueAtTime(52, at + 0.18);
    popG.gain.setValueAtTime(0.0001, at);
    popG.gain.exponentialRampToValueAtTime(0.42 * level, at + 0.006);
    popG.gain.exponentialRampToValueAtTime(0.001, at + 0.22);
    pop.connect(popG);
    popG.connect(master);
    pop.start(at);
    pop.stop(at + 0.24);
  };
  cannonPop(t0, 1);
  cannonPop(t0 + 0.4, 0.42);
  cannonPop(t0 + 0.8, 0.46);
  cannonPop(t0 + 1.2, 0.62);

  const crowdSwell = (startAt: number, peakAt: number, holdUntil: number, endAt: number, peak: number) => {
    const cheerG = ctx.createGain();
    cheerG.gain.setValueAtTime(0.0001, startAt);
    cheerG.gain.exponentialRampToValueAtTime(peak, peakAt);
    cheerG.gain.setValueAtTime(peak, holdUntil);
    cheerG.gain.exponentialRampToValueAtTime(0.001, endAt);
    cheerG.connect(master);

    const cheerLfo = ctx.createOscillator();
    const cheerLfoG = ctx.createGain();
    cheerLfo.type = 'sine';
    cheerLfo.frequency.value = 5.5;
    cheerLfoG.gain.value = 0.09;
    cheerLfo.connect(cheerLfoG);
    cheerLfo.start(startAt);
    cheerLfo.stop(endAt + 0.1);

    [
      [420, 1.0, 0.9],
      [1050, 0.85, 0.6],
      [2400, 1.4, 0.32],
    ].forEach(([fc, q, lvl], i) => {
      const src = ctx.createBufferSource();
      src.buffer = getCelebrationNoiseBuffer(ctx, Math.ceil(endAt - startAt + 0.4), 'crowd');
      src.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = fc;
      bp.Q.value = q;
      const g = ctx.createGain();
      g.gain.value = lvl;
      src.connect(bp);
      bp.connect(g);
      g.connect(cheerG);
      if (i === 1) cheerLfoG.connect(g.gain);
      src.start(startAt + i * 0.013);
      src.stop(endAt + 0.1);
    });
  };
  crowdSwell(t0 + 0.05, t0 + 0.6, t0 + 1.3, t0 + 2.6, 0.3);
  crowdSwell(t0 + 13.35, t0 + 13.6, t0 + 13.9, t0 + 14.9, 0.26);

  const clapBuf = getCelebrationClap(ctx);
  const applauseG = ctx.createGain();
  applauseG.gain.value = 0.9;
  applauseG.connect(master);

  const clapBuses: GainNode[] = [];
  for (let i = 0; i < 8; i++) {
    const bus = ctx.createGain();
    bus.gain.value = 0.22 + i * 0.11;
    bus.connect(applauseG);
    clapBuses.push(bus);
  }

  let grain = 0;
  let cursor = t0 + 0.15;
  const applauseEnd = t0 + 14.2;
  while (cursor < applauseEnd) {
    const progress = (cursor - t0) / 14.2;
    const finale = cursor > t0 + 12.6;
    const gap = finale ? 0.022 : 0.012 + progress * 0.075;
    cursor += gap + Math.random() * 0.03;
    const src = ctx.createBufferSource();
    src.buffer = clapBuf;
    src.playbackRate.value = 0.85 + Math.random() * 0.45;
    src.connect(clapBuses[grain % clapBuses.length]);
    src.start(cursor);
    grain++;
  }

  const fanfare: Array<[number, number, number]> = [
    [523.25, 0.2, 0.3], [523.25, 0.5, 0.16], [523.25, 0.66, 0.16],
    [783.99, 0.82, 0.42], [659.25, 1.24, 0.3], [783.99, 1.54, 0.3],
    [1046.5, 1.84, 1.3],
    [880.0, 3.3, 0.34], [783.99, 3.64, 0.3], [659.25, 3.94, 0.3],
    [587.33, 4.24, 0.46], [659.25, 4.7, 0.3], [783.99, 5.0, 0.7],
    [1046.5, 5.85, 0.34], [987.77, 6.19, 0.26], [1046.5, 6.45, 0.34],
    [880.0, 6.79, 0.3], [783.99, 7.09, 0.3], [1046.5, 7.39, 0.9],
    [880.0, 8.6, 0.34], [1046.5, 8.94, 0.3], [1174.66, 9.24, 0.3],
    [1318.51, 9.54, 0.4], [1174.66, 10.14, 0.26], [1318.51, 10.4, 0.26],
    [1396.91, 10.66, 0.34], [1318.51, 11.14, 0.3], [1046.5, 11.44, 0.3],
    [1174.66, 11.74, 0.3], [1318.51, 12.04, 0.66], [1567.98, 12.84, 0.62],
    [1318.51, 13.5, 1.45],
  ];

  const brassG = ctx.createGain();
  brassG.gain.value = 0.34;
  brassG.connect(master);

  const playBrassNote = (freq: number, at: number, dur: number, level: number) => {
    const g = ctx.createGain();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(900, at);
    lp.frequency.linearRampToValueAtTime(2400, at + 0.09);
    lp.frequency.linearRampToValueAtTime(1500, at + dur);
    lp.Q.value = 1.1;

    const a = ctx.createOscillator();
    const b = ctx.createOscillator();
    a.type = 'sawtooth';
    b.type = 'sawtooth';
    a.frequency.value = freq;
    b.frequency.value = freq * 1.006;

    if (dur >= 0.6) {
      const vib = ctx.createOscillator();
      const vibG = ctx.createGain();
      vib.type = 'sine';
      vib.frequency.value = 5.2;
      vibG.gain.setValueAtTime(0, at);
      vibG.gain.linearRampToValueAtTime(freq * 0.006, at + Math.min(0.35, dur * 0.5));
      vib.connect(vibG);
      vibG.connect(a.frequency);
      vibG.connect(b.frequency);
      vib.start(at);
      vib.stop(at + dur + 0.05);
    }

    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(level, at + 0.035);
    g.gain.exponentialRampToValueAtTime(level * 0.72, at + Math.min(0.22, dur * 0.6));
    g.gain.setValueAtTime(level * 0.72, at + dur - 0.09);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);

    a.connect(lp);
    b.connect(lp);
    lp.connect(g);
    g.connect(brassG);
    a.start(at);
    b.start(at);
    a.stop(at + dur + 0.02);
    b.stop(at + dur + 0.02);
  };

  fanfare.forEach(([f, at, dur]) => playBrassNote(f, t0 + at, dur, 0.5));
  [
    [261.63, 0.26],
    [659.25, 0.3],
    [783.99, 0.28],
    [1046.5, 0.24],
    [1318.51, 0.18],
  ].forEach(([f, lvl]) => playBrassNote(f, t0 + 13.5, 1.45, lvl));

  const tone = ctx.createBiquadFilter();
  tone.type = 'lowpass';
  tone.frequency.value = 4800;
  tone.Q.value = 0.4;
  const toneG = ctx.createGain();
  toneG.gain.value = 0.62;
  tone.connect(toneG);
  toneG.connect(master);

  const pluck = (freq: number, at: number, level: number, decay: number) => {
    const burst = ctx.createBufferSource();
    burst.buffer = getCelebrationNoiseBuffer(ctx, 0.02, 'pick');
    const delay = ctx.createDelay(0.05);
    delay.delayTime.value = 1 / freq;
    const damp = ctx.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.setValueAtTime(Math.min(5200, freq * 11), at);
    damp.frequency.exponentialRampToValueAtTime(Math.max(420, freq * 3), at + decay);
    const fb = ctx.createGain();
    fb.gain.setValueAtTime(0.965, at);
    fb.gain.exponentialRampToValueAtTime(0.001, at + decay);
    const out = ctx.createGain();
    out.gain.value = level;
    burst.connect(delay);
    delay.connect(damp);
    damp.connect(fb);
    fb.connect(delay);
    delay.connect(out);
    out.connect(tone);
    burst.start(at);
    burst.stop(at + 0.02);
  };

  const strum = (freqs: number[], at: number, level: number, decay: number) => {
    freqs.forEach((f, i) => pluck(f, at + i * 0.014, level, decay));
  };

  strum([130.81, 196.0, 261.63], t0, 0.15, 1.6);
  pluck(196.0, t0 + 0.4, 0.12, 1.1);
  pluck(261.63, t0 + 0.8, 0.12, 1.1);
  strum([329.63, 392.0], t0 + 1.2, 0.16, 1.2);
  const arp = [261.63, 329.63, 392.0, 523.25];
  let arpStep = 0;
  for (let s = 1.5; s <= 9; s += 1.5) pluck(arp[arpStep++ % arp.length], t0 + s, 0.09, 1.0);
  const run = [261.63, 293.66, 329.63, 349.23, 392.0, 440.0, 493.88, 523.25];
  run.forEach((f, i) => pluck(f, t0 + 5.85 + i * 0.12, 0.1 + i * 0.02, 0.9));
  run.forEach((f, i) => pluck(f, t0 + 12.84 + i * 0.12, 0.11 + i * 0.022, 0.9));
  strum([130.81, 164.81, 196.0, 261.63, 329.63, 392.0], t0 + 13.5, 0.11, 1.8);

  const cymbal = (startAt: number, peakAt: number, peak: number, decayEnd: number) => {
    const cym = ctx.createBufferSource();
    cym.buffer = getCelebrationNoiseBuffer(ctx, Math.ceil(decayEnd - startAt + 0.2), 'cymbal');
    const cymHp = ctx.createBiquadFilter();
    cymHp.type = 'highpass';
    cymHp.frequency.value = 5200;
    const cymG = ctx.createGain();
    cymG.gain.setValueAtTime(0.0001, startAt);
    cymG.gain.exponentialRampToValueAtTime(peak, peakAt);
    cymG.gain.exponentialRampToValueAtTime(0.001, decayEnd);
    cym.connect(cymHp);
    cymHp.connect(cymG);
    cymG.connect(master);
    cym.start(startAt);
    cym.stop(decayEnd + 0.1);
  };
  cymbal(t0 + 1.2, t0 + 1.3, 0.07, t0 + 3.2);
  cymbal(t0 + 13.35, t0 + 13.5, 0.16, t0 + CELEBRATION_TOTAL_SECONDS);
}

function renderCelebrationBuffer(): Promise<AudioBuffer | null> {
  if (celebrationRenderPromise) return celebrationRenderPromise;
  const OfflineCtor =
    window.OfflineAudioContext ||
    (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
  if (!OfflineCtor || !audioContext) {
    celebrationRenderPromise = Promise.resolve(null);
    return celebrationRenderPromise;
  }
  try {
    const sampleRate = audioContext.sampleRate || 44100;
    const length = Math.ceil(sampleRate * (CELEBRATION_TOTAL_SECONDS + 0.1));
    const offline = new OfflineCtor(1, length, sampleRate);
    scheduleFinalCelebrationSting(offline, 0, 1);
    celebrationRenderPromise = offline
      .startRendering()
      .then((buf) => {
        celebrationRenderedBuffer = buf;
        return buf;
      })
      .catch(() => null);
  } catch {
    celebrationRenderPromise = Promise.resolve(null);
  }
  return celebrationRenderPromise;
}

export function prewarmCelebrationAudio(): void {
  if (!soundEnabled || !audioContext) return;
  try {
    void loadCelebrationAudio().then((buf) => {
      if (!buf) {
        getCelebrationClap(audioContext!);
        getCelebrationNoiseBuffer(audioContext!, 0.3, 'crack');
        getCelebrationNoiseBuffer(audioContext!, 0.02, 'pick');
        getCelebrationNoiseBuffer(audioContext!, 3, 'crowd');
        getCelebrationNoiseBuffer(audioContext!, 2, 'crowd');
        getCelebrationNoiseBuffer(audioContext!, 3, 'cymbal');
        getCelebrationNoiseBuffer(audioContext!, 2, 'cymbal');
        void renderCelebrationBuffer();
      }
    });
  } catch {
    // skip
  }
}

export function getAudioContextTime(): number | null {
  return audioContext ? audioContext.currentTime : null;
}

export function isAudioClockRunning(): boolean {
  return Boolean(audioContext && audioContext.state === 'running');
}

export function getCelebrationDuration(): number | null {
  if (celebrationAudioBuffer) return celebrationAudioBuffer.duration;
  if (celebrationRenderedBuffer) return CELEBRATION_TOTAL_SECONDS;
  return null;
}

function playCelebrationBuffer(buf: AudioBuffer, startTime: number, volume: number): void {
  if (!audioContext) return;
  const src = audioContext.createBufferSource();
  src.buffer = buf;
  const g = audioContext.createGain();
  const vol = Math.max(0, Math.min(1, volume));
  g.gain.setValueAtTime(0, startTime);
  g.gain.linearRampToValueAtTime(vol, startTime + CELEBRATION_FADE_IN);
  src.connect(g);
  g.connect(audioContext.destination);
  src.start(startTime);
}

function startCelebrationAudioElement(volume: number): boolean {
  try {
    if (!celebrationAudioEl) {
      celebrationAudioEl = new Audio(CELEBRATION_AUDIO_URL);
      celebrationAudioEl.preload = 'auto';
    }
    const el = celebrationAudioEl;
    el.volume = Math.max(0, Math.min(1, volume));
    try {
      el.currentTime = 0;
    } catch {
      // ignore
    }
    const played = el.play();
    if (played && typeof played.catch === 'function') {
      played.catch(() => {
        if (!audioContext) return;
        try {
          const t = audioContext.currentTime + CELEBRATION_LEAD;
          if (celebrationRenderedBuffer) {
            playCelebrationBuffer(celebrationRenderedBuffer, t, volume);
          } else {
            scheduleFinalCelebrationSting(audioContext, t, volume);
          }
        } catch {
          // ignore
        }
      });
    }
    return true;
  } catch {
    return false;
  }
}

export function playFinalCelebration(volume = 1): number | null {
  if (!soundEnabled || isMutedState || !audioContext) return null;
  try {
    if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
    const startTime = audioContext.currentTime + CELEBRATION_LEAD;

    if (celebrationAudioBuffer) {
      playCelebrationBuffer(celebrationAudioBuffer, startTime, volume);
      return startTime;
    }

    if (!celebrationAudioFailed && startCelebrationAudioElement(volume)) {
      return startTime;
    }

    if (celebrationRenderedBuffer) {
      playCelebrationBuffer(celebrationRenderedBuffer, startTime, volume);
    } else {
      scheduleFinalCelebrationSting(audioContext, startTime, volume);
    }
    return startTime;
  } catch {
    return null;
  }
}

export function playSound(soundName: SoundName, volume = 0.3): void {
  if (!soundEnabled || isMutedState) return;
  if (!audioContext) initAudio();
  if (!audioContext) return;

  const safeSoundName = String(soundName || 'click');

  // Guard against accidental double triggers (e.g., pointerdown + click on the same UI action)
  if (
    safeSoundName === 'click' ||
    safeSoundName === 'ok' ||
    safeSoundName === 'cancel' ||
    safeSoundName === 'toggle' ||
    safeSoundName === 'submit'
  ) {
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (safeSoundName === lastUiSoundKey && nowMs - lastUiSoundTime < 45) {
      return;
    }
    lastUiSoundKey = safeSoundName;
    lastUiSoundTime = nowMs;
  }

  if (safeSoundName.startsWith('http') || safeSoundName.endsWith('.mp3') || safeSoundName.endsWith('.ogg')) {
    try {
      const audio = new Audio(safeSoundName);
      audio.volume = volume;
      audio.play().catch(() => {});
      return;
    } catch {
      return;
    }
  }

  try {
    if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
    const ctx = audioContext;
    const sfxMaster = ctx.createGain();
    const clampedVol = Math.max(0.02, Math.min(1, Number.isFinite(volume) ? volume : 0.3));
    sfxMaster.gain.value = Math.min(2.2, clampedVol / 0.3);
    sfxMaster.connect(ctx.destination);

    const createOsc = (freq: number, type: OscillatorType, startTime: number, duration: number, gain: number) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, startTime);
      g.gain.setValueAtTime(Math.max(0.0001, gain), startTime);
      g.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
      osc.connect(g);
      g.connect(sfxMaster);
      osc.start(startTime);
      osc.stop(startTime + duration + 0.01);
    };

    const now = ctx.currentTime;

    switch (safeSoundName) {
      case 'click': {
        // Tactile Pokédex micro-switch tap + crystal blip
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(620, now);
        osc.frequency.exponentialRampToValueAtTime(980, now + 0.032);
        g.gain.setValueAtTime(0.0001, now);
        g.gain.exponentialRampToValueAtTime(0.11, now + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.055);
        osc.connect(g);
        g.connect(sfxMaster);
        osc.start(now);
        osc.stop(now + 0.065);
        createOsc(1320, 'sine', now + 0.008, 0.04, 0.045);
        break;
      }
      case 'ok': {
        // Classic bright two-note Pokédex "OK / Confirm" chime (E5 -> B5)
        createOsc(659.25, 'triangle', now, 0.065, 0.12);
        createOsc(659.25, 'sine', now, 0.065, 0.06);
        createOsc(987.77, 'triangle', now + 0.052, 0.13, 0.14);
        createOsc(1975.53, 'sine', now + 0.052, 0.09, 0.035);
        break;
      }
      case 'cancel': {
        // Gentle downward two-note Pokédex "Back / Cancel" chirp (D5 -> G4)
        createOsc(587.33, 'sine', now, 0.055, 0.09);
        createOsc(392.0, 'triangle', now + 0.045, 0.1, 0.1);
        break;
      }
      case 'toggle': {
        // Crisp switch / dropdown toggle tick
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(540, now);
        osc.frequency.exponentialRampToValueAtTime(860, now + 0.028);
        g.gain.setValueAtTime(0.0001, now);
        g.gain.exponentialRampToValueAtTime(0.09, now + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
        osc.connect(g);
        g.connect(sfxMaster);
        osc.start(now);
        osc.stop(now + 0.055);
        break;
      }
      case 'keystroke': {
        // Whisper-soft terminal key tick with tiny organic pitch shift
        const jitter = 0.96 + Math.random() * 0.08;
        createOsc(1080 * jitter, 'sine', now, 0.024, 0.035);
        createOsc(520 * jitter, 'triangle', now, 0.018, 0.025);
        break;
      }
      case 'scanFound': {
        // Pokédex radar lock-on ping
        createOsc(1046.5, 'sine', now, 0.055, 0.11);
        createOsc(1318.51, 'triangle', now + 0.055, 0.11, 0.13);
        createOsc(1567.98, 'sine', now + 0.11, 0.14, 0.09);
        break;
      }
      case 'materialize': {
        // Energy particles coalescing into glowing silhouette -> reveal shimmer
        const sweep = ctx.createOscillator();
        const sweepG = ctx.createGain();
        sweep.type = 'sine';
        sweep.frequency.setValueAtTime(340, now);
        sweep.frequency.exponentialRampToValueAtTime(1240, now + 0.72);
        sweepG.gain.setValueAtTime(0.0001, now);
        sweepG.gain.exponentialRampToValueAtTime(0.1, now + 0.18);
        sweepG.gain.exponentialRampToValueAtTime(0.0001, now + 0.78);
        sweep.connect(sweepG);
        sweepG.connect(sfxMaster);
        sweep.start(now);
        sweep.stop(now + 0.8);

        [880, 1108.73, 1318.51, 1760].forEach((freq, i) => {
          createOsc(freq, 'sine', now + 0.1 + i * 0.13, 0.34, 0.065);
        });
        break;
      }
      case 'success':
        createOsc(523.25, 'sine', now, 0.4, 0.1);
        createOsc(659.25, 'sine', now + 0.1, 0.4, 0.08);
        createOsc(783.99, 'sine', now + 0.2, 0.4, 0.05);
        createOsc(1046.5, 'sine', now + 0.3, 0.5, 0.1);
        break;
      case 'error': {
        createOsc(110, 'square', now, 0.3, 0.15);
        createOsc(115, 'square', now, 0.3, 0.1);
        const noiseBuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.2), ctx.sampleRate);
        const noiseData = noiseBuf.getChannelData(0);
        for (let i = 0; i < noiseData.length; i++) noiseData[i] = Math.random() * 2 - 1;
        const noiseSrc = ctx.createBufferSource();
        noiseSrc.buffer = noiseBuf;
        const noiseGain = ctx.createGain();
        noiseGain.gain.setValueAtTime(0.05, now);
        noiseGain.gain.linearRampToValueAtTime(0, now + 0.2);
        noiseSrc.connect(noiseGain);
        noiseGain.connect(sfxMaster);
        noiseSrc.start(now);
        break;
      }
      case 'victory':
        [523.25, 659.25, 783.99, 1046.5, 1318.51].forEach((f, i) => {
          createOsc(f, 'sine', now + i * 0.1, 0.6, 0.15 - i * 0.02);
        });
        break;
      case 'scanStart':
        for (let i = 0; i < 5; i++) {
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.frequency.setValueAtTime(200 + i * 100, now + i * 0.1);
          osc.frequency.exponentialRampToValueAtTime(800 + i * 100, now + i * 0.1 + 0.2);
          g.gain.setValueAtTime(0.05, now + i * 0.1);
          g.gain.linearRampToValueAtTime(0, now + i * 0.1 + 0.2);
          osc.connect(g);
          g.connect(sfxMaster);
          osc.start(now + i * 0.1);
          osc.stop(now + i * 0.1 + 0.2);
        }
        break;
      case 'penaltyReset':
        createOsc(80, 'square', now, 0.4, 0.2);
        createOsc(60, 'square', now + 0.1, 0.5, 0.15);
        break;
      case 'hintStart':
        for (let i = 0; i < 8; i++) {
          createOsc(1000 + Math.random() * 500, 'sine', now + i * 0.05, 0.1, 0.03);
        }
        break;
      case 'hintReveal':
        createOsc(880, 'sine', now, 0.2, 0.1);
        createOsc(1760, 'sine', now + 0.1, 0.3, 0.05);
        break;
      case 'submit':
        // Punchy terminal data transmission chirp
        createOsc(440, 'triangle', now, 0.06, 0.12);
        createOsc(659.25, 'sine', now + 0.04, 0.09, 0.11);
        break;
      case 'powerUp': {
        const oscP = ctx.createOscillator();
        const gP = ctx.createGain();
        oscP.frequency.setValueAtTime(140, now);
        oscP.frequency.exponentialRampToValueAtTime(1180, now + 0.85);
        gP.gain.setValueAtTime(0.0001, now);
        gP.gain.exponentialRampToValueAtTime(0.18, now + 0.18);
        gP.gain.exponentialRampToValueAtTime(0.0001, now + 0.9);
        oscP.connect(gP);
        gP.connect(sfxMaster);
        oscP.start(now);
        oscP.stop(now + 0.92);
        break;
      }
      case 'victoryLong':
        [523.25, 523.25, 523.25, 523.25, 415.3, 466.16, 523.25, 466.16, 523.25].forEach((f, i) => {
          createOsc(f, 'square', now + i * 0.15, 0.1, 0.1);
        });
        break;
      case 'hologram': {
        createOsc(880, 'sine', now, 0.05, 0.3);
        createOsc(1760, 'sine', now + 0.05, 0.05, 0.2);
        const oscH = ctx.createOscillator();
        const gH = ctx.createGain();
        oscH.type = 'sawtooth';
        oscH.frequency.setValueAtTime(440, now);
        oscH.frequency.exponentialRampToValueAtTime(880, now + 0.5);
        gH.gain.setValueAtTime(0.1, now);
        gH.gain.exponentialRampToValueAtTime(0.01, now + 0.5);
        oscH.connect(gH);
        gH.connect(sfxMaster);
        oscH.start(now);
        oscH.stop(now + 0.5);
        break;
      }
      case 'pokeballDrop': {
        const tImpact = now;

        // Deep heavy sub-weight impact thud (fast 4ms attack so it feels physical)
        const thud = ctx.createOscillator();
        const thudG = ctx.createGain();
        const thudLp = ctx.createBiquadFilter();
        thud.type = 'sine';
        thud.frequency.setValueAtTime(145, tImpact);
        thud.frequency.exponentialRampToValueAtTime(42, tImpact + 0.22);
        thudLp.type = 'lowpass';
        thudLp.frequency.value = 380;
        thudLp.Q.value = 0.7;
        thudG.gain.setValueAtTime(0.0001, tImpact);
        thudG.gain.exponentialRampToValueAtTime(0.36, tImpact + 0.004);
        thudG.gain.exponentialRampToValueAtTime(0.001, tImpact + 0.25);
        thud.connect(thudLp);
        thudLp.connect(thudG);
        thudG.connect(sfxMaster);
        thud.start(tImpact);
        thud.stop(tImpact + 0.27);

        // Solid metallic-ceramic shell knock against the stage deck
        const shell = ctx.createOscillator();
        const shellG = ctx.createGain();
        const shellLp = ctx.createBiquadFilter();
        shell.type = 'triangle';
        shell.frequency.setValueAtTime(320, tImpact);
        shell.frequency.exponentialRampToValueAtTime(88, tImpact + 0.065);
        shellLp.type = 'lowpass';
        shellLp.frequency.value = 920;
        shellG.gain.setValueAtTime(0.0001, tImpact);
        shellG.gain.exponentialRampToValueAtTime(0.22, tImpact + 0.003);
        shellG.gain.exponentialRampToValueAtTime(0.001, tImpact + 0.085);
        shell.connect(shellLp);
        shellLp.connect(shellG);
        shellG.connect(sfxMaster);
        shell.start(tImpact);
        shell.stop(tImpact + 0.1);

        // Short damped floor-contact burst
        const airLen = 0.1;
        const airBuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * airLen), ctx.sampleRate);
        const airData = airBuf.getChannelData(0);
        for (let i = 0; i < airData.length; i++) airData[i] = Math.random() * 2 - 1;
        const air = ctx.createBufferSource();
        air.buffer = airBuf;
        const airBp = ctx.createBiquadFilter();
        airBp.type = 'bandpass';
        airBp.frequency.setValueAtTime(620, tImpact);
        airBp.frequency.exponentialRampToValueAtTime(190, tImpact + 0.09);
        airBp.Q.value = 0.9;
        const airG = ctx.createGain();
        airG.gain.setValueAtTime(0.0001, tImpact);
        airG.gain.exponentialRampToValueAtTime(0.11, tImpact + 0.004);
        airG.gain.exponentialRampToValueAtTime(0.001, tImpact + 0.095);
        air.connect(airBp);
        airBp.connect(airG);
        airG.connect(sfxMaster);
        air.start(tImpact);
        break;
      }
      case 'pokemonHop': {
        // Light upward hop puff as the Pokémon jumps off the pedestal
        const hop = ctx.createOscillator();
        const hopG = ctx.createGain();
        hop.type = 'sine';
        hop.frequency.setValueAtTime(210, now);
        hop.frequency.exponentialRampToValueAtTime(360, now + 0.075);
        hopG.gain.setValueAtTime(0.0001, now);
        hopG.gain.exponentialRampToValueAtTime(0.075, now + 0.012);
        hopG.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);
        hop.connect(hopG);
        hopG.connect(sfxMaster);
        hop.start(now);
        hop.stop(now + 0.095);
        break;
      }
      case 'pokemonBounce': {
        // Cushioned stage pad landing thump + soft springy rebound
        const padThump = ctx.createOscillator();
        const padThumpG = ctx.createGain();
        padThump.type = 'sine';
        padThump.frequency.setValueAtTime(155, now);
        padThump.frequency.exponentialRampToValueAtTime(56, now + 0.13);
        padThumpG.gain.setValueAtTime(0.0001, now);
        padThumpG.gain.exponentialRampToValueAtTime(0.24, now + 0.005);
        padThumpG.gain.exponentialRampToValueAtTime(0.0001, now + 0.15);
        padThump.connect(padThumpG);
        padThumpG.connect(sfxMaster);
        padThump.start(now);
        padThump.stop(now + 0.17);

        // Soft elastic stage spring tone
        const spring = ctx.createOscillator();
        const springG = ctx.createGain();
        const springLp = ctx.createBiquadFilter();
        spring.type = 'triangle';
        spring.frequency.setValueAtTime(260, now);
        spring.frequency.exponentialRampToValueAtTime(135, now + 0.045);
        spring.frequency.exponentialRampToValueAtTime(205, now + 0.11);
        springLp.type = 'lowpass';
        springLp.frequency.value = 980;
        springG.gain.setValueAtTime(0.0001, now);
        springG.gain.exponentialRampToValueAtTime(0.11, now + 0.006);
        springG.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
        spring.connect(springLp);
        springLp.connect(springG);
        springG.connect(sfxMaster);
        spring.start(now);
        spring.stop(now + 0.13);
        break;
      }
      case 'pokeballOpen': {
        const click = ctx.createOscillator();
        const clickG = ctx.createGain();
        click.type = 'sine';
        click.frequency.setValueAtTime(760, now);
        click.frequency.exponentialRampToValueAtTime(320, now + 0.09);
        clickG.gain.setValueAtTime(0.0001, now);
        clickG.gain.exponentialRampToValueAtTime(0.12, now + 0.012);
        clickG.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
        click.connect(clickG);
        clickG.connect(sfxMaster);
        click.start(now);
        click.stop(now + 0.1);

        const t2 = now + 0.15;
        const nLen = 0.28;
        const noiseBuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * nLen), ctx.sampleRate);
        const nd = noiseBuf.getChannelData(0);
        for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
        const noiseSrc = ctx.createBufferSource();
        noiseSrc.buffer = noiseBuf;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(2400, t2);
        bp.frequency.exponentialRampToValueAtTime(450, t2 + 0.27);
        bp.Q.value = 1.1;
        const nG = ctx.createGain();
        nG.gain.setValueAtTime(0.0001, t2);
        nG.gain.exponentialRampToValueAtTime(0.16, t2 + 0.03);
        nG.gain.exponentialRampToValueAtTime(0.001, t2 + 0.29);
        noiseSrc.connect(bp);
        bp.connect(nG);
        nG.connect(sfxMaster);
        noiseSrc.start(t2);

        const pop = ctx.createOscillator();
        const popG = ctx.createGain();
        pop.type = 'sine';
        pop.frequency.setValueAtTime(190, t2);
        pop.frequency.exponentialRampToValueAtTime(55, t2 + 0.12);
        popG.gain.setValueAtTime(0.0001, t2);
        popG.gain.exponentialRampToValueAtTime(0.2, t2 + 0.02);
        popG.gain.exponentialRampToValueAtTime(0.001, t2 + 0.2);
        pop.connect(popG);
        popG.connect(sfxMaster);
        pop.start(t2);
        pop.stop(t2 + 0.22);

        const t3 = now + 0.35;
        const hum = ctx.createOscillator();
        const humG = ctx.createGain();
        hum.type = 'sine';
        hum.frequency.setValueAtTime(240, t3);
        hum.frequency.exponentialRampToValueAtTime(1150, t3 + 0.65);
        const lfo = ctx.createOscillator();
        const lfoG = ctx.createGain();
        lfo.frequency.setValueAtTime(19, t3);
        lfoG.gain.setValueAtTime(5, t3);
        lfoG.gain.exponentialRampToValueAtTime(95, t3 + 0.55);
        lfo.connect(lfoG);
        lfoG.connect(hum.frequency);
        lfo.start(t3);
        lfo.stop(t3 + 0.68);
        humG.gain.setValueAtTime(0.0001, t3);
        humG.gain.exponentialRampToValueAtTime(0.14, t3 + 0.14);
        humG.gain.exponentialRampToValueAtTime(0.001, t3 + 0.68);
        hum.connect(humG);
        humG.connect(sfxMaster);
        hum.start(t3);
        hum.stop(t3 + 0.72);

        const snLen = 0.5;
        const sBuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * snLen), ctx.sampleRate);
        const sd = sBuf.getChannelData(0);
        for (let i = 0; i < sd.length; i++) sd[i] = Math.random() * 2 - 1;
        const sSrc = ctx.createBufferSource();
        sSrc.buffer = sBuf;
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.setValueAtTime(7000, t3);
        const sG = ctx.createGain();
        sG.gain.setValueAtTime(0.0001, t3);
        sG.gain.exponentialRampToValueAtTime(0.028, t3 + 0.05);
        sG.gain.exponentialRampToValueAtTime(0.001, t3 + 0.45);
        sSrc.connect(hp);
        hp.connect(sG);
        sG.connect(sfxMaster);
        sSrc.start(t3);

        [1320, 1760, 2200].forEach((f, k) => {
          const ch = ctx.createOscillator();
          const chG = ctx.createGain();
          const t = t3 + 0.02 + k * 0.13;
          ch.type = 'sine';
          ch.frequency.setValueAtTime(f, t);
          chG.gain.setValueAtTime(0.0001, t);
          chG.gain.exponentialRampToValueAtTime(0.06, t + 0.02);
          chG.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
          ch.connect(chG);
          chG.connect(sfxMaster);
          ch.start(t);
          ch.stop(t + 0.26);
        });

        const t4 = now + 0.65;
        const thud = ctx.createOscillator();
        const thudG = ctx.createGain();
        thud.type = 'sine';
        thud.frequency.setValueAtTime(120, t4);
        thud.frequency.exponentialRampToValueAtTime(38, t4 + 0.42);
        thudG.gain.setValueAtTime(0.0001, t4);
        thudG.gain.exponentialRampToValueAtTime(0.26, t4 + 0.05);
        thudG.gain.exponentialRampToValueAtTime(0.001, t4 + 0.5);
        thud.connect(thudG);
        thudG.connect(sfxMaster);
        thud.start(t4);
        thud.stop(t4 + 0.55);

        const cry = ctx.createOscillator();
        const crySub = ctx.createOscillator();
        const cryG = ctx.createGain();
        cry.type = 'sawtooth';
        cry.frequency.setValueAtTime(180, t4);
        cry.frequency.exponentialRampToValueAtTime(520, t4 + 0.55);
        crySub.type = 'square';
        crySub.frequency.setValueAtTime(90, t4);
        crySub.frequency.exponentialRampToValueAtTime(260, t4 + 0.55);
        cryG.gain.setValueAtTime(0.0001, t4);
        cryG.gain.exponentialRampToValueAtTime(0.16, t4 + 0.06);
        cryG.gain.setValueAtTime(0.12, t4 + 0.3);
        cryG.gain.exponentialRampToValueAtTime(0.001, t4 + 0.8);
        const cryLFO = ctx.createOscillator();
        const cryLfoG = ctx.createGain();
        cryLFO.frequency.setValueAtTime(28, t4);
        cryLfoG.gain.setValueAtTime(14, t4);
        cryLFO.connect(cryLfoG);
        cryLfoG.connect(cry.frequency);
        cryLFO.start(t4);
        cryLFO.stop(t4 + 0.85);
        cry.connect(cryG);
        crySub.connect(cryG);
        cryG.connect(sfxMaster);
        cry.start(t4);
        crySub.start(t4);
        cry.stop(t4 + 0.85);
        crySub.stop(t4 + 0.85);

        const an = ctx.createOscillator();
        const anG = ctx.createGain();
        an.type = 'triangle';
        an.frequency.setValueAtTime(880, t4);
        an.frequency.exponentialRampToValueAtTime(1320, t4 + 0.25);
        anG.gain.setValueAtTime(0.0001, t4);
        anG.gain.exponentialRampToValueAtTime(0.05, t4 + 0.02);
        anG.gain.exponentialRampToValueAtTime(0.001, t4 + 0.3);
        an.connect(anG);
        anG.connect(sfxMaster);
        an.start(t4);
        an.stop(t4 + 0.32);
        break;
      }
      case 'penalty':
        createOsc(880, 'square', now, 0.14, 0.14);
        createOsc(620, 'square', now + 0.15, 0.16, 0.14);
        createOsc(880, 'square', now + 0.32, 0.14, 0.12);
        break;
      case 'penaltyComplete':
        createOsc(523.25, 'triangle', now, 0.15, 0.12);
        createOsc(659.25, 'triangle', now + 0.1, 0.15, 0.12);
        createOsc(783.99, 'triangle', now + 0.2, 0.25, 0.14);
        break;
      case 'finalCelebration':
        playFinalCelebration(volume);
        break;
    }

    if ('vibrate' in navigator) {
      if (['ok', 'success', 'victory', 'powerUp', 'penaltyComplete', 'scanFound'].includes(safeSoundName)) {
        navigator.vibrate(35);
      } else if (['click', 'toggle'].includes(safeSoundName)) {
        navigator.vibrate(10);
      } else if (['error', 'penalty'].includes(safeSoundName)) {
        navigator.vibrate([50, 50, 50]);
      }
    }
  } catch {
    // ignore audio errors
  }
}

export type ElementalSoundKind =
  | 'GRASS'
  | 'FIRE'
  | 'WATER'
  | 'GROUND'
  | 'ROCK'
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
  | 'STONE_TOMB'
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
  | 'WATER_STORM';

export function playElementalErrorSound(element: ElementalSoundKind, volume = 0.34): void {
  if (!soundEnabled || isMutedState) return;
  if (!audioContext) initAudio();
  if (!audioContext) return;

  try {
    if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
    const ctx = audioContext;
    const sfxMaster = ctx.createGain();
    const clampedVol = Math.max(0.02, Math.min(1, Number.isFinite(volume) ? volume : 0.34));
    sfxMaster.gain.value = Math.min(2.2, clampedVol / 0.3);
    sfxMaster.connect(ctx.destination);

    const now = ctx.currentTime;

    const createOsc = (freq: number, type: OscillatorType, startTime: number, duration: number, gain: number) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, startTime);
      g.gain.setValueAtTime(Math.max(0.0001, gain), startTime);
      g.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
      osc.connect(g);
      g.connect(sfxMaster);
      osc.start(startTime);
      osc.stop(startTime + duration + 0.01);
    };

    const createFilteredNoise = (
      startTime: number,
      duration: number,
      filterType: BiquadFilterType,
      freqStart: number,
      freqEnd: number,
      q: number,
      gain: number
    ) => {
      const len = Math.max(256, Math.floor(ctx.sampleRate * duration));
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const flt = ctx.createBiquadFilter();
      flt.type = filterType;
      flt.frequency.setValueAtTime(freqStart, startTime);
      flt.frequency.exponentialRampToValueAtTime(Math.max(60, freqEnd), startTime + duration);
      flt.Q.value = q;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, startTime);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), startTime + Math.min(0.02, duration * 0.2));
      g.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
      src.connect(flt);
      flt.connect(g);
      g.connect(sfxMaster);
      src.start(startTime);
      src.stop(startTime + duration + 0.01);
    };

    // Crisp baseline error low buzz so wrong-answer feedback stays unmistakable
    createOsc(105, 'square', now, 0.22, 0.11);
    createOsc(98, 'triangle', now, 0.24, 0.08);

    switch (element) {
      case 'GRASS': {
        // Single Leaf Blade rush + razor-sharp single cut across the CRT glass
        createFilteredNoise(now + 0.04, 0.14, 'bandpass', 720, 3200, 1.4, 0.16);
        const blade = ctx.createOscillator();
        const bladeSub = ctx.createOscillator();
        const bladeG = ctx.createGain();
        blade.type = 'triangle';
        blade.frequency.setValueAtTime(1480, now + 0.12);
        blade.frequency.exponentialRampToValueAtTime(540, now + 0.31);
        bladeSub.type = 'sine';
        bladeSub.frequency.setValueAtTime(2220, now + 0.12);
        bladeSub.frequency.exponentialRampToValueAtTime(880, now + 0.28);
        bladeG.gain.setValueAtTime(0.0001, now + 0.12);
        bladeG.gain.exponentialRampToValueAtTime(0.18, now + 0.135);
        bladeG.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);
        blade.connect(bladeG);
        bladeSub.connect(bladeG);
        bladeG.connect(sfxMaster);
        blade.start(now + 0.12);
        bladeSub.start(now + 0.12);
        blade.stop(now + 0.36);
        bladeSub.stop(now + 0.36);
        createFilteredNoise(now + 0.12, 0.19, 'highpass', 3000, 1100, 1.3, 0.15);
        break;
      }
      case 'FIRE': {
        // Sudden Ember zip + billowy fire-cloud poof against the glass
        createFilteredNoise(now + 0.015, 0.12, 'bandpass', 420, 1950, 1.3, 0.17);
        createFilteredNoise(now + 0.095, 0.48, 'lowpass', 1800, 240, 0.85, 0.25);
        const boom = ctx.createOscillator();
        const boomG = ctx.createGain();
        boom.type = 'sawtooth';
        boom.frequency.setValueAtTime(195, now + 0.095);
        boom.frequency.exponentialRampToValueAtTime(46, now + 0.46);
        boomG.gain.setValueAtTime(0.19, now + 0.095);
        boomG.gain.exponentialRampToValueAtTime(0.0001, now + 0.48);
        boom.connect(boomG);
        boomG.connect(sfxMaster);
        boom.start(now + 0.095);
        boom.stop(now + 0.5);
        break;
      }
      case 'WATER': {
        // Playful staggered Bubble volley bloops -> crisp popping bubbles on the glass
        [0.06, 0.11, 0.16, 0.21, 0.26, 0.32, 0.38].forEach((offset, i) => {
          const t = now + offset;
          const b = ctx.createOscillator();
          const bg = ctx.createGain();
          b.type = 'sine';
          const base = 380 + (i % 4) * 115 + Math.random() * 60;
          b.frequency.setValueAtTime(base, t);
          b.frequency.exponentialRampToValueAtTime(base * 2.25, t + 0.065);
          bg.gain.setValueAtTime(0.0001, t);
          bg.gain.exponentialRampToValueAtTime(0.13, t + 0.01);
          bg.gain.exponentialRampToValueAtTime(0.0001, t + 0.085);
          b.connect(bg);
          bg.connect(sfxMaster);
          b.start(t);
          b.stop(t + 0.095);
        });
        createFilteredNoise(now + 0.16, 0.28, 'highpass', 2400, 1200, 1.4, 0.09);
        break;
      }
      case 'GROUND': {
        // Wet Mud Shot / Mud-Slap globs hitting glass with heavy squelchy splats
        [0.105, 0.155, 0.21].forEach((offset, i) => {
          const t = now + offset;
          const thud = ctx.createOscillator();
          const tg = ctx.createGain();
          thud.type = 'triangle';
          thud.frequency.setValueAtTime(160 - i * 18, t);
          thud.frequency.exponentialRampToValueAtTime(42, t + 0.14);
          tg.gain.setValueAtTime(i === 0 ? 0.28 : 0.19, t);
          tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
          thud.connect(tg);
          tg.connect(sfxMaster);
          thud.start(t);
          thud.stop(t + 0.17);

          // Wet squelchy mud-splat slap noise
          createFilteredNoise(t, 0.13, 'bandpass', 680 - i * 90, 260, 2.2, i === 0 ? 0.24 : 0.16);
        });
        break;
      }
      case 'ROCK': {
        // Sudden stone rush whoosh -> heavy rock slam + sharp glass shatter at ~0.11s
        createFilteredNoise(now, 0.11, 'bandpass', 320, 1250, 1.2, 0.16);
        const impactAt = now + 0.11;
        const slam = ctx.createOscillator();
        const sg = ctx.createGain();
        slam.type = 'triangle';
        slam.frequency.setValueAtTime(145, impactAt);
        slam.frequency.exponentialRampToValueAtTime(36, impactAt + 0.22);
        sg.gain.setValueAtTime(0.32, impactAt);
        sg.gain.exponentialRampToValueAtTime(0.0001, impactAt + 0.24);
        slam.connect(sg);
        sg.connect(sfxMaster);
        slam.start(impactAt);
        slam.stop(impactAt + 0.25);

        // Crisp glass crack + stone crunch
        createFilteredNoise(impactAt, 0.22, 'highpass', 3600, 1400, 1.5, 0.22);
        createFilteredNoise(impactAt + 0.02, 0.18, 'bandpass', 920, 260, 1.8, 0.2);
        break;
      }
      case 'GHOST': {
        // Sudden Shadow Claw rake: fast ghostly air-rip + 3 staggered spectral claw tears + eerie shimmer
        createFilteredNoise(now, 0.14, 'bandpass', 580, 1950, 1.5, 0.14);

        [0.02, 0.05, 0.085].forEach((offset, idx) => {
          const t = now + offset;
          createFilteredNoise(t, 0.11, 'highpass', 2600 - idx * 240, 700, 1.6, 0.17);

          const tear = ctx.createOscillator();
          const tg = ctx.createGain();
          tear.type = 'sawtooth';
          tear.frequency.setValueAtTime(920 - idx * 110, t);
          tear.frequency.exponentialRampToValueAtTime(220, t + 0.095);
          tg.gain.setValueAtTime(0.0001, t);
          tg.gain.exponentialRampToValueAtTime(0.11, t + 0.012);
          tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
          tear.connect(tg);
          tg.connect(sfxMaster);
          tear.start(t);
          tear.stop(t + 0.11);
        });

        // Brief haunting ghost shimmer tail
        const shimmerAt = now + 0.09;
        const wail = ctx.createOscillator();
        const wg = ctx.createGain();
        wail.type = 'triangle';
        wail.frequency.setValueAtTime(620, shimmerAt);
        wail.frequency.exponentialRampToValueAtTime(240, shimmerAt + 0.36);
        wg.gain.setValueAtTime(0.0001, shimmerAt);
        wg.gain.exponentialRampToValueAtTime(0.16, shimmerAt + 0.025);
        wg.gain.exponentialRampToValueAtTime(0.0001, shimmerAt + 0.38);
        wail.connect(wg);
        wg.connect(sfxMaster);
        wail.start(shimmerAt);
        wail.stop(shimmerAt + 0.4);
        break;
      }
      case 'PIKACHU': {
        // Electro Ball streak whir -> electric sphere slam & crackling arc sizzle at ~0.21s
        const whir = ctx.createOscillator();
        const wg = ctx.createGain();
        whir.type = 'triangle';
        whir.frequency.setValueAtTime(340, now);
        whir.frequency.exponentialRampToValueAtTime(1280, now + 0.21);
        wg.gain.setValueAtTime(0.0001, now);
        wg.gain.exponentialRampToValueAtTime(0.14, now + 0.06);
        wg.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
        whir.connect(wg);
        wg.connect(sfxMaster);
        whir.start(now);
        whir.stop(now + 0.23);

        const impactAt = now + 0.21;
        createFilteredNoise(impactAt, 0.22, 'highpass', 3400, 1400, 1.4, 0.24);
        createFilteredNoise(impactAt + 0.03, 0.28, 'bandpass', 4100, 1800, 2.3, 0.16);
        [0, 0.07].forEach((offset, idx) => {
          const t = impactAt + offset;
          const zap = ctx.createOscillator();
          const zg = ctx.createGain();
          zap.type = 'sawtooth';
          zap.frequency.setValueAtTime(idx === 0 ? 1750 : 1120, t);
          zap.frequency.exponentialRampToValueAtTime(280, t + 0.1);
          zg.gain.setValueAtTime(idx === 0 ? 0.17 : 0.11, t);
          zg.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
          zap.connect(zg);
          zg.connect(sfxMaster);
          zap.start(t);
          zap.stop(t + 0.12);
        });
        break;
      }
      case 'FAIRY': {
        // Moonblast lunar charge shimmer -> celestial rose bloom & sparkling fairy star chimes at ~0.12s
        const rise = ctx.createOscillator();
        const rg = ctx.createGain();
        rise.type = 'sine';
        rise.frequency.setValueAtTime(523.25, now);
        rise.frequency.exponentialRampToValueAtTime(1046.5, now + 0.12);
        rg.gain.setValueAtTime(0.0001, now);
        rg.gain.exponentialRampToValueAtTime(0.11, now + 0.04);
        rg.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
        rise.connect(rg);
        rg.connect(sfxMaster);
        rise.start(now);
        rise.stop(now + 0.14);

        const impactAt = now + 0.12;
        const bloom = ctx.createOscillator();
        const bg = ctx.createGain();
        bloom.type = 'triangle';
        bloom.frequency.setValueAtTime(240, impactAt);
        bloom.frequency.exponentialRampToValueAtTime(88, impactAt + 0.34);
        bg.gain.setValueAtTime(0.22, impactAt);
        bg.gain.exponentialRampToValueAtTime(0.0001, impactAt + 0.36);
        bloom.connect(bg);
        bg.connect(sfxMaster);
        bloom.start(impactAt);
        bloom.stop(impactAt + 0.38);

        [1046.5, 1318.51, 1567.98, 2093.0].forEach((freq, i) => {
          createOsc(freq, 'sine', impactAt + i * 0.045, 0.28, 0.105);
        });
        createFilteredNoise(impactAt, 0.32, 'highpass', 3000, 1400, 1.4, 0.12);
        break;
      }
      case 'POKEMON_BREAK': {
        // Sudden bottom-to-top lunge swoosh -> crisp localized glass crack at ~0.12s
        createFilteredNoise(now, 0.12, 'bandpass', 360, 2100, 1.35, 0.19);
        const rise = ctx.createOscillator();
        const rg = ctx.createGain();
        rise.type = 'sawtooth';
        rise.frequency.setValueAtTime(160, now);
        rise.frequency.exponentialRampToValueAtTime(520, now + 0.115);
        rg.gain.setValueAtTime(0.0001, now);
        rg.gain.exponentialRampToValueAtTime(0.14, now + 0.045);
        rg.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
        rise.connect(rg);
        rg.connect(sfxMaster);
        rise.start(now);
        rise.stop(now + 0.13);

        const impactAt = now + 0.12;
        const slam = ctx.createOscillator();
        const sg = ctx.createGain();
        slam.type = 'triangle';
        slam.frequency.setValueAtTime(175, impactAt);
        slam.frequency.exponentialRampToValueAtTime(38, impactAt + 0.22);
        sg.gain.setValueAtTime(0.32, impactAt);
        sg.gain.exponentialRampToValueAtTime(0.0001, impactAt + 0.24);
        slam.connect(sg);
        sg.connect(sfxMaster);
        slam.start(impactAt);
        slam.stop(impactAt + 0.25);

        createFilteredNoise(impactAt, 0.2, 'highpass', 4200, 1600, 1.35, 0.22);
        [2580, 3420].forEach((freq, i) => {
          createOsc(freq, 'sine', impactAt + 0.025 + i * 0.045, 0.13, 0.055);
        });
        break;
      }
      case 'SHADOW_BALL': {
        // Ghostly Shadow Ball charge warble -> abyssal dark-energy boom & phantom crackling at ~0.24s
        const orb = ctx.createOscillator();
        const orbMod = ctx.createOscillator();
        const modGain = ctx.createGain();
        const og = ctx.createGain();
        orb.type = 'sine';
        orb.frequency.setValueAtTime(210, now);
        orb.frequency.exponentialRampToValueAtTime(540, now + 0.24);
        orbMod.type = 'triangle';
        orbMod.frequency.setValueAtTime(28, now);
        modGain.gain.setValueAtTime(42, now);
        orbMod.connect(modGain);
        modGain.connect(orb.frequency);

        og.gain.setValueAtTime(0.0001, now);
        og.gain.exponentialRampToValueAtTime(0.16, now + 0.08);
        og.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);
        orb.connect(og);
        og.connect(sfxMaster);
        orb.start(now);
        orbMod.start(now);
        orb.stop(now + 0.26);
        orbMod.stop(now + 0.26);

        const impactAt = now + 0.24;
        const boom = ctx.createOscillator();
        const bg = ctx.createGain();
        boom.type = 'sawtooth';
        boom.frequency.setValueAtTime(140, impactAt);
        boom.frequency.exponentialRampToValueAtTime(36, impactAt + 0.34);
        bg.gain.setValueAtTime(0.24, impactAt);
        bg.gain.exponentialRampToValueAtTime(0.0001, impactAt + 0.36);
        boom.connect(bg);
        bg.connect(sfxMaster);
        boom.start(impactAt);
        boom.stop(impactAt + 0.37);

        createFilteredNoise(impactAt, 0.3, 'bandpass', 2200, 520, 1.9, 0.2);
        [740, 1110].forEach((freq, i) => {
          createOsc(freq, 'triangle', impactAt + 0.02 + i * 0.05, 0.22, 0.075);
        });
        break;
      }
      case 'LIGHTNING': {
        // Pre-strike electric hum -> sharp sky-bolt crack & booming thunder roll at ~0.08s
        const charge = ctx.createOscillator();
        const cg = ctx.createGain();
        charge.type = 'sawtooth';
        charge.frequency.setValueAtTime(680, now);
        charge.frequency.exponentialRampToValueAtTime(1650, now + 0.075);
        cg.gain.setValueAtTime(0.0001, now);
        cg.gain.exponentialRampToValueAtTime(0.11, now + 0.04);
        cg.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);
        charge.connect(cg);
        cg.connect(sfxMaster);
        charge.start(now);
        charge.stop(now + 0.09);

        const strikeAt = now + 0.08;
        // Sharp whip-crack lightning snap + high-voltage sizzle
        createFilteredNoise(strikeAt, 0.26, 'highpass', 3800, 1300, 1.3, 0.28);
        createFilteredNoise(strikeAt + 0.04, 0.42, 'lowpass', 1100, 140, 0.85, 0.26);

        const thunder = ctx.createOscillator();
        const tg = ctx.createGain();
        thunder.type = 'sawtooth';
        thunder.frequency.setValueAtTime(145, strikeAt);
        thunder.frequency.exponentialRampToValueAtTime(34, strikeAt + 0.42);
        tg.gain.setValueAtTime(0.28, strikeAt);
        tg.gain.exponentialRampToValueAtTime(0.0001, strikeAt + 0.44);
        thunder.connect(tg);
        tg.connect(sfxMaster);
        thunder.start(strikeAt);
        thunder.stop(strikeAt + 0.46);

        [0, 0.09, 0.19].forEach((offset, idx) => {
          const t = strikeAt + offset;
          const arc = ctx.createOscillator();
          const ag = ctx.createGain();
          arc.type = 'square';
          arc.frequency.setValueAtTime(1920 - idx * 320, t);
          arc.frequency.exponentialRampToValueAtTime(340, t + 0.085);
          ag.gain.setValueAtTime(idx === 0 ? 0.14 : 0.08, t);
          ag.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
          arc.connect(ag);
          ag.connect(sfxMaster);
          arc.start(t);
          arc.stop(t + 0.1);
        });
        break;
      }
      case 'DARK_PULSE': {
        // Rhythmic expanding dark-energy shockwave rings: staggered sub-thumps + eerie hollow sweep
        [0, 0.075, 0.15, 0.225, 0.30].forEach((offset, idx) => {
          const t = now + offset;
          const pulse = ctx.createOscillator();
          const pg = ctx.createGain();
          pulse.type = idx % 2 === 0 ? 'triangle' : 'sawtooth';
          pulse.frequency.setValueAtTime(220 - idx * 18, t);
          pulse.frequency.exponentialRampToValueAtTime(52, t + 0.16);
          pg.gain.setValueAtTime(0.0001, t);
          pg.gain.exponentialRampToValueAtTime(0.2 - idx * 0.02, t + 0.012);
          pg.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
          pulse.connect(pg);
          pg.connect(sfxMaster);
          pulse.start(t);
          pulse.stop(t + 0.19);
        });

        createFilteredNoise(now + 0.02, 0.42, 'bandpass', 1650, 320, 2.2, 0.18);
        const hollow = ctx.createOscillator();
        const hg = ctx.createGain();
        hollow.type = 'sine';
        hollow.frequency.setValueAtTime(520, now + 0.04);
        hollow.frequency.exponentialRampToValueAtTime(165, now + 0.44);
        hg.gain.setValueAtTime(0.0001, now + 0.04);
        hg.gain.exponentialRampToValueAtTime(0.14, now + 0.09);
        hg.gain.exponentialRampToValueAtTime(0.0001, now + 0.46);
        hollow.connect(hg);
        hg.connect(sfxMaster);
        hollow.start(now + 0.04);
        hollow.stop(now + 0.48);
        break;
      }
      case 'WATER_PULSE': {
        // Pressurized hydro sphere gather -> high-pressure splash & ultrasonic water-pulse sonar rings
        const charge = ctx.createOscillator();
        const cg = ctx.createGain();
        charge.type = 'sine';
        charge.frequency.setValueAtTime(240, now);
        charge.frequency.exponentialRampToValueAtTime(680, now + 0.19);
        cg.gain.setValueAtTime(0.0001, now);
        cg.gain.exponentialRampToValueAtTime(0.13, now + 0.06);
        cg.gain.exponentialRampToValueAtTime(0.0001, now + 0.21);
        charge.connect(cg);
        cg.connect(sfxMaster);
        charge.start(now);
        charge.stop(now + 0.22);

        createFilteredNoise(now + 0.18, 0.24, 'bandpass', 520, 2200, 1.3, 0.16);

        const impactAt = now + 0.43;
        createFilteredNoise(impactAt, 0.34, 'highpass', 2200, 900, 1.1, 0.22);
        const splashDrop = ctx.createOscillator();
        const sg = ctx.createGain();
        splashDrop.type = 'triangle';
        splashDrop.frequency.setValueAtTime(195, impactAt);
        splashDrop.frequency.exponentialRampToValueAtTime(48, impactAt + 0.24);
        sg.gain.setValueAtTime(0.24, impactAt);
        sg.gain.exponentialRampToValueAtTime(0.0001, impactAt + 0.26);
        splashDrop.connect(sg);
        sg.connect(sfxMaster);
        splashDrop.start(impactAt);
        splashDrop.stop(impactAt + 0.27);

        // Staggered ultrasonic liquid pulse ring chimes
        [0, 0.075, 0.15, 0.23].forEach((offset, idx) => {
          const t = impactAt + offset;
          const ring = ctx.createOscillator();
          const rg = ctx.createGain();
          ring.type = 'sine';
          const base = 760 - idx * 75;
          ring.frequency.setValueAtTime(base, t);
          ring.frequency.exponentialRampToValueAtTime(base * 1.48, t + 0.12);
          rg.gain.setValueAtTime(0.0001, t);
          rg.gain.exponentialRampToValueAtTime(0.14 - idx * 0.02, t + 0.015);
          rg.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
          ring.connect(rg);
          rg.connect(sfxMaster);
          ring.start(t);
          ring.stop(t + 0.19);
        });
        break;
      }
      case 'DAZZLING_GLEAM': {
        // 0.0s–0.3s Radiant crystal swell -> 0.3s bright prism flash -> 0.5s shimmering star impact chimes
        const swell = ctx.createOscillator();
        const sg = ctx.createGain();
        swell.type = 'sine';
        swell.frequency.setValueAtTime(523.25, now);
        swell.frequency.exponentialRampToValueAtTime(1046.5, now + 0.3);
        sg.gain.setValueAtTime(0.0001, now);
        sg.gain.exponentialRampToValueAtTime(0.14, now + 0.14);
        sg.gain.exponentialRampToValueAtTime(0.0001, now + 0.32);
        swell.connect(sg);
        sg.connect(sfxMaster);
        swell.start(now);
        swell.stop(now + 0.33);

        // 0.3s Flash wave bloom
        const flashAt = now + 0.3;
        createFilteredNoise(flashAt, 0.28, 'highpass', 3600, 1400, 1.4, 0.16);
        [783.99, 987.77, 1318.51].forEach((freq, i) => {
          createOsc(freq, 'triangle', flashAt + i * 0.02, 0.34, 0.085);
        });

        // 0.5s Target impact crystalline sparkle cascade
        const impactAt = now + 0.5;
        [1174.66, 1567.98, 2093.0, 2637.02].forEach((freq, i) => {
          createOsc(freq, 'sine', impactAt + i * 0.045, 0.32, 0.095);
        });
        break;
      }
      case 'HURRICANE': {
        // Rising gale wind buildup -> roaring cyclone vortex sweep & swirling confusion shimmer
        createFilteredNoise(now, 0.35, 'bandpass', 320, 1450, 2.1, 0.22);
        createFilteredNoise(now + 0.22, 0.72, 'bandpass', 1100, 480, 1.4, 0.28);
        createFilteredNoise(now + 0.28, 0.52, 'highpass', 2400, 950, 1.2, 0.14);

        const gale = ctx.createOscillator();
        const galeLfo = ctx.createOscillator();
        const galeLfoGain = ctx.createGain();
        const gg = ctx.createGain();
        gale.type = 'sawtooth';
        gale.frequency.setValueAtTime(165, now);
        gale.frequency.exponentialRampToValueAtTime(420, now + 0.42);
        gale.frequency.exponentialRampToValueAtTime(115, now + 0.96);

        galeLfo.type = 'sine';
        galeLfo.frequency.setValueAtTime(12, now);
        galeLfoGain.gain.setValueAtTime(55, now);
        galeLfo.connect(galeLfoGain);
        galeLfoGain.connect(gale.frequency);

        const galeLp = ctx.createBiquadFilter();
        galeLp.type = 'lowpass';
        galeLp.frequency.setValueAtTime(980, now);

        gg.gain.setValueAtTime(0.0001, now);
        gg.gain.exponentialRampToValueAtTime(0.14, now + 0.18);
        gg.gain.exponentialRampToValueAtTime(0.0001, now + 0.98);

        gale.connect(galeLp);
        galeLp.connect(gg);
        gg.connect(sfxMaster);
        gale.start(now);
        galeLfo.start(now);
        gale.stop(now + 1.0);
        galeLfo.stop(now + 1.0);

        // Brief swirling confusion chime accent near vortex peak
        [880, 1108.73, 1318.51].forEach((freq, i) => {
          createOsc(freq, 'sine', now + 0.52 + i * 0.06, 0.24, 0.065);
        });
        break;
      }
      case 'SCRATCH': {
        // Three crisp staggered claw-rake swipes matching the 3 diagonal scratch lines
        [0, 0.032, 0.064].forEach((offset, idx) => {
          const t = now + offset;
          createFilteredNoise(t, 0.11, 'bandpass', 2600 + idx * 240, 5200, 1.8, 0.22 - idx * 0.02);

          const rake = ctx.createOscillator();
          const rg = ctx.createGain();
          rake.type = 'triangle';
          rake.frequency.setValueAtTime(1650 + idx * 140, t);
          rake.frequency.exponentialRampToValueAtTime(520, t + 0.095);
          rg.gain.setValueAtTime(0.0001, t);
          rg.gain.exponentialRampToValueAtTime(0.14 - idx * 0.015, t + 0.01);
          rg.gain.exponentialRampToValueAtTime(0.0001, t + 0.105);
          rake.connect(rg);
          rg.connect(sfxMaster);
          rake.start(t);
          rake.stop(t + 0.115);
        });
        break;
      }
      case 'BULLET_SEED': {
        // Rapid-fire glowing seed barrage pops + crisp grass-leaf launch rush
        createFilteredNoise(now + 0.04, 0.36, 'bandpass', 1800, 3200, 1.5, 0.11);
        for (let i = 0; i < 8; i++) {
          const t = now + 0.065 + i * 0.058;
          const pop = ctx.createOscillator();
          const pg = ctx.createGain();
          pop.type = 'triangle';
          const f0 = 740 + (i % 3) * 110;
          pop.frequency.setValueAtTime(f0, t);
          pop.frequency.exponentialRampToValueAtTime(240, t + 0.055);
          pg.gain.setValueAtTime(0.0001, t);
          pg.gain.exponentialRampToValueAtTime(0.14, t + 0.008);
          pg.gain.exponentialRampToValueAtTime(0.0001, t + 0.068);
          pop.connect(pg);
          pg.connect(sfxMaster);
          pop.start(t);
          pop.stop(t + 0.075);
        }
        break;
      }
      case 'STONE_TOMB': {
        // Sudden radial 3D stone dome snap-in around center Pokémon (0.00–0.18s)
        createFilteredNoise(now, 0.18, 'bandpass', 300, 740, 1.3, 0.14);
        [0.01, 0.045, 0.085, 0.125].forEach((offset, idx) => {
          createOsc(320 + idx * 65, 'sine', now + offset, 0.11, 0.06);
        });

        // Staggered radial 3D stones traveling & slamming onto screen (0.36s..0.66s)
        [0.36, 0.41, 0.46, 0.51, 0.56, 0.61, 0.66].forEach((offset, idx) => {
          const t = now + offset;
          const slam = ctx.createOscillator();
          const sg = ctx.createGain();
          slam.type = 'triangle';
          slam.frequency.setValueAtTime(145 - idx * 6, t);
          slam.frequency.exponentialRampToValueAtTime(34, t + 0.16);
          sg.gain.setValueAtTime(0.0001, t);
          sg.gain.exponentialRampToValueAtTime(0.25 - idx * 0.012, t + 0.012);
          sg.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
          slam.connect(sg);
          sg.connect(sfxMaster);
          slam.start(t);
          slam.stop(t + 0.20);

          createFilteredNoise(t, 0.13, 'bandpass', 720 - idx * 35, 190, 1.6, 0.16);
          createFilteredNoise(t + 0.01, 0.09, 'highpass', 2600, 950, 1.4, 0.08);
        });

        // Final falling stone rumble tail (0.72s–1.02s)
        createFilteredNoise(now + 0.72, 0.30, 'lowpass', 580, 110, 1.0, 0.15);
        break;
      }
      case 'DRACO_METEOR': {
        // 0.00s–0.24s: Dragonic energy sphere charge + rising plasma whine
        const charge = ctx.createOscillator();
        const cg = ctx.createGain();
        charge.type = 'sawtooth';
        charge.frequency.setValueAtTime(185, now);
        charge.frequency.exponentialRampToValueAtTime(740, now + 0.23);
        cg.gain.setValueAtTime(0.0001, now);
        cg.gain.exponentialRampToValueAtTime(0.14, now + 0.10);
        cg.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
        charge.connect(cg);
        cg.connect(sfxMaster);
        charge.start(now);
        charge.stop(now + 0.25);

        // 0.24s: Firing single glowing orb straight up into sky
        createFilteredNoise(now + 0.23, 0.20, 'bandpass', 420, 2600, 1.4, 0.20);
        const launch = ctx.createOscillator();
        const lg = ctx.createGain();
        launch.type = 'triangle';
        launch.frequency.setValueAtTime(320, now + 0.24);
        launch.frequency.exponentialRampToValueAtTime(980, now + 0.42);
        lg.gain.setValueAtTime(0.0001, now + 0.24);
        lg.gain.exponentialRampToValueAtTime(0.16, now + 0.27);
        lg.gain.exponentialRampToValueAtTime(0.0001, now + 0.43);
        launch.connect(lg);
        lg.connect(sfxMaster);
        launch.start(now + 0.24);
        launch.stop(now + 0.44);

        // 0.44s: Apex brilliant flash & split burst
        createFilteredNoise(now + 0.435, 0.14, 'highpass', 3400, 1200, 1.4, 0.18);
        [1046.5, 1396.91].forEach((freq, idx) => {
          createOsc(freq, 'sine', now + 0.435 + idx * 0.02, 0.16, 0.09);
        });

        // 0.68s–0.92s: Staggered fiery meteor ground shockwave explosions + crackle
        [0.68, 0.72, 0.76, 0.80, 0.85, 0.90].forEach((offset, idx) => {
          const t = now + offset;
          const boom = ctx.createOscillator();
          const bg = ctx.createGain();
          boom.type = idx % 2 === 0 ? 'sawtooth' : 'triangle';
          boom.frequency.setValueAtTime(165 - idx * 8, t);
          boom.frequency.exponentialRampToValueAtTime(34, t + 0.18);
          bg.gain.setValueAtTime(0.0001, t);
          bg.gain.exponentialRampToValueAtTime(0.24 - idx * 0.015, t + 0.012);
          bg.gain.exponentialRampToValueAtTime(0.0001, t + 0.19);
          boom.connect(bg);
          bg.connect(sfxMaster);
          boom.start(t);
          boom.stop(t + 0.20);

          createFilteredNoise(t, 0.16, 'lowpass', 1450 - idx * 90, 210, 0.9, 0.18);
        });
        break;
      }
      case 'SOLAR_BEAM': {
        // 0.00s–1.10s: Shimmering sunlight gather harmonics
        [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((freq, idx) => {
          createOsc(freq, 'sine', now + idx * 0.14, 0.45, 0.055);
        });

        // 0.05s–1.25s: Rising harmonic solar core charge
        const chargeOsc = ctx.createOscillator();
        const chargeGain = ctx.createGain();
        chargeOsc.type = 'triangle';
        chargeOsc.frequency.setValueAtTime(185, now + 0.05);
        chargeOsc.frequency.exponentialRampToValueAtTime(880, now + 1.24);
        chargeGain.gain.setValueAtTime(0.0001, now + 0.05);
        chargeGain.gain.exponentialRampToValueAtTime(0.16, now + 1.15);
        chargeGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.28);
        chargeOsc.connect(chargeGain);
        chargeGain.connect(sfxMaster);
        chargeOsc.start(now + 0.05);
        chargeOsc.stop(now + 1.3);

        createFilteredNoise(now + 0.1, 1.12, 'bandpass', 600, 2800, 2.2, 0.08);

        // 1.24s: Brilliant solar release burst + sustained radiant plasma hum
        const blastOsc = ctx.createOscillator();
        const blastGain = ctx.createGain();
        blastOsc.type = 'sawtooth';
        blastOsc.frequency.setValueAtTime(340, now + 1.24);
        blastOsc.frequency.exponentialRampToValueAtTime(110, now + 2.45);
        blastGain.gain.setValueAtTime(0.0001, now + 1.24);
        blastGain.gain.exponentialRampToValueAtTime(0.24, now + 1.27);
        blastGain.gain.exponentialRampToValueAtTime(0.14, now + 2.05);
        blastGain.gain.exponentialRampToValueAtTime(0.0001, now + 2.55);
        blastOsc.connect(blastGain);
        blastGain.connect(sfxMaster);
        blastOsc.start(now + 1.24);
        blastOsc.stop(now + 2.58);

        createFilteredNoise(now + 1.24, 1.3, 'lowpass', 3600, 520, 0.85, 0.22);
        [880, 1174.66, 1760].forEach((freq, idx) => {
          createOsc(freq, 'sine', now + 1.24 + idx * 0.02, 0.95, 0.06);
        });
        break;
      }
      case 'ONE_M_VOLT': {
        // 1) 0.00s–1.96s: Filtered warm high-voltage coil hum with subtle 24Hz voltage flutter
        const hum1 = ctx.createOscillator();
        const hum2 = ctx.createOscillator();
        const humFilter = ctx.createBiquadFilter();
        const humGain = ctx.createGain();
        const flutterLfo = ctx.createOscillator();
        const flutterDepth = ctx.createGain();

        hum1.type = 'sawtooth';
        hum2.type = 'triangle';
        hum1.frequency.setValueAtTime(55, now);
        hum1.frequency.exponentialRampToValueAtTime(118, now + 0.80);
        hum1.frequency.exponentialRampToValueAtTime(148, now + 1.24);
        hum1.frequency.exponentialRampToValueAtTime(62, now + 1.94);

        hum2.frequency.setValueAtTime(110, now);
        hum2.frequency.exponentialRampToValueAtTime(236, now + 0.80);
        hum2.frequency.exponentialRampToValueAtTime(296, now + 1.24);
        hum2.frequency.exponentialRampToValueAtTime(124, now + 1.94);

        humFilter.type = 'lowpass';
        humFilter.frequency.setValueAtTime(260, now);
        humFilter.frequency.exponentialRampToValueAtTime(880, now + 0.82);
        humFilter.frequency.exponentialRampToValueAtTime(1120, now + 1.25);
        humFilter.frequency.exponentialRampToValueAtTime(220, now + 1.94);
        humFilter.Q.value = 1.6;

        humGain.gain.setValueAtTime(0.0001, now);
        humGain.gain.exponentialRampToValueAtTime(0.11, now + 0.28);
        humGain.gain.exponentialRampToValueAtTime(0.15, now + 0.82);
        humGain.gain.exponentialRampToValueAtTime(0.16, now + 1.26);
        humGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.96);

        flutterLfo.type = 'sine';
        flutterLfo.frequency.setValueAtTime(18, now);
        flutterLfo.frequency.exponentialRampToValueAtTime(34, now + 0.82);
        flutterLfo.frequency.exponentialRampToValueAtTime(20, now + 1.92);
        flutterDepth.gain.setValueAtTime(0.025, now);

        flutterLfo.connect(flutterDepth);
        flutterDepth.connect(humGain.gain);
        hum1.connect(humFilter);
        hum2.connect(humFilter);
        humFilter.connect(humGain);
        humGain.connect(sfxMaster);

        hum1.start(now);
        hum2.start(now);
        flutterLfo.start(now);
        hum1.stop(now + 1.98);
        hum2.stop(now + 1.98);
        flutterLfo.stop(now + 1.98);

        // 2) 0.00s–0.84s: Shimmering rising prismatic Z-Move harmonic charge chord
        const chargeFreqs = [440, 554.37, 659.25, 880, 1174.66];
        chargeFreqs.forEach((baseFreq, idx) => {
          const osc = ctx.createOscillator();
          const og = ctx.createGain();
          const t0 = now + idx * 0.045;
          osc.type = 'sine';
          osc.frequency.setValueAtTime(baseFreq * 0.78, t0);
          osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.65, now + 0.82);
          og.gain.setValueAtTime(0.0001, t0);
          og.gain.exponentialRampToValueAtTime(0.032 - idx * 0.003, now + 0.56);
          og.gain.exponentialRampToValueAtTime(0.042 - idx * 0.004, now + 0.80);
          og.gain.exponentialRampToValueAtTime(0.0001, now + 0.87);
          osc.connect(og);
          og.connect(sfxMaster);
          osc.start(t0);
          osc.stop(now + 0.89);
        });
        createFilteredNoise(now + 0.08, 0.74, 'bandpass', 650, 3800, 1.9, 0.085);

        // 3) 0.18s–0.77s: Accelerating crisp electric arc zaps before release
        [0.18, 0.34, 0.48, 0.60, 0.70, 0.77].forEach((offset, idx) => {
          const t = now + offset;
          createFilteredNoise(
            t,
            0.045,
            'bandpass',
            3200 + idx * 420,
            1500,
            2.8,
            0.095 + idx * 0.012
          );
          const chirp = ctx.createOscillator();
          const cg = ctx.createGain();
          chirp.type = 'triangle';
          chirp.frequency.setValueAtTime(2100 + idx * 280, t);
          chirp.frequency.exponentialRampToValueAtTime(340, t + 0.042);
          cg.gain.setValueAtTime(0.0001, t);
          cg.gain.exponentialRampToValueAtTime(0.055 + idx * 0.008, t + 0.004);
          cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.048);
          chirp.connect(cg);
          cg.connect(sfxMaster);
          chirp.start(t);
          chirp.stop(t + 0.052);
        });

        // 4) 0.82s & 1.24s: Dual layered sky-splitting thunderclaps + deep sub-bass drops
        [
          { offset: 0.82, subStart: 168, subEnd: 30, subGain: 0.29, crackGain: 0.24, rollDur: 0.56 },
          { offset: 1.24, subStart: 150, subEnd: 26, subGain: 0.32, crackGain: 0.26, rollDur: 0.72 },
        ].forEach(({ offset, subStart, subEnd, subGain, crackGain, rollDur }) => {
          const t = now + offset;
          const sub = ctx.createOscillator();
          const sg = ctx.createGain();
          sub.type = 'sine';
          sub.frequency.setValueAtTime(subStart, t);
          sub.frequency.exponentialRampToValueAtTime(subEnd, t + rollDur * 0.78);
          sg.gain.setValueAtTime(0.0001, t);
          sg.gain.exponentialRampToValueAtTime(subGain, t + 0.012);
          sg.gain.exponentialRampToValueAtTime(0.0001, t + rollDur);
          sub.connect(sg);
          sg.connect(sfxMaster);
          sub.start(t);
          sub.stop(t + rollDur + 0.02);

          // High-voltage whip crack transient
          createFilteredNoise(t, 0.09, 'highpass', 3600, 1200, 0.9, crackGain);
          // Mid thunder body snap
          createFilteredNoise(t, rollDur * 0.75, 'bandpass', 1450, 210, 0.75, 0.21);
          // Deep atmospheric thunder roll tail
          createFilteredNoise(t + 0.02, rollDur, 'lowpass', 540, 110, 0.65, 0.19);
        });

        // 5) 0.88s–1.72s: Cascading 7-bolt prismatic lightning crackle bursts
        [0.88, 0.96, 1.05, 1.14, 1.32, 1.44, 1.58, 1.72].forEach((offset, idx) => {
          const t = now + offset;
          const fade = idx >= 5 ? 1 - (idx - 4) * 0.22 : 1;
          createFilteredNoise(
            t,
            0.068,
            'bandpass',
            2800 + (idx % 3) * 1050,
            1150,
            2.1,
            0.14 * fade
          );
          const bolt = ctx.createOscillator();
          const bg = ctx.createGain();
          bolt.type = 'sine';
          bolt.frequency.setValueAtTime(1650 + (idx % 4) * 320, t);
          bolt.frequency.exponentialRampToValueAtTime(420, t + 0.06);
          bg.gain.setValueAtTime(0.0001, t);
          bg.gain.exponentialRampToValueAtTime(0.048 * fade, t + 0.005);
          bg.gain.exponentialRampToValueAtTime(0.0001, t + 0.068);
          bolt.connect(bg);
          bg.connect(sfxMaster);
          bolt.start(t);
          bolt.stop(t + 0.072);
        });

        // 6) 1.25s–1.92s: Resonant prismatic afterglow shimmer during convergence boom
        [523.25, 659.25, 783.99, 1046.5].forEach((freq, idx) => {
          createOsc(freq, 'sine', now + 1.25 + idx * 0.018, 0.66, 0.028);
        });
        break;
      }
      case 'FLAMETHROWER': {
        // 0.00s–0.23s: Rapid blue fireball mouth ignition buildup
        createFilteredNoise(now, 0.24, 'bandpass', 720, 2900, 1.8, 0.14);
        const ignOsc = ctx.createOscillator();
        const ignGain = ctx.createGain();
        ignOsc.type = 'triangle';
        ignOsc.frequency.setValueAtTime(140, now);
        ignOsc.frequency.exponentialRampToValueAtTime(520, now + 0.23);
        ignGain.gain.setValueAtTime(0.0001, now);
        ignGain.gain.exponentialRampToValueAtTime(0.16, now + 0.2);
        ignGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);
        ignOsc.connect(ignGain);
        ignGain.connect(sfxMaster);
        ignOsc.start(now);
        ignOsc.stop(now + 0.26);

        // 0.23s–0.98s: Roaring high-pressure blue plasma flamethrower torrent
        createFilteredNoise(now + 0.22, 0.78, 'lowpass', 3200, 480, 0.75, 0.28);
        createFilteredNoise(now + 0.23, 0.72, 'bandpass', 1400, 720, 1.1, 0.2);

        const roar = ctx.createOscillator();
        const rg = ctx.createGain();
        roar.type = 'sawtooth';
        roar.frequency.setValueAtTime(165, now + 0.22);
        roar.frequency.exponentialRampToValueAtTime(68, now + 0.96);
        rg.gain.setValueAtTime(0.0001, now + 0.22);
        rg.gain.exponentialRampToValueAtTime(0.24, now + 0.26);
        rg.gain.exponentialRampToValueAtTime(0.15, now + 0.78);
        rg.gain.exponentialRampToValueAtTime(0.0001, now + 0.99);
        roar.connect(rg);
        rg.connect(sfxMaster);
        roar.start(now + 0.22);
        roar.stop(now + 1.0);
        break;
      }
      case 'GMAX_WILDFIRE': {
        // 0.00s–0.22s: Deep Dynamax crimson surge & ignition whoosh
        createFilteredNoise(now, 0.24, 'bandpass', 420, 2200, 1.5, 0.16);
        const surge = ctx.createOscillator();
        const sg = ctx.createGain();
        surge.type = 'sawtooth';
        surge.frequency.setValueAtTime(72, now);
        surge.frequency.exponentialRampToValueAtTime(210, now + 0.22);
        sg.gain.setValueAtTime(0.0001, now);
        sg.gain.exponentialRampToValueAtTime(0.2, now + 0.19);
        sg.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
        surge.connect(sg);
        sg.connect(sfxMaster);
        surge.start(now);
        surge.stop(now + 0.25);

        // 0.20s–0.58s: Soaring phoenix shriek + roaring fire-wing sweep
        createFilteredNoise(now + 0.2, 0.42, 'bandpass', 1800, 620, 1.2, 0.24);
        const cry = ctx.createOscillator();
        const cg = ctx.createGain();
        cry.type = 'triangle';
        cry.frequency.setValueAtTime(680, now + 0.21);
        cry.frequency.exponentialRampToValueAtTime(1180, now + 0.31);
        cry.frequency.exponentialRampToValueAtTime(360, now + 0.56);
        cg.gain.setValueAtTime(0.0001, now + 0.21);
        cg.gain.exponentialRampToValueAtTime(0.14, now + 0.28);
        cg.gain.exponentialRampToValueAtTime(0.0001, now + 0.57);
        cry.connect(cg);
        cg.connect(sfxMaster);
        cry.start(now + 0.21);
        cry.stop(now + 0.58);

        // 0.53s–1.00s: Massive bottom wildfire impact boom & crackling blaze
        createFilteredNoise(now + 0.52, 0.48, 'lowpass', 2800, 340, 0.85, 0.34);
        const boom = ctx.createOscillator();
        const bg = ctx.createGain();
        boom.type = 'sine';
        boom.frequency.setValueAtTime(125, now + 0.52);
        boom.frequency.exponentialRampToValueAtTime(34, now + 0.94);
        bg.gain.setValueAtTime(0.0001, now + 0.52);
        bg.gain.exponentialRampToValueAtTime(0.32, now + 0.55);
        bg.gain.exponentialRampToValueAtTime(0.0001, now + 0.99);
        boom.connect(bg);
        bg.connect(sfxMaster);
        boom.start(now + 0.52);
        boom.stop(now + 1.0);
        break;
      }
      case 'WATER_GUN': {
        // 0.00s–0.18s: Quick pressurized bubble-orb charge
        createFilteredNoise(now, 0.19, 'bandpass', 540, 2400, 2.2, 0.13);
        const charge = ctx.createOscillator();
        const chg = ctx.createGain();
        charge.type = 'sine';
        charge.frequency.setValueAtTime(220, now);
        charge.frequency.exponentialRampToValueAtTime(640, now + 0.18);
        chg.gain.setValueAtTime(0.0001, now);
        chg.gain.exponentialRampToValueAtTime(0.14, now + 0.14);
        chg.gain.exponentialRampToValueAtTime(0.0001, now + 0.19);
        charge.connect(chg);
        chg.connect(sfxMaster);
        charge.start(now);
        charge.stop(now + 0.2);

        // 0.18s–0.98s: High-pressure rushing anime Water Gun jet + crisp frothy splash
        createFilteredNoise(now + 0.17, 0.81, 'bandpass', 2200, 920, 0.9, 0.28);
        createFilteredNoise(now + 0.18, 0.78, 'highpass', 2800, 1200, 0.7, 0.16);
        createFilteredNoise(now + 0.3, 0.65, 'lowpass', 1100, 380, 0.85, 0.18);
        break;
      }
      case 'ICE_SHARD': {
        // 0.00s–0.16s: Crystalline frost freeze-chime charge
        createFilteredNoise(now, 0.18, 'highpass', 3600, 6200, 1.8, 0.11);
        [1320, 1760, 2349].forEach((freq, idx) => {
          const chime = ctx.createOscillator();
          const cg = ctx.createGain();
          const t0 = now + idx * 0.032;
          chime.type = 'sine';
          chime.frequency.setValueAtTime(freq, t0);
          chime.frequency.exponentialRampToValueAtTime(freq * 1.18, t0 + 0.14);
          cg.gain.setValueAtTime(0.0001, t0);
          cg.gain.exponentialRampToValueAtTime(0.09, t0 + 0.015);
          cg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.18);
          chime.connect(cg);
          cg.connect(sfxMaster);
          chime.start(t0);
          chime.stop(t0 + 0.19);
        });

        // 0.12s–0.92s: Rapid sparkling barrage of rushing ice wind & sharp crystal shatters
        createFilteredNoise(now + 0.11, 0.78, 'bandpass', 4200, 1800, 1.3, 0.22);
        [0.14, 0.24, 0.34, 0.44, 0.56, 0.68].forEach((off, idx) => {
          const ping = ctx.createOscillator();
          const pg = ctx.createGain();
          const t = now + off;
          const f = 1900 + (idx % 3) * 520;
          ping.type = 'triangle';
          ping.frequency.setValueAtTime(f, t);
          ping.frequency.exponentialRampToValueAtTime(f * 0.62, t + 0.09);
          pg.gain.setValueAtTime(0.0001, t);
          pg.gain.exponentialRampToValueAtTime(0.085, t + 0.008);
          pg.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
          ping.connect(pg);
          pg.connect(sfxMaster);
          ping.start(t);
          ping.stop(t + 0.12);
        });
        break;
      }
      case 'AURORA_BEAM': {
        // 0.00s–0.18s: Shimmering prismatic aurora charge glissando
        createFilteredNoise(now, 0.22, 'highpass', 3200, 5800, 2.0, 0.09);
        [659.25, 880, 1174.66, 1567.98].forEach((freq, idx) => {
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          const t0 = now + idx * 0.028;
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, t0);
          osc.frequency.exponentialRampToValueAtTime(freq * 1.35, t0 + 0.16);
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.exponentialRampToValueAtTime(0.075, t0 + 0.02);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.2);
          osc.connect(g);
          g.connect(sfxMaster);
          osc.start(t0);
          osc.stop(t0 + 0.21);
        });

        // 0.14s–0.96s: Radiant choir-like rainbow beam hum + airy shimmer wind
        createFilteredNoise(now + 0.13, 0.82, 'bandpass', 2600, 1400, 1.4, 0.16);
        [523.25, 659.25, 783.99, 1046.5].forEach((freq, idx) => {
          const beamOsc = ctx.createOscillator();
          const lfo = ctx.createOscillator();
          const lfoGain = ctx.createGain();
          const bg = ctx.createGain();
          const t0 = now + 0.14;
          beamOsc.type = idx % 2 === 0 ? 'triangle' : 'sine';
          beamOsc.frequency.setValueAtTime(freq, t0);
          beamOsc.frequency.exponentialRampToValueAtTime(freq * 1.12, t0 + 0.42);
          beamOsc.frequency.exponentialRampToValueAtTime(freq * 0.94, t0 + 0.8);

          lfo.type = 'sine';
          lfo.frequency.setValueAtTime(11 + idx * 3, t0);
          lfoGain.gain.setValueAtTime(14 + idx * 4, t0);
          lfo.connect(lfoGain);
          lfoGain.connect(beamOsc.frequency);

          bg.gain.setValueAtTime(0.0001, t0);
          bg.gain.exponentialRampToValueAtTime(0.07, t0 + 0.08);
          bg.gain.setValueAtTime(0.065, t0 + 0.58);
          bg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.82);

          beamOsc.connect(bg);
          bg.connect(sfxMaster);
          lfo.start(t0);
          beamOsc.start(t0);
          lfo.stop(t0 + 0.83);
          beamOsc.stop(t0 + 0.83);
        });
        break;
      }
      case 'SMOKESCREEN': {
        // 0.01s–0.28s: ONLY a crisp pressurized smoke-release whistle + short steam hiss, then total silence
        createFilteredNoise(now + 0.01, 0.24, 'bandpass', 3600, 1900, 2.2, 0.22);
        createFilteredNoise(now + 0.01, 0.21, 'highpass', 4200, 2600, 1.4, 0.11);

        const whistle = ctx.createOscillator();
        const overtone = ctx.createOscillator();
        const lfo = ctx.createOscillator();
        const lfoGain = ctx.createGain();
        const wg = ctx.createGain();
        const og = ctx.createGain();
        const t0 = now + 0.015;

        whistle.type = 'sine';
        whistle.frequency.setValueAtTime(2150, t0);
        whistle.frequency.exponentialRampToValueAtTime(2880, t0 + 0.075);
        whistle.frequency.exponentialRampToValueAtTime(1580, t0 + 0.26);

        overtone.type = 'triangle';
        overtone.frequency.setValueAtTime(4300, t0);
        overtone.frequency.exponentialRampToValueAtTime(5200, t0 + 0.075);
        overtone.frequency.exponentialRampToValueAtTime(3050, t0 + 0.26);

        lfo.type = 'sine';
        lfo.frequency.setValueAtTime(34, t0);
        lfoGain.gain.setValueAtTime(45, t0);
        lfo.connect(lfoGain);
        lfoGain.connect(whistle.frequency);

        wg.gain.setValueAtTime(0.0001, t0);
        wg.gain.exponentialRampToValueAtTime(0.16, t0 + 0.025);
        wg.gain.exponentialRampToValueAtTime(0.09, t0 + 0.15);
        wg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.265);

        og.gain.setValueAtTime(0.0001, t0);
        og.gain.exponentialRampToValueAtTime(0.032, t0 + 0.025);
        og.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.22);

        whistle.connect(wg);
        overtone.connect(og);
        wg.connect(sfxMaster);
        og.connect(sfxMaster);

        lfo.start(t0);
        whistle.start(t0);
        overtone.start(t0);
        lfo.stop(t0 + 0.275);
        whistle.stop(t0 + 0.275);
        overtone.stop(t0 + 0.24);
        break;
      }
      case 'FAIRY_STORM': {
        // Silky swirling breeze + cascading harp/chime sparkle vortex (1.0s)
        createFilteredNoise(now, 0.96, 'bandpass', 700, 2600, 1.4, 0.14);
        createFilteredNoise(now + 0.12, 0.78, 'highpass', 2400, 4200, 1.2, 0.06);
        const notes = [659.25, 880, 1046.5, 1318.5, 1567.98, 1760, 2093, 2637];
        notes.forEach((freq, idx) => {
          createOsc(freq, 'sine', now + idx * 0.075, 0.34, 0.055);
          createOsc(freq * 1.5, 'triangle', now + idx * 0.075 + 0.02, 0.18, 0.018);
        });
        break;
      }
      case 'FIRE_STORM': {
        // Deep roaring flame vortex + soaring fire sweep + crackling ember pops (1.0s)
        createFilteredNoise(now, 0.96, 'lowpass', 260, 980, 0.9, 0.24);
        createFilteredNoise(now + 0.04, 0.88, 'bandpass', 420, 1950, 1.1, 0.22);
        const roar = ctx.createOscillator();
        const rg = ctx.createGain();
        roar.type = 'sawtooth';
        roar.frequency.setValueAtTime(62, now);
        roar.frequency.exponentialRampToValueAtTime(128, now + 0.45);
        roar.frequency.exponentialRampToValueAtTime(52, now + 0.95);
        const rf = ctx.createBiquadFilter();
        rf.type = 'lowpass';
        rf.frequency.setValueAtTime(240, now);
        rf.frequency.exponentialRampToValueAtTime(520, now + 0.45);
        rg.gain.setValueAtTime(0.0001, now);
        rg.gain.exponentialRampToValueAtTime(0.11, now + 0.16);
        rg.gain.exponentialRampToValueAtTime(0.0001, now + 0.96);
        roar.connect(rf);
        rf.connect(rg);
        rg.connect(sfxMaster);
        roar.start(now);
        roar.stop(now + 0.98);
        [0.14, 0.28, 0.42, 0.57, 0.72].forEach((off, i) => {
          createFilteredNoise(now + off, 0.05, 'bandpass', 2600 + i * 380, 1200, 3.0, 0.11);
        });
        break;
      }
      case 'ICE_STORM': {
        // Howling arctic blizzard gale + glassy frost crystal chimes (1.0s)
        createFilteredNoise(now, 0.96, 'bandpass', 950, 3400, 1.8, 0.18);
        createFilteredNoise(now + 0.06, 0.86, 'highpass', 3000, 5200, 1.1, 0.11);
        const howl = ctx.createOscillator();
        const hg = ctx.createGain();
        howl.type = 'sine';
        howl.frequency.setValueAtTime(420, now);
        howl.frequency.exponentialRampToValueAtTime(860, now + 0.42);
        howl.frequency.exponentialRampToValueAtTime(510, now + 0.94);
        hg.gain.setValueAtTime(0.0001, now);
        hg.gain.exponentialRampToValueAtTime(0.06, now + 0.22);
        hg.gain.exponentialRampToValueAtTime(0.0001, now + 0.95);
        howl.connect(hg);
        hg.connect(sfxMaster);
        howl.start(now);
        howl.stop(now + 0.97);
        [1567.98, 2093, 2637, 3135.96, 3520].forEach((freq, i) => {
          createOsc(freq, 'sine', now + 0.08 + i * 0.12, 0.22, 0.032);
        });
        break;
      }
      case 'LEAF_STORM': {
        // Rushing emerald tempest + crisp fluttering razor-leaf slices (1.0s)
        createFilteredNoise(now, 0.95, 'bandpass', 540, 2150, 1.3, 0.20);
        createFilteredNoise(now + 0.1, 0.78, 'lowpass', 480, 240, 0.8, 0.11);
        [0.08, 0.18, 0.29, 0.40, 0.51, 0.63, 0.75].forEach((off, i) => {
          const t = now + off;
          createFilteredNoise(t, 0.055, 'bandpass', 2400 + (i % 3) * 650, 900, 2.6, 0.13);
          const slice = ctx.createOscillator();
          const sg = ctx.createGain();
          slice.type = 'triangle';
          slice.frequency.setValueAtTime(980 + (i % 3) * 240, t);
          slice.frequency.exponentialRampToValueAtTime(320, t + 0.05);
          sg.gain.setValueAtTime(0.0001, t);
          sg.gain.exponentialRampToValueAtTime(0.04, t + 0.008);
          sg.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);
          slice.connect(sg);
          sg.connect(sfxMaster);
          slice.start(t);
          slice.stop(t + 0.06);
        });
        break;
      }
      case 'WATER_STORM': {
        // Surging swirling waterspout rush + cascading glossy bubble pops (1.0s)
        createFilteredNoise(now, 0.96, 'lowpass', 320, 1280, 1.1, 0.24);
        createFilteredNoise(now + 0.05, 0.88, 'bandpass', 620, 2400, 1.4, 0.19);
        createFilteredNoise(now + 0.15, 0.72, 'highpass', 2200, 3600, 0.9, 0.08);
        [0.10, 0.21, 0.33, 0.44, 0.56, 0.68, 0.80].forEach((off, i) => {
          const t = now + off;
          const bub = ctx.createOscillator();
          const bg = ctx.createGain();
          bub.type = 'sine';
          const base = 360 + (i % 4) * 145;
          bub.frequency.setValueAtTime(base, t);
          bub.frequency.exponentialRampToValueAtTime(base * 2.15, t + 0.065);
          bg.gain.setValueAtTime(0.0001, t);
          bg.gain.exponentialRampToValueAtTime(0.055, t + 0.014);
          bg.gain.exponentialRampToValueAtTime(0.0001, t + 0.072);
          bub.connect(bg);
          bg.connect(sfxMaster);
          bub.start(t);
          bub.stop(t + 0.078);
        });
        break;
      }
    }

    if ('vibrate' in navigator) {
      navigator.vibrate(
        element === 'PIKACHU' || element === 'LIGHTNING'
          ? [35, 30, 55, 30, 40]
          : element === 'SHADOW_BALL' || element === 'DARK_PULSE'
            ? [40, 35, 70, 30, 45]
            : element === 'POKEMON_BREAK'
              ? [45, 25, 85, 30, 45]
              : element === 'STONE_TOMB'
                ? [55, 30, 65, 30, 75, 35, 90]
                : element === 'DRACO_METEOR'
                  ? [40, 25, 65, 25, 85, 30, 100]
                  : element === 'SOLAR_BEAM'
                    ? [30, 30, 45, 25, 110, 30, 60]
                    : element === 'ONE_M_VOLT'
                      ? [40, 30, 60, 25, 110, 35, 120, 30, 80]
                      : element === 'FLAMETHROWER'
                        ? [30, 20, 115, 25, 65]
                        : element === 'GMAX_WILDFIRE'
                          ? [35, 20, 75, 25, 130, 30, 70]
                          : element === 'WATER_GUN'
                            ? [25, 15, 95, 20, 55]
                            : element === 'ICE_SHARD'
                              ? [20, 18, 28, 18, 32, 18, 45, 20, 35]
                              : element === 'AURORA_BEAM'
                                ? [25, 18, 85, 22, 60]
                                : element === 'SMOKESCREEN'
                                  ? [45]
                                  : element === 'FAIRY_STORM'
                                    ? [25, 20, 35, 20, 45, 20, 30]
                                    : element === 'FIRE_STORM'
                                      ? [40, 20, 85, 25, 70]
                                      : element === 'ICE_STORM'
                                        ? [30, 18, 55, 18, 65]
                                        : element === 'LEAF_STORM'
                                          ? [22, 16, 30, 16, 38, 16, 48]
                                          : element === 'WATER_STORM'
                                            ? [35, 18, 70, 20, 60]
                                            : [50, 50, 50]
      );
    }
  } catch {
    // ignore audio errors
  }
}

// Chiptune 8-bit battle loop used automatically when offline or remote BGM is unreachable
const SYNTH_BGM_LEAD = [
  329.63, 392.0, 440.0, 493.88, 523.25, 493.88, 440.0, 392.0,
  349.23, 440.0, 493.88, 587.33, 523.25, 493.88, 440.0, 392.0,
];
const SYNTH_BGM_BASS = [
  164.81, 164.81, 196.0, 196.0, 220.0, 220.0, 196.0, 196.0,
  174.61, 174.61, 196.0, 196.0, 164.81, 164.81, 146.83, 196.0,
];

function stopSynthBgm(): void {
  if (synthBgmTimer !== null) {
    clearInterval(synthBgmTimer);
    synthBgmTimer = null;
  }
}

function ensureAudioContext(): AudioContext | null {
  if (audioContext) return audioContext;
  if (typeof window === 'undefined') return null;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    audioContext = new AudioCtx();
    return audioContext;
  } catch {
    return null;
  }
}

function startSynthBgm(): void {
  if (synthBgmTimer !== null || !soundEnabled || isMutedState) return;
  const ctx = ensureAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }
  const playBeat = () => {
    if (!audioContext || !soundEnabled || isMutedState || !bgMusicDesiredActive || bgMusicPausedByLockdown) {
      stopSynthBgm();
      return;
    }
    try {
      const ctx = audioContext;
      const idx = synthBgmStep % SYNTH_BGM_LEAD.length;
      synthBgmStep += 1;
      const now = ctx.currentTime;

      const lead = ctx.createOscillator();
      const leadGain = ctx.createGain();
      lead.type = 'square';
      lead.frequency.setValueAtTime(SYNTH_BGM_LEAD[idx], now);
      leadGain.gain.setValueAtTime(0.0001, now);
      leadGain.gain.exponentialRampToValueAtTime(0.025, now + 0.015);
      leadGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.17);
      lead.connect(leadGain);
      leadGain.connect(ctx.destination);
      lead.start(now);
      lead.stop(now + 0.18);

      const bass = ctx.createOscillator();
      const bassGain = ctx.createGain();
      bass.type = 'triangle';
      bass.frequency.setValueAtTime(SYNTH_BGM_BASS[idx], now);
      bassGain.gain.setValueAtTime(0.0001, now);
      bassGain.gain.exponentialRampToValueAtTime(0.032, now + 0.015);
      bassGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
      bass.connect(bassGain);
      bassGain.connect(ctx.destination);
      bass.start(now);
      bass.stop(now + 0.19);
    } catch {
      // ignore scheduler glitch
    }
  };
  playBeat();
  synthBgmTimer = setInterval(playBeat, 200);
}

function startActiveBgm(): void {
  if (isMutedState || !bgMusicDesiredActive || bgMusicPausedByLockdown) return;
  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (isOffline) {
    startSynthBgm();
    return;
  }
  if (!bgMusicEl) {
    bgMusicEl = new Audio(BGM_URL);
    bgMusicEl.loop = true;
    bgMusicEl.volume = 0.15;
    bgMusicEl.addEventListener('error', () => {
      if (bgMusicDesiredActive && !isMutedState && !bgMusicPausedByLockdown) {
        startSynthBgm();
      }
    });
  }
  bgMusicEl
    .play()
    .then(() => {
      stopSynthBgm();
    })
    .catch(() => {
      if (bgMusicDesiredActive && !isMutedState && !bgMusicPausedByLockdown) {
        startSynthBgm();
      }
    });
}

function stopActiveBgm(): void {
  if (bgMusicEl && !bgMusicEl.paused) {
    bgMusicEl.pause();
  }
  stopSynthBgm();
}

export function getMuted(): boolean {
  return isMutedState;
}

export function toggleMute(): boolean {
  isMutedState = !isMutedState;
  if (isMutedState) {
    stopActiveBgm();
  } else if (bgMusicDesiredActive && !bgMusicPausedByLockdown) {
    startActiveBgm();
  }
  return isMutedState;
}

export function toggleBgm(): boolean {
  if (!bgMusicDesiredActive) {
    bgMusicDesiredActive = true;
    bgMusicPausedByLockdown = false;
    startActiveBgm();
    return true;
  } else {
    bgMusicDesiredActive = false;
    bgMusicPausedByLockdown = false;
    stopActiveBgm();
    return false;
  }
}

export function pauseBgmForLockdown(): void {
  if (bgMusicDesiredActive) {
    bgMusicPausedByLockdown = true;
    stopActiveBgm();
  }
}

export function resumeBgmAfterLockdown(): void {
  if (bgMusicPausedByLockdown) {
    bgMusicPausedByLockdown = false;
    if (bgMusicDesiredActive && !isMutedState) {
      startActiveBgm();
    }
  }
}

// ============================================================================
// Synced Mini Celebration Audio (Corner Anar + Sky-Shot Patakha)
// Triggered directly by animation frames so audio & visuals stay 100% locked.
// ============================================================================
const miniCelebMasterGains = new Set<GainNode>();
let miniCelebNoiseBuf: AudioBuffer | null = null;
let miniCelebNoiseCtx: AudioContext | null = null;

function getMiniCelebNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (miniCelebNoiseBuf && miniCelebNoiseCtx === ctx) return miniCelebNoiseBuf;
  const len = Math.max(1, Math.floor(ctx.sampleRate * 3.5));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  // Slightly warm pink-tinted noise so fountain & bursts sound natural, not harsh static
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < len; i++) {
    const white = Math.random() * 2 - 1;
    b0 = 0.997 * b0 + white * 0.029;
    b1 = 0.985 * b1 + white * 0.032;
    b2 = 0.950 * b2 + white * 0.048;
    data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.55) * 0.72));
  }
  miniCelebNoiseBuf = buf;
  miniCelebNoiseCtx = ctx;
  return buf;
}

function createMiniCelebBus(ctx: AudioContext, volume: number, releaseAtSec: number): GainNode {
  const now = ctx.currentTime;
  const master = ctx.createGain();
  master.gain.setValueAtTime(Math.max(0.001, Math.min(1, volume)), now);
  master.connect(ctx.destination);
  miniCelebMasterGains.add(master);
  const cleanupMs = Math.max(150, Math.ceil((releaseAtSec - now) * 1000) + 120);
  window.setTimeout(() => {
    miniCelebMasterGains.delete(master);
    try {
      master.disconnect();
    } catch {
      // ignore disconnect errors
    }
  }, cleanupMs);
  return master;
}

export function stopMiniCelebrationAudio(): void {
  if (!audioContext || miniCelebMasterGains.size === 0) return;
  const now = audioContext.currentTime;
  miniCelebMasterGains.forEach((gain) => {
    try {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(Math.max(0.0001, gain.gain.value), now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);
    } catch {
      // ignore
    }
  });
}

export function startAnarFountainAudio(durationSec = 3.15, volume = 0.28): void {
  if (!soundEnabled || isMutedState) return;
  if (!audioContext) initAudio();
  if (!audioContext) return;
  try {
    if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
    const ctx = audioContext;
    const now = ctx.currentTime;
    const dur = Math.max(0.4, Math.min(4.5, durationSec));
    const noise = getMiniCelebNoiseBuffer(ctx);
    const bus = createMiniCelebBus(ctx, volume, now + dur + 0.35);

    // 1) Initial match-ignition "fwoosh" flare
    const igSrc = ctx.createBufferSource();
    igSrc.buffer = noise;
    const igFlt = ctx.createBiquadFilter();
    igFlt.type = 'bandpass';
    igFlt.frequency.setValueAtTime(620, now);
    igFlt.frequency.exponentialRampToValueAtTime(2400, now + 0.16);
    igFlt.Q.value = 0.9;
    const igGain = ctx.createGain();
    igGain.gain.setValueAtTime(0.0001, now);
    igGain.gain.exponentialRampToValueAtTime(0.32, now + 0.035);
    igGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
    igSrc.connect(igFlt).connect(igGain).connect(bus);
    igSrc.start(now, 0, 0.26);

    // 2) Continuous pressurized dual corner Anar jet hiss (warm mid + airy shimmer)
    const midSrc = ctx.createBufferSource();
    midSrc.buffer = noise;
    midSrc.loop = true;
    const midFlt = ctx.createBiquadFilter();
    midFlt.type = 'bandpass';
    midFlt.frequency.setValueAtTime(1950, now);
    midFlt.frequency.exponentialRampToValueAtTime(2950, now + dur * 0.55);
    midFlt.frequency.exponentialRampToValueAtTime(1650, now + dur);
    midFlt.Q.value = 0.72;
    const midGain = ctx.createGain();
    midGain.gain.setValueAtTime(0.0001, now);
    midGain.gain.exponentialRampToValueAtTime(0.24, now + 0.12);
    midGain.gain.setValueAtTime(0.24, now + Math.max(0.2, dur - 0.52));
    midGain.gain.exponentialRampToValueAtTime(0.0001, now + dur + 0.14);
    midSrc.connect(midFlt).connect(midGain).connect(bus);
    midSrc.start(now, 0.2, dur + 0.18);

    const airSrc = ctx.createBufferSource();
    airSrc.buffer = noise;
    airSrc.loop = true;
    const airFlt = ctx.createBiquadFilter();
    airFlt.type = 'highpass';
    airFlt.frequency.setValueAtTime(4300, now);
    const airGain = ctx.createGain();
    airGain.gain.setValueAtTime(0.0001, now);
    airGain.gain.exponentialRampToValueAtTime(0.11, now + 0.14);
    airGain.gain.setValueAtTime(0.11, now + Math.max(0.2, dur - 0.58));
    airGain.gain.exponentialRampToValueAtTime(0.0001, now + dur + 0.08);
    airSrc.connect(airFlt).connect(airGain).connect(bus);
    airSrc.start(now, 1.1, dur + 0.12);

    // 3) Crisp randomized Diwali "chut-put" titanium spark crackles
    const popCount = Math.floor(dur * 9.5);
    for (let i = 0; i < popCount; i++) {
      const frac = i / Math.max(1, popCount);
      const t = now + 0.10 + frac * (dur - 0.22) + (Math.random() - 0.5) * 0.05;
      if (t < now) continue;
      const fade = frac > 0.78 ? Math.max(0.15, (1 - frac) / 0.22) : 1;
      const pSrc = ctx.createBufferSource();
      pSrc.buffer = noise;
      const pFlt = ctx.createBiquadFilter();
      pFlt.type = 'bandpass';
      pFlt.frequency.setValueAtTime(3400 + Math.random() * 2800, t);
      pFlt.Q.value = 3.4;
      const pGain = ctx.createGain();
      pGain.gain.setValueAtTime(0.0001, t);
      pGain.gain.exponentialRampToValueAtTime((0.08 + Math.random() * 0.09) * fade, t + 0.004);
      pGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.024 + Math.random() * 0.014);
      pSrc.connect(pFlt).connect(pGain).connect(bus);
      pSrc.start(t, Math.random() * 2.2, 0.045);
    }
  } catch {
    // ignore audio errors
  }
}

export function playPatakhaLaunchAudio(durationSec = 0.72, basePitch = 520, volume = 0.22): void {
  if (!soundEnabled || isMutedState) return;
  if (!audioContext) initAudio();
  if (!audioContext) return;
  try {
    if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
    const ctx = audioContext;
    const now = ctx.currentTime;
    const dur = Math.max(0.25, Math.min(1.5, durationSec));
    const noise = getMiniCelebNoiseBuffer(ctx);
    const bus = createMiniCelebBus(ctx, volume, now + dur + 0.08);

    // Subtle rising rocket whistle (soft sine, never piercing)
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(basePitch, now);
    osc.frequency.exponentialRampToValueAtTime(basePitch * 2.55, now + dur * 0.92);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.0001, now);
    og.gain.exponentialRampToValueAtTime(0.08, now + 0.06);
    og.gain.exponentialRampToValueAtTime(0.045, now + dur * 0.78);
    og.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(og).connect(bus);
    osc.start(now);
    osc.stop(now + dur + 0.03);

    // Sparkling comet tail whoosh
    const nSrc = ctx.createBufferSource();
    nSrc.buffer = noise;
    const nFlt = ctx.createBiquadFilter();
    nFlt.type = 'bandpass';
    nFlt.frequency.setValueAtTime(1400, now);
    nFlt.frequency.exponentialRampToValueAtTime(3600, now + dur);
    nFlt.Q.value = 1.6;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.0001, now);
    ng.gain.exponentialRampToValueAtTime(0.18, now + 0.05);
    ng.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    nSrc.connect(nFlt).connect(ng).connect(bus);
    nSrc.start(now, Math.random() * 1.5, dur + 0.04);
  } catch {
    // ignore audio errors
  }
}

export function playPatakhaBurstAudio(power = 1, volume = 0.36): void {
  if (!soundEnabled || isMutedState) return;
  if (!audioContext) initAudio();
  if (!audioContext) return;
  try {
    if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
    const ctx = audioContext;
    const now = ctx.currentTime;
    const scale = Math.max(0.6, Math.min(1.4, power));
    const noise = getMiniCelebNoiseBuffer(ctx);
    const bus = createMiniCelebBus(ctx, volume, now + 1.05);

    // 1) Tight aerial shell thump (sub drop)
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(128, now);
    sub.frequency.exponentialRampToValueAtTime(30, now + 0.34);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.0001, now);
    sg.gain.exponentialRampToValueAtTime(0.42 * scale, now + 0.008);
    sg.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);
    sub.connect(sg).connect(bus);
    sub.start(now);
    sub.stop(now + 0.45);

    // 2) Sharp bright shell crack
    const snap = ctx.createBufferSource();
    snap.buffer = noise;
    const snapFlt = ctx.createBiquadFilter();
    snapFlt.type = 'highpass';
    snapFlt.frequency.setValueAtTime(1850, now);
    const snapGain = ctx.createGain();
    snapGain.gain.setValueAtTime(0.0001, now);
    snapGain.gain.exponentialRampToValueAtTime(0.32 * scale, now + 0.004);
    snapGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.095);
    snap.connect(snapFlt).connect(snapGain).connect(bus);
    snap.start(now, Math.random() * 1.8, 0.12);

    // 3) Warm echoing sky bloom rumble
    const boom = ctx.createBufferSource();
    boom.buffer = noise;
    const boomFlt = ctx.createBiquadFilter();
    boomFlt.type = 'lowpass';
    boomFlt.frequency.setValueAtTime(980, now);
    boomFlt.frequency.exponentialRampToValueAtTime(140, now + 0.72);
    const boomGain = ctx.createGain();
    boomGain.gain.setValueAtTime(0.0001, now);
    boomGain.gain.exponentialRampToValueAtTime(0.28 * scale, now + 0.018);
    boomGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.78);
    boom.connect(boomFlt).connect(boomGain).connect(bus);
    boom.start(now, Math.random() * 1.5, 0.82);

    // 4) Delayed cascading golden glitter crackle scatter
    const crackles = 7;
    for (let c = 0; c < crackles; c++) {
      const ct = now + 0.16 + c * 0.052 + Math.random() * 0.038;
      const cSrc = ctx.createBufferSource();
      cSrc.buffer = noise;
      const cFlt = ctx.createBiquadFilter();
      cFlt.type = 'bandpass';
      cFlt.frequency.setValueAtTime(3600 + Math.random() * 2400, ct);
      cFlt.Q.value = 3.0;
      const cg = ctx.createGain();
      cg.gain.setValueAtTime(0.0001, ct);
      cg.gain.exponentialRampToValueAtTime(0.11 * scale * (1 - c / (crackles + 2)), ct + 0.004);
      cg.gain.exponentialRampToValueAtTime(0.0001, ct + 0.028);
      cSrc.connect(cFlt).connect(cg).connect(bus);
      cSrc.start(ct, Math.random() * 2.0, 0.04);
    }
  } catch {
    // ignore audio errors
  }
}

