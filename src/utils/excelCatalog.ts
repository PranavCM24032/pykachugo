import {
  MAX_POKEMON_ID,
  MAX_PUZZLE_ID,
  type MapRewardMode,
  type MemeEntry,
  type Puzzle,
  type RevealMode,
  type TeamEntry,
} from '../types/game';
import { normalizeRevealMode } from './revealMode';
import { normalizeMapReward } from './mapProgress';
import { getSiteUrl } from '../services/siteUrl';
import { MAX_ATTACK_ID } from './elementResolver';

export interface ParsedSpreadsheetResult<T> {
  valid: T[];
  errors: { row: number; reason: string }[];
  rawCount: number;
}

function normalizeHeader(key: string): string {
  return String(key || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function normalizeRow(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  Object.entries(raw).forEach(([k, v]) => {
    const nk = normalizeHeader(k);
    if (nk) out[nk] = v;
  });
  return out;
}

export function parseCsvText(text: string): Record<string, unknown>[] {
  const normalized = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let closedQuote = false;

  for (let i = 0; i < normalized.length; i += 1) {
    const char = normalized[i];
    if (quoted) {
      if (char === '"' && normalized[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
        closedQuote = true;
      } else {
        field += char;
      }
    } else if (char === '"' && field.length === 0) {
      quoted = true;
    } else if (char === '"') {
      throw new Error('Invalid CSV: quote inside an unquoted field.');
    } else if (char === ',') {
      row.push(field);
      field = '';
      closedQuote = false;
    } else if (char === '\n') {
      row.push(field);
      if (row.some((value) => value.trim() !== '')) rows.push(row);
      row = [];
      field = '';
      closedQuote = false;
    } else if (char !== '\r') {
      if (closedQuote) {
        throw new Error('Invalid CSV: unexpected character after a closing quote.');
      }
      field += char;
    }
  }

  if (quoted) {
    throw new Error('Invalid CSV: unterminated quoted field. Check for a missing closing quote.');
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((value) => value.trim() !== '')) rows.push(row);
  }
  if (rows.length === 0) return [];

  const headers = rows[0].map((header) => String(header || '').trim());
  return rows.slice(1).map((values) =>
    Object.fromEntries(headers.map((header, index) => [header, values[index] ?? '']))
  );
}

function csvEscape(value: unknown): string {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csvFromRows(rows: Record<string, unknown>[], headers?: string[]): string {
  const resolvedHeaders = headers || (rows[0] ? Object.keys(rows[0]) : []);
  const lines = [
    resolvedHeaders.map(csvEscape).join(','),
    ...rows.map((row) => resolvedHeaders.map((header) => csvEscape(row[header])).join(',')),
  ];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function downloadCsv(filename: string, rows: Record<string, unknown>[], headers?: string[]): void {
  const blob = new Blob([csvFromRows(rows, headers)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function pickStr(row: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const val = row[k];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      return String(val).trim();
    }
  }
  return '';
}

function pickNum(row: Record<string, unknown>, keys: string[], fallback = 0): number {
  for (const k of keys) {
    const val = row[k];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      const n = Number(val);
      if (!Number.isNaN(n)) return n;
    }
  }
  return fallback;
}

function sanitizeId(raw: string, maxLen: number): string {
  return raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxLen);
}

async function readFirstSheetRows(file: File): Promise<Record<string, unknown>[]> {
  if (!/\.(csv|txt)$/i.test(file.name)) {
    throw new Error('Only CSV files are supported. Download the CSV template and import that file.');
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error('CSV file is too large. Maximum size is 5 MB.');
  }
  const buf = await file.arrayBuffer();
  const text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  return parseCsvText(text);
}

// ==========================================
// TEAMS EXCEL PARSER & TEMPLATE
// ==========================================
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function parseEmailList(values: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  values.forEach((raw) => {
    String(raw || '')
      .split(/[,;\n\r\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
      .forEach((email) => {
        if (EMAIL_RE.test(email) && !seen.has(email)) {
          seen.add(email);
          out.push(email);
        }
      });
  });
  return out;
}

export async function parseTeamsSpreadsheet(
  file: File
): Promise<ParsedSpreadsheetResult<TeamEntry>> {
  const rawRows = await readFirstSheetRows(file);
  const valid: TeamEntry[] = [];
  const errors: { row: number; reason: string }[] = [];

  rawRows.forEach((raw, idx) => {
    const rowNum = idx + 2;
    const r = normalizeRow(raw);

    const team = pickStr(r, ['team', 'teamname', 'name']);
    const rawTid = pickStr(r, ['tid', 'teamid', 'id']);
    const securityKey = pickStr(r, ['securitykey', 'key', 'password', 'pin', 'code']);
    if (!securityKey) {
      errors.push({ row: rowNum, reason: 'Missing team security key (column: securityKey / key)' });
      return;
    }

    if (!team) {
      errors.push({ row: rowNum, reason: 'Missing team name (column: team / teamName)' });
      return;
    }
    const tid = sanitizeId((rawTid || `T${String(idx + 1).padStart(3, '0')}`).toUpperCase(), 32);
    if (!tid) {
      errors.push({ row: rowNum, reason: 'Invalid TID characters' });
      return;
    }

    const combinedMembers = pickStr(r, ['teammembers', 'members']);
    let members: string[] = [];
    if (combinedMembers) {
      members = combinedMembers
        .split(/[,|;\n]+/)
        .map((m) => m.trim())
        .filter(Boolean);
    } else {
      for (let mIdx = 1; mIdx <= 12; mIdx++) {
        const val = pickStr(r, [`member${mIdx}`, `player${mIdx}`, `m${mIdx}`]);
        if (val) members.push(val);
      }
    }

    const rawEmailSources: string[] = [];
    const primaryEmailRaw = pickStr(r, ['email', 'emailid', 'teamemail', 'emails', 'mail']);
    if (primaryEmailRaw) rawEmailSources.push(primaryEmailRaw);
    for (let eIdx = 1; eIdx <= 12; eIdx++) {
      const val = pickStr(r, [`email${eIdx}`, `memberemail${eIdx}`]);
      if (val) rawEmailSources.push(val);
    }
    members.forEach((m) => {
      if (m.includes('@')) rawEmailSources.push(m);
    });

    const emails = parseEmailList(rawEmailSources).slice(0, 12);
    if (emails.length === 0) {
      errors.push({ row: rowNum, reason: 'Missing valid email ID (column: email / emailId)' });
      return;
    }

    valid.push({
      tid,
      team: team.slice(0, 60),
      email: emails[0],
      emails,
      securityKey: securityKey.slice(0, 64),
      team_members: members.slice(0, 12),
    });
  });

  return { valid, errors, rawCount: rawRows.length };
}

export function downloadTeamsTemplateXlsx(): void {
  const rows = [
    {
      tid: 'T051',
      team: 'PIKA SQUAD',
      email: 'ash@pykachu.go, misty@pykachu.go',
      securityKey: 'PIKA123',
      member1: 'Ash Ketchum',
      member2: 'Misty Waterflower',
      member3: 'Brock Harrison',
      member4: 'Pikachu',
    },
    {
      tid: 'T052',
      team: 'CODE CHARIZARD',
      email: 'red@pykachu.go',
      securityKey: 'FIRE999',
      member1: 'Red',
      member2: 'Blue',
      member3: 'Green',
      member4: '',
    },
  ];
  downloadCsv('pykachu_teams_template.csv', rows);
}

export function exportTeamsToXlsx(teams: TeamEntry[]): void {
  const rows = teams.map((t) => ({
    tid: t.tid,
    team: t.team,
    email:
      t.emails && t.emails.length > 0
        ? t.emails.join(', ')
        : t.email || '',
    securityKey: t.securityKey,
    team_members: (t.team_members || []).join(', '),
    member1: t.team_members?.[0] || '',
    member2: t.team_members?.[1] || '',
    member3: t.team_members?.[2] || '',
    member4: t.team_members?.[3] || '',
    source: 'PYKACHU_GO',
  }));
  downloadCsv(`pykachu_teams_${new Date().toISOString().slice(0, 10)}.csv`, rows);
}

// ==========================================
// MEMES EXCEL PARSER & TEMPLATE
// ==========================================
export async function parseMemesSpreadsheet(
  file: File
): Promise<ParsedSpreadsheetResult<MemeEntry>> {
  const rawRows = await readFirstSheetRows(file);
  const valid: MemeEntry[] = [];
  const errors: { row: number; reason: string }[] = [];

  rawRows.forEach((raw, idx) => {
    const rowNum = idx + 2;
    const r = normalizeRow(raw);

    const rawId = pickStr(r, ['memeid', 'id', 'code']);
    const ytlink = pickStr(r, ['ytlink', 'youtubelink', 'youtube', 'url', 'link']);
    const starttime = Math.max(0, Math.floor(pickNum(r, ['starttime', 'start', 'startsec'], 0)));
    const endtime = Math.max(0, Math.floor(pickNum(r, ['endtime', 'end', 'endsec'], 0)));

    if (!rawId) {
      errors.push({ row: rowNum, reason: 'Missing memeid (e.g. M03)' });
      return;
    }
    if (!ytlink || ytlink.length < 5) {
      errors.push({ row: rowNum, reason: 'Missing or invalid ytlink' });
      return;
    }

    const memeid = sanitizeId(rawId.toUpperCase(), 32);
    if (!memeid) {
      errors.push({ row: rowNum, reason: 'Invalid memeid format' });
      return;
    }

    valid.push({
      memeid,
      ytlink: ytlink.slice(0, 512),
      starttime,
      endtime: endtime > 0 && endtime < starttime ? starttime : endtime,
    });
  });

  return { valid, errors, rawCount: rawRows.length };
}

export function downloadMemesTemplateXlsx(): void {
  const rows = [
    {
      memeid: 'M03',
      ytlink: 'https://youtube.com/shorts/dQw4w9WgXcQ',
      starttime: 0,
      endtime: 15,
    },
    {
      memeid: 'M04',
      ytlink: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      starttime: 10,
      endtime: 25,
    },
  ];
  downloadCsv('pykachu_memes_template.csv', rows);
}

export function exportMemesToXlsx(memes: MemeEntry[]): void {
  const rows = memes.map((m) => ({
    memeid: m.memeid,
    ytlink: m.ytlink,
    starttime: m.starttime,
    endtime: m.endtime,
    qrUrl: getSiteUrl(`/?memid=${encodeURIComponent(m.memeid)}`),
    source: 'PYKACHU_GO',
  }));
  downloadCsv(`pykachu_memes_${new Date().toISOString().slice(0, 10)}.csv`, rows);
}

// ==========================================
// PUZZLES EXCEL PARSER & TEMPLATE
// ==========================================
function isBlankRow(raw: Record<string, unknown>): boolean {
  return Object.values(raw).every((v) => v === undefined || v === null || String(v).trim() === '');
}

function parseStrictInt(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  const str = String(raw).trim();
  if (!str) return null;
  if (!/^-?\d+(\.0+)?$/.test(str)) return null;
  const n = Number(str);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

export async function parsePuzzlesSpreadsheet(
  file: File
): Promise<ParsedSpreadsheetResult<Puzzle>> {
  const rawRows = await readFirstSheetRows(file);
  const nonEmptyRows = rawRows
    .map((raw, idx) => ({ raw, rowNum: idx + 2 }))
    .filter(({ raw }) => !isBlankRow(raw));

  if (nonEmptyRows.length === 0) {
    return {
      valid: [],
      errors: [
        {
          row: 1,
          reason:
            'CSV is empty. Download the Puzzle Template (.csv) and add at least one puzzle row.',
        },
      ],
      rawCount: 0,
    };
  }

  const valid: Puzzle[] = [];
  const errors: { row: number; reason: string }[] = [];
  const seenIds = new Map<number, number>();
  const seenLinkIds = new Map<string, number>();

  nonEmptyRows.forEach(({ raw, rowNum }) => {
    const r = normalizeRow(raw);
    const rowIssues: string[] = [];

    const rawIdVal = r.id ?? r.puzzleid;
    const id = parseStrictInt(rawIdVal);
    if (id === null || id < 1 || id > MAX_PUZZLE_ID) {
      rowIssues.push(`Missing or invalid id (must be whole number 1–${MAX_PUZZLE_ID})`);
    } else if (seenIds.has(id)) {
      rowIssues.push(`Duplicate Puzzle id #${id} (already used on row ${seenIds.get(id)})`);
    }

    const linkid = pickStr(r, ['linkid', 'qr', 'qrcode', 'slug']).toUpperCase();
    if (!linkid) {
      rowIssues.push('Missing linkid (e.g. XG21)');
    } else if (linkid.length > 32) {
      rowIssues.push('linkid exceeds 32 characters');
    } else if (seenLinkIds.has(linkid)) {
      rowIssues.push(`Duplicate linkid "${linkid}" (already used on row ${seenLinkIds.get(linkid)})`);
    }

    const answer = pickStr(r, ['answer', 'ans', 'solution', 'output']);
    if (!answer) {
      rowIssues.push('Missing answer');
    }

    const questionPython = pickStr(r, ['questionpython', 'python', 'pycode', 'pythoncode']);
    const questionCpp = pickStr(r, ['questioncpp', 'cpp', 'cppcode', 'c']);
    if (!questionPython && !questionCpp) {
      rowIssues.push('Missing code snippet (provide questionPython or questionCpp)');
    }

    const rawLevelVal = r.level ?? r.lvl;
    let level = 1;
    if (rawLevelVal !== undefined && rawLevelVal !== null && String(rawLevelVal).trim() !== '') {
      const parsedLevel = parseStrictInt(rawLevelVal);
      if (parsedLevel === null || parsedLevel < 1 || parsedLevel > 10) {
        rowIssues.push('Invalid level (must be 1–10)');
      } else {
        level = parsedLevel;
      }
    }

    const rawPointsVal = r.points ?? r.pts ?? r.score;
    let points = 10;
    if (rawPointsVal !== undefined && rawPointsVal !== null && String(rawPointsVal).trim() !== '') {
      const parsedPoints = parseStrictInt(rawPointsVal);
      if (parsedPoints === null || parsedPoints < 0) {
        rowIssues.push('Invalid points (must be whole number 0 or greater)');
      } else {
        points = parsedPoints;
      }
    }

    const rawPenaltyVal = r.hintpenalty ?? r.penalty;
    let hintPenalty = 60;
    if (rawPenaltyVal !== undefined && rawPenaltyVal !== null && String(rawPenaltyVal).trim() !== '') {
      const parsedPenalty = parseStrictInt(rawPenaltyVal);
      if (parsedPenalty === null || parsedPenalty < 0) {
        rowIssues.push('Invalid hintPenalty (must be whole number 0 or greater)');
      } else {
        hintPenalty = parsedPenalty;
      }
    }

    const rawTabPenaltyVal =
      r.tabswitchpenaltyseconds ?? r.tabswitchpenalty ?? r.tabpenalty ?? r.switchpenalty;
    let tabSwitchPenaltySeconds = 15;
    if (
      rawTabPenaltyVal !== undefined &&
      rawTabPenaltyVal !== null &&
      String(rawTabPenaltyVal).trim() !== ''
    ) {
      const parsedTabPenalty = parseStrictInt(rawTabPenaltyVal);
      if (parsedTabPenalty === null || parsedTabPenalty < 0) {
        rowIssues.push('Invalid tabSwitchPenaltySeconds (must be whole number 0 or greater)');
      } else {
        tabSwitchPenaltySeconds = parsedTabPenalty;
      }
    }

    const rawBadgeVal = r.badgeid ?? r.badge;
    let badgeId = 0;
    if (rawBadgeVal !== undefined && rawBadgeVal !== null && String(rawBadgeVal).trim() !== '') {
      const parsedBadge = parseStrictInt(rawBadgeVal);
      if (parsedBadge === null || parsedBadge < 0) {
        rowIssues.push('Invalid badgeId (must be 0 or positive integer)');
      } else {
        badgeId = parsedBadge;
      }
    }

    const rawPokeVal = r.pokemonid ?? r.pokeid;
    let pokemonId = 25;
    if (rawPokeVal !== undefined && rawPokeVal !== null && String(rawPokeVal).trim() !== '') {
      const parsedPoke = parseStrictInt(rawPokeVal);
      if (parsedPoke === null || parsedPoke < 0 || parsedPoke > MAX_POKEMON_ID) {
        rowIssues.push(`Invalid pokemonId (must be 0–${MAX_POKEMON_ID})`);
      } else {
        pokemonId = parsedPoke;
      }
    }

    const rawAttackVal = r.attackid ?? r.attack ?? r.attacktype;
    let attackId: number | undefined;
    if (rawAttackVal !== undefined && rawAttackVal !== null && String(rawAttackVal).trim() !== '') {
      const trimmedAttack = String(rawAttackVal).trim().toLowerCase();
      if (trimmedAttack !== 'auto' && trimmedAttack !== '0') {
        const parsedAttack = parseStrictInt(rawAttackVal);
        if (parsedAttack === null || parsedAttack < 1 || parsedAttack > MAX_ATTACK_ID) {
          rowIssues.push(`Invalid attackId (must be 1–${MAX_ATTACK_ID}, or 0/blank for Auto)`);
        } else {
          attackId = parsedAttack;
        }
      }
    }

    const rawRevealVal = r.revealmode ?? r.reveal ?? r.celebration ?? r.isendcelebration;
    let revealMode: RevealMode | undefined;
    if (rawRevealVal !== undefined && rawRevealVal !== null && String(rawRevealVal).trim() !== '') {
      const parsedReveal = normalizeRevealMode(rawRevealVal);
      if (!parsedReveal) {
        rowIssues.push(
          'Invalid revealMode (use start, normal, mini_celebration, map_celebration, or end_celebration)'
        );
      } else {
        revealMode = parsedReveal;
      }
    }

    const rawMapRewardVal = r.mapreward ?? r.map ?? r.mapfragment ?? r.mappart;
    let mapReward: MapRewardMode | undefined;
    if (
      rawMapRewardVal !== undefined &&
      rawMapRewardVal !== null &&
      String(rawMapRewardVal).trim() !== ''
    ) {
      const parsedMapReward = normalizeMapReward(rawMapRewardVal);
      if (!parsedMapReward) {
        rowIssues.push('Invalid mapReward (use none, fragment, or complete)');
      } else {
        mapReward = parsedMapReward;
      }
    }

    const nextRaw = pickStr(r, ['nextpuzzleid', 'next', 'nextids', 'nextpuzzles']);
    const nextPuzzleId: number[] = [];
    if (nextRaw) {
      const tokens = nextRaw
        .split(/[,|;\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const invalidTokens: string[] = [];
      tokens.forEach((tok) => {
        const parsedNext = parseStrictInt(tok);
        if (parsedNext === null || parsedNext < 1 || parsedNext > MAX_PUZZLE_ID) {
          invalidTokens.push(tok);
        } else if (!nextPuzzleId.includes(parsedNext)) {
          nextPuzzleId.push(parsedNext);
        }
      });
      if (invalidTokens.length > 0) {
        rowIssues.push(
          `Invalid nextPuzzleId "${invalidTokens.join(', ')}" (use comma-separated IDs like "22, 23")`
        );
      }
    }

    if (rowIssues.length > 0) {
      errors.push({ row: rowNum, reason: rowIssues.join(' · ') });
      return;
    }

    const validId = id as number;
    seenIds.set(validId, rowNum);
    seenLinkIds.set(linkid, rowNum);

    const locationClue = pickStr(r, ['locationclue', 'location', 'clue']) || 'Campus Signal Node';
    const startCode = pickStr(r, ['startcode', 'unlockcode']).toUpperCase();
    const hint = pickStr(r, ['hint', 'tip']);
    const pokemonName = pickStr(r, ['pokemonname', 'pokemon']) || 'Pikachu';

    const hasValidHint =
      Boolean(hint) &&
      !['none', 'false', 'null'].includes(hint.trim().toLowerCase());

    const isTerminal = revealMode === 'mini_celebration' || revealMode === 'end_celebration';

    valid.push({
      id: validId,
      linkid: linkid.slice(0, 32),
      badgeId: badgeId > 0 ? badgeId : undefined,
      questionPython: questionPython.slice(0, 8000),
      questionCpp: questionCpp.slice(0, 8000),
      answer: answer.slice(0, 256),
      nextPuzzleId: isTerminal ? [] : nextPuzzleId.slice(0, 50),
      startCode: startCode ? startCode.slice(0, 64) : undefined,
      requiresStartCode: Boolean(startCode),
      locationClue: locationClue.slice(0, 500),
      level,
      points,
      hint: hasValidHint ? hint.slice(0, 1000) : undefined,
      hasHint: hasValidHint,
      hintPenalty,
      tabSwitchPenaltySeconds,
      pokemonId,
      pokemonName: pokemonName.slice(0, 80),
      attackId,
      revealMode,
      mapReward,
    });
  });

  return { valid, errors, rawCount: nonEmptyRows.length };
}

export function downloadPuzzlesTemplateXlsx(): void {
  const sampleRows = [
    {
      id: 21,
      linkid: 'XG21',
      level: 1,
      points: 10,
      answer: '14',
      nextPuzzleId: '22',
      locationClue: 'Library Entrance Gate',
      questionPython: 'total = 0\nfor i in range(2, 6):\n    total += i\nprint(total)',
      questionCpp:
        '#include <iostream>\nusing namespace std;\nint main() {\n    int total = 0;\n    for(int i = 2; i < 6; i++) total += i;\n    cout << total << endl;\n    return 0;\n}',
      hint: 'Check loop bounds carefully',
      hintPenalty: 60,
      tabSwitchPenaltySeconds: 15,
      startCode: 'START',
      badgeId: 1,
      pokemonId: 25,
      pokemonName: 'Pikachu',
      attackId: 3,
      revealMode: 'start',
      mapReward: 'none',
    },
    {
      id: 22,
      linkid: 'XG22',
      level: 1,
      points: 15,
      answer: '9',
      nextPuzzleId: '23, 24',
      locationClue: 'Science Block Atrium',
      questionPython: 'print(len("PYKACHUGO"))',
      questionCpp:
        '#include <iostream>\n#include <string>\nusing namespace std;\nint main() { cout << string("PYKACHUGO").size() << endl; return 0; }',
      hint: 'Count every character',
      hintPenalty: 60,
      tabSwitchPenaltySeconds: 15,
      startCode: '',
      badgeId: 0,
      pokemonId: 1,
      pokemonName: 'Bulbasaur',
      attackId: 0,
      revealMode: 'normal',
      mapReward: 'fragment',
    },
    {
      id: 23,
      linkid: 'XG23',
      level: 1,
      points: 20,
      answer: '16',
      nextPuzzleId: '',
      locationClue: 'Cafeteria Courtyard',
      questionPython: 'print(2 ** 4)',
      questionCpp:
        '#include <iostream>\nusing namespace std;\nint main() { cout << (1 << 4) << endl; return 0; }',
      hint: 'Two raised to the fourth power',
      hintPenalty: 60,
      tabSwitchPenaltySeconds: 15,
      startCode: '',
      badgeId: 2,
      pokemonId: 7,
      pokemonName: 'Squirtle',
      attackId: 2,
      revealMode: 'mini_celebration',
      mapReward: 'fragment',
    },
    {
      id: 24,
      linkid: 'XG24',
      level: 2,
      points: 30,
      answer: '18',
      nextPuzzleId: '',
      locationClue: 'Innovation Lab 2F',
      questionPython: 'def calc(x):\n    return x * 3\n\nprint(calc(6))',
      questionCpp:
        '#include <iostream>\nusing namespace std;\nint calc(int x) { return x * 3; }\nint main() { cout << calc(6) << endl; return 0; }',
      hint: 'Multiply input by 3',
      hintPenalty: 60,
      tabSwitchPenaltySeconds: 20,
      startCode: '',
      badgeId: 0,
      pokemonId: 6,
      pokemonName: 'Charizard',
      attackId: 1,
      revealMode: 'end_celebration',
      mapReward: 'complete',
    },
  ];

  downloadCsv('pykachu_puzzles_template.csv', sampleRows);
}

export function exportPuzzlesToXlsx(puzzles: Puzzle[]): void {
  const rows = puzzles.map((p) => ({
    id: p.id,
    linkid: p.linkid,
    level: p.level,
    points: p.points,
    answer: p.answer,
    nextPuzzleId: (p.nextPuzzleId || []).join(', '),
    locationClue: p.locationClue,
    questionPython: p.questionPython,
    questionCpp: p.questionCpp,
    hint: typeof p.hint === 'string' ? p.hint : '',
    hintPenalty: p.hintPenalty ?? 60,
    tabSwitchPenaltySeconds: p.tabSwitchPenaltySeconds ?? 15,
    startCode: p.startCode || '',
    badgeId: p.badgeId || 0,
    pokemonId: p.pokemonId,
    pokemonName: p.pokemonName,
    attackId: p.attackId || '',
    revealMode: p.revealMode || '',
    mapReward: p.mapReward || '',
    qrUrl: getSiteUrl(`/?linkid=${encodeURIComponent(p.linkid)}`),
    source: 'PYKACHU_GO',
  }));
  downloadCsv(`pykachu_puzzles_${new Date().toISOString().slice(0, 10)}.csv`, rows);
}
