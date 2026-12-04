// Runs before the page is drawn (not deferred), so a dark-mode visitor never sees the light page
// or the navy logo flash first. The theme toggles in app.js and landing.js keep using the same key.
try { if (localStorage.getItem('tendro-theme') === 'dark') document.documentElement.dataset.theme = 'dark'; } catch (e) { /* storage blocked: stay light */ }
