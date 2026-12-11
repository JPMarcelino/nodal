import { defineConfig, type Plugin } from 'vite';
import pkg from './package.json';

/**
 * Builds the agent-first MCP server (src/mcp/cli.ts) into ONE standalone Node
 * ESM file, dist-mcp/nodal-mcp.mjs: the circuit engine, exports and the
 * little viewer page are all inside, with no runtime npm dependencies.
 * MathJax (formulas in labels) is left out: formulas show their TeX source.
 */
function noMathJax(): Plugin {
  return {
    name: 'nodal-mcp-no-mathjax',
    enforce: 'pre',
    resolveId(id) {
      return id.startsWith('mathjax-full') ? '\0nodal-mcp-no-mathjax' : null;
    },
    load(id) {
      if (id !== '\0nodal-mcp-no-mathjax') return null;
      // every export throws only when used, so formulas fall back to their TeX source
      return 'const no = () => { throw new Error("MathJax is not bundled in nodal-mcp"); };\nexport const mathjax = { document: no }; export const TeX = no; export const SVG = no; export const liteAdaptor = no; export const RegisterHTMLHandler = no; export const AllPackages = [];';
    },
  };
}

export default defineConfig({
  plugins: [noMathJax()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __NODAL_MCP_BUNDLE__: 'true',
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  logLevel: 'warn',
  publicDir: false,
  clearScreen: false,
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: 'src/mcp/cli.ts',
    outDir: 'dist-mcp',
    emptyOutDir: true,
    target: 'node18',
    minify: 'esbuild',
    sourcemap: false,
    reportCompressedSize: false,
    rollupOptions: {
      output: { format: 'es', entryFileNames: 'nodal-mcp.mjs', inlineDynamicImports: true, banner: '#!/usr/bin/env node' },
    },
  },
});
