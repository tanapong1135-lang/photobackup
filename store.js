'use strict';

// Small JSON store. The whole index is kept in memory and written to disk
// atomically (tmp file + rename) after every change. Enough for a home server.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const EMPTY = { users: [], photos: [], secret: '', nextUserId: 1, nextPhotoId: 1 };

class Store {
  constructor(file) {
    this.file = file;
    this.data = null;
    this.writing = Promise.resolve();
  }

  load() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    if (fs.existsSync(this.file)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        this.data = Object.assign({}, EMPTY, raw);
      } catch (err) {
        // Keep the broken file for inspection, then start clean.
        fs.renameSync(this.file, this.file + '.broken-' + Date.now());
        this.data = Object.assign({}, EMPTY);
      }
    } else {
      this.data = Object.assign({}, EMPTY);
    }
    if (!this.data.secret) {
      this.data.secret = crypto.randomBytes(32).toString('hex');
    }
    this.data.users = this.data.users || [];
    this.data.photos = this.data.photos || [];
    this.save();
    return this;
  }

  save() {
    const snapshot = JSON.stringify(this.data, null, 1);
    const tmp = `${this.file}.tmp`;
    this.writing = this.writing
      .then(async () => {
        await fsp.writeFile(tmp, snapshot, { mode: 0o600 });
        await fsp.rename(tmp, this.file);
      })
      .catch((err) => {
        console.error('[photobackup] could not write index:', err.message);
      });
    return this.writing;
  }

  userByEmail(email) {
    const needle = String(email || '').trim().toLowerCase();
    return this.data.users.find((u) => u.email === needle) || null;
  }

  userById(id) {
    return this.data.users.find((u) => u.id === id) || null;
  }

  addUser(email, passwordHash) {
    const user = {
      id: this.data.nextUserId++,
      email: String(email).trim().toLowerCase(),
      passwordHash,
      createdAt: new Date().toISOString(),
    };
    this.data.users.push(user);
    this.save();
    return user;
  }

  photoBySha(userId, sha256) {
    return this.data.photos.find((p) => p.userId === userId && p.sha256 === sha256) || null;
  }

  photoById(id) {
    return this.data.photos.find((p) => p.id === id) || null;
  }

  addPhoto(photo) {
    const row = Object.assign({ id: this.data.nextPhotoId++ }, photo);
    this.data.photos.push(row);
    this.save();
    return row;
  }

  removePhoto(id) {
    const i = this.data.photos.findIndex((p) => p.id === id);
    if (i === -1) return null;
    const [row] = this.data.photos.splice(i, 1);
    this.save();
    return row;
  }

  listPhotos(userId, { limit = 60, before = null } = {}) {
    let rows = this.data.photos.filter((p) => p.userId === userId);
    rows.sort((a, b) => (a.takenAt === b.takenAt ? b.id - a.id : a.takenAt < b.takenAt ? 1 : -1));
    if (before) rows = rows.filter((p) => p.takenAt < before);
    return { photos: rows.slice(0, limit), hasMore: rows.length > limit };
  }

  usage(userId) {
    const rows = this.data.photos.filter((p) => p.userId === userId);
    return { count: rows.length, bytes: rows.reduce((sum, p) => sum + (p.size || 0), 0) };
  }
}

module.exports = { Store };
