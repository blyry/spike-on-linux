const { createHash } = require('node:crypto');
const { createReadStream, createWriteStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const version = '3.6.1';
const filename = 'SPIKE_APP_3_macOS__3.6.1_Global.dmg';
const source = 'https://assets.education.lego.com/_/downloads/' + filename;
const checksum = '3ada0f885232dd5bf1255f1a7fa64d196bfbc5638fbb2b328b80fa5d82205f9e';
const packageSize = 966029127;
const resourceRoot = 'SPIKE.app/Contents/Resources/platform';
const editor = 'web/static/js/index.382bdf7d.js';
const extract = promisify(execFile);

function importedPlatform(userData) {
  return path.join(userData, 'upstream', checksum);
}

async function download(file, progress) {
  const response = await fetch(source, { redirect: 'error', signal: AbortSignal.timeout(15 * 60 * 1000) });
  if (!response.ok || !response.body) throw new Error('LEGO download failed with HTTP ' + response.status);
  let received = 0;
  await pipeline(Readable.fromWeb(response.body), async function* (chunks) {
    for await (const chunk of chunks) {
      received += chunk.length;
      if (received > packageSize) throw new Error('LEGO download exceeds the expected size');
      progress(received / packageSize);
      yield chunk;
    }
  }, createWriteStream(file, { flags: 'wx', mode: 0o600 }));
}

async function validate(file) {
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size !== packageSize) throw new Error('Choose the original LEGO macOS SPIKE 3.6.1 DMG.');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== checksum) throw new Error('The DMG checksum differs from the supported LEGO release.');
}

async function importPlatform(userData, localFile, update = () => {}) {
  const destination = importedPlatform(userData);
  if (await available(destination)) return destination;
  const parent = path.dirname(destination);
  await fs.mkdir(parent, { recursive: true, mode: 0o700 });
  const staging = await fs.mkdtemp(path.join(parent, '.import-'));
  try {
    const file = path.join(staging, filename);
    if (localFile) {
      update('Copying the installer');
      await fs.copyFile(localFile, file);
    } else {
      await download(file, (progress) => update('Downloading from LEGO', progress));
    }
    update('Verifying the installer');
    await validate(file);
    update('Extracting the editor and lessons');
    const paths = ['web/*', 'content/*', 'hosts/prepackedcontent/*', 'versions.json'];
    const extracted = path.join(staging, 'extracted');
    await extract('7z', ['x', '-y', '-bd', '-bso0', '-bsp0', '-o' + extracted, '--', file,
      ...paths.map((relative) => resourceRoot + '/' + relative)], { timeout: 10 * 60 * 1000 });
    const platform = path.join(extracted, resourceRoot);
    if (!await available(platform)) throw new Error('The installer did not contain the expected SPIKE assets.');
    await fs.rename(platform, destination);
    return destination;
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}

async function available(platform) {
  try {
    await Promise.all([editor, 'web/index.html', 'content/lobby-spike.json', 'versions.json']
      .map((relative) => fs.access(path.join(platform, relative))));
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

module.exports = { available, importedPlatform, importPlatform, version };
