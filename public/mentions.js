// @mentions in the comment box: typing @ opens a list of team members; arrows / Enter / Tab pick, Escape closes.
// "Reply" on a comment starts a new comment with @their name.
(() => {
  const box = document.getElementById('comment-draft');
  const menu = document.getElementById('mention-menu');
  if (!box || !menu) return;
  let people = [];
  try { people = JSON.parse(box.dataset.people || '[]'); } catch { people = []; }
  let matches = [], active = 0, start = -1;

  const close = () => { menu.hidden = true; matches = []; start = -1; box.removeAttribute('aria-activedescendant'); };
  const draw = () => {
    menu.replaceChildren(...matches.map((name, i) => {
      const li = document.createElement('li');
      li.id = `mention-${i}`; li.role = 'option'; li.textContent = '@' + name;
      li.setAttribute('aria-selected', String(i === active));
      li.addEventListener('mousedown', (event) => { event.preventDefault(); pick(i); });
      return li;
    }));
    menu.hidden = !matches.length;
    if (matches.length) box.setAttribute('aria-activedescendant', `mention-${active}`);
  };
  const insert = (name, from, to) => {
    const value = box.value;
    const text = '@' + name + ' ';
    box.value = value.slice(0, from) + text + value.slice(to);
    const caret = from + text.length;
    box.setSelectionRange(caret, caret);
    box.dispatchEvent(new Event('input', { bubbles: true })); // the page notices the unsaved comment
  };
  const pick = (i) => {
    const name = matches[i];
    if (name == null || start < 0) return close();
    insert(name, start, box.selectionStart);
    close(); box.focus();
  };

  box.addEventListener('input', () => {
    const before = box.value.slice(0, box.selectionStart);
    const m = before.match(/(^|[\s(«"])@([^@\n]{0,30})$/u);
    if (!m) return close();
    const query = m[2].toLocaleLowerCase();
    const found = people.filter((n) => n.toLocaleLowerCase().startsWith(query) || (query.length > 1 && n.toLocaleLowerCase().includes(query))).slice(0, 6);
    if (!found.length || (found.length === 1 && found[0].toLocaleLowerCase() === query)) return close();
    start = before.length - m[2].length - 1;
    matches = found; active = 0; draw();
  });
  box.addEventListener('keydown', (event) => {
    if (menu.hidden) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      active = (active + (event.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length; draw();
    } else if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); pick(active); }
    else if (event.key === 'Escape') { event.preventDefault(); close(); }
  });
  box.addEventListener('blur', () => setTimeout(close, 120));

  document.getElementById('comments-list')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-reply]');
    if (!button) return;
    const name = button.dataset.reply;
    const lead = box.value.trim() ? box.value.replace(/\s*$/, '\n') : '';
    box.value = lead;
    insert(name, box.value.length, box.value.length);
    box.focus();
    box.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });
})();

// after posting a comment (or opening a comment notification) land on the comments, below the sticky header
if (location.hash === '#comments-card') {
  window.addEventListener('load', () => document.getElementById('comments-card')?.scrollIntoView({ block: 'start' }));
}
