// @vitest-environment happy-dom
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { BinderSection } from '@/types';
import { BinderPrintList } from './BinderPrintList';

// E1198: section labels repeat (a binder sectioned by release day, or merged
// pages), and keying the printed sections by label left the old ones behind
// after a sort change.

const section = (key: string, label: string, name: string) =>
  ({
    key,
    label,
    cards: [{ name, setCode: 'TST', collectorNumber: '1', finish: 'nonfoil' }],
    pages: [],
  }) as unknown as BinderSection;

const headers = (c: HTMLElement) =>
  [...c.querySelectorAll('.print-list-section')].map((s) => s.textContent);

describe('BinderPrintList', () => {
  it('leaves no section behind when sections with the same label are re-sorted', () => {
    const early = section('plst@2021', 'The List', 'Early');
    const other = section('cmm@2023', 'Commander Masters', 'Cmm');
    const late = section('plst@2026', 'The List', 'Late');

    const { container, rerender } = render(
      <BinderPrintList name="B" sections={[early, other, late]} />
    );
    rerender(<BinderPrintList name="B" sections={[other]} />);
    expect(headers(container)).toHaveLength(1);

    rerender(<BinderPrintList name="B" sections={[late, early, other]} />);
    rerender(<BinderPrintList name="B" sections={[other, early, late]} />);
    expect(headers(container).map((t) => t?.match(/Early|Cmm|Late/)?.[0])).toEqual([
      'Cmm',
      'Early',
      'Late',
    ]);
  });
});
