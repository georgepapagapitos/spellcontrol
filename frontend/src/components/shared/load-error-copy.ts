/**
 * A failure message with its "try again" clause taken off, for a strip whose
 * Retry button already says it (E1166).
 *
 * The shared failure strings keep the clause at the source because most of
 * their readers have no Retry: `describeHttpFailure`'s 408/504 and 5xx copy
 * reaches sign-in forms and admin toasts, `scryfallErrorMessage`'s reaches
 * inline search results, and the import client's "Give it a moment and try
 * again" reaches the import banners. The same errors also reach LoadError
 * hosts (the admin lists, the printings picker, combos, card search, the
 * starter-deck picker), where "Try again in a moment." sits beside a Retry
 * button. Trimming here covers every such host at once, including one added
 * later, without forking the copy per consumer.
 *
 * Only a closing clause is removed, and only the exact phrasings the shared
 * messages use, so authored copy that mentions retrying mid-sentence stays.
 */
export function withoutTryAgain(message: string): string {
  return message
    .replace(/\s*(?:Give it a moment and try again|Try again(?: in a (?:moment|minute))?)\.$/, '')
    .replace(/ and try again\.$/, '.');
}
