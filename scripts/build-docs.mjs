import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import MarkdownIt from 'markdown-it';

const markdown = new MarkdownIt({html:false});
const routeGroups = [
  {path:'dev', title:'开发者文档', pages:[
    ['index','开发者文档'],['installation','安装与发布'],['api','接口与接入']
  ]},
  {path:'user', title:'用户文档', pages:[
    ['index','用户文档'],['usage','套餐与用量'],['payments','购买、赠送与账户']
  ]}
];
const link = (section, slug) => '/' + section + '/docs' + (slug === 'index' ? '' : '/' + slug + '.html');
for (const group of routeGroups) {
  const directory = 'public/' + group.path + '/docs';
  await mkdir(directory, {recursive:true});
  for (const [slug,title] of group.pages) {
    const source = await readFile('docs/' + group.path + '/' + slug + '.md','utf8');
    const top = routeGroups.map(section => '<a href="' + link(section.path,'index') + '"' +
      (section.path === group.path ? ' aria-current="true"' : '') + '>' + section.title + '</a>').join('');
    const nav = group.pages.map(([part, name]) => '<li><a href="' + link(group.path,part) + '"' +
      (part === slug ? ' aria-current="page"' : '') + '>' + name + '</a></li>').join('');
    const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>' + title + ' | Aryuki Billing</title><link rel="stylesheet" href="/docs.css"></head><body>' +
      '<a class="skip" href="#content">跳到正文</a><header class="site"><span>Aryuki Billing</span><nav aria-label="文档类别">' + top + '</nav></header>' +
      '<div class="frame"><nav aria-label="' + group.title + '目录"><ul>' + nav + '</ul></nav>' +
      '<main><h1 id="content" tabindex="-1">' + title + '</h1>' + markdown.render(source) + '</main></div></body></html>';
    await writeFile(directory + '/' + slug + '.html', html);
  }
}
await copyFile('src/docs.css','public/docs.css');
