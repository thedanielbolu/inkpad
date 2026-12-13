import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import type { TextItem } from '../src/core/types';
import { bodySize, buildLines, buildParagraphs, documentText, headingLevel, joinLines, pageText } from '../src/features/convert/textlayout';
import { buildDocx, xmlText } from '../src/features/convert/docx';

/** Text item at (x, y) top-left; width from a 0.5em-per-char estimate unless given. */
const it_ = (str: string, x: number, y: number, size = 12, w?: number, angle = 0): TextItem => ({
  str,
  x,
  y,
  w: w ?? str.length * size * 0.5,
  h: size,
  fontSize: size,
  angle,
  origin: 'pdf',
});

describe('convert: line reconstruction', () => {
  it('joins runs on one baseline with spaces from gaps, none for kerning splits', () => {
    const lines = buildLines([it_('Hel', 72, 100, 12, 18), it_('lo', 90, 100, 12, 12), it_('world', 108, 100.4, 12)]);
    expect(lines.map((l) => l.text)).toEqual(['Hello world']);
  });

  it('sorts lines top to bottom and runs left to right regardless of input order', () => {
    const items = [it_('third', 72, 140), it_('line', 120, 100), it_('first', 72, 100), it_('second', 72, 120)];
    expect(buildLines(items).map((l) => l.text)).toEqual(['first line', 'second', 'third']);
  });

  it('keeps superscripts and slightly shifted runs on their line', () => {
    const lines = buildLines([it_('E = mc', 72, 100, 12, 36), it_('2', 108.5, 97, 7, 4), it_('is famous', 116, 100, 12)]);
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toBe('E = mc2 is famous');
  });

  it('does not double existing spaces and drops whitespace-only runs', () => {
    const lines = buildLines([it_('Hello ', 72, 100, 12, 36), it_(' ', 108, 100, 12, 3), it_('there', 112, 100)]);
    expect(lines[0].text).toBe('Hello there');
  });

  it('turns column-sized gaps into tabs', () => {
    const lines = buildLines([it_('Name', 72, 100), it_('Amount', 300, 100)]);
    expect(lines[0].text).toBe('Name\tAmount');
    expect(lines[0].tabbed).toBe(true);
  });

  it('skips duplicated runs drawn twice for fake bold', () => {
    const lines = buildLines([it_('Bold', 72, 100), it_('Bold', 72.3, 100)]);
    expect(lines[0].text).toBe('Bold');
  });

  it('reads vertical text in its own direction after horizontal text', () => {
    const down = Math.PI / 2;
    const items = [it_('Body', 72, 100), it_('Side', 20, 300, 10, 20, down), it_('note', 20, 325, 10, 20, down)];
    const lines = buildLines(items);
    expect(lines.map((l) => l.text)).toEqual(['Body', 'Side note']);
    expect(lines[1].angle).toBe(90);
  });

  it('ignores empty and degenerate items', () => {
    expect(buildLines([it_('', 0, 0), { ...it_('x', 0, 0), h: 0 }, { ...it_('y', NaN, 0) }])).toEqual([]);
  });
});

describe('convert: paragraphs and text export', () => {
  const para = (start: number, rows: string[], x = 72, pitch = 14.4) => rows.map((r, i) => it_(r, x, start + i * pitch, 12, 400));

  it('merges evenly spaced lines and splits on larger gaps', () => {
    const items = [...para(100, ['The first paragraph starts', 'and keeps going here.']), ...para(150, ['A second paragraph.'])];
    const ps = buildParagraphs(buildLines(items));
    expect(ps.map((p) => p.text)).toEqual(['The first paragraph starts and keeps going here.', 'A second paragraph.']);
  });

  it('splits on font size changes and bullets', () => {
    const items = [it_('Title', 72, 60, 24, 60), ...para(100, ['Intro line one', 'continues.']), it_('• item one', 72, 128.8, 12, 400), it_('• item two', 72, 143.2, 12, 400)];
    const ps = buildParagraphs(buildLines(items));
    expect(ps.map((p) => p.text)).toEqual(['Title', 'Intro line one continues.', '• item one', '• item two']);
    expect(ps[0].size).toBe(24);
  });

  it('removes end-of-line hyphenation only before lowercase', () => {
    expect(joinLines('recon-', 'struction')).toBe('reconstruction');
    expect(joinLines('Jean-', 'Luc')).toBe('Jean- Luc');
    expect(joinLines('end', 'start')).toBe('end start');
  });

  it('writes pages with separators and blank lines between paragraphs', () => {
    const p1 = [...para(100, ['Line A1', 'Line A2']), ...para(160, ['Line B'])];
    const p2 = [it_('Second page', 72, 100)];
    expect(pageText(p1)).toBe('Line A1\nLine A2\n\nLine B');
    expect(documentText([p1, [], p2])).toBe('--- Page 1 ---\nLine A1\nLine A2\n\nLine B\n\n--- Page 2 ---\n\n--- Page 3 ---\nSecond page\n');
  });

  it('classifies headings relative to the body size', () => {
    const ps = buildParagraphs(buildLines([it_('Report', 72, 40, 24, 80), it_('Section', 72, 80, 16, 80), ...para(110, ['body text body text', 'more body text here', 'and even more body'])]));
    const body = bodySize(ps);
    expect(body).toBe(12);
    expect(ps.map((p) => headingLevel(p, body))).toEqual([1, 2, 0]);
    expect(headingLevel({ text: 'A sentence that ends.', size: 14 }, 12)).toBe(0);
    expect(headingLevel({ text: 'Subhead', size: 14 }, 12)).toBe(3);
  });
});

describe('convert: Word export', () => {
  it('builds a valid docx package with headings, tabs and page breaks', () => {
    const bytes = buildDocx({
      pages: [
        [
          { text: 'Title & <More>', level: 1, size: 24 },
          { text: 'Body\ttext', level: 0, size: 11 },
        ],
        [],
        [{ text: 'Small print', level: 0, size: 8 }],
      ],
      bodySize: 11,
      pageSize: { w: 792, h: 612 },
      title: 'Report',
    });
    const files = unzipSync(bytes);
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/_rels/document.xml.rels']));
    const doc = strFromU8(files['word/document.xml']);
    expect(doc).toContain('<w:pStyle w:val="Heading1"/>');
    expect(doc).toContain('Title &amp; &lt;More&gt;');
    expect(doc).toContain('<w:tab/>');
    expect(doc.match(/<w:pageBreakBefore\/>/g)).toHaveLength(2);
    expect(doc).toContain('<w:sz w:val="16"/>');
    expect(doc).toContain('w:orient="landscape"');
    expect(strFromU8(files['word/styles.xml'])).toContain('w:styleId="Heading1"');
  });

  it('escapes XML and drops characters XML cannot hold', () => {
    expect(xmlText('a\u0001b"c\uD800')).toBe('ab&quot;c');
    expect(xmlText('😀')).toBe('😀');
  });
});
