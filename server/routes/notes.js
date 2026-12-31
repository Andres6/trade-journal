const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const db = require('../db');

const router = express.Router();

// Pictures are stored on disk (not in SQLite) so the database stays small.
const UPLOAD_DIR = path.join(__dirname, '..', 'data', 'uploads', 'notes');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const MIME_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};
const MAX_IMAGES_PER_NOTE = 12;

function cleanText(v) {
  if (v === undefined) return undefined;
  const t = typeof v === 'string' ? v.trim() : '';
  return t || null;
}

function imagesByNote(userId) {
  const rows = db
    .prepare('SELECT id, note_id, mime FROM note_images WHERE user_id = ? ORDER BY id ASC')
    .all(userId);
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.note_id)) map.set(r.note_id, []);
    map.get(r.note_id).push({ id: r.id, mime: r.mime });
  }
  return map;
}

function withImages(note, map) {
  return { ...note, images: map.get(note.id) || [] };
}

function removeFile(filename) {
  fs.unlink(path.join(UPLOAD_DIR, filename), () => {});
}

// GET /api/notes  -> in the user's saved order (lowest sort_order first)
router.get('/', (req, res) => {
  const userId = req.session.userId;
  const notes = db
    .prepare('SELECT * FROM notes WHERE user_id = ? ORDER BY sort_order ASC, id DESC')
    .all(userId);
  const map = imagesByNote(userId);
  res.json(notes.map((n) => withImages(n, map)));
});

// POST /api/notes  -> new notes land at the top
router.post('/', (req, res) => {
  const { category, title, content, group_name } = req.body || {};
  if (!content) return res.status(400).json({ error: 'content is required' });
  const userId = req.session.userId;
  const top = db.prepare('SELECT COALESCE(MIN(sort_order), 0) - 1 AS s FROM notes WHERE user_id = ?').get(userId).s;
  const info = db
    .prepare('INSERT INTO notes (category, title, content, user_id, group_name, sort_order) VALUES (?, ?, ?, ?, ?, ?)')
    .run(category || 'Lesson', cleanText(title) ?? null, content, userId, cleanText(group_name) ?? null, top);
  const note = db.prepare('SELECT * FROM notes WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json(withImages(note, new Map()));
});

// POST /api/notes/reorder  { items: [{ id, group_name }] }
// `items` is the FULL desired order, top to bottom. Each note's position in
// the array becomes its sort_order, and group_name is applied as given.
router.post('/reorder', (req, res) => {
  const items = req.body?.items;
  if (!Array.isArray(items)) return res.status(400).json({ error: 'items must be an array' });
  const userId = req.session.userId;
  const owned = new Set(db.prepare('SELECT id FROM notes WHERE user_id = ?').all(userId).map((r) => r.id));
  const update = db.prepare('UPDATE notes SET sort_order = ?, group_name = ? WHERE id = ? AND user_id = ?');
  const run = db.transaction(() => {
    items.forEach((it, i) => {
      const id = Number(it?.id);
      if (!owned.has(id)) return;
      update.run(i, cleanText(it.group_name) ?? null, id, userId);
    });
  });
  run();
  res.json({ ok: true });
});

// PATCH /api/notes/:id  { category?, title?, content?, group_name? }
router.patch('/:id', (req, res) => {
  const note = db
    .prepare('SELECT * FROM notes WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.session.userId);
  if (!note) return res.status(404).json({ error: 'Note not found' });
  const { category, title, content, group_name } = req.body || {};
  if (content !== undefined && !String(content).trim()) {
    return res.status(400).json({ error: 'content cannot be empty' });
  }
  const next = {
    category: category || note.category,
    // title / group_name: send '' to clear them; leave undefined to keep as-is
    title: title === undefined ? note.title : cleanText(title),
    content: content === undefined ? note.content : String(content).trim(),
    group_name: group_name === undefined ? note.group_name : cleanText(group_name),
  };
  db.prepare(
    `UPDATE notes SET category = ?, title = ?, content = ?, group_name = ?, updated_at = datetime('now') WHERE id = ?`
  ).run(next.category, next.title, next.content, next.group_name, note.id);
  const updated = db.prepare('SELECT * FROM notes WHERE id = ?').get(note.id);
  res.json(withImages(updated, imagesByNote(req.session.userId)));
});

// DELETE /api/notes/:id  (also removes its picture files)
router.delete('/:id', (req, res) => {
  const note = db
    .prepare('SELECT id FROM notes WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.session.userId);
  if (!note) return res.status(404).json({ error: 'Note not found' });
  const files = db.prepare('SELECT filename FROM note_images WHERE note_id = ?').all(note.id);
  db.prepare('DELETE FROM notes WHERE id = ?').run(note.id); // image rows cascade
  files.forEach((f) => removeFile(f.filename));
  res.json({ ok: true });
});

// ---- Pictures ----

// POST /api/notes/:id/images   body = the raw image bytes, Content-Type = image/*
router.post(
  '/:id/images',
  express.raw({ type: Object.keys(MIME_EXT), limit: '10mb' }),
  (req, res) => {
    const userId = req.session.userId;
    const note = db.prepare('SELECT id FROM notes WHERE id = ? AND user_id = ?').get(req.params.id, userId);
    if (!note) return res.status(404).json({ error: 'Note not found' });

    const mime = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const ext = MIME_EXT[mime];
    if (!ext || !Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ error: 'Send a JPEG, PNG, WebP or GIF image' });
    }
    const count = db.prepare('SELECT COUNT(*) AS c FROM note_images WHERE note_id = ?').get(note.id).c;
    if (count >= MAX_IMAGES_PER_NOTE) {
      return res.status(400).json({ error: `A note can hold up to ${MAX_IMAGES_PER_NOTE} pictures` });
    }

    const filename = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
    fs.writeFileSync(path.join(UPLOAD_DIR, filename), req.body);
    const info = db
      .prepare('INSERT INTO note_images (note_id, user_id, filename, mime) VALUES (?, ?, ?, ?)')
      .run(note.id, userId, filename, mime);
    res.status(201).json({ id: info.lastInsertRowid, mime });
  }
);

// GET /api/notes/images/:imageId  -> the picture itself (owner only)
router.get('/images/:imageId', (req, res) => {
  const img = db
    .prepare('SELECT filename, mime FROM note_images WHERE id = ? AND user_id = ?')
    .get(req.params.imageId, req.session.userId);
  if (!img) return res.status(404).json({ error: 'Image not found' });
  res.set('Content-Type', img.mime);
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Cache-Control', 'private, max-age=31536000, immutable');
  res.sendFile(path.join(UPLOAD_DIR, img.filename), (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: 'Image file missing' });
  });
});

// DELETE /api/notes/images/:imageId
router.delete('/images/:imageId', (req, res) => {
  const img = db
    .prepare('SELECT id, filename FROM note_images WHERE id = ? AND user_id = ?')
    .get(req.params.imageId, req.session.userId);
  if (!img) return res.status(404).json({ error: 'Image not found' });
  db.prepare('DELETE FROM note_images WHERE id = ?').run(img.id);
  removeFile(img.filename);
  res.json({ ok: true });
});

module.exports = router;
