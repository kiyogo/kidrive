export interface ParsedChip { kind: string; label: string; id?: string; from?: number; to?: number; ranges?: [number, number][]; n?: number; text?: string; type?: string }
export interface Phrase { en: string; concepts: string[] }
export function plain(s: string): string;
export function translate(text: string): Phrase & { unknown: string[] };
export function inDate(chip: ParsedChip, time: number): boolean;
export function parse(
  input: string,
  ctx: { people?: { id: string; name: string }[]; houses?: { id: string; name: string }[]; albums?: { id: string; name: string }[]; places?: string[]; now?: Date; faces?: boolean; skip?: string[] },
): { chips: ParsedChip[]; rest: string; en: string; concepts: string[]; alts: Phrase[]; not: string[]; unknown: string[] };
