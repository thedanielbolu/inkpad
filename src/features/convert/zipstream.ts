/**
 * Builds a stored (uncompressed) zip one file at a time. Each file's bytes go straight into the
 * archive stream and the stream is parked in Blobs (browser-managed storage that can spill to disk),
 * so callers never hold every file plus a second full-size copy of the archive in memory.
 */
import { Zip, ZipPassThrough } from 'fflate';

/** Move pending archive chunks into a Blob once they reach this many bytes. */
const FLUSH_BYTES = 8 * 1024 * 1024;

export class ZipStream {
  private zip: Zip;
  private parts: Blob[] = [];
  private pending: Uint8Array[] = [];
  private pendingBytes = 0;
  private error: unknown = null;
  private done = false;
  /** Bytes of archive written so far. */
  size = 0;
  files = 0;

  constructor() {
    this.zip = new Zip((err, chunk, final) => {
      if (err) {
        this.error ??= err;
        return;
      }
      if (chunk?.length) {
        this.pending.push(chunk);
        this.pendingBytes += chunk.length;
        this.size += chunk.length;
      }
      if (final) this.done = true;
      if (final || this.pendingBytes >= FLUSH_BYTES) this.flush();
    });
  }

  private flush() {
    if (!this.pending.length) return;
    this.parts.push(new Blob(this.pending as BlobPart[], { type: 'application/zip' }));
    this.pending = [];
    this.pendingBytes = 0;
  }

  private check() {
    if (this.error) throw this.error instanceof Error ? this.error : new Error(String(this.error));
  }

  /** Add one file (stored as is: images are already compressed). The bytes are not kept. */
  add(name: string, bytes: Uint8Array) {
    this.check();
    const file = new ZipPassThrough(name);
    this.zip.add(file);
    file.push(bytes, true);
    this.files++;
    // Release the file's bytes from the pending list right away.
    this.flush();
    this.check();
  }

  /** Finish the archive and return it as a Blob. */
  blob(): Blob {
    this.check();
    if (!this.done) this.zip.end();
    this.check();
    this.flush();
    return new Blob(this.parts, { type: 'application/zip' });
  }

  /** Finish the archive and return its bytes (one copy, assembled from the parked Blobs). */
  async bytes(): Promise<Uint8Array> {
    const b = this.blob();
    return new Uint8Array(await b.arrayBuffer());
  }
}
