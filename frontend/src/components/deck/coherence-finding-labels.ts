import type { CoherenceFinding } from '@/deck-builder/types';

/** The badge each coherence finding wears in the build report (BuildReportPanel). */
export const COHERENCE_FINDING_LABEL: Record<CoherenceFinding['kind'], string> = {
  'dead-payoff': 'Dead payoff',
  'unjustified-slot': 'No deck link',
  'lopsided-engine': 'Engine note',
  'land-sanity': 'Land sanity',
  'win-condition': 'Win path',
  'answer-coverage': 'Answer gap',
  nonbo: 'Nonbo',
  'qualified-payoff': 'Thin payoff',
  'combo-left-out': 'Combo left out',
};
