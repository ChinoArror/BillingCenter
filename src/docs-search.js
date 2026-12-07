// Billing documentation behaviour. Loaded in <head> without defer so the saved theme applies before first paint;
// everything else waits for the document. No inline scripts are needed (strict CSP).
(() => {
  const KEY = 'auth_center_theme';
  const root = document.documentElement;
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch {}
  const requested = new URLSearchParams(location.search).get('theme');
  const mode = requested === 'dark' || requested === 'light' ? requested : saved === 'dark' || saved === 'light' ? saved : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  root.dataset.theme = mode;
  root.style.colorScheme = mode;

  document.addEventListener('DOMContentLoaded', () => {
    const japanese = root.lang === 'ja';
    const text = japanese
      ? { copied: 'コピーしました', copy: 'コピー', failed: 'コピーできません', none: '一致する内容がありません。別の言葉で試してください。', unavailable: '検索を読み込めません。ページを再読み込みしてください。', results: n => `${n} 件の結果` }
      : { copied: 'Copied', copy: 'Copy', failed: 'Copy failed', none: 'No matching sections. Try a different word.', unavailable: 'Search could not be loaded. Reload the page to try again.', results: n => `${n} results` };

    // Theme toggle
    document.querySelector('[data-theme-toggle]')?.addEventListener('click', () => {
      const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
      root.dataset.theme = next; root.style.colorScheme = next;
      try { localStorage.setItem(KEY, next); } catch {}
    });

    // Language links keep the section being read (the anchors are identical in English and Japanese).
    const keepHash = () => { for (const a of document.querySelectorAll('a[hreflang]')) a.hash = location.hash; };
    keepHash(); addEventListener('hashchange', keepHash);

    // Copy code
    for (const button of document.querySelectorAll('[data-copy]')) {
      button.addEventListener('click', async () => {
        const code = button.closest('.docs-code')?.querySelector('code')?.textContent ?? '';
        const label = button.querySelector('span');
        try { await navigator.clipboard.writeText(code); button.dataset.state = 'done'; label.textContent = text.copied; }
        catch { label.textContent = text.failed; }
        setTimeout(() => { delete button.dataset.state; label.textContent = text.copy; }, 1800);
      });
    }

    // Mobile navigation drawer
    const nav = document.getElementById('docs-nav');
    const menu = document.querySelector('[data-menu]');
    const scrim = document.querySelector('[data-scrim]');
    const setMenu = open => {
      nav.dataset.open = String(open); scrim.dataset.open = String(open);
      menu.setAttribute('aria-expanded', String(open));
      if (open) nav.querySelector('a[aria-current], a')?.focus(); else if (document.activeElement && nav.contains(document.activeElement)) menu.focus();
    };
    menu?.addEventListener('click', () => setMenu(nav.dataset.open !== 'true'));
    scrim?.addEventListener('click', () => setMenu(false));
    nav?.addEventListener('click', event => { if (event.target.closest('a') && nav.dataset.open === 'true') setMenu(false); });
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && nav?.dataset.open === 'true') setMenu(false); });

    // Page contents: mark the section being read
    const tocLinks = [...document.querySelectorAll('.docs-toc a')];
    if (tocLinks.length && 'IntersectionObserver' in window) {
      const targets = tocLinks.map(a => document.getElementById(decodeURIComponent(a.hash.slice(1)))).filter(Boolean);
      const visible = new Set();
      const update = () => {
        const current = targets.find(t => visible.has(t)) ?? targets.filter(t => t.getBoundingClientRect().top < 120).pop();
        for (const a of tocLinks) a.setAttribute('aria-current', String(Boolean(current) && a.hash === '#' + current.id));
      };
      const observer = new IntersectionObserver(entries => { for (const e of entries) e.isIntersecting ? visible.add(e.target) : visible.delete(e.target); update(); }, { rootMargin: '-64px 0px -65% 0px' });
      targets.forEach(t => observer.observe(t));
    }

    // Section-level search with keyboard support
    const input = document.getElementById('docs-search');
    const list = document.getElementById('docs-results');
    if (!input || !list) return;
    let index; let active = -1; let items = [];
    const load = () => (index ??= fetch(document.body.dataset.searchIndex).then(r => { if (!r.ok) throw new Error('search'); return r.json(); }).catch(error => { index = undefined; throw error; }));
    const words = q => q.toLowerCase().split(/\s+/).filter(Boolean);
    const mark = (value, terms) => {
      const frag = document.createDocumentFragment();
      if (!terms.length) { frag.append(value); return frag; }
      const re = new RegExp('(' + terms.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi');
      value.split(re).forEach((part, i) => { if (i % 2) { const m = document.createElement('mark'); m.textContent = part; frag.append(m); } else if (part) frag.append(part); });
      return frag;
    };
    const snippet = (body, terms) => {
      const lower = body.toLowerCase();
      const at = Math.max(0, Math.min(...terms.map(t => lower.indexOf(t)).filter(i => i >= 0)) - 50);
      return (at > 0 ? '…' : '') + body.slice(at, at + 170) + (body.length > at + 170 ? '…' : '');
    };
    const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); active = -1; };
    const select = i => {
      items.forEach((a, n) => a.setAttribute('aria-selected', String(n === i)));
      active = i;
      if (items[i]) { input.setAttribute('aria-activedescendant', items[i].id); items[i].scrollIntoView({ block: 'nearest' }); }
    };
    const run = async () => {
      const query = input.value.trim();
      if (!query) { close(); return; }
      let entries;
      try { entries = await load(); } catch { list.replaceChildren(Object.assign(document.createElement('li'), { className: 'r-empty', textContent: text.unavailable })); list.hidden = false; return; }
      if (input.value.trim() !== query) return;
      const terms = words(query);
      const scored = [];
      for (const e of entries) {
        const title = (e.t + ' ' + e.s).toLowerCase(); const body = e.x.toLowerCase();
        if (!terms.every(t => title.includes(t) || body.includes(t))) continue;
        scored.push([terms.reduce((s, t) => s + (e.s.toLowerCase().includes(t) ? 6 : 0) + (e.t.toLowerCase().includes(t) ? 3 : 0) + (body.includes(t) ? 1 : 0), 0), e]);
      }
      scored.sort((a, b) => b[0] - a[0]);
      list.replaceChildren();
      items = [];
      scored.slice(0, 12).forEach(([, e], n) => {
        const li = document.createElement('li'); li.setAttribute('role', 'presentation');
        const a = document.createElement('a'); a.href = e.h; a.id = 'docs-r-' + n; a.setAttribute('role', 'option'); a.setAttribute('aria-selected', 'false');
        const path = document.createElement('span'); path.className = 'r-path'; path.textContent = e.p + ' › ' + e.t;
        const title = document.createElement('span'); title.className = 'r-title'; title.append(mark(e.s || e.t, terms));
        const body = document.createElement('span'); body.className = 'r-snippet'; body.append(mark(snippet(e.x, terms), terms));
        a.append(path, title, body); li.append(a); list.append(li); items.push(a);
      });
      if (!items.length) list.append(Object.assign(document.createElement('li'), { className: 'r-empty', textContent: text.none }));
      list.setAttribute('aria-label', text.results(items.length));
      list.hidden = false; input.setAttribute('aria-expanded', 'true');
      select(items.length ? 0 : -1);
    };
    input.addEventListener('focus', () => { void load().catch(() => {}); if (input.value.trim()) void run(); });
    input.addEventListener('input', () => void run());
    input.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown' && items.length) { event.preventDefault(); select((active + 1) % items.length); }
      else if (event.key === 'ArrowUp' && items.length) { event.preventDefault(); select((active - 1 + items.length) % items.length); }
      else if (event.key === 'Enter' && items[active]) { event.preventDefault(); location.href = items[active].href; close(); }
      else if (event.key === 'Escape') { if (!list.hidden) { event.preventDefault(); close(); } else input.blur(); }
    });
    document.addEventListener('pointerdown', event => { if (!event.target.closest('.docs-search')) close(); });
    document.addEventListener('keydown', event => {
      if (event.key === '/' && !event.isComposing && !/^(?:INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '') && !document.activeElement?.isContentEditable) { event.preventDefault(); input.focus(); }
    });
  });
})();
