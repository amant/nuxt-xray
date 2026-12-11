import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const serverEntry = join(root, '.output', 'server', 'index.mjs');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function startNuxtFixture({ port = 0 } = {}) {
  if (!existsSync(serverEntry)) {
    throw new Error('Nuxt fixture is not built: run `pnpm --dir tests/fixtures/nuxt-leaks build`');
  }
  const actualPort = port || (await getFreePort());
  const url = `http://127.0.0.1:${actualPort}`;
  const child = spawn(process.execPath, [serverEntry], {
    cwd: root,
    env: { ...process.env, PORT: String(actualPort), NITRO_PORT: String(actualPort), HOST: '127.0.0.1', NITRO_HOST: '127.0.0.1' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  let exited = false;
  child.once('exit', () => {
    exited = true;
  });

  const stop = async () => {
    if (exited) return;
    const done = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    const timeout = setTimeout(() => child.kill('SIGKILL'), 3000);
    await done;
    clearTimeout(timeout);
  };

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (exited) throw new Error(`Nuxt fixture server exited early:\n${stderr}`);
    try {
      const res = await fetch(`${url}/`);
      if (res.status === 200) return { url, stop };
    } catch {
      // not listening yet
    }
    await sleep(100);
  }
  await stop();
  throw new Error(`Nuxt fixture server did not respond in time:\n${stderr}`);
}
