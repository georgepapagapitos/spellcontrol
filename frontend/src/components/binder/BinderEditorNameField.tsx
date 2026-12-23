import type { Ref } from 'react';

interface Props {
  inputRef: Ref<HTMLInputElement>;
  value: string;
  onChange: (value: string) => void;
  autoFocus: boolean;
  /** Save was pressed with no name. */
  missing: boolean;
}

/** The editor header's name field, with its error right under it. */
export function BinderEditorNameField({ inputRef, value, onChange, autoFocus, missing }: Props) {
  return (
    <div className="binder-editor-name-field">
      <input
        ref={inputRef}
        id="binder-editor-name"
        className="binder-editor-name"
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Name this binder"
        aria-label="Binder name"
        aria-invalid={missing || undefined}
        aria-describedby={missing ? 'binder-editor-name-error' : undefined}
        autoFocus={autoFocus}
      />
      {missing && (
        <span id="binder-editor-name-error" className="binder-editor-name-error" role="alert">
          Name is required
        </span>
      )}
    </div>
  );
}
