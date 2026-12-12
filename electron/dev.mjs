// `npm run dev:desktop`: start the Vite dev server, then launch Electron pointed at it.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
const electronPath = require('electron');

const server = await createServer({ server: { port: 5173, strictPort: false } });
await server.listen();
const url = server.resolvedUrls?.local?.[0] || 'http://localhost:5173/';
console.log(`Vite dev server: ${url}`);

const child = spawn(electronPath, ['.'], { stdio: 'inherit', env: { ...process.env, INKPAD_DEV_URL: url } });
child.on('exit', async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
