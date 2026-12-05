import { mkdir, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import MarkdownIt from 'markdown-it';

const markdown = new MarkdownIt({html:false});
const languages = ['en','ja'];
const groups = {
  dev: {index:['Developer docs','開発者向けドキュメント'],installation:['Installation and publishing','インストールと公開'],
    api:['API and integration','API と連携']},
  user: {index:['User docs','ユーザー向けドキュメント'],usage:['Plans and usage','プランと利用量'],
    payments:['Purchases, gifts, and billing','購入、ギフト、お支払い']},
};
const link = (section, language, slug = 'index') => '/' + section + '/docs/' + language + (slug === 'index' ? '' : '/' + slug + '.html');

for (const [section, pages] of Object.entries(groups)) {
  await Promise.all(Object.keys(pages).map(slug => rm(`public/${section}/docs/${slug}.html`,{force:true})));
  for (const [index, language] of languages.entries()) {
    const japanese = language === 'ja';
    const path = link(section,language);
    const directory = 'public' + path;
    await mkdir(directory,{recursive:true});
    const indexEntries = [];
    for (const [slug,titles] of Object.entries(pages)) {
      const title = titles[index];
      const source = await readFile(`docs/${section}/${language}/${slug}.md`,'utf8');
      const body = source.replace(/\]\(\/(dev|user)\/docs(?:\/(?:en|ja))?(?=\/|\))/g,(_match,target)=>']('+link(target,language));
      const top = Object.entries(groups).map(([part, group]) => `<a href="${link(part,language)}"${part === section ? ' aria-current="true"' : ''}>${group.index[index]}</a>`).join('');
      const nav = Object.entries(pages).map(([part, names]) => `<li><a href="${link(section,language,part)}"${part === slug ? ' aria-current="page"' : ''}>${names[index]}</a></li>`).join('');
      const languageLinks = languages.map(code => `<a href="${link(section,code,slug)}" lang="${code}" hreflang="${code}"${code === language ? ' aria-current="page"' : ''}>${code === 'en' ? 'English' : '日本語'}</a>`).join('');
      const canonical = 'https://billing.aryuki.com' + link(section,language,slug);
      const alternatives = [...languages,'x-default'].map(code => `<link rel="alternate" hreflang="${code}" href="https://billing.aryuki.com${link(section,code==='ja'?'ja':'en',slug)}">`).join('');
      const html = `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${markdown.utils.escapeHtml(title)} | Aryuki Billing</title><link rel="canonical" href="${canonical}">${alternatives}<link rel="stylesheet" href="/docs.css"><script src="/docs-search.js" defer></script></head><body>
<a class="skip" href="#content">${japanese?'本文へ移動':'Skip to content'}</a><header class="site"><a href="/">Aryuki Billing</a><nav aria-label="${japanese?'ドキュメントの種類':'Documentation sections'}">${top}</nav><nav aria-label="${japanese?'言語':'Documentation language'}">${languageLinks}</nav></header>
<div class="frame"><nav aria-label="${japanese?'目次':'Contents'}"><ul>${nav}</ul></nav><main><h1 id="content" tabindex="-1">${markdown.utils.escapeHtml(title)}</h1>
<section data-doc-search="${path}/search.json" hidden><label>${japanese?'ドキュメント内を検索':'Search documentation'} <input type="search"></label><p role="status" data-status></p><ul data-results></ul></section>
${markdown.render(body)}</main></div></body></html>`;
      await writeFile(`${directory}/${slug}.html`,html);
      indexEntries.push({title,href:link(section,language,slug),text:markdown.parse(body,{}).filter(token=>token.type==='inline').map(token=>token.content).join(' ')});
    }
    await writeFile(`${directory}/search.json`,JSON.stringify(indexEntries));
  }
}
await Promise.all([copyFile('src/docs.css','public/docs.css'),copyFile('src/docs-search.js','public/docs-search.js')]);
