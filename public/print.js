// The print / PDF page: the button opens the browser's print dialog (where "Save as PDF" is one of the printers).
document.getElementById('print-now')?.addEventListener('click', () => window.print());
