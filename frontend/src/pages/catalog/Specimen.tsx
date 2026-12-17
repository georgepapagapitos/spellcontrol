import type { ReactNode } from 'react';

/**
 * One catalog crop (`scripts/catalog-shots.mjs` keys on
 * `data-catalog-section`). `axis="data"` marks a data-variant specimen: the
 * shot script takes it in every type set but only the default light and dark
 * themes, since data breaks a layout through metrics, not color.
 */
export function Specimen({
  id,
  title,
  axis,
  children,
}: {
  id: string;
  title: string;
  axis?: 'data';
  children: ReactNode;
}) {
  return (
    <section
      className="catalog-section"
      data-catalog-section={id}
      data-catalog-axis={axis}
      aria-labelledby={`cat-${id}`}
    >
      <h2 id={`cat-${id}`} className="catalog-section-title">
        {title}
      </h2>
      <div className="catalog-specimen">{children}</div>
    </section>
  );
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="catalog-row">
      <span className="catalog-row-label">{label}</span>
      <div className="catalog-row-body">{children}</div>
    </div>
  );
}
