import { apiUrl } from '@/lib/api/api-base';

/**
 * Owner-facing view of a deck's publish status (`w0-publish-schema-endpoints`'s
 * `deck_publications` row, via `/api/publications/decks/:deckId`).
 * `unpublishedAt` is null while the deck is live at `/d/:slug`.
 */
export interface Publication {
  slug: string;
  url: string;
  publishedAt: number;
  updatedAt: number;
  unpublishedAt: number | null;
  viewCount: number;
  copyCount: number;
}

/** Mirrors share-client.ts's readError() exactly. */
async function readError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    return body?.error ?? fallback;
  } catch {
    return fallback;
  }
}

/** Thrown by publishDeck() when the server 404s with {error:'Deck not
 *  found.'} for a deckId the caller just created. The local persist that
 *  writes a new deck to the server is fire-and-forget from the store's
 *  perspective (store/decks.ts's sync subscriber) — a publish attempt fired
 *  immediately after `createDeck()` can race ahead of it. Never surfaced to
 *  the user directly; `usePublishOnCreate`'s one bounded retry covers the
 *  gap instead. */
export class DeckNotSyncedYetError extends Error {
  constructor() {
    super('Deck not found.');
    this.name = 'DeckNotSyncedYetError';
  }
}

/**
 * One row of the caller's own publications list (`GET /api/publications/decks`)
 * — deliberately thinner than `Publication` (no `url`/`publishedAt`): the
 * visibility chip and the decks-index badge only need `deckId` +
 * `unpublishedAt` to tell "live" from "was public" from "never published";
 * `slug`/counts ride along for a future per-row link without another
 * round-trip.
 */
export interface OwnedPublication {
  deckId: string;
  slug: string;
  unpublishedAt: number | null;
  viewCount: number;
  copyCount: number;
}

/** All of the caller's own publications, live and unpublished alike. Always
 *  resolves to an array — empty means "never published anything". */
export async function listMyPublications(): Promise<OwnedPublication[]> {
  const res = await fetch(apiUrl('/api/publications/decks'), { credentials: 'include' });
  if (!res.ok) {
    throw new Error(
      await readError(res, "Couldn't load your published decks. Try again in a moment.")
    );
  }
  const body = (await res.json()) as { publications: OwnedPublication[] };
  return body.publications;
}

/** Current publish status for the caller's own deck. Always resolves —
 *  `null` means "never published (or unpublished)", not an error. */
export async function getPublication(deckId: string): Promise<Publication | null> {
  const res = await fetch(apiUrl(`/api/publications/decks/${encodeURIComponent(deckId)}`), {
    credentials: 'include',
  });
  if (!res.ok) {
    throw new Error(
      await readError(res, "Couldn't check whether this deck is published. Try again in a moment.")
    );
  }
  const body = (await res.json()) as { publication: Publication | null };
  return body.publication;
}

/** `publishDeck()`'s result, extended with a client-derived flag the wire
 *  payload itself doesn't carry (see below). */
export interface PublishResult extends Publication {
  /** True only when this call minted the `deck_publications` row for the
   *  very first time (server 201, a genuine INSERT) — false on any refresh-
   *  while-live or republish-after-unpublish (server 200, existing row
   *  updated in place; see routes/publications.ts's INSERT-vs-UPDATE
   *  branch). Derived from `res.status` since the row itself carries no such
   *  flag — the sole input to `shouldCelebrateFirstPublish`
   *  (first-publish-celebration.ts), the seal moment's dedup choke point. */
  isFirstPublish: boolean;
}

/** Publish (or refresh / republish) the caller's own deck. */
export async function publishDeck(deckId: string): Promise<PublishResult> {
  const res = await fetch(apiUrl(`/api/publications/decks/${encodeURIComponent(deckId)}`), {
    method: 'POST',
    credentials: 'include',
  });
  if (!res.ok) {
    const message = await readError(res, "Couldn't publish the deck. Try again.");
    if (res.status === 404 && message === 'Deck not found.') throw new DeckNotSyncedYetError();
    throw new Error(message);
  }
  const body = (await res.json()) as { publication: Publication };
  return { ...body.publication, isFirstPublish: res.status === 201 };
}

/** Unpublish. Silently no-ops if already unpublished (mirrors revokeShare). */
export async function unpublishDeck(deckId: string): Promise<void> {
  const res = await fetch(apiUrl(`/api/publications/decks/${encodeURIComponent(deckId)}`), {
    method: 'DELETE',
    credentials: 'include',
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(await readError(res, "Couldn't unpublish the deck. Try again."));
  }
}

/** The kinds with a public page of their own besides decks (E401). */
export type ResourcePublicationKind = 'binder' | 'list';

const RESOURCE_SEGMENT: Record<ResourcePublicationKind, string> = {
  binder: 'binders',
  list: 'lists',
};

function resourcePath(kind: ResourcePublicationKind, id: string): string {
  return `/api/publications/${RESOURCE_SEGMENT[kind]}/${encodeURIComponent(id)}`;
}

/** Current publish status for the caller's own binder or list; null = not published. */
export async function getResourcePublication(
  kind: ResourcePublicationKind,
  id: string
): Promise<Publication | null> {
  const res = await fetch(apiUrl(resourcePath(kind, id)), { credentials: 'include' });
  if (!res.ok) {
    throw new Error(await readError(res, "Couldn't check who can see this. Try again."));
  }
  return ((await res.json()) as { publication: Publication | null }).publication;
}

/** Publish (or republish) the caller's own binder or list. */
export async function publishResource(
  kind: ResourcePublicationKind,
  id: string
): Promise<Publication> {
  const res = await fetch(apiUrl(resourcePath(kind, id)), {
    method: 'POST',
    credentials: 'include',
  });
  if (!res.ok) {
    throw new Error(await readError(res, "Couldn't make it public. Try again."));
  }
  return ((await res.json()) as { publication: Publication }).publication;
}

/** Unpublish. A 404 (already unpublished) is a no-op, like unpublishDeck. */
export async function unpublishResource(kind: ResourcePublicationKind, id: string): Promise<void> {
  const res = await fetch(apiUrl(resourcePath(kind, id)), {
    method: 'DELETE',
    credentials: 'include',
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(await readError(res, "Couldn't make it private. Try again."));
  }
}

async function restoreRequest(
  path: string,
  kind: ResourcePublicationKind,
  ids: string[],
  fallback: string
): Promise<string[]> {
  const res = await fetch(apiUrl(path), {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, ids }),
  });
  if (!res.ok) throw new Error(await readError(res, fallback));
  return ((await res.json()) as { ids: string[] }).ids;
}

/** Of binders or lists an Undo just restored, the ones whose page the delete
 *  took down (one request, however many). */
export function findRestorable(kind: ResourcePublicationKind, ids: string[]): Promise<string[]> {
  return restoreRequest(
    '/api/publications/restorable',
    kind,
    ids,
    "Couldn't check who can see this. Try again."
  );
}

/** Put those pages back up at the same address (one request); returns the ids
 *  the server published. */
export function republishRestorable(
  kind: ResourcePublicationKind,
  ids: string[]
): Promise<string[]> {
  return restoreRequest(
    '/api/publications/restorable/publish',
    kind,
    ids,
    // Its toast carries a Retry button, so the copy does not say to try again.
    "Couldn't make it public."
  );
}

/** Displayed URL of a published binder (/b/:slug) or list (/l/:slug). */
export function resourcePublicationUrl(kind: ResourcePublicationKind, slug: string): string {
  const path = `${kind === 'binder' ? '/b/' : '/l/'}${slug}`;
  return typeof window === 'undefined' ? path : `${window.location.origin}${path}`;
}

/**
 * Build the owner-facing, *displayed* URL for a published deck. The server's
 * own `publication.url` field always bakes in the hardcoded prod origin (correct
 * for OG meta — see shares/og.ts's ORIGIN — but wrong for a dev-mode
 * user-facing copy button), so the dialog builds its own URL here instead of
 * trusting that field.
 */
export function publicationUrl(slug: string): string {
  if (typeof window === 'undefined') return `/d/${slug}`;
  return `${window.location.origin}/d/${slug}`;
}
