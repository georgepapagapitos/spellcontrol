/**
 * The kind of a physical copy beyond its printing: finish, grade, language.
 * The short words trade surfaces say them in. An unrecorded grade is near mint
 * and an unrecorded language is English, as everywhere else.
 */
import { FINISH_LABELS } from '@/lib/scanner/scanner-feedback';
import { LANGUAGE_OPTIONS } from './copy-options';

export const gradeOf = (c: { condition?: string }) => c.condition?.toLowerCase() || 'nm';
export const languageOf = (c: { language?: string }) => c.language?.toLowerCase() || 'en';

export function gradeLabel(c: { condition?: string }): string {
  const grade = gradeOf(c);
  return grade === 'damaged' ? 'DMG' : grade.toUpperCase();
}

export function languageLabel(c: { language?: string }): string {
  const code = languageOf(c);
  const label = LANGUAGE_OPTIONS.find((o) => o.value === code)?.label;
  return typeof label === 'string' ? label : code.toUpperCase();
}

export function finishLabel(finish: string): string {
  return FINISH_LABELS[finish as keyof typeof FINISH_LABELS] ?? finish;
}
