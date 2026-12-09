// A small formatting syntax for product descriptions, rendered as Vue elements (never as raw HTML):
//   ## Heading / ### Smaller heading      - item / * item      1. item
//   **bold**   *italic*   [link text](https://example.com)      blank line = new paragraph
export type Inline = { kind: 'text' | 'strong' | 'em'; text: string } | { kind: 'link'; text: string; href: string };
export type Block =
  | { kind: 'heading'; level: 2 | 3; inlines: Inline[] }
  | { kind: 'paragraph'; inlines: Inline[] }
  | { kind: 'list'; ordered: boolean; items: Inline[][] };

const inlinePattern = /\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g;

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const match of text.matchAll(inlinePattern)) {
    if (match.index! > last) out.push({ kind: 'text', text: text.slice(last, match.index) });
    if (match[1]) out.push({ kind: 'strong', text: match[1] });
    else if (match[2]) out.push({ kind: 'em', text: match[2] });
    else out.push({ kind: 'link', text: match[3], href: match[4] });
    last = match.index! + match[0].length;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}

export function parseRichText(source: string | null | undefined): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: Inline[][] } | null = null;
  const flush = () => {
    if (paragraph.length) { blocks.push({ kind: 'paragraph', inlines: parseInline(paragraph.join(' ')) }); paragraph = []; }
    if (list) { blocks.push({ kind: 'list', ...list }); list = null; }
  };
  for (const raw of (source ?? '').replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) { flush(); continue; }
    const heading = /^(#{2,3})\s+(.+)$/.exec(line);
    const bullet = /^[-*]\s+(.+)$/.exec(line);
    const numbered = /^\d+[.)]\s+(.+)$/.exec(line);
    if (heading) { flush(); blocks.push({ kind: 'heading', level: heading[1].length as 2 | 3, inlines: parseInline(heading[2]) }); continue; }
    if (bullet || numbered) {
      const ordered = Boolean(numbered);
      if (paragraph.length) { blocks.push({ kind: 'paragraph', inlines: parseInline(paragraph.join(' ')) }); paragraph = []; }
      if (!list || list.ordered !== ordered) { if (list) blocks.push({ kind: 'list', ...list }); list = { ordered, items: [] }; }
      list.items.push(parseInline((bullet ?? numbered)![1]));
      continue;
    }
    if (list) { blocks.push({ kind: 'list', ...list }); list = null; }
    paragraph.push(line);
  }
  flush();
  return blocks;
}
