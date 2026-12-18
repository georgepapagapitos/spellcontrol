import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { X } from 'lucide-react';
import type { SetMap } from '@/lib/api';
import { Chip } from '@/components/shared/Chip';
import { IconButton } from '@/components/shared/Button';
import '@/styles/rule-editor.css';

/** One candidate in the picker's list — a Scryfall set (collection Filters,
 *  via `setMapToOptions`) or an owned set code (binder/list rule editor). */
export interface SetPickerOption {
  code: string;
  label: string;
  iconSvgUri?: string;
  releasedAt?: string;
}

interface Props {
  /** The full candidate list to search — newest-first for a `SetMap`. */
  options: SetPickerOption[];
  /** Uppercase set codes currently selected. */
  value: Set<string>;
  onChange: (next: Set<string>) => void;
}

const MAX_RESULTS = 40;

/** Every set in `setMap` as picker options, newest first — feeds the
 *  collection Filters dialog, where any Scryfall set is a candidate. */
export function setMapToOptions(setMap: SetMap | undefined): SetPickerOption[] {
  if (!setMap) return [];
  return Object.values(setMap)
    .sort((a, b) => (b.releasedAt || '').localeCompare(a.releasedAt || ''))
    .map((s) => ({
      code: s.code,
      label: s.name,
      iconSvgUri: s.iconSvgUri,
      releasedAt: s.releasedAt,
    }));
}

/**
 * Multi-select set picker — type to search, click to add as a chip, X to
 * remove. Shared by the binder/list rule editor (options = the sets the
 * user owns) and the collection Filters dialog (options = every Scryfall
 * set, via `setMapToOptions`) — these were two separate components
 * (`SetFilterPicker` here, `FilterGroupEditor`'s `SetMultiSelect`) drawing
 * the same control from two different option shapes.
 */
export function SetFilterPicker({ options, value, onChange }: Props) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listboxId = useId();

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = options.filter((s) => {
      if (value.has(s.code.toUpperCase())) return false;
      if (!q) return true;
      return s.label.toLowerCase().includes(q) || s.code.toLowerCase().includes(q);
    });
    return filtered.slice(0, MAX_RESULTS);
  }, [options, query, value]);

  const addSet = (code: string) => {
    const next = new Set(value);
    next.add(code.toUpperCase());
    onChange(next);
    setQuery('');
    setHighlight(0);
    inputRef.current?.focus();
  };

  const removeSet = (code: string) => {
    const next = new Set(value);
    next.delete(code.toUpperCase());
    onChange(next);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setHighlight((h) => Math.min(h + 1, matches.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight((h) => Math.max(h - 1, 0));
    } else if (e.key === 'Enter') {
      // Clamp in case `matches` shrank since the last highlight update.
      const idx = Math.min(highlight, matches.length - 1);
      const pick = matches[idx];
      if (pick) {
        e.preventDefault();
        addSet(pick.code);
      }
    } else if (e.key === 'Backspace' && query === '' && value.size > 0) {
      // Pop the most-recently-added chip when the input is empty.
      const last = [...value].pop();
      if (last) removeSet(last);
    } else if (e.key === 'Escape') {
      // Only a key that closed the open list is handled; otherwise it falls
      // through to the sheet this picker sits in (useSheetExit skips a
      // defaultPrevented key).
      if (open) e.preventDefault();
      setOpen(false);
    }
  };

  const selectedSummaries = useMemo(() => {
    // Preserve insertion order — chips stay where the user put them so newly
    // added ones append to the end rather than jumping alphabetically.
    return [...value].map(
      (code) =>
        options.find((o) => o.code.toUpperCase() === code.toUpperCase()) ?? {
          code,
          label: code,
        }
    );
  }, [options, value]);

  return (
    <div className="set-filter-picker" ref={wrapperRef}>
      <div
        className="set-filter-pill"
        role="presentation"
        onClick={() => inputRef.current?.focus()}
      >
        {selectedSummaries.map((s) => (
          <Chip
            key={s.code}
            className="set-filter-chip"
            icon={
              s.iconSvgUri ? (
                <img src={s.iconSvgUri} alt="" className="set-filter-chip-icon" />
              ) : null
            }
            labelClassName="set-filter-chip-label"
            labelTitle={s.label}
            onRemove={(e) => {
              e.stopPropagation();
              removeSet(s.code);
            }}
            removeLabel={`Remove ${s.label}`}
            removeClassName="set-filter-chip-x touch-ghost"
            removeIcon={<span>×</span>}
          >
            {s.code.toUpperCase()}
          </Chip>
        ))}
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
            setHighlight(0);
          }}
          onFocus={() => {
            setOpen(true);
            setHighlight(0);
            // When the picker lives inside a scroll container (e.g. the
            // collection filters dialog), nudge ourselves toward the top
            // so the inline results have room to render below.
            wrapperRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
          }}
          onKeyDown={onKeyDown}
          placeholder={value.size === 0 ? 'Filter by set…' : ''}
          aria-label="Filter by set"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-activedescendant={
            open && matches.length > 0
              ? `${listboxId}-option-${Math.min(highlight, matches.length - 1)}`
              : undefined
          }
          role="combobox"
        />
        {value.size > 0 && (
          <IconButton
            className="search-pill-clear set-filter-clear-all"
            onClick={(e) => {
              e.stopPropagation();
              onChange(new Set());
              setQuery('');
              inputRef.current?.focus();
            }}
            label="Clear all sets"
            icon={<X width={14} height={14} strokeWidth={1.8} />}
          />
        )}
      </div>
      {open && matches.length > 0 && (
        <ul id={listboxId} className="set-filter-results" role="listbox">
          {matches.map((s, i) => {
            const year = (s.releasedAt || '').slice(0, 4);
            return (
              <li
                key={s.code}
                id={`${listboxId}-option-${i}`}
                role="option"
                aria-selected={i === highlight}
                className={`set-filter-result${i === highlight ? ' is-highlight' : ''}`}
                onMouseEnter={() => setHighlight(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  addSet(s.code);
                }}
              >
                {s.iconSvgUri && (
                  <img src={s.iconSvgUri} alt="" aria-hidden className="set-filter-result-icon" />
                )}
                <span className="set-filter-result-name">{s.label}</span>
                <span className="set-filter-result-meta">
                  {s.code.toUpperCase()}
                  {year ? ` · ${year}` : ''}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
