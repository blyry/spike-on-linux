const { randomBytes } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const mime = require('mime-types');
const { WebSocket, WebSocketServer } = require('ws');
const { replaceFile } = require('./projects.cjs');

const maxUpload = 129 * 1024 * 1024;
const hostHeader = 'x-spike-local-session';

const notifications = {
  configuration: '/configuration/changed',
  projectOpened: '/projects/opennotification',
  deviceFound: 'hub/devicefound',
  connected: '/hub/connected',
  disconnected: '/hub/disconnected',
  scanningStopped: '/hub/scanningstopped',
  message: '/hub/didReceiveMessage',
  menu: '/menu/itemClicked',
};

function inside(root, relative) {
  const file = path.resolve(root, relative);
  if (file !== root && !file.startsWith(root + path.sep)) throw new Error('Invalid resource path');
  return file;
}

function json(response, data, code = 200) {
  response.writeHead(code, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(data));
}

async function resource(response, request, root, relative) {
  const file = inside(root, relative);
  const stat = await fs.stat(file).catch((error) => {
    if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
  });
  if (!stat?.isFile()) return false;

  const headers = {
    'Content-Type': mime.contentType(path.extname(file)) || 'application/octet-stream',
    'Content-Length': stat.size,
    'Accept-Ranges': 'bytes',
  };
  const range = request.headers.range;
  let bounds;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    const start = match?.[1] ? Number(match[1]) : Math.max(0, stat.size - Number(match?.[2]));
    const end = match?.[1] && match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
    if (!match || (!match[1] && !match[2]) || start > end) {
      response.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      response.end();
      return true;
    }
    bounds = { start, end };
    headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
    headers['Content-Length'] = end - start + 1;
  }
  response.writeHead(bounds ? 206 : 200, headers);
  if (request.method === 'HEAD') response.end();
  else await pipeline(createReadStream(file, bounds), response);
  return true;
}

async function multipart(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxUpload) throw new Error('File exceeds the maximum upload size');
    chunks.push(chunk);
  }
  const data = new Response(Buffer.concat(chunks), { headers: { 'Content-Type': request.headers['content-type'] } });
  return data.formData();
}

async function serve(platform, projects, dialog, request, response) {
  const { pathname, searchParams } = new URL(request.url, 'http://127.0.0.1');
  const route = decodeURIComponent(pathname);
  const isRead = request.method === 'GET' || request.method === 'HEAD';
  const project = /^\/projects\/([\w-]+)(?:\/([\w.-]+))?$/.exec(route);

  if (request.method === 'POST' && project && !project[2]) {
    const data = await multipart(request);
    await projects.save({
      projectId: project[1],
      target: data.get('path'),
      archive: await data.get('file').arrayBuffer(),
    });
    return json(response, {});
  }
  if (request.method === 'POST' && route === '/v1/sentryEnabled') {
    request.resume();
    return json(response, {});
  }
  if (request.method === 'POST' && route === '/files/saveAs') {
    const data = await multipart(request);
    const destination = await projects.chooseSave(data.get('name'), []);
    if (destination) await replaceFile(destination, Buffer.from(await data.get('file').arrayBuffer()));
    return json(response, {});
  }
  if (!isRead) return json(response, {}, 404);
  if (route === '/files/load') {
    const extensions = (searchParams.get('exts') || '').split(',').filter(Boolean).map((item) => item.replace(/^\./, ''));
    const filters = extensions.length ? [{ name: 'Supported files', extensions }] : [];
    const result = await dialog.showOpenDialog({ properties: ['openFile'], filters });
    const file = result.filePaths[0];
    if (!file) return json(response, null);
    if ((await fs.stat(file)).size > maxUpload) throw new Error('File exceeds the maximum upload size');
    return json(response, { file: path.basename(file), content: [...await fs.readFile(file)] });
  }
  if (project) {
    const [, id, entry] = project;
    const data = await projects.read(id, entry).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!data) return json(response, {}, 404);
    response.writeHead(200, {
      'Content-Type': mime.contentType(entry || '.zip') || 'application/zip',
      'Content-Length': data.length,
    });
    return response.end(request.method === 'HEAD' ? undefined : data);
  }
  const bundledFile = '/files/bundled/file/';
  const bundledDir = '/files/bundled/dir/';
  if (route.startsWith(bundledDir)) {
    const files = await fs.readdir(inside(platform, route.slice(bundledDir.length))).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    return json(response, files);
  }
  if (route.startsWith(bundledFile)) {
    if (await resource(response, request, platform, route.slice(bundledFile.length))) return;
    return json(response, {}, 404);
  }
  if (route.startsWith('/files/content/dir/')) return json(response, []);
  if (route.startsWith('/files/content/file/')) return json(response, {}, 404);
  if (route.startsWith('/content/')) {
    const relative = route.slice('/content/'.length);
    const content = path.join(platform, 'content');
    if (await resource(response, request, content, relative)) return;
    if (await resource(response, request, path.join(platform, 'hosts', 'prepackedcontent'), relative)) return;
    if (relative.endsWith('.mp4') && !relative.endsWith('-unix.mp4')
        && await resource(response, request, content, relative.slice(0, -4) + '-unix.mp4')) return;
    return json(response, {}, 404);
  }
  if (route.endsWith('/noposter')) {
    response.writeHead(204);
    return response.end();
  }
  const web = path.join(platform, 'web');
  if (route === '/' || /^\/(prime|essential)(\/|$)/.test(route)) {
    if (await resource(response, request, web, 'index.html')) return;
  } else if (await resource(response, request, web, route.slice(1))) {
    return;
  }
  return json(response, {}, 404);
}

async function startHost({ platform, projects, dialog, methods }) {
  const token = randomBytes(32).toString('hex');
  let origin;
  let address;
  function authorized(request) {
    return request.headers.host === address && request.headers[hostHeader] === token
      && (!request.headers.origin || request.headers.origin === origin);
  }
  const server = http.createServer(async (request, response) => {
    if (!authorized(request)) return json(response, {}, 403);
    try {
      await serve(platform, projects, dialog, request, response);
    } catch (error) {
      if (response.destroyed) return;
      console.error('SPIKE HTTP:', error.message);
      if (!response.headersSent) json(response, { error: 'SPIKE could not handle this request' }, 500);
      else response.destroy();
    }
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
  function notify(event, params, socket) {
    const packet = JSON.stringify({ jsonrpc: '2.0', method: notifications[event], params });
    for (const peer of socket ? [socket] : sockets.clients) {
      if (peer.readyState === WebSocket.OPEN) peer.send(packet);
    }
  }
  server.on('upgrade', (request, socket, head) => {
    if (request.url !== '/host' || request.headers.origin !== origin || !authorized(request)) {
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(request, socket, head, (peer) => sockets.emit('connection', peer));
  });
  sockets.on('connection', (peer) => {
    peer.on('error', (error) => console.warn('SPIKE WebSocket:', error.message));
    peer.on('message', async (data) => {
      let packet;
      try {
        packet = JSON.parse(data);
      } catch {
        return;
      }
      if (packet?.jsonrpc !== '2.0' || !['string', 'number'].includes(typeof packet.id)) return;
      const reply = { jsonrpc: '2.0', id: packet.id };
      try {
        const handler = methods.get(packet.method);
        if (!handler) {
          reply.error = { code: -32601, message: 'Unsupported SPIKE host method' };
        } else {
          reply.result = await handler(packet.params?.values || {}, (event, value) => notify(event, value, peer));
        }
      } catch (error) {
        console.warn('SPIKE RPC', packet.method, error.message);
        reply.error = { code: -32000, message: error.message };
      }
      if (peer.readyState === WebSocket.OPEN) peer.send(JSON.stringify(reply));
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  address = '127.0.0.1:' + server.address().port;
  origin = 'http://' + address;
  return {
    origin,
    wsUrl: 'ws://' + address + '/host',
    headers: { [hostHeader]: token },
    notify,
    close() {
      for (const peer of sockets.clients) peer.terminate();
      sockets.close();
      server.close();
    },
  };
}

module.exports = { startHost };
