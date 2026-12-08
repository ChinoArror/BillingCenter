// Builds the public Billing documentation (English default, Japanese) into public/{dev,user}/docs/{en,ja}/.
// Static HTML with a shared docs shell: section navigation, breadcrumbs, page contents, real section-level search,
// highlighted copyable code, callouts and previous/next. Strict CSP: no inline script or style.
import { mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import MarkdownIt from 'markdown-it';
import { highlight, languageLabel } from '../src/docs-highlight.mjs';

const languages = ['en', 'ja'];
const origin = 'https://billing.aryuki.com';
// Navigation: section → groups → pages. Titles and summaries come from each page's front matter.
const structure = {
  dev: { label: ['Developer docs', '開発者向け'], groups: [
    { label: ['Get started', 'はじめに'], pages: ['index', 'installation'] },
    { label: ['Reference', 'リファレンス'], pages: ['api'] },
  ] },
  user: { label: ['User guide', 'ユーザーガイド'], groups: [
    { label: ['Get started', 'はじめに'], pages: ['index'] },
    { label: ['Everyday tasks', 'よく使う操作'], pages: ['payments', 'usage'] },
    { label: ['Help', 'ヘルプ'], pages: ['troubleshooting'] },
    { label: ['Administration', '管理'], pages: ['admin'] },
  ] },
};
const ui = {
  en: { skip: 'Skip to content', search: 'Search docs', menu: 'Open navigation', close: 'Close navigation', theme: 'Switch between light and dark theme', language: 'Documentation language', sections: 'Documentation sections', onThisPage: 'On this page', previous: 'Previous', next: 'Next', updated: 'Updated', docs: 'Docs', workspace: 'Open Billing', nav: 'Documentation navigation', help: 'Something missing or wrong on this page? Tell us from Notifications in your Billing workspace.' },
  ja: { skip: '本文へ移動', search: 'ドキュメントを検索', menu: 'ナビゲーションを開く', close: 'ナビゲーションを閉じる', theme: 'ライト／ダークテーマを切り替え', language: 'ドキュメントの言語', sections: 'ドキュメントの種類', onThisPage: 'このページの内容', previous: '前へ', next: '次へ', updated: '更新日', docs: 'ドキュメント', workspace: 'Billing を開く', nav: 'ドキュメントのナビゲーション', help: 'このページに不足や誤りがあれば、Billing ワークスペースの通知からお知らせください。' },
};
const icon = {
  logo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  menu: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg>',
  theme: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  copy: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
};

const md = new MarkdownIt({ html: false, linkify: false, typographer: false });
const esc = md.utils.escapeHtml;
const slugify = (text, used) => {
  let base = text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9\s-]/g, '').trim().replace(/[\s-]+/g, '-').slice(0, 60);
  if (!base) base = 'section';
  let slug = base; let n = 2;
  while (used.has(slug)) slug = `${base}-${n++}`;
  used.add(slug);
  return slug;
};

// Headings: explicit anchors with "{#id}" keep EN/JA deep links identical; otherwise a slug of the heading text.
md.core.ruler.push('docs_headings', state => {
  const used = new Set();
  state.env.headings = [];
  state.tokens.forEach((token, i) => {
    if (token.type !== 'heading_open') return;
    const inline = state.tokens[i + 1];
    const explicit = inline.content.match(/\s*\{#([a-z0-9-]+)\}\s*$/);
    if (explicit) {
      inline.content = inline.content.slice(0, explicit.index);
      const last = inline.children[inline.children.length - 1];
      if (last?.type === 'text') last.content = last.content.replace(/\s*\{#[a-z0-9-]+\}\s*$/, '');
    }
    const id = explicit ? explicit[1] : slugify(inline.content, used);
    used.add(id);
    token.attrSet('id', id);
    const level = Number(token.tag.slice(1));
    if (level === 2 || level === 3) state.env.headings.push({ level, id, text: inline.content.replace(/`/g, '') });
  });
});
md.renderer.rules.heading_close = (tokens, i, _o, env) => {
  const open = tokens[i - 2];
  const id = open?.attrGet('id');
  return id && tokens[i].tag !== 'h1' ? `<a class="docs-anchor" href="#${id}" aria-label="${env.language === 'ja' ? 'このセクションへのリンク' : 'Link to this section'}">#</a></${tokens[i].tag}>\n` : `</${tokens[i].tag}>\n`;
};
// Callouts: a blockquote that starts with [!NOTE], [!TIP], [!IMPORTANT] or [!WARNING].
const calloutNames = { note: ['Note', '注記'], tip: ['Tip', 'ヒント'], important: ['Important', '重要'], warning: ['Warning', '注意'] };
md.core.ruler.push('docs_callouts', state => {
  state.tokens.forEach((token, i) => {
    if (token.type !== 'blockquote_open') return;
    const inline = state.tokens[i + 2];
    const match = inline?.type === 'inline' && inline.content.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING)\]\s*/);
    if (!match) return;
    const kind = match[1].toLowerCase();
    token.attrSet('class', 'docs-callout');
    token.attrSet('data-kind', kind);
    token.meta = { kind };
    inline.content = inline.content.slice(match[0].length);
    const first = inline.children[0];
    if (first?.type === 'text') first.content = first.content.replace(/^\[!(?:NOTE|TIP|IMPORTANT|WARNING)\]\s*/, '');
    if (inline.children[1]?.type === 'softbreak' && !first.content) inline.children.splice(0, 2);
  });
});
md.renderer.rules.blockquote_open = (tokens, i, options, env, self) => {
  const kind = tokens[i].meta?.kind;
  const open = self.renderToken(tokens, i, options);
  return kind ? `${open}<span class="docs-callout-title">${calloutNames[kind][env.language === 'ja' ? 1 : 0]}</span>` : open;
};
md.renderer.rules.table_open = () => '<div class="docs-table"><table>\n';
md.renderer.rules.table_close = () => '</table></div>\n';
md.renderer.rules.fence = (tokens, i, _o, env) => {
  const token = tokens[i];
  const language = token.info.trim().split(/\s+/)[0] || 'text';
  const copy = env.language === 'ja' ? 'コピー' : 'Copy';
  return `<div class="docs-code"><div class="docs-code-head"><span>${esc(languageLabel(language))}</span><button type="button" class="docs-copy" data-copy>${icon.copy}<span>${copy}</span></button></div><pre tabindex="0"><code class="language-${esc(language)}">${highlight(token.content.replace(/\n$/, ''), language)}</code></pre></div>\n`;
};

const parsePage = source => {
  const match = source.match(/^---\n([\s\S]*?)\n---\n/);
  const meta = {};
  if (match) for (const line of match[1].split('\n')) { const m = line.match(/^(\w+):\s*(.*)$/); if (m) meta[m[1]] = m[2].trim(); }
  return { meta, body: match ? source.slice(match[0].length) : source };
};
const link = (section, language, slug = 'index') => `/${section}/docs/${language}` + (slug === 'index' ? '' : `/${slug}.html`);
const plain = html => html.replace(/<[^>]+>/g, ' ').replace(/&(?:amp|lt|gt|quot|#39);/g, m => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" })[m]).replace(/\s+/g, ' ').trim();

// Read every page first so navigation, previous/next and search can use titles from all pages.
const pages = {};
for (const language of languages) for (const [section, def] of Object.entries(structure)) {
  for (const slug of def.groups.flatMap(g => g.pages)) {
    const source = (await readFile(`docs/${section}/${language}/${slug}.md`, 'utf8')).replace(/\r\n/g, '\n');
    const { meta, body } = parsePage(source);
    if (!meta.title) throw new Error(`docs/${section}/${language}/${slug}.md has no title in front matter`);
    const rewritten = body.replace(/\]\(\/(dev|user)\/docs(?:\/(?:en|ja))?(?=[/)#])/g, (_m, target) => '](' + link(target, language));
    const env = { language };
    const html = md.render(rewritten, env);
    pages[`${language}/${section}/${slug}`] = { language, section, slug, meta, html, headings: env.headings, body: rewritten };
  }
}
// EN/JA parity: every page must exist in both languages with the same anchors.
for (const key of Object.keys(pages).filter(k => k.startsWith('en/'))) {
  const en = pages[key]; const ja = pages[key.replace(/^en\//, 'ja/')];
  const missing = en.headings.map(h => h.id).filter(id => !ja.headings.some(h => h.id === id));
  if (missing.length) console.warn(`[docs] ${key}: Japanese page lacks anchors ${missing.join(', ')}`);
}

const searchIndex = {};
for (const language of languages) {
  const entries = [];
  for (const page of Object.values(pages).filter(p => p.language === language)) {
    const href = link(page.section, language, page.slug);
    const sectionLabel = structure[page.section].label[language === 'ja' ? 1 : 0];
    // Split the rendered page at h2/h3 so a result opens the matching section, not just the page.
    const parts = page.html.split(/(?=<h[23] id=")/);
    const intro = plain(parts[0]);
    entries.push({ t: page.meta.title, s: '', p: sectionLabel, h: href, x: (page.meta.summary || '') + ' ' + intro });
    for (const part of parts.slice(1)) {
      const id = part.match(/^<h[23] id="([^"]+)"/)[1];
      const heading = plain(part.match(/^<h[23][^>]*>([\s\S]*?)<\/h[23]>/)[1]).replace(/\s*#$/, '');
      entries.push({ t: page.meta.title, s: heading, p: sectionLabel, h: `${href}#${id}`, x: plain(part.replace(/^<h[23][^>]*>[\s\S]*?<\/h[23]>/, '')) });
    }
  }
  searchIndex[language] = entries;
}

const render = page => {
  const { language, section, slug, meta } = page;
  const t = ui[language]; const li = language === 'ja' ? 1 : 0;
  const def = structure[section];
  const order = def.groups.flatMap(g => g.pages);
  const at = order.indexOf(slug);
  const neighbour = s => s && { href: link(section, language, s), title: pages[`${language}/${section}/${s}`].meta.title };
  const prev = neighbour(order[at - 1]); const next = neighbour(order[at + 1]);
  const group = def.groups.find(g => g.pages.includes(slug));
  const sectionLinks = Object.entries(structure).map(([key, s]) => `<a href="${link(key, language)}"${key === section && slug !== 'admin' ? ' aria-current="true"' : ''}>${s.label[li]}</a>`).join('')
    + `<a href="${link('user', language, 'admin')}"${slug === 'admin' ? ' aria-current="true"' : ''}>${language === 'ja' ? '管理者ガイド' : 'Admin guide'}</a>`;
  const nav = def.groups.map(g => `<h2>${g.label[li]}</h2><ul>${g.pages.map(p => {
    const current = p === slug;
    const sub = current && page.headings.filter(h => h.level === 2).length > 1
      ? `<ul class="docs-nav-sub">${page.headings.filter(h => h.level === 2).map(h => `<li><a href="#${h.id}">${esc(h.text)}</a></li>`).join('')}</ul>` : '';
    return `<li><a href="${link(section, language, p)}"${current ? ' aria-current="page"' : ''}>${esc(pages[`${language}/${section}/${p}`].meta.title)}</a>${sub}</li>`;
  }).join('')}</ul>`).join('');
  const toc = page.headings.length ? page.headings.map(h => `<li><a class="lvl-${h.level}" href="#${h.id}">${esc(h.text)}</a></li>`).join('') : '';
  const languageLinks = languages.map(code => `<a href="${link(section, code, slug)}" lang="${code}" hreflang="${code}"${code === language ? ' aria-current="page"' : ''}>${code === 'en' ? 'English' : '日本語'}</a>`).join('');
  const crumbs = [`<li><a href="${link('dev', language)}">${t.docs}</a></li>`, `<li><a href="${link(section, language)}">${def.label[li]}</a></li>`];
  if (slug !== 'index') crumbs.push(`<li>${group.label[li]}</li>`);
  const cards = slug === 'index' ? `<div class="docs-cards">${order.filter(p => p !== 'index').map(p => { const m = pages[`${language}/${section}/${p}`].meta; return `<a href="${link(section, language, p)}"><strong>${esc(m.title)}</strong><span>${esc(m.summary || '')}</span></a>`; }).join('')}</div>` : '';
  const alternates = [...languages, 'x-default'].map(code => `<link rel="alternate" hreflang="${code}" href="${origin}${link(section, code === 'ja' ? 'ja' : 'en', slug)}">`).join('');
  return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<title>${esc(meta.title)} | ${def.label[li]} | Aryuki Billing</title><meta name="description" content="${esc(meta.summary || '')}"><link rel="canonical" href="${origin}${link(section, language, slug)}">${alternates}
<link rel="stylesheet" href="/docs.css"><script src="/docs-search.js"></script></head>
<body class="docs" data-search-index="${link(section, language)}/search.json">
<a class="docs-skip" href="#content">${t.skip}</a>
<header class="docs-top">
<button type="button" class="docs-icon-btn docs-menu-btn" data-menu aria-controls="docs-nav" aria-expanded="false" aria-label="${t.menu}">${icon.menu}</button>
<a class="docs-brand" href="${link(section, language)}"><span class="docs-brand-mark">${icon.logo}</span>Aryuki Billing <small>${t.docs}</small></a>
<nav class="docs-sections" aria-label="${t.sections}">${sectionLinks}</nav>
<div class="docs-top-end">
<div class="docs-search" role="search">${icon.search}<input type="search" id="docs-search" placeholder="${t.search}" aria-label="${t.search}" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="docs-results" aria-autocomplete="list"><kbd aria-hidden="true">/</kbd><ul id="docs-results" class="docs-results" role="listbox" aria-label="${t.search}" hidden></ul></div>
<nav class="docs-lang" aria-label="${t.language}">${languageLinks}</nav>
<button type="button" class="docs-icon-btn" data-theme-toggle aria-label="${t.theme}">${icon.theme}</button>
</div></header>
<div class="docs-scrim" data-scrim></div>
<div class="docs-body">
<nav class="docs-nav" id="docs-nav" aria-label="${t.nav}"><div class="docs-nav-sections"><h2>${t.sections}</h2><ul>${sectionLinks.replace(/<a /g, '<li><a ').replace(/<\/a>/g, '</a></li>')}</ul><h2>${t.language}</h2><ul>${languageLinks.replace(/<a /g, '<li><a ').replace(/<\/a>/g, '</a></li>')}</ul></div>${nav}<h2>${t.workspace}</h2><ul><li><a href="/user">${language === 'ja' ? 'ワークスペース' : 'Your workspace'}</a></li><li><a href="/store">${language === 'ja' ? 'ストア' : 'Store'}</a></li></ul></nav>
<main class="docs-main" id="content" tabindex="-1">
<nav class="docs-crumbs" aria-label="${language === 'ja' ? 'パンくずリスト' : 'Breadcrumb'}"><ol>${crumbs.join('')}</ol></nav>
<header><h1>${esc(meta.title)}</h1>${meta.summary ? `<p>${esc(meta.summary)}</p>` : ''}${meta.updated ? `<div class="docs-meta"><span>${t.updated} ${esc(meta.updated)}</span></div>` : ''}
${toc ? `<details class="docs-toc-inline"><summary>${t.onThisPage}</summary><ul>${toc}</ul></details>` : ''}</header>
${cards}<article class="docs-prose">${page.html}</article>
<nav class="docs-pager" aria-label="${t.previous} / ${t.next}">${prev ? `<a class="prev" href="${prev.href}" rel="prev"><small>${t.previous}</small>${esc(prev.title)}</a>` : ''}${next ? `<a class="next" href="${next.href}" rel="next"><small>${t.next}</small>${esc(next.title)}</a>` : ''}</nav>
<p class="docs-help">${t.help}</p>
</main>
${toc ? `<aside class="docs-toc" aria-labelledby="toc-title"><h2 id="toc-title">${t.onThisPage}</h2><ul>${toc}</ul></aside>` : '<span></span>'}
</div></body></html>`;
};

for (const section of Object.keys(structure)) {
  for (const language of languages) {
    const directory = `public${link(section, language)}`;
    await mkdir(directory, { recursive: true });
    // Remove pages that are no longer part of the navigation.
    const wanted = new Set(['search.json', ...structure[section].groups.flatMap(g => g.pages).map(p => p + '.html')]);
    for (const file of await readdir(directory)) if (!wanted.has(file)) await rm(`${directory}/${file}`, { force: true, recursive: true });
    for (const slug of structure[section].groups.flatMap(g => g.pages)) await writeFile(`${directory}/${slug}.html`, render(pages[`${language}/${section}/${slug}`]));
    await writeFile(`${directory}/search.json`, JSON.stringify(searchIndex[language]));
  }
}
// The design tokens are placed before the shell so the docs follow the same light/dark palette as the app.
const tokens = await readFile('web/src/styles/tokens.css', 'utf8');
await writeFile('public/docs.css', tokens + '\n' + await readFile('src/docs.css', 'utf8'));
await writeFile('public/docs-search.js', await readFile('src/docs-search.js', 'utf8'));
console.log(`[docs] ${Object.keys(pages).length} pages, ${searchIndex.en.length + searchIndex.ja.length} search sections`);
