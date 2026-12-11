import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const guard = new URL("./isolated-network.mjs", import.meta.url).href;
test("fixture guard blocks outbound sockets even after fetch is replaced", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      guard,
      "--input-type=module",
      "--eval",
      `import assert from 'node:assert/strict';
       import net from 'node:net';
       import tls from 'node:tls';
       globalThis.fetch = () => Promise.resolve(new Response('mock'));
       assert.throws(() => net.connect({host:'example.test',port:443}), /Fixture socket guard/);
       assert.throws(() => new net.Socket().connect(443,'127.0.0.1'), /Fixture socket guard/);
       assert.throws(() => tls.connect({host:'example.test',port:443}), /Fixture socket guard/);
       console.log('blocked-before-connect');`,
    ],
    { encoding: "utf8" }
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /blocked-before-connect/);
});

test("fixture guard lets a local socket path through and still blocks a port given as text", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      guard,
      "--input-type=module",
      "--eval",
      `import assert from 'node:assert/strict';
       import fs from 'node:fs';
       import net from 'node:net';
       import os from 'node:os';
       import path from 'node:path';
       const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
       const socketPath = path.join(directory, 'broker.sock');
       const server = net.createServer((socket) => socket.end('local'));
       await new Promise((resolve) => server.listen(socketPath, resolve));
       const read = (...args) => new Promise((resolve, reject) => {
         const socket = net.createConnection(...args);
         let text = '';
         socket.on('data', (chunk) => (text += chunk));
         socket.on('end', () => resolve(text));
         socket.on('error', reject);
       });
       assert.equal(await read(socketPath), 'local');
       assert.equal(await read({ path: socketPath }), 'local');
       assert.throws(() => net.connect('443'), /Fixture socket guard/);
       assert.throws(() => net.connect({ path: '', host: 'example.test', port: 443 }), /Fixture socket guard/);
       server.close();
       fs.rmSync(directory, { recursive: true });
       console.log('local-path-allowed');`,
    ],
    { encoding: "utf8" }
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /local-path-allowed/);
});
