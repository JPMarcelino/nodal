import { build } from 'vite';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

// Bundle the same engine as the editor without React, web services or a runtime loader.
const result = await build({
  configFile: false, publicDir: false,
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    write: false, minify: false, target: 'es2021',
    lib: { entry: 'src/pro/app.ts', formats: ['iife'], name: 'NodalPro' },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
const [{ output }] = result;
if (output.length !== 1 || output[0].type !== 'chunk') throw new Error('Expected one offline script');
const js = output[0].code.replace(/<\/script/gi, '<\\/script');
const hash = createHash('sha256').update(js).digest('base64');
const license = await readFile('LICENSE', 'utf8');
const immer = await readFile('node_modules/immer/LICENSE', 'utf8');
const html = (await readFile('src/pro/index.html', 'utf8'))
  .replace('SCRIPT_HASH', hash)
  .replace('<!--notices-->', () => 'Nodal\n' + license + '\nImmer\n' + immer)
  .replace('<!--script-->', () => '<script>' + js + '</script>');
await mkdir('dist-pro', { recursive: true });
await writeFile('dist-pro/Nodal-Pro.html', html);
