// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SpellbookSecondOpinion } from './SpellbookSecondOpinion';
import { buildSpellbookRequest } from '@/lib/deck-analysis/spellbook-bracket';

const request = buildSpellbookRequest(['Atraxa'], ['Sol Ring', 'Island', 'Island']);
const fetchMock = vi.fn();

function reply(body: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })
  );
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('buildSpellbookRequest', () => {
  it('counts the mainboard by name and keeps commanders apart', () => {
    expect(request).toEqual({
      commanders: ['Atraxa'],
      cards: [
        { name: 'Sol Ring', quantity: 1 },
        { name: 'Island', quantity: 2 },
      ],
    });
  });
});

describe('SpellbookSecondOpinion', () => {
  const line = () => screen.getByRole('status').textContent;

  it('shows a loading line, then the brackets their rules leave the list out of', async () => {
    fetchMock.mockImplementation(() => reply({ bracket: 4, cached: false }));
    render(<SpellbookSecondOpinion request={request} />);
    expect(screen.getByText('Asking Commander Spellbook…')).toBeTruthy();
    await screen.findByText('Brackets 1 to 3');
    expect(line()).toBe(
      'Going by the cards it recognized, Commander Spellbook rules this list out of Brackets 1 to 3.'
    );
    const link = screen.getByRole('link', { name: /Commander Spellbook/ });
    expect(link.getAttribute('href')).toBe('https://commanderspellbook.com/');
    expect(link.getAttribute('rel')).toContain('noopener');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('/api/spellbook/bracket');
    expect(JSON.parse((init as RequestInit).body as string)).toEqual(request);
  });

  it.each([
    [1, 'allows every bracket'],
    [null, 'rules this list out of every bracket'],
  ])('says %s as "%s"', async (bracket, words) => {
    fetchMock.mockImplementation(() => reply({ bracket }));
    render(<SpellbookSecondOpinion request={request} />);
    await screen.findByText('every bracket');
    expect(line()).toBe(`Going by the cards it recognized, Commander Spellbook ${words}.`);
  });

  it('says when Spellbook has no answer and retries on request', async () => {
    fetchMock.mockImplementationOnce(() => reply({ error: 'x' }, 503));
    render(<SpellbookSecondOpinion request={request} />);
    expect(await screen.findByText("Couldn't get a second opinion.")).toBeTruthy();
    fetchMock.mockImplementationOnce(() => reply({ bracket: 2 }));
    // No answer is not a failed load: a quiet "Ask again", not the alert strip.
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Ask again' }));
    expect(await screen.findByText('Bracket 1')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('says it could not reach them on a network failure, without throwing', async () => {
    fetchMock.mockImplementation(() => Promise.reject(new TypeError('offline')));
    render(<SpellbookSecondOpinion request={request} />);
    expect(await screen.findByText("Couldn't get a second opinion.")).toBeTruthy();
  });

  it('treats an answer in the old shape as a failure instead of guessing', async () => {
    fetchMock.mockImplementation(() => reply({ tag: 'P' }));
    render(<SpellbookSecondOpinion request={request} />);
    expect(await screen.findByText("Couldn't get a second opinion.")).toBeTruthy();
  });

  it('does not refetch for a new array holding the same list', async () => {
    fetchMock.mockImplementation(() => reply({ bracket: 2 }));
    const { rerender } = render(<SpellbookSecondOpinion request={request} />);
    await screen.findByText('Bracket 1');
    rerender(<SpellbookSecondOpinion request={structuredClone(request)} />);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
