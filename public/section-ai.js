// The writing assistant on a section page: asks the server for a draft, better wording or review notes,
// shows the answer, and puts it in the text box only when the student chooses to (they still press Save).
(() => {
  const box = document.getElementById('ai-box');
  const field = document.querySelector('#section-form textarea[name="content"]');
  if (!box || !field) return;
  const en = box.dataset.lang === 'en';
  const words = en
    ? { draft: 'Writing a draft…', improve: 'Improving the wording…', review: 'Reviewing the text…', failed: 'Could not reach the assistant. Try again.',
        ready: 'Suggestion ready. Read it, then choose what to do with it.', notes: 'Notes on your text (nothing was changed):', used: 'Added to the text box. Press “Save changes” to keep it.' }
    : { draft: 'جارٍ كتابة مسودة…', improve: 'جارٍ تحسين الصياغة…', review: 'جارٍ مراجعة النص…', failed: 'تعذّر الوصول إلى المساعد. حاول مرة أخرى.',
        ready: 'الاقتراح جاهز. اقرأه ثم اختر ماذا تفعل به.', notes: 'ملاحظات على نصّك (لم يتغير شيء):', used: 'وُضع في مربع النص. اضغط «حفظ التغييرات» لحفظه.' };
  const result = box.querySelector('.ai-result'), status = box.querySelector('.ai-status'), output = box.querySelector('.ai-output'), use = box.querySelector('.ai-use');
  const buttons = [...box.querySelectorAll('[data-ai]')];
  let suggestion = '';

  const show = (message) => { result.hidden = false; status.textContent = message; };
  const put = (value) => {
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true })); // the page marks the change as unsaved
    field.focus();
  };

  buttons.forEach((button) => button.addEventListener('click', async () => {
    const action = button.dataset.ai;
    buttons.forEach((b) => { b.disabled = true; });
    output.replaceChildren(); use.hidden = true; suggestion = '';
    show(words[action]);
    try {
      const response = await fetch(`/sections/${box.dataset.section}/ai`, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', 'X-Requested-With': 'fetch' },
        body: new URLSearchParams({ _csrf: box.dataset.csrf, action, content: field.value }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) throw new Error(data.error || words.failed);
      if (data.notes) {
        status.textContent = words.notes;
        const list = document.createElement('ul');
        data.notes.forEach((note) => { const li = document.createElement('li'); li.textContent = note; list.append(li); });
        output.append(list);
      } else {
        suggestion = data.text;
        status.textContent = words.ready;
        const preview = document.createElement('div');
        preview.className = 'ai-text'; preview.textContent = suggestion;
        output.append(preview);
        use.hidden = false;
        use.querySelector('[data-ai-use="append"]').hidden = !field.value.trim();
      }
    } catch (error) {
      status.textContent = error.message || words.failed;
    } finally {
      buttons.forEach((b) => { b.disabled = false; });
    }
  }));

  use.addEventListener('click', (event) => {
    const choice = event.target.closest('[data-ai-use]')?.dataset.aiUse;
    if (!choice) return;
    if (choice === 'replace') put(suggestion);
    if (choice === 'append') put(`${field.value.replace(/\s+$/, '')}\n\n${suggestion}`);
    if (choice === 'close') { result.hidden = true; return; }
    output.replaceChildren(); use.hidden = true;
    status.textContent = words.used;
  });
})();
