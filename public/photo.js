// Profile photo: before uploading, crop the picture to a centred square and shrink it to 320 px,
// so it is small and quick everywhere. Without this script the original file is sent (the server still checks it).
(() => {
  const input = document.getElementById('photo-input');
  const preview = document.getElementById('photo-preview');
  if (!input || !preview || !window.DataTransfer) return;
  const SIZE = 320;
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file || !file.type.startsWith('image/')) return;
    try {
      const bitmap = await createImageBitmap(file);
      const side = Math.min(bitmap.width, bitmap.height);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = SIZE;
      canvas.getContext('2d').drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, SIZE, SIZE);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
      if (!blob) return;
      const files = new DataTransfer();
      files.items.add(new File([blob], 'photo.jpg', { type: 'image/jpeg' }));
      input.files = files.files;
      const img = document.createElement('img');
      img.className = 'av ph'; img.alt = ''; img.src = URL.createObjectURL(blob);
      preview.replaceChildren(img);
    } catch { /* keep the original file; the server decides */ }
  });
})();
