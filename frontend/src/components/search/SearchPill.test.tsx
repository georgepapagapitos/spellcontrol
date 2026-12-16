// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SearchPill } from './SearchPill';

// The on-screen keyboard is the layer's state (lib/util/keyboard.ts); the
// tests set it directly rather than faking a visualViewport resize.
const keyboard = vi.hoisted(() => ({ open: false }));
vi.mock('@/lib/util/keyboard', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/util/keyboard')>();
  return { ...real, virtualKeyboardOpen: () => keyboard.open };
});

/**
 * E313: the pill's wrapper is a plain <div> with no handler, so the magnifier
 * and the pill's left padding — the most natural place to tap a search field —
 * did nothing at all. Measured at the phone tier, then fixed by making the
 * icon a <label> for the input, which forwards the tap with no JS; the
 * stylesheet stretches that label over the padding and the pill's full height
 * (guarded in styles/touch-target-overlap.test.ts's siblings).
 */
describe('SearchPill', () => {
  it('the magnifier is a label wired to the input', () => {
    const { container } = render(<SearchPill value="" onChange={() => {}} placeholder="Search" />);
    const input = screen.getByPlaceholderText('Search');
    const label = container.querySelector('label.search-pill-icon-label');
    expect(label, 'the icon must be a <label>, not a decorative span').toBeTruthy();
    expect(input.id, 'the input needs an id for the label to point at').toBeTruthy();
    expect(label!.getAttribute('for')).toBe(input.id);
  });

  it("a caller's own input id still wins, so focus-by-id keeps working", () => {
    const { container } = render(
      <SearchPill value="" onChange={() => {}} placeholder="Search" inputId="card-search" />
    );
    expect(screen.getByPlaceholderText('Search').id).toBe('card-search');
    expect(container.querySelector('label.search-pill-icon-label')!.getAttribute('for')).toBe(
      'card-search'
    );
  });

  it('two pills on one page get distinct ids', () => {
    // useId, not a module-level counter — two labels pointing at one input
    // would send every tap to the first pill.
    const { container } = render(
      <>
        <SearchPill value="" onChange={() => {}} placeholder="One" />
        <SearchPill value="" onChange={() => {}} placeholder="Two" />
      </>
    );
    const ids = [...container.querySelectorAll('input')].map((i) => i.id);
    expect(new Set(ids).size).toBe(2);
  });
});

// E1162: the phone keyboard. Card names are proper nouns, so autocorrect and
// autocapitalize rewrote them; Return did nothing; and an `autoFocus` passed
// through inputProps (the scanner's Add by name) was overridden by undefined.
describe('SearchPill: phone keyboard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('defaults to a Search key with no autocorrect, autocapitalize or spellcheck', () => {
    render(<SearchPill value="" onChange={() => {}} placeholder="Search" />);
    const input = screen.getByPlaceholderText('Search');
    expect(input.getAttribute('enterkeyhint')).toBe('search');
    expect(input.getAttribute('autocorrect')).toBe('off');
    expect(input.getAttribute('autocapitalize')).toBe('none');
    expect(input.getAttribute('spellcheck')).toBe('false');
  });

  it('inputProps still override the defaults', () => {
    render(
      <SearchPill
        value=""
        onChange={() => {}}
        placeholder="Search"
        inputProps={{ enterKeyHint: 'go' }}
      />
    );
    expect(screen.getByPlaceholderText('Search').getAttribute('enterkeyhint')).toBe('go');
  });

  it('inputProps.autoFocus focuses the field (it was overridden by undefined)', () => {
    render(
      <SearchPill
        value=""
        onChange={() => {}}
        placeholder="Search"
        inputProps={{ autoFocus: true }}
      />
    );
    expect(document.activeElement).toBe(screen.getByPlaceholderText('Search'));
  });

  it('Return with an on-screen keyboard open moves focus to the results region', () => {
    vi.useFakeTimers();
    keyboard.open = true;
    const onKeyDown = vi.fn();
    const region = document.createElement('ul');
    region.setAttribute('aria-label', 'Search results');
    document.body.appendChild(region);
    render(
      <SearchPill
        value="x"
        onChange={() => {}}
        placeholder="Search"
        inputProps={{ onKeyDown }}
        resultsRegion={() => region}
      />
    );
    const input = screen.getByPlaceholderText('Search');
    input.focus();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    vi.runAllTimers();
    expect(document.activeElement, 'not <body>: a screen reader lands on the results').toBe(region);
    expect(region.getAttribute('tabindex')).toBe('-1');
    region.remove();
  });

  it('with no results region it blurs the field', () => {
    vi.useFakeTimers();
    keyboard.open = true;
    render(<SearchPill value="x" onChange={() => {}} placeholder="Search" />);
    const input = screen.getByPlaceholderText('Search');
    input.focus();
    fireEvent.keyDown(input, { key: 'Enter' });
    vi.runAllTimers();
    expect(document.activeElement).not.toBe(input);
  });

  it('keeps focus with a hardware keyboard (no on-screen keyboard), or when the host claims Enter', () => {
    vi.useFakeTimers();
    keyboard.open = false;
    const { unmount } = render(<SearchPill value="x" onChange={() => {}} placeholder="Hard" />);
    const hard = screen.getByPlaceholderText('Hard');
    hard.focus();
    fireEvent.keyDown(hard, { key: 'Enter' });
    vi.runAllTimers();
    expect(document.activeElement).toBe(hard);
    unmount();

    keyboard.open = true;
    render(
      <SearchPill
        value="x"
        onChange={() => {}}
        placeholder="Claimed"
        inputProps={{ onKeyDown: (e) => e.preventDefault() }}
      />
    );
    const claimed = screen.getByPlaceholderText('Claimed');
    claimed.focus();
    fireEvent.keyDown(claimed, { key: 'Enter' });
    vi.runAllTimers();
    expect(document.activeElement).toBe(claimed);
  });
});
