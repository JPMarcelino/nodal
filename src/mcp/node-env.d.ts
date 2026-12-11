/**
 * Just enough Node.js typing for the standalone MCP server (src/mcp), so the
 * web app's TypeScript project needs no @types/node (which would also change
 * browser globals such as setTimeout for the whole app). Loose on purpose.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

declare module 'node:http' {
  export type IncomingMessage = any;
  export type ServerResponse = any;
  export type Server = any;
  export function createServer(handler?: (req: IncomingMessage, res: ServerResponse) => void): Server;
}

declare module 'node:crypto' {
  export function createHash(alg: string): { update(data: string): { digest(enc: 'base64' | 'hex'): string } };
  export function randomBytes(n: number): { toString(enc: 'hex' | 'base64url'): string };
}

declare module 'node:fs' {
  export function readFileSync(path: string, enc: 'utf8'): string;
  export function readFileSync(path: string): Uint8Array;
  export function writeFileSync(path: string, data: string | Uint8Array): void;
  export function renameSync(from: string, to: string): void;
  export function existsSync(path: string): boolean;
  export function mkdirSync(path: string, opts?: { recursive?: boolean }): void;
  export function mkdtempSync(prefix: string): string;
  export function rmSync(path: string, opts?: { recursive?: boolean; force?: boolean }): void;
}

declare module 'node:os' {
  export function tmpdir(): string;
}

declare module 'node:path' {
  export function resolve(...parts: string[]): string;
  export function dirname(p: string): string;
  export function basename(p: string, ext?: string): string;
  export function extname(p: string): string;
}

declare module 'node:child_process' {
  export function spawn(cmd: string, args: string[], opts?: any): { unref(): void; on(ev: string, fn: (...a: any[]) => void): void };
}

declare module 'node:process' {
  const process: {
    argv: string[];
    env: Record<string, string | undefined>;
    platform: string;
    pid: number;
    version: string;
    stdin: any;
    stdout: any;
    stderr: any;
    exit(code?: number): never;
    exitCode?: number;
    on(ev: string, fn: (...a: any[]) => void): void;
    cwd(): string;
  };
  export default process;
}

declare module 'node:buffer' {
  export const Buffer: any;
  export type Buffer = any;
}

/** Set to true by vite.mcp.config.ts in the standalone bundle. */
declare const __NODAL_MCP_BUNDLE__: boolean | undefined;
