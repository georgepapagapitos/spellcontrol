/**
 * A send that failed: was it refused, or was only the answer lost? After a lost
 * answer the server may hold any of it, so nothing is put back or reported until
 * it has been asked again; what still gets no answer is kept and sent later.
 */

const statusOf = (err: unknown): number | undefined => (err as { status?: number } | null)?.status;

/** The server read the request and said no: sending it again changes nothing. */
export function isRefusal(err: unknown): boolean {
  const status = statusOf(err);
  // 401 waits for the next sign-in; 408 and 429 pass with time.
  return status !== undefined && status >= 400 && status < 500 && ![401, 408, 429].includes(status);
}

/** Once more, at once, when no answer came. Every send is safe to repeat. */
export async function askAgain<T>(send: () => Promise<T>, again = send): Promise<T> {
  try {
    return await send();
  } catch (err) {
    const status = statusOf(err);
    if (status !== undefined && status < 500 && status !== 408) throw err;
    return again();
  }
}
