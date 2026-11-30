import { createConnection, createServer, type Socket } from 'node:net';
import { once } from 'node:events';

/** Cut the test origin's real HTTP/WS connections without intercepting the SW.
 * WebKit's emulated offline mode rejects navigation before its service worker
 * can serve the cached shell. A per-test TCP proxy exercises the actual fallback
 * in both engines and leaves the shared fixture server available to other tests.
 */
export async function offlineProxy(baseURL: string) {
  const upstream = new URL(baseURL);
  const sockets = new Set<Socket>();
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    return socket;
  };
  const server = createServer((client) => {
    track(client);
    const target = track(createConnection({ host: upstream.hostname, port: Number(upstream.port) }));
    client.on('error', () => target.destroy());
    target.on('error', () => client.destroy());
    client.on('close', () => target.destroy());
    target.on('close', () => client.destroy());
    client.pipe(target).pipe(client);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing proxy address');
  let closed: Promise<void> | undefined;
  return {
    origin: `http://127.0.0.1:${address.port}`,
    disconnect: () => closed ??= new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      for (const socket of sockets) socket.destroy();
    }),
  };
}
