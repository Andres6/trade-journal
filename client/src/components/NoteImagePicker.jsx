import React, { useRef } from 'react';
import { api } from '../lib/api.js';

// Thumbnails for a note's pictures (already-saved ones plus ones waiting to
// upload) and an "Add picture" button. Pasting a picture into the note's text
// box is handled by the parent via imagesFromPaste().
//
//   existing: [{ id, mime }]          saved pictures
//   pending:  [{ key, url }]          chosen but not uploaded yet
export default function NoteImagePicker({ existing = [], pending = [], onAddFiles, onRemoveExisting, onRemovePending, busy }) {
  const inputRef = useRef(null);

  function chosen(e) {
    const files = Array.from(e.target.files || []);
    e.target.value = ''; // lets the same file be picked twice in a row
    if (files.length) onAddFiles(files);
  }

  return (
    <div className="note-images-edit">
      {(existing.length > 0 || pending.length > 0) && (
        <div className="note-thumbs">
          {existing.map((img) => (
            <div className="note-thumb" key={`e${img.id}`}>
              <img src={api.noteImageUrl(img.id)} alt="" loading="lazy" />
              <button type="button" className="note-thumb-x" onClick={() => onRemoveExisting(img.id)} aria-label="Remove picture">
                ×
              </button>
            </div>
          ))}
          {pending.map((img) => (
            <div className="note-thumb note-thumb-pending" key={img.key}>
              <img src={img.url} alt="" />
              <button type="button" className="note-thumb-x" onClick={() => onRemovePending(img.key)} aria-label="Remove picture">
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="note-attach-row">
        <button type="button" className="btn btn-small" onClick={() => inputRef.current?.click()} disabled={busy}>
          + Add picture
        </button>
        <span className="muted note-attach-hint">or paste one straight into the note</span>
        <input ref={inputRef} type="file" accept="image/*" multiple hidden onChange={chosen} />
      </div>
    </div>
  );
}
