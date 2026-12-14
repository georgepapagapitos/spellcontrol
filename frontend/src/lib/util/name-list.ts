/** "A", "A and B", "A, B, C and 2 more". */
export function nameList(names: string[], cap = 3): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length <= cap) return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${names.slice(0, cap).join(', ')} and ${names.length - cap} more`;
}
