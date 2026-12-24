import type { Plugin } from 'vite';

export declare const HUB_PAGES: Record<string, string>;
export declare const BOOT_PAGES: Record<string, string>;
export declare const LOADER_AWAITS: Record<string, string>;
export declare const PAGE_WRAPPERS: Record<string, string[]>;
export declare function pageChunks(
  bundle: Record<string, unknown>,
  pages?: Record<string, string>
): Record<string, string[]>;
export declare function pageChunksPlugin(build: string): Plugin;
