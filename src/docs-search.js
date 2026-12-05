const search = document.querySelector('[data-doc-search]');
if (search) {
  const input = search.querySelector('input');
  const results = search.querySelector('[data-results]');
  const status = search.querySelector('[data-status]');
  const japanese = document.documentElement.lang === 'ja';
  let index;
  search.hidden = false;

  input.addEventListener('input', async () => {
    const value = input.value.trim().toLowerCase();
    results.replaceChildren();
    status.textContent = '';
    if (!value) return;
    try {
      index ??= fetch(search.dataset.docSearch).then(response => {
        if (!response.ok) throw new Error('Search is unavailable');
        return response.json();
      });
      const entries = await index;
      if (input.value.trim().toLowerCase() !== value) return;
      for (const entry of entries) {
        const path = /^\/(?:dev|user)\/docs\/(?:en|ja)(?:\/[a-z-]+\.html)?$/;
        if (!path.test(entry.href) || !(entry.title + ' ' + entry.text).toLowerCase().includes(value)) continue;
        const row = document.createElement('li');
        const link = document.createElement('a');
        link.href = entry.href;
        link.textContent = entry.title;
        row.append(link);
        results.append(row);
      }
      if (!results.childElementCount) status.textContent = japanese ? '該当するページがありません。' : 'No matching pages.';
    } catch {
      index = undefined;
      status.textContent = japanese ? '検索を利用できません。' : 'Search is unavailable.';
    }
  });
}
