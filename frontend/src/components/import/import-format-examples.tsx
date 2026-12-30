// Per-format column/line examples for the import-source InfoTip (E130 —
// discoverability for the 5 bare text links, which named the tools but
// never showed what their export actually looks like).
export const IMPORT_FORMAT_EXAMPLES = (
  <>
    <p className="info-tip-lead">Paste or upload any of these:</p>
    <ul className="info-tip-list">
      <li>
        <strong>ManaBox</strong> CSV: <code>Name, Set code, Quantity, Foil, Scryfall ID</code>
      </li>
      <li>
        <strong>Archidekt / Deckbox</strong> CSV: <code>Quantity, Name, Edition, Condition</code>
      </li>
      <li>
        <strong>Moxfield</strong> CSV: <code>Count, Tradelist Count, Name, Edition</code>
      </li>
      <li>
        <strong>MTGA</strong>: one card per line, <code>4 Arcane Signet (KHM) 331</code>
      </li>
      <li>
        <strong>Plain text</strong>: one card per line, <code>4 Arcane Signet</code>
      </li>
    </ul>
  </>
);
