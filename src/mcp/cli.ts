import process from 'node:process';
import { sampleDoc } from '../model/sample';
import { App } from './app';
import { serveStdio, VERSION } from './server';
import { TOOLS, callTool } from './tools';
import { Viewer } from './viewer';

/**
 * nodal-mcp — Nodal as an agent-first MCP server, in one file.
 *
 *   node nodal-mcp.mjs [--file c.nodal] [--port 47822] [--open] [--no-viewer]   stdio MCP server (+ live viewer)
 *   node nodal-mcp.mjs viewer [--file c.nodal] [--port 47822] [--open] [--demo]  just the viewer
 *   node nodal-mcp.mjs call <tool> ['{"json":"args"}'] [--file c.nodal]          one tool call, printed
 */

const HELP = `nodal-mcp ${VERSION} — Nodal schematic engine as a lean MCP server with a live human review window.

Usage:
  nodal-mcp [options]                 MCP server on stdio (default); the viewer starts on 127.0.0.1
  nodal-mcp viewer [options]          only the viewer (inspect / try it in a browser)
  nodal-mcp call <tool> [json-args]   run one tool and print its result (e.g. with --file)
  nodal-mcp tools                     list the tools

Options:
  --file <path>     load this .nodal file (if it exists) and save every change to it
  --port <n>        viewer port (default: 47822, or any free port when taken)
  --open            open the viewer in the browser at start
  --no-viewer       pure headless: no HTTP server at all
  --demo            start with Nodal's sample circuit (a 555 LED flasher)
  -h, --help        this help

Install (Claude Code):  claude mcp add nodal -- node /path/to/nodal-mcp.mjs
Any MCP client:         {"command": "node", "args": ["/path/to/nodal-mcp.mjs"]}`;

interface Args {
  mode: 'mcp' | 'viewer' | 'call' | 'tools' | 'help' | 'version';
  file?: string;
  port?: number;
  open: boolean;
  viewer: boolean;
  demo: boolean;
  rest: string[];
}

function parse(argv: string[]): Args {
  const a: Args = { mode: 'mcp', open: false, viewer: true, demo: false, rest: [] };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    if (v === '--file' || v === '-f') a.file = argv[++i];
    else if (v.startsWith('--file=')) a.file = v.slice(7);
    else if (v === '--port' || v === '-p') a.port = Number(argv[++i]);
    else if (v.startsWith('--port=')) a.port = Number(v.slice(7));
    else if (v === '--open') a.open = true;
    else if (v === '--no-viewer') a.viewer = false;
    else if (v === '--demo') a.demo = true;
    else if (v === '-h' || v === '--help' || v === 'help') a.mode = 'help';
    else if (v === '-v' || v === '--version') a.mode = 'version';
    else if (i === 0 && (v === 'viewer' || v === 'call' || v === 'tools' || v === 'mcp')) a.mode = v;
    else a.rest.push(v);
  }
  if (a.port !== undefined && !(Number.isInteger(a.port) && a.port >= 0 && a.port < 65536)) throw new Error('--port must be a whole number 0-65535');
  return a;
}

const log = (s: string) => process.stderr.write(`${s}\n`);

function makeApp(a: Args): App {
  const app = new App({ file: a.file ?? null });
  if (a.demo && !Object.keys(app.engine.doc.items).length) {
    app.engine.replace(sampleDoc(), 'demo circuit');
    app.engine.past.length = 0;
  }
  if (a.viewer) {
    app.startViewer = async () => {
      const v = new Viewer(app, { ...(a.port !== undefined ? { port: a.port } : { preferPort: 47822 }), log });
      await v.start();
      log(`nodal-mcp: viewer at ${v.url}`);
      return v;
    };
  }
  return app;
}

export async function main(argv: string[]): Promise<void> {
  let a: Args;
  try {
    a = parse(argv);
  } catch (e) {
    log(`nodal-mcp: ${(e as Error).message}\n\n${HELP}`);
    process.exitCode = 2;
    return;
  }
  switch (a.mode) {
    case 'help':
      process.stdout.write(`${HELP}\n`);
      return;
    case 'version':
      process.stdout.write(`${VERSION}\n`);
      return;
    case 'tools':
      for (const t of TOOLS) process.stdout.write(`${t.name.padEnd(16)} ${t.description.split('\n')[0]}\n`);
      return;
    case 'call': {
      const [tool, json] = a.rest;
      if (!tool) {
        log('usage: nodal-mcp call <tool> [json-args]');
        process.exitCode = 2;
        return;
      }
      let args: unknown = {};
      try {
        args = json ? JSON.parse(json) : {};
      } catch (e) {
        log(`nodal-mcp: args are not JSON: ${(e as Error).message}`);
        process.exitCode = 2;
        return;
      }
      const app = makeApp({ ...a, viewer: false });
      const res = await callTool(app, tool, args);
      for (const c of res.content) process.stdout.write(`${c.type === 'text' ? c.text : `[${c.mimeType} ${c.data?.length ?? 0} base64 chars]`}\n`);
      if (res.isError) process.exitCode = 1;
      return;
    }
    case 'viewer': {
      const app = makeApp({ ...a, viewer: true });
      const v = await app.ensureViewer();
      process.stdout.write(`Nodal viewer: ${v!.url}\n`);
      if (a.open) v!.openInBrowser();
      return;
    }
    default: {
      const app = makeApp(a);
      const server = serveStdio(app, process.stdin, process.stdout, log);
      // piped input (echo '…' | nodal-mcp): answer everything that was asked before leaving
      process.stdin.on('end', () => {
        void server.idle().then(() => process.stdout.write('', () => process.exit(0)));
      });
      log(`nodal-mcp ${VERSION}: MCP on stdio${app.file ? `, file ${app.file}` : ''}`);
      if (a.viewer) {
        try {
          const v = await app.ensureViewer();
          if (a.open) v?.openInBrowser();
        } catch (e) {
          log(`nodal-mcp: viewer failed to start (${(e as Error).message}); tools still work headless`);
        }
      }
    }
  }
}

// the bundled file (vite.mcp.config.ts) runs this; tests import main() instead
if (typeof __NODAL_MCP_BUNDLE__ !== 'undefined' && __NODAL_MCP_BUNDLE__) void main(process.argv.slice(2));
