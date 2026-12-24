/** A scan supplies the visible glyphs. Use the standard monospaced Courier metrics
 * for invisible text and map the character codes back to Unicode for search and copy.
 * PDFKit skips invisible Type 3 fonts, but reads ToUnicode on standard fonts. */
import { PDFHexString, setFontAndSize, showText, type PDFName, type PDFOperator, type PDFPage } from 'pdf-lib';

export const ADVANCE = 0.6; // Courier glyph width in em
const FIRST_CODE = 33;
const SUBSET_SIZE = 126 - FIRST_CODE + 1;

export function unicodeWriter(page: PDFPage, characters: Set<string>) {
  const ctx = page.doc.context;
  const glyphs = new Map<string, { font: PDFName; code: string }>();
  const chars = [...characters];
  // Use printable codes only, avoiding the automatic word spacing on code 32.
  for (let i = 0; i < chars.length; i += SUBSET_SIZE) {
    const subset = chars.slice(i, i + SUBSET_SIZE);
    const codes = subset.map((_, n) => (FIRST_CODE + n).toString(16));
    const mappings = subset.map((ch, n) => {
      const utf16 = PDFHexString.fromText(ch).asString().slice(4); // omit the BOM
      return '<' + codes[n] + '> <' + utf16 + '>';
    });
    const cmap = [
      '/CIDInit /ProcSet findresource begin 12 dict begin begincmap',
      '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
      '/CMapName /InkPadOCR def /CMapType 2 def',
      '1 begincodespacerange <00> <FF> endcodespacerange',
      subset.length + ' beginbfchar', ...mappings, 'endbfchar',
      'endcmap CMapName currentdict /CMap defineresource pop end end',
    ].join('\n');
    const font = ctx.obj({
      Type: 'Font', Subtype: 'Type1', BaseFont: 'Courier', Encoding: 'WinAnsiEncoding',
      ToUnicode: ctx.register(ctx.flateStream(cmap)),
    });
    const key = page.node.newFontDictionary('OCR', ctx.register(font));
    subset.forEach((ch, n) => glyphs.set(ch, { font: key, code: codes[n] }));
  }

  return (ops: PDFOperator[], text: string, size: number) => {
    let font: PDFName | undefined;
    let codes = '';
    for (const ch of text) {
      const glyph = glyphs.get(ch)!;
      if (font !== glyph.font) {
        if (codes) ops.push(showText(PDFHexString.of(codes)));
        font = glyph.font;
        ops.push(setFontAndSize(font, size));
        codes = '';
      }
      codes += glyph.code;
    }
    if (codes) ops.push(showText(PDFHexString.of(codes)));
  };
}
