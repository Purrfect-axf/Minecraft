declare module 'archiver' {
  import type { EventEmitter } from 'node:events';

  export interface ArchiverEntryData {
    name?: string;
    [key: string]: unknown;
  }

  export type ArchiverEntryTransform = (
    entry: ArchiverEntryData,
  ) => ArchiverEntryData | false;

  export interface ZipArchiveOptions {
    zlib?: { level?: number };
    [key: string]: unknown;
  }

  export class ZipArchive extends EventEmitter {
    constructor(options?: ZipArchiveOptions);
    pipe<T extends NodeJS.WritableStream>(destination: T): T;
    directory(
      dirpath: string,
      destpath: string | false,
      data?: ArchiverEntryData | ArchiverEntryTransform,
    ): this;
    file(filepath: string, data: { name: string } & Record<string, unknown>): this;
    append(
      source: string | Buffer | NodeJS.ReadableStream,
      data: { name: string } & Record<string, unknown>,
    ): this;
    finalize(): Promise<void>;
  }
}
