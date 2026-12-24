/**
 * The card-jobs index (public/card-jobs.json, built by scripts/card-jobs-lib.mjs):
 * for every commander-legal card, its color identity, EDHREC popularity rank and
 * the oracle tags that say what it does. It is what "Similar cards" ranks from,
 * so the section needs no card search and can filter by color identity before it
 * asks for a single card. Fetched only when the section is opened.
 */
import { frontFaceName } from '@/lib/cards/card-text';
import { logger } from '@/lib/util/logger';

const JOBS_URL = (import.meta.env.VITE_CARD_JOBS_URL as string | undefined) ?? '/card-jobs.json';

export interface CardJobsPayload {
  generatedAt: string;
  /** Tag slugs; a card lists indexes into this, in base 36. */
  tags: string[];
  /** name → "identity|rank36|tag36 tag36 …". */
  cards: Record<string, string>;
}

export interface CardJob {
  name: string;
  /** Color identity letters, '' for colorless. */
  identity: string;
  /** EDHREC popularity rank (1 is the most played), or null when unranked. */
  rank: number | null;
  tags: readonly number[];
}

export interface CardJobsIndex {
  tags: readonly string[];
  cards: readonly CardJob[];
  /** Inverse document frequency per tag: a tag few cards share says more. */
  idf: readonly number[];
  get(name: string): CardJob | undefined;
}

export function indexCardJobs(payload: CardJobsPayload): CardJobsIndex {
  const df = new Array<number>(payload.tags.length).fill(0);
  const byName = new Map<string, CardJob>();
  const byFront = new Map<string, CardJob>();
  const cards: CardJob[] = [];
  for (const [name, packed] of Object.entries(payload.cards)) {
    const [identity, rank, tags] = packed.split('|');
    const job: CardJob = {
      name,
      identity: identity ?? '',
      rank: rank ? parseInt(rank, 36) : null,
      tags: tags ? tags.split(' ').map((t) => parseInt(t, 36)) : [],
    };
    for (const t of job.tags) df[t] = (df[t] ?? 0) + 1;
    cards.push(job);
    byName.set(name, job);
    const front = frontFaceName(name);
    if (front !== name && !byFront.has(front)) byFront.set(front, job);
  }
  const idf = df.map((d) => (d > 0 ? Math.log(cards.length / d) : 0));
  return {
    tags: payload.tags,
    cards,
    idf,
    get: (name) =>
      byName.get(name) ?? byName.get(frontFaceName(name)) ?? byFront.get(frontFaceName(name)),
  };
}

let loaded: CardJobsIndex | null = null;
let loading: Promise<CardJobsIndex | null> | null = null;

/** Fetch the index once per session. Null when it can't load; the next call retries. */
export function loadCardJobs(): Promise<CardJobsIndex | null> {
  if (loaded) return Promise.resolve(loaded);
  loading ??= (async () => {
    try {
      const res = await fetch(JOBS_URL);
      if (!res.ok) throw new Error("Couldn't load the card jobs snapshot.");
      loaded = indexCardJobs((await res.json()) as CardJobsPayload);
      return loaded;
    } catch (err) {
      logger.warn('[CardJobs] Failed to load the card jobs snapshot:', err);
      return null;
    } finally {
      loading = null;
    }
  })();
  return loading;
}

/** Test seam: drop the session cache. */
export function resetCardJobs(): void {
  loaded = null;
}
