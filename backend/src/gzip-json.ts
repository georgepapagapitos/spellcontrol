import type { Request, Response } from 'express';
import { brotliCompress, constants, gzip } from 'node:zlib';
import { logger } from './logger';

export type JsonEncoding = 'br' | 'gzip';

/**
 * Brotli at quality 4: on a 29 MB page of deck rows it measured 0.8 MB against
 * gzip's 3.1 MB, for a quarter of the CPU time (E1171). The same card objects
 * repeat far apart, which brotli's window reaches and gzip's 32 KB does not.
 * Window 22 (4 MB) is set explicitly: every browser decodes it, and it caps
 * the encoder's memory.
 */
const BROTLI_QUALITY = 4;
const BROTLI_LGWIN = 22;

/** Output chunk per threadpool round trip (zlib's default is 16 KB). */
const CHUNK_SIZE = 64 * 1024;

function compress(
  body: Buffer,
  encoding: JsonEncoding,
  done: (err: Error | null, out: Buffer) => void
): void {
  if (encoding === 'gzip') return gzip(body, { chunkSize: CHUNK_SIZE }, done);
  brotliCompress(
    body,
    {
      chunkSize: CHUNK_SIZE,
      params: {
        [constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY,
        [constants.BROTLI_PARAM_LGWIN]: BROTLI_LGWIN,
        [constants.BROTLI_PARAM_SIZE_HINT]: body.length,
      },
    },
    done
  );
}

/**
 * Sends `payload` as JSON, compressed by hand: there is no compression
 * middleware in this app. Uses the first of `encodings` the client accepts
 * (`q=0` counts as refused), and plain JSON when it accepts none, the body is
 * under `minBytes`, or compression fails. `Vary: Accept-Encoding` keeps a
 * shared cache from handing a compressed body to a client that can't read it.
 * Compression runs on the zlib threadpool, not the event loop.
 */
export function sendCompressedJson(
  req: Request,
  res: Response,
  payload: unknown,
  tag: string,
  { encodings, minBytes = 0 }: { encodings: readonly JsonEncoding[]; minBytes?: number }
): void {
  const body = Buffer.from(JSON.stringify(payload), 'utf-8');
  res.vary('Accept-Encoding');
  // One at a time: asking for both at once ranks them by the order the client
  // listed them, and browsers list gzip before br.
  const encoding = body.length >= minBytes && encodings.find((e) => req.acceptsEncodings(e));
  if (!encoding) {
    res.type('application/json').send(body);
    return;
  }
  compress(body, encoding, (err, compressed) => {
    if (err) {
      logger.warn(`[${tag}] ${encoding} failed, sending uncompressed:`, err);
      res.type('application/json').send(body);
      return;
    }
    res
      .set({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': encoding })
      .send(compressed);
  });
}

/** Gzip only: a 10k-card collection is megabytes of JSON that phones fetch on every visit. */
export function sendGzippedJson(req: Request, res: Response, payload: unknown, tag: string): void {
  sendCompressedJson(req, res, payload, tag, { encodings: ['gzip'] });
}
