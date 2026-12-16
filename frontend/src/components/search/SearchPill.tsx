import { Search, X } from 'lucide-react';
import {
  forwardRef,
  useId,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { IconButton } from '@/components/shared/Button';
import { dismissKeyboard, virtualKeyboardOpen } from '@/lib/util/keyboard';

interface Props {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  /**
   * Trailing slot rendered inside the pill at the right edge — typically
   * a filter / options popover button, or a loading spinner for async
   * searches. The pill stays the visual "frame" regardless of what gets
   * inserted here.
   */
  trailing?: ReactNode;
  /** aria-label for screen readers; falls back to the placeholder. */
  ariaLabel?: string;
  /** Optional className for one-off positioning (e.g. flex sizing). */
  className?: string;
  /** Hide the inline Clear button. Defaults to false. */
  hideClear?: boolean;
  /** Optional id for the input — used by keyboard-shortcut handlers to focus it. */
  inputId?: string;
  /** Focus the input on mount. Pass `useFocusOnOpen('type' | 'browse')`, so a
   * phone's keyboard opens only where typing is why the surface opened
   * (STYLE_GUIDE § Interactive semantics). `inputProps.autoFocus` works too. */
  autoFocus?: boolean;
  /**
   * 'text' (default) or 'search'. Text is the default because the Android
   * WebView painted type=search with an opaque light background that ignored
   * a dark theme, and the pill draws its own Clear button in place of the
   * browser's.
   */
  inputType?: 'search' | 'text';
  /**
   * Escape hatch for the native / ARIA attributes the async search-and-pick
   * callers need on the underlying input — combobox `role` + `aria-*`,
   * `inputMode`, `enterKeyHint`, `autoCapitalize`, `onKeyDown`, etc. They
   * override the phone-keyboard defaults (a Search key, no autocorrect, no
   * autocapitalize, no spellcheck: card names are proper nouns), and the
   * controlled props below (value/onChange/type/…) always win over them.
   */
  inputProps?: InputHTMLAttributes<HTMLInputElement>;
  /**
   * The results this field searches (a named element), where focus goes when
   * Return closes the phone keyboard. Without it the field just blurs.
   */
  resultsRegion?: () => HTMLElement | null;
}

/**
 * Shared rounded "search pill" — the input itself loses its border and
 * background; the wrapper takes them, so any trailing slot (filter
 * popover, action button, spinner) sits visually inside the same rail as
 * the text field. Used across the binder, collection, deck, rules, and
 * card-search surfaces so the search affordance looks identical everywhere.
 *
 * The magnifier is a `<label>` for the input, not decoration: the wrapper is
 * a plain <div> with no handler, so before this the icon and the pill's left
 * padding — the most natural place to tap a search field — did nothing at all
 * (board E313). A label forwards the tap to the input with no JS, and the
 * stylesheet stretches it over that padding and the pill's full height.
 *
 * forwardRef exposes the input for callers that focus it imperatively
 * (e.g. a parent's focusInput() handle or arrow-key result navigation).
 */
export const SearchPill = forwardRef<HTMLInputElement, Props>(function SearchPill(
  {
    value,
    onChange,
    placeholder = 'Search…',
    trailing,
    ariaLabel,
    className,
    hideClear = false,
    inputId,
    autoFocus,
    inputType = 'text',
    inputProps,
    resultsRegion,
  },
  ref
) {
  // The label needs an id to point at; callers that focus the input by id pass
  // their own.
  const fallbackId = useId();
  const id = inputId ?? fallbackId;
  const hostKeyDown = inputProps?.onKeyDown;
  // Return closes an on-screen keyboard, so the results it was covering show,
  // and focus moves to those results rather than <body>. A hardware keyboard
  // (no on-screen keyboard open) keeps typing in the field. A host that
  // claims Enter (a results list with an active row) prevents default and
  // keeps the field. It waits a task so a pill inside a <form> submits first.
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    hostKeyDown?.(e);
    if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.defaultPrevented) return;
    if (!virtualKeyboardOpen()) return;
    const input = e.currentTarget;
    setTimeout(() => dismissKeyboard(input, resultsRegion?.()), 0);
  };
  return (
    <div className={`search-pill${className ? ` ${className}` : ''}`}>
      <label className="search-pill-icon-label" htmlFor={id}>
        <Search className="search-pill-icon" width={16} height={16} strokeWidth={2} aria-hidden />
      </label>
      <input
        enterKeyHint="search"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        {...inputProps}
        onKeyDown={onKeyDown}
        ref={ref}
        id={id}
        type={inputType}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel ?? placeholder}
        autoFocus={autoFocus ?? inputProps?.autoFocus}
      />
      {!hideClear && value && (
        <IconButton
          className="search-pill-clear"
          onClick={() => onChange('')}
          label="Clear search"
          icon={<X width={14} height={14} strokeWidth={1.8} />}
        />
      )}
      {trailing}
    </div>
  );
});
