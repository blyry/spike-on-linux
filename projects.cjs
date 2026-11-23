const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const AdmZip = require('adm-zip');

const projectId = /^[A-Za-z0-9_-]{1,80}$/;
const projectFilters = [{ name: 'SPIKE project', extensions: ['llsp3'] }];
const maxArchive = 128 * 1024 * 1024;
const validId = (id) => typeof id === 'string' && projectId.test(id);

async function replaceFile(destination, bytes) {
  const temporary = destination + '.' + randomBytes(8).toString('hex') + '.tmp';
  try {
    await fs.writeFile(temporary, bytes, { flag: 'wx', mode: 0o600, flush: true });
    await fs.rename(temporary, destination);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

function openArchive(bytes) {
  if (bytes.length > maxArchive) throw new Error('Project exceeds 128 MiB');
  const zip = new AdmZip(bytes);
  const entry = zip.getEntry('manifest.json');
  if (!entry || entry.header.size > 1024 * 1024) throw new Error('Invalid SPIKE project manifest');
  const manifest = JSON.parse(entry.getData().toString());
  if (!validId(manifest.id) || typeof manifest.name !== 'string') {
    throw new Error('Invalid SPIKE project');
  }
  return { zip, manifest };
}

class Projects {
  constructor(folder, dialog, notify) {
    this.folder = folder;
    this.dialog = dialog;
    this.notify = notify;
    this.exportTargets = new Set();
    this.pending = new Map();
  }

  file(id) {
    if (!validId(id)) throw new Error('Invalid project ID');
    return path.join(this.folder, id + '.llsp3');
  }

  async list() {
    const files = await fs.readdir(this.folder);
    const projects = [];
    for (const name of files.filter((name) => name.endsWith('.llsp3'))) {
      const id = path.basename(name, '.llsp3');
      try {
        const { manifest } = openArchive(await fs.readFile(this.file(id)));
        if (manifest.id === id) projects.push(manifest);
      } catch (error) {
        console.warn('Skipping unreadable project', name, error.message);
      }
    }
    return { projects };
  }

  async read(id, entry) {
    const archive = await fs.readFile(this.file(id));
    if (!entry) return archive;
    const item = openArchive(archive).zip.getEntry(entry);
    if (item && item.header.size <= maxArchive) return item.getData();
  }

  async enqueue(id, operation) {
    const next = (this.pending.get(id) || Promise.resolve()).catch(() => {}).then(operation);
    this.pending.set(id, next);
    try {
      return await next;
    } finally {
      if (this.pending.get(id) === next) this.pending.delete(id);
    }
  }

  async save({ projectId: id, target, archive }) {
    const managed = this.file(id);
    const bytes = Buffer.from(archive);
    const { manifest } = openArchive(bytes);
    if (manifest.id !== id) throw new Error('Project ID does not match archive');
    return this.enqueue(id, async () => {
      if (target) {
        if (!this.exportTargets.has(target)) throw new Error('Choose a destination with Save As');
        await replaceFile(target, bytes);
        this.exportTargets.delete(target);
      }
      if (target !== managed) await replaceFile(managed, bytes);
      return {};
    });
  }

  async chooseSave(name, filters = projectFilters) {
    const suggested = path.basename(name || 'SPIKE Project.llsp3');
    const result = await this.dialog.showSaveDialog({ defaultPath: suggested, filters });
    return result.canceled ? undefined : result.filePath;
  }

  async saveAs({ projectId: id }) {
    const { manifest } = openArchive(await this.read(id));
    const filePath = await this.chooseSave(manifest.name + '.llsp3');
    if (filePath) this.exportTargets.add(filePath);
    return { filePath };
  }

  async share({ projectId: id }) {
    const bytes = await this.read(id);
    const { manifest } = openArchive(bytes);
    const destination = await this.chooseSave(manifest.name + '.llsp3');
    if (destination) await replaceFile(destination, bytes);
    return Boolean(destination);
  }

  async showOpenDialog() {
    const result = await this.dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      filters: projectFilters,
    });
    const ids = [];
    for (const file of result.filePaths) {
      const bytes = await fs.readFile(file);
      const { zip, manifest } = openArchive(bytes);
      let id = manifest.id;
      try {
        const existing = await this.read(id);
        if (existing.equals(bytes)) {
          ids.push(id);
          continue;
        }
        id = randomBytes(9).toString('base64url');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (id !== manifest.id) {
        zip.updateFile('manifest.json', Buffer.from(JSON.stringify({ ...manifest, id })));
      }
      await replaceFile(this.file(id), id === manifest.id ? bytes : zip.toBuffer());
      ids.push(id);
    }
    if (ids.length) this.notify('projectOpened', { ids });
    return {};
  }

  async delete({ projectId: id }) {
    await this.enqueue(id, () => fs.rm(this.file(id), { force: true }));
    return {};
  }
}

module.exports = { Projects, replaceFile };
