// Helpers for attaching pictures to notes.

const MAX_SIDE = 1600; // longest edge after downscaling
const SKIP_BELOW = 700 * 1024; // small files are sent untouched

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not read that image'));
    };
    img.src = url;
  });
}

// Phone photos are several MB; shrink them before upload so the Pi (and the
// proxy's upload limit) never has to deal with them. GIFs are left alone so
// they keep animating.
export async function prepareImage(file) {
  if (!file.type.startsWith('image/')) throw new Error('Only pictures can be attached');
  if (file.type === 'image/gif') return file;
  let img;
  try {
    img = await loadImage(file);
  } catch (err) {
    if (file.size <= SKIP_BELOW) return file; // e.g. a format the browser can't draw, but small enough
    throw err;
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  if (scale === 1 && file.size <= SKIP_BELOW) return file;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff'; // PNG transparency -> white, since the output is JPEG
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
  if (!blob) return file;
  return blob.size < file.size ? blob : file;
}

// Pulls picture files out of a paste event. Returns [] when the paste is
// plain text (so normal text pasting is never interfered with).
export function imagesFromPaste(e) {
  const files = [];
  for (const item of e.clipboardData?.items || []) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const f = item.getAsFile();
      if (f) files.push(f);
    }
  }
  if (files.length && !e.clipboardData.getData('text/plain')) return files;
  return [];
}
