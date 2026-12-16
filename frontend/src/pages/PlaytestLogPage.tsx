import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useDecksStore } from '@/store/decks';
import { useDocumentTitle } from '@/lib/util/use-document-title';
import {
  fingerprintDeck,
  loadPlaytestSnapshot,
  type PlaytestSnapshot,
} from '@/lib/playtest/session-snapshot';
import { LogDock } from '@/playtest/components/LogDock';
import '@/styles/playtest.css';
import { NotFoundState } from '@/components/shared/NotFoundState';

const KEY_PREFIX = 'spellcontrol:playtest:';

/**
 * The game log in its own window (`/decks/:id/playtest/log`), opened from the
 * docked log's pop-out button. It reads the same saved session the table
 * writes (debounced, per deck, in localStorage) and re-reads it on every
 * `storage` event for that key, so it follows the game live on a second
 * screen without any channel of its own. Closing it is just closing the
 * window; the table never depends on it.
 */
export function PlaytestLogPage() {
  const { id } = useParams<{ id: string }>();
  const deck = useDecksStore((s) => (id ? s.decks.find((d) => d.id === id) : undefined));
  const hydrated = useDecksStore((s) => s.hydrated);
  const [snapshot, setSnapshot] = useState<PlaytestSnapshot | null>(null);
  useDocumentTitle(deck ? `Log · ${deck.name}` : hydrated ? null : 'Log');
  // Opened from the table, this is a popout: the way out is closing it.
  const isPopout = typeof window !== 'undefined' && !!window.opener;

  useEffect(() => {
    if (!deck) return;
    const read = () => setSnapshot(loadPlaytestSnapshot(deck.id, fingerprintDeck(deck)));
    read();
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === KEY_PREFIX + deck.id) read();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [deck]);

  if (!hydrated) {
    return (
      <div className="page-loader page-loader--message" role="status" aria-live="polite">
        <span className="spinner" aria-hidden="true" />
        <span className="page-loader-message">Loading log…</span>
      </div>
    );
  }
  if (!deck) {
    return (
      <NotFoundState
        title="Deck not found"
        hint={
          isPopout
            ? 'Open the log from the table again.'
            : 'It was deleted, or the link is out of date.'
        }
        action={
          isPopout
            ? { label: 'Close window', onClick: () => window.close() }
            : { label: 'Go to Decks', to: '/decks' }
        }
        account={{ title: 'Deck', message: "Couldn't load your decks." }}
      />
    );
  }

  return (
    <div className="playtest-page">
      <LogDock log={snapshot?.gameLog ?? []} variant="page" onClose={() => window.close()} />
    </div>
  );
}
