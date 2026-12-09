import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRichText, parseInline } from '../web/src/lib/rich-text.ts';

test('product descriptions support headings, lists, emphasis and https links only', () => {
  const blocks = parseRichText(['## Plans', 'Pick **one** plan.', '', '- Notes', '- *Sync*', '1. First', '### Small', '[Docs](https://example.com/docs) and [bad](javascript:alert(1))'].join('\n'));
  assert.deepEqual(blocks.map(block => block.kind), ['heading', 'paragraph', 'list', 'list', 'heading', 'paragraph']);
  assert.equal(blocks[0].level, 2);
  assert.deepEqual(blocks[1].inlines, [{ kind: 'text', text: 'Pick ' }, { kind: 'strong', text: 'one' }, { kind: 'text', text: ' plan.' }]);
  assert.equal(blocks[2].ordered, false); assert.equal(blocks[2].items.length, 2); assert.equal(blocks[3].ordered, true);
  const links = blocks[5].inlines.filter(item => item.kind === 'link');
  assert.deepEqual(links, [{ kind: 'link', text: 'Docs', href: 'https://example.com/docs' }]);
  assert.ok(blocks[5].inlines.some(item => item.kind === 'text' && item.text.includes('javascript:')), 'unsafe links stay plain text');
});

test('plain text without formatting keeps its paragraphs, and HTML stays text', () => {
  const blocks = parseRichText('First line\nsame paragraph\n\n<b>Second</b>');
  assert.equal(blocks.length, 2);
  assert.deepEqual(blocks[0].inlines, [{ kind: 'text', text: 'First line same paragraph' }]);
  assert.deepEqual(parseInline('<b>Second</b>'), [{ kind: 'text', text: '<b>Second</b>' }]);
  assert.deepEqual(parseRichText(''), []);
});
