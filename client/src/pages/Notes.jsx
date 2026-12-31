import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { prepareImage, imagesFromPaste } from '../lib/images.js';
import NoteImagePicker from '../components/NoteImagePicker.jsx';

const CATEGORIES = ['Lesson', 'Setup', 'Mistake', 'Idea', 'General'];
const UNGROUPED = '';

// Keeps the notes in display order: groups in order of first appearance,
// notes in their saved order inside each group.
function toSections(flat) {
  const order = [];
  const map = new Map();
  for (const n of flat) {
    const g = n.group_name || UNGROUPED;
    if (!map.has(g)) {
      map.set(g, []);
      order.push(g);
    }
    map.get(g).push(n);
  }
  return order.map((g) => ({ name: g, notes: map.get(g) }));
}
const flatten = (sections) => sections.flatMap((s) => s.notes);

// Pending (not yet uploaded) pictures: shrink on the way in and keep a preview URL.
function usePendingImages() {
  const [pending, setPending] = useState([]);
  const [error, setError] = useState('');
  const live = useRef([]);
  live.current = pending;

  useEffect(() => () => live.current.forEach((p) => URL.revokeObjectURL(p.url)), []);

  async function add(files) {
    setError('');
    for (const f of files) {
      try {
        const blob = await prepareImage(f);
        setPending((p) => [...p, { key: `${Date.now()}-${Math.random()}`, blob, url: URL.createObjectURL(blob) }]);
      } catch (err) {
        setError(err.message);
      }
    }
  }
  function remove(key) {
    setPending((p) => {
      const hit = p.find((x) => x.key === key);
      if (hit) URL.revokeObjectURL(hit.url);
      return p.filter((x) => x.key !== key);
    });
  }
  function clear() {
    pending.forEach((p) => URL.revokeObjectURL(p.url));
    setPending([]);
  }
  return { pending, add, remove, clear, error, setError };
}

function GroupInput({ value, onChange, groups }) {
  const listId = useMemo(() => `groups-${Math.random().toString(36).slice(2)}`, []);
  return (
    <label>
      Group (optional)
      <input value={value} onChange={(e) => onChange(e.target.value)} list={listId} placeholder="e.g. Earnings plays" />
      <datalist id={listId}>
        {groups.map((g) => (
          <option key={g} value={g} />
        ))}
      </datalist>
    </label>
  );
}

function NewNoteForm({ groups, onSaved }) {
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('Lesson');
  const [group, setGroup] = useState('');
  const [content, setContent] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const imgs = usePendingImages();

  function onPaste(e) {
    const files = imagesFromPaste(e);
    if (files.length) {
      e.preventDefault();
      imgs.add(files);
    }
  }

  async function submit(e) {
    e.preventDefault();
    if (!content.trim()) return;
    setError('');
    setSaving(true);
    let note;
    try {
      note = await api.createNote({
        title: title.trim() || undefined,
        category,
        group_name: group.trim() || undefined,
        content: content.trim(),
      });
    } catch (err) {
      setError(err.message);
      setSaving(false);
      return;
    }
    let uploadError = '';
    for (const p of imgs.pending) {
      try {
        await api.uploadNoteImage(note.id, p.blob);
      } catch (err) {
        uploadError = err.message;
      }
    }
    setTitle('');
    setContent('');
    imgs.clear();
    setSaving(false);
    if (uploadError) setError(`Note saved, but a picture didn't upload: ${uploadError}`);
    onSaved();
  }

  return (
    <form className="card form-card" onSubmit={submit}>
      <div className="form-row">
        <label>
          Category
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label className="grow">
          Title (optional)
          <input value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <GroupInput value={group} onChange={setGroup} groups={groups} />
      </div>
      <label>
        Note
        <textarea
          value={content}
          onChange={(e) => setContent(e.target.value)}
          onPaste={onPaste}
          rows={3}
          placeholder="What did the market teach you today?"
        />
      </label>
      <NoteImagePicker
        pending={imgs.pending}
        onAddFiles={imgs.add}
        onRemovePending={imgs.remove}
        busy={saving}
      />
      {(error || imgs.error) && <div className="form-error">{error || imgs.error}</div>}
      <button type="submit" className="btn btn-primary" disabled={saving}>
        {saving ? 'Saving…' : 'Save note'}
      </button>
    </form>
  );
}

function NoteCard({
  note, groups, isFirst, isLast, dragging,
  onMove, onChanged, onDelete,
  onDragStart, onDragEnd, onDropOn,
}) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('Lesson');
  const [group, setGroup] = useState('');
  const [content, setContent] = useState('');
  const [removed, setRemoved] = useState([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [over, setOver] = useState(false);
  const imgs = usePendingImages();

  function startEdit() {
    setTitle(note.title || '');
    setCategory(note.category);
    setGroup(note.group_name || '');
    setContent(note.content);
    setRemoved([]);
    setError('');
    setEditing(true);
  }
  function cancel() {
    imgs.clear();
    setEditing(false);
  }

  function onPaste(e) {
    const files = imagesFromPaste(e);
    if (files.length) {
      e.preventDefault();
      imgs.add(files);
    }
  }

  async function save() {
    if (!content.trim()) {
      setError('A note needs some text.');
      return;
    }
    setError('');
    setSaving(true);
    try {
      await api.updateNote(note.id, { title, category, group_name: group, content });
      for (const id of removed) await api.deleteNoteImage(id);
      for (const p of imgs.pending) await api.uploadNoteImage(note.id, p.blob);
      imgs.clear();
      setEditing(false);
      onChanged();
    } catch (err) {
      setError(err.message);
      onChanged(); // refresh so the card reflects whatever did get saved
    } finally {
      setSaving(false);
    }
  }

  const shownImages = note.images.filter((i) => !removed.includes(i.id));

  if (editing) {
    return (
      <article className="note-card note-card-editing">
        <div className="form-row">
          <label>
            Category
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
          <label className="grow">
            Title (optional)
            <input value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <GroupInput value={group} onChange={setGroup} groups={groups} />
        </div>
        <label>
          Note
          <textarea value={content} onChange={(e) => setContent(e.target.value)} onPaste={onPaste} rows={5} />
        </label>
        <NoteImagePicker
          existing={shownImages}
          pending={imgs.pending}
          onAddFiles={imgs.add}
          onRemoveExisting={(id) => setRemoved((r) => [...r, id])}
          onRemovePending={imgs.remove}
          busy={saving}
        />
        {(error || imgs.error) && <div className="form-error">{error || imgs.error}</div>}
        <div className="button-row">
          <button className="btn btn-primary" onClick={save} disabled={saving}>
            {saving ? 'Saving…' : 'Save changes'}
          </button>
          <button className="btn" onClick={cancel} disabled={saving}>
            Cancel
          </button>
        </div>
      </article>
    );
  }

  return (
    <article
      className={`note-card ${dragging ? 'note-dragging' : ''} ${over ? 'note-dragover' : ''}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(note.id)); // Firefox needs data set to start a drag
        onDragStart(note.id);
      }}
      onDragEnd={onDragEnd}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        onDropOn(note.id);
      }}
    >
      <div className="note-head">
        <span className="note-category">{note.category}</span>
        <span className="note-head-right">
          <span className="note-date mono">{note.created_at?.slice(0, 10)}</span>
          <span className="note-move">
            <button className="icon-btn" onClick={() => onMove(note.id, -1)} disabled={isFirst} aria-label="Move up" title="Move up">
              ↑
            </button>
            <button className="icon-btn" onClick={() => onMove(note.id, 1)} disabled={isLast} aria-label="Move down" title="Move down">
              ↓
            </button>
            <span className="drag-grip" title="Drag to reorder or drop onto a group heading" aria-hidden="true">
              ⠿
            </span>
          </span>
        </span>
      </div>
      {note.title && <h3>{note.title}</h3>}
      <p>{note.content}</p>
      {note.images.length > 0 && (
        <div className="note-thumbs note-thumbs-view">
          {note.images.map((img) => (
            <a key={img.id} className="note-thumb" href={api.noteImageUrl(img.id)} target="_blank" rel="noreferrer">
              <img src={api.noteImageUrl(img.id)} alt="" loading="lazy" draggable={false} />
            </a>
          ))}
        </div>
      )}
      <div className="note-actions">
        <button className="link-btn link-btn-neutral" onClick={startEdit}>
          edit
        </button>
        <button className="link-btn" onClick={() => onDelete(note.id)}>
          remove
        </button>
      </div>
    </article>
  );
}

export default function Notes() {
  const [notes, setNotes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [dragId, setDragId] = useState(null);
  const [collapsed, setCollapsed] = useState(() => new Set());

  function load() {
    api
      .listNotes()
      .then(setNotes)
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }
  useEffect(load, []);

  const sections = useMemo(() => toSections(notes), [notes]);
  const groups = useMemo(() => sections.map((s) => s.name).filter(Boolean), [sections]);
  const hasGroups = groups.length > 0;

  // Save a new order (and group assignments) — optimistic, reloads if the save fails.
  function commit(flat) {
    setNotes(flat);
    api.reorderNotes(flat.map((n) => ({ id: n.id, group_name: n.group_name || null }))).catch(() => load());
  }

  function move(id, dir) {
    const next = sections.map((s) => ({ ...s, notes: [...s.notes] }));
    const sec = next.find((s) => s.notes.some((n) => n.id === id));
    const i = sec.notes.findIndex((n) => n.id === id);
    const j = i + dir;
    if (j < 0 || j >= sec.notes.length) return;
    [sec.notes[i], sec.notes[j]] = [sec.notes[j], sec.notes[i]];
    commit(flatten(next));
  }

  // Drop `dragId` right before `beforeId`, joining that note's group.
  function dropOnNote(beforeId) {
    if (dragId === null || dragId === beforeId) return setDragId(null);
    const dragged = notes.find((n) => n.id === dragId);
    const target = notes.find((n) => n.id === beforeId);
    const rest = notes.filter((n) => n.id !== dragId);
    const at = rest.findIndex((n) => n.id === beforeId);
    rest.splice(at, 0, { ...dragged, group_name: target.group_name || null });
    setDragId(null);
    commit(flatten(toSections(rest)));
  }

  // Drop onto a group heading: move to the end of that group.
  function dropOnGroup(name) {
    if (dragId === null) return;
    const dragged = notes.find((n) => n.id === dragId);
    const rest = notes.filter((n) => n.id !== dragId);
    const moved = { ...dragged, group_name: name || null };
    const lastInGroup = rest.map((n) => n.group_name || UNGROUPED).lastIndexOf(name);
    if (lastInGroup === -1) rest.push(moved);
    else rest.splice(lastInGroup + 1, 0, moved);
    setDragId(null);
    commit(flatten(toSections(rest)));
  }

  function renameGroup(name) {
    const next = (prompt(`Rename group "${name}" to:`, name) || '').trim();
    if (!next || next === name) return;
    commit(flatten(toSections(notes.map((n) => (n.group_name === name ? { ...n, group_name: next } : n)))));
  }

  function toggleCollapsed(name) {
    setCollapsed((c) => {
      const n = new Set(c);
      n.has(name) ? n.delete(name) : n.add(name);
      return n;
    });
  }

  async function remove(id) {
    if (!confirm('Delete this note (and any pictures on it)?')) return;
    await api.deleteNote(id);
    load();
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Journal</div>
          <h1>Notes &amp; lessons</h1>
        </div>
      </div>

      <NewNoteForm groups={groups} onSaved={load} />

      {error && <div className="form-error">{error}</div>}
      {loading && <p className="muted">Loading…</p>}
      <div className="notes-list">
        {sections.map((sec) => {
          const isCollapsed = collapsed.has(sec.name);
          return (
            <section key={sec.name || '__ungrouped'} className="note-group">
              {(hasGroups || dragId !== null) && (
                <div
                  className={`note-group-head ${dragId !== null ? 'note-group-droppable' : ''}`}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    dropOnGroup(sec.name);
                  }}
                >
                  <button className="note-group-toggle" onClick={() => toggleCollapsed(sec.name)} aria-expanded={!isCollapsed}>
                    <span className="note-group-caret">{isCollapsed ? '▸' : '▾'}</span>
                    {sec.name || 'Ungrouped'}
                    <span className="note-group-count mono">{sec.notes.length}</span>
                  </button>
                  {sec.name && (
                    <button className="link-btn link-btn-neutral" onClick={() => renameGroup(sec.name)}>
                      rename
                    </button>
                  )}
                </div>
              )}
              {!isCollapsed &&
                sec.notes.map((n, i) => (
                  <NoteCard
                    key={n.id}
                    note={n}
                    groups={groups}
                    isFirst={i === 0}
                    isLast={i === sec.notes.length - 1}
                    dragging={dragId === n.id}
                    onMove={move}
                    onChanged={load}
                    onDelete={remove}
                    onDragStart={setDragId}
                    onDragEnd={() => setDragId(null)}
                    onDropOn={dropOnNote}
                  />
                ))}
            </section>
          );
        })}
        {!loading && notes.length === 0 && <div className="empty-state">No notes yet.</div>}
      </div>
    </div>
  );
}
