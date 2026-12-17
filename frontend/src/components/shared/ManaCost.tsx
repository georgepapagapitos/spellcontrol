import { parseSymbol } from '@/lib/cards/mana-symbols';
import { ManaSymbol } from './ManaSymbol';
import type { ReactNode, Ref } from 'react';

interface Props {
  cost: string | undefined;
  className?: string;
  /** The cost's own element, for a host that measures it (CardRow). */
  rootRef?: Ref<HTMLSpanElement>;
  /** Rendered after the symbols, inside the cost (CardRow's clip cue). */
  children?: ReactNode;
}

/**
 * Renders a Scryfall mana-cost string ("{2}{G}{W}", "{X}{R}{R}", "{2/W}{B/G}")
 * as inline mana-font glyphs. Multi-face costs ("// "-joined) render with a
 * faint separator between the two halves.
 */
export function ManaCost({ cost, className, rootRef, children }: Props) {
  if (!cost) return null;

  const faces = cost.split(' // ');
  return (
    <span className={`mana-cost${className ? ` ${className}` : ''}`} ref={rootRef}>
      {faces.map((face, fi) => (
        <span key={fi} className="mana-cost-face">
          {fi > 0 && <span className="mana-cost-sep">{'//'}</span>}
          {parseSymbols(face).map((sym, i) => {
            const { token, split } = parseSymbol(sym);
            return <ManaSymbol key={i} symbol={token} cost split={split} title={`{${sym}}`} />;
          })}
        </span>
      ))}
      {children}
    </span>
  );
}

function parseSymbols(face: string): string[] {
  const out: string[] = [];
  const re = /\{([^}]+)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(face))) out.push(m[1]);
  return out;
}
