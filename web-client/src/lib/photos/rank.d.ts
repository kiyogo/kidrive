type Vec = ArrayLike<number>;
export function score(
  items: { id: string; e: Vec }[],
  q: { alts: { full: Vec; concepts?: Vec[] }[]; not?: Vec[]; like?: Vec[]; unlike?: Vec[]; base?: Vec[] },
): { id: string; s: number; z: number }[];
export function split<T extends { z: number }>(list: T[], opt?: { strong?: number; weak?: number; max?: number }): { top: T[]; more: T[] };
