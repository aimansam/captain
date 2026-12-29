// Apply a saved theme and text size before first paint to avoid a flash.
// A file of its own, because Captain's security policy runs no script written into the page.
try { var t = localStorage.getItem('captain-theme'); if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t); } catch { /* no storage: the defaults */ }
try { var s = localStorage.getItem('captain-text'); if (s === 'compact' || s === 'large' || s === 'larger') document.documentElement.setAttribute('data-text', s); } catch { /* no storage: the defaults */ }
