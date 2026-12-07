// Your profile photo: tap it for a small menu (view / change / remove). Choosing a picture crops it to a centred
// square, shrinks it to 320 px and uploads it straight away, so there is no extra "save" step.
(() => {
  const menu = document.querySelector('.photo-menu-wrap');
  const input = document.getElementById('photo-input');
  const form = document.getElementById('photo-form');
  if (!menu || !input || !form) return;
  const SIZE = 320;
  const close = () => { menu.open = false; };
  document.addEventListener('click', (event) => { if (menu.open && !menu.contains(event.target)) close(); });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && menu.open) { close(); menu.querySelector('summary').focus(); } });
  menu.querySelector('[data-photo-view]')?.addEventListener('click', (event) => {
    close();
    window.nawahShowPhoto?.(event.currentTarget.dataset.photoView, event.currentTarget.dataset.name || '');
  });
  const square = async (file) => {
    if (!window.DataTransfer || !file.type.startsWith('image/')) return;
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
      const shown = menu.querySelector('.profile-av');
      const img = document.createElement('img');
      img.className = shown.className.replace(/\bph\b/, '') + ' ph'; img.alt = ''; img.src = URL.createObjectURL(blob);
      shown.replaceWith(img);
    } catch { /* keep the original file; the server decides */ }
  };
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    close();
    menu.classList.add('uploading');
    await square(file);
    form.submit();
  });
})();
