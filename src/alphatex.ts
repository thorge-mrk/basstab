// Score + Griffbild → alphaTex (Notenzeile + Tabulatur für alphaTab).

import type { Score, MusicEvent, Jump, Dynamic, Articulation } from './score';
import { keyAlter, keyName } from './score';
import type { BassSetup, Fingering } from './fingering';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

function midiName(m: number): string {
  return `${NOTE_NAMES[m % 12]}${Math.floor(m / 12) - 1}`;
}

function q(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

const JUMP_TEX: Record<Jump, string> = {
  segno: 'Segno', coda: 'Coda', fine: 'Fine', daCapo: 'DaCapo', daCapoAlCoda: 'DaCapoAlCoda',
  daCapoAlFine: 'DaCapoAlFine', dalSegno: 'DalSegno', dalSegnoAlCoda: 'DalSegnoAlCoda',
  dalSegnoAlFine: 'DalSegnoAlFine', daCoda: 'DaCoda',
};

export interface TexOptions {
  showNotation: boolean;
  showTab: boolean;
}

export function toAlphaTex(score: Score, fingering: Fingering, setup: BassSetup, opts: TexOptions): string {
  tieState = new Map();
  const out: string[] = [];
  if (score.title) out.push(`\\title ${q(score.title)}`);
  if (score.composer) out.push(`\\artist ${q(score.composer)}`);
  if (score.arranger) out.push(`\\subtitle ${q('Arr.: ' + score.arranger)}`);
  if (score.tempo) out.push(`\\tempo ${score.tempo}`);
  out.push('.');

  const staffOpts = [opts.showNotation ? 'score' : '', opts.showTab ? 'tabs' : ''].filter(Boolean).join(' ') || 'score tabs';
  out.push(`\\track ${q('Bass')}`);
  out.push(`\\staff {${staffOpts}}`);
  // Bass klingt eine Oktave tiefer als notiert: klingende Stimmung + Anzeige-Transposition
  const tuningHighFirst = [...setup.tuning].reverse().map((m) => midiName(m - 12)).join(' ');
  out.push(`\\tuning (${tuningHighFirst}) { hide }`);
  out.push('\\displayTranspose 12');
  out.push('\\instrument 33');

  const nStrings = setup.tuning.length;
  let key = score.key;
  let time = score.time;
  const bars: string[] = [];
  // alphaTab zeichnet Dynamik bei jedem Wechsel – also überall den aktuellen Wert setzen,
  // ab der ersten notierten Dynamik (davor gilt sie rückwirkend).
  // alphaTab zeichnet an der ersten Note immer eine Dynamik. Steht dort keine notiert, bekommt sie den Platzhalter
  // „pppp“ (vom Anzeigecode unsichtbar gemacht, siehe render.ts); sonst gilt der notierte Wert.
  const firstEvent = score.measures.flatMap((m) => m.events).find((e) => e.kind === 'note');
  let dyn: Dynamic | undefined = firstEvent && !firstEvent.dynamic ? (PLACEHOLDER_DYNAMIC as Dynamic) : undefined;
  const dynFx = () => (dyn ? ` {dy ${dyn}}` : '');

  score.measures.forEach((m, mi) => {
    const meta: string[] = [];
    if (mi === 0) {
      meta.push('\\clef F4');
      meta.push(`\\ks ${keyName(key)}`);
      meta.push(`\\ts (${time[0]} ${time[1]})`);
    }
    if (m.keyChange !== undefined && !(mi === 0 && m.keyChange === key)) {
      key = m.keyChange;
      meta.push(`\\ks ${keyName(key)}`);
    }
    if (m.timeChange) {
      time = m.timeChange;
      meta.push(`\\ts (${time[0]} ${time[1]})`);
    }
    if (m.tempoChange) meta.push(`\\tempo ${m.tempoChange}`);
    if (m.pickup) meta.push('\\ac');
    if (m.repeatStart) meta.push('\\ro');
    if (m.volta) meta.push(`\\ae (${m.volta.join(' ')})`);
    // Probenziffern als Text über dem Takt (alphaTabs eigene Marke wird von Akkordsymbolen überdruckt). Die leere Marke
    // verhindert nur das Zusammenfassen von Pausentakten; Zeilenumbruch und Darstellung kommen vom Text „[A] …“.
    if (m.section) meta.push('\\section ("" "")');
    const sectionLabel = m.section ? [`[${m.section.marker}]`, m.section.text].filter(Boolean).join('  ') : '';
    for (const j of m.jumps) meta.push(`\\jump ${JUMP_TEX[j]}`);

    const restBar = (extraMeta: string[], text = '') => {
      const fx = [text ? `txt ${q(text)}` : '', dyn ? `dy ${dyn}` : ''].filter(Boolean).join(' ');
      return `${extraMeta.join(' ')} r.1${fx ? ` {${fx}}` : ''}`;
    };

    if (m.multiRest) {
      // erster Takt trägt Metadaten (Probenziffer, Text) und bleibt dadurch einzeln stehen, die übrigen werden
      // zur Mehrtaktpause zusammengefasst; Volten gelten für jeden Takt der Pause, das Wiederholungsende nur im letzten
      for (let k = 0; k < m.multiRest; k++) {
        const bm = k === 0 ? [...meta] : m.volta ? [`\\ae (${m.volta.join(' ')})`] : [];
        if (k === m.multiRest - 1) bm.push(...closing(m));
        bars.push(restBar(bm, k === 0 ? [sectionLabel, ...m.texts].filter(Boolean).join(' · ') : ''));
      }
      return;
    }

    meta.push(...closing(m));
    // Reine Pausentakte mit Akkord oder Text dürfen nicht zur Mehrtaktpause zusammenfallen (sie tragen eine Aussage):
    // eine leere Abschnittsmarke trennt sie, ohne etwas zu zeichnen
    const hasMark = m.events.some((e) => e.chord || e.text || e.artics?.length) || m.texts.length > 0;
    const onlyRest = m.events.every((e) => e.kind === 'rest');
    if (hasMark && onlyRest && !m.section && !m.multiRest) meta.push('\\section ("" "")');
    const beats = m.events.map((e, ei) => {
      if (e.dynamic) dyn = e.dynamic;
      return beatTex(e, fingering[mi]?.[ei] ?? [], nStrings, key, ei === 0 ? [...(sectionLabel ? [sectionLabel] : []), ...m.texts] : [], dyn);
    });
    if (beats.length === 0) beats.push(`r.1${dynFx()}`);
    bars.push(`${meta.join(' ')} ${beats.join(' ')}`.trim());
  });

  out.push(bars.join(' |\n'));
  return out.join('\n');
}

function closing(m: Score['measures'][number]): string[] {
  const r: string[] = [];
  if (m.repeatEnd) r.push(`\\rc ${m.repeatEnd}`);
  else if (m.barlineRight === 'double') r.push('\\barlineRight lightLight');
  else if (m.barlineRight === 'final') r.push('\\barlineRight lightHeavy');
  return r;
}

let tieState = new Map<number, boolean>();

/** Platzhalter für die erste Note ohne notierte Dynamik; wird beim Zeichnen ausgeblendet. */
export const PLACEHOLDER_DYNAMIC = 'pppp';

export function firstDynamic(score: Score): Dynamic | undefined {
  for (const m of score.measures) for (const e of m.events) if (e.dynamic) return e.dynamic;
  return undefined;
}

const NOTE_ARTIC: Partial<Record<Articulation, string>> = {
  staccato: 'st', accent: 'ac', tenuto: 'ten', marcato: 'hac', dead: 'x', ghost: 'g', slide: 'ss', hammer: 'h',
};
const BEAT_ARTIC: Partial<Record<Articulation, string>> = { fermata: 'fermata medium', slap: 's', pop: 'p' };

function beatTex(
  e: MusicEvent,
  pos: { string: number; fret: number }[],
  nStrings: number,
  key: number,
  texts: string[],
  dyn: Dynamic | undefined,
): string {
  const effects: string[] = [];
  if (e.dots === 1) effects.push('d');
  if (e.dots === 2) effects.push('dd');
  if (e.tuplet) effects.push(`tu ${e.tuplet}`);
  if (dyn) effects.push(`dy ${dyn}`);
  if (e.hairpin) effects.push(e.hairpin === 'cresc' ? 'cre' : 'dec');
  for (const a of e.artics ?? []) if (BEAT_ARTIC[a]) effects.push(BEAT_ARTIC[a]!);
  const allTexts = [...texts, ...(e.text ? [e.text] : [])];
  if (allTexts.length) effects.push(`txt ${q(allTexts.join(' · '))}`);
  if (e.chord) effects.push(`ch ${q(e.chord)}`);
  const beatFx = effects.length ? ` {${effects.join(' ')}}` : '';

  if (e.kind === 'rest') {
    tieState = new Map();
    return `r.${e.duration}${beatFx}`;
  }

  const notes = e.notes.map((head, i) => {
    const p = pos[i] ?? { string: 0, fret: 0 };
    const noteFx: string[] = [];
    if (tieState.get(head.pitch.midi)) noteFx.push('t');
    for (const a of e.artics ?? []) if (NOTE_ARTIC[a]) noteFx.push(NOTE_ARTIC[a]!);
    // Schreibweise wie auf dem Blatt (z. B. Ces statt H, Ges statt Fis); ob ein Zeichen erscheint, entscheidet alphaTab nach Tonart
    const alter = head.pitch.alter;
    if (alter > 0) noteFx.push(alter === 2 ? 'acc ##' : 'acc #');
    else if (alter < 0) noteFx.push(alter === -2 ? 'acc bb' : 'acc b');
    else if (keyAlter(key, head.pitch.step) !== 0) noteFx.push('acc n');
    return `${p.fret}.${nStrings - p.string}${noteFx.length ? `{${noteFx.join(' ')}}` : ''}`;
  });
  tieState = new Map();
  if (e.tieToNext) for (const h of e.notes) tieState.set(h.pitch.midi, true);
  const body = notes.length === 1 ? notes[0] : `(${notes.join(' ')})`;
  return `${body}.${e.duration}${beatFx}`;
}
