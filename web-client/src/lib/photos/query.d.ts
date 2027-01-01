export interface ParsedChip { kind: string; label: string; id?: string; from?: number; to?: number; n?: number; text?: string; type?: string }
export function plain(s: string): string;
export function translate(text: string): { en: string; unknown: string[] };
export function parse(
  input: string,
  ctx: { people?: { id: string; name: string }[]; houses?: { id: string; name: string }[]; albums?: { id: string; name: string }[]; places?: string[]; now?: Date },
): { chips: ParsedChip[]; rest: string; en: string; unknown: string[] };
