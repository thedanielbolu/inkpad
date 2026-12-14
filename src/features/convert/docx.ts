/**
 * Minimal, standards-conforming .docx writer (WordprocessingML in a zip made with fflate).
 * Paragraphs only: headings (Heading 1-3 styles, so Word's navigation pane works), body text with
 * explicit sizes where they differ from the body size, tabs, and page breaks between PDF pages.
 * Opens in Microsoft Word, Apple Pages, Google Docs and LibreOffice.
 */
import { strToU8, zipSync } from 'fflate';

export interface DocxParagraph {
  text: string;
  /** 0 = body, 1-3 = heading level. */
  level: 0 | 1 | 2 | 3;
  /** Font size in points. */
  size: number;
}

export interface DocxOptions {
  /** One entry per PDF page. */
  pages: DocxParagraph[][];
  /** Page size in points (first page). Default US Letter. */
  pageSize?: { w: number; h: number };
  /** Body text size in points. */
  bodySize?: number;
  serif?: boolean;
  title?: string;
}

/** Escape text for XML and drop characters XML 1.0 does not allow. */
export function xmlText(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '$1')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const halfPoints = (pt: number) => Math.max(8, Math.min(192, Math.round(pt * 2)));

function runs(text: string, rPr: string): string {
  const parts = text.split('\t');
  return parts
    .map((t, i) => `${i ? `<w:r>${rPr}<w:tab/></w:r>` : ''}${t ? `<w:r>${rPr}<w:t xml:space="preserve">${xmlText(t)}</w:t></w:r>` : ''}`)
    .join('');
}

function paragraphXml(p: DocxParagraph, body: number, pageBreak: boolean): string {
  const pPr: string[] = [];
  if (p.level) pPr.push(`<w:pStyle w:val="Heading${p.level}"/>`);
  if (pageBreak) pPr.push('<w:pageBreakBefore/>');
  const rPr = !p.level && p.size && Math.abs(p.size - body) > 1.2 ? `<w:rPr><w:sz w:val="${halfPoints(p.size)}"/><w:szCs w:val="${halfPoints(p.size)}"/></w:rPr>` : '';
  return `<w:p>${pPr.length ? `<w:pPr>${pPr.join('')}</w:pPr>` : ''}${runs(p.text, rPr)}</w:p>`;
}

export function documentXml(o: DocxOptions): string {
  const body = o.bodySize || 11;
  const parts: string[] = [];
  o.pages.forEach((paras, i) => {
    const list = paras.length ? paras : [{ text: '', level: 0 as const, size: body }];
    list.forEach((p, j) => parts.push(paragraphXml(p, body, i > 0 && j === 0)));
  });
  const pw = o.pageSize?.w || 612;
  const ph = o.pageSize?.h || 792;
  const margin = Math.round(Math.min(72, Math.min(pw, ph) * 0.1) * 20);
  const sect = `<w:sectPr><w:pgSz w:w="${Math.round(pw * 20)}" w:h="${Math.round(ph * 20)}"${pw > ph ? ' w:orient="landscape"' : ''}/><w:pgMar w:top="${margin}" w:right="${margin}" w:bottom="${margin}" w:left="${margin}" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
  return `${HEAD}<w:document xmlns:w="${W}"><w:body>${parts.join('')}${sect}</w:body></w:document>`;
}

export function stylesXml(o: DocxOptions): string {
  const body = o.bodySize || 11;
  const font = o.serif ? 'Times New Roman' : 'Calibri';
  const fonts = `<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${font}" w:cs="${font}"/>`;
  const heading = (n: number, size: number) =>
    `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/>` +
    `<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="${n === 1 ? 360 : 240}" w:after="120"/><w:outlineLvl w:val="${n - 1}"/></w:pPr>` +
    `<w:rPr><w:b/><w:bCs/><w:sz w:val="${halfPoints(size)}"/><w:szCs w:val="${halfPoints(size)}"/></w:rPr></w:style>`;
  return (
    `${HEAD}<w:styles xmlns:w="${W}">` +
    `<w:docDefaults><w:rPrDefault><w:rPr>${fonts}<w:sz w:val="${halfPoints(body)}"/><w:szCs w:val="${halfPoints(body)}"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault>` +
    `<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>` +
    heading(1, Math.max(body * 1.8, 16)) +
    heading(2, Math.max(body * 1.45, 13)) +
    heading(3, Math.max(body * 1.2, 12)) +
    `</w:styles>`
  );
}

/** Build the .docx bytes. */
export function buildDocx(o: DocxOptions): Uint8Array {
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
        `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
        `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
        `</Types>`,
    ),
    '_rels/.rels': strToU8(
      `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
        `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
        `</Relationships>`,
    ),
    'docProps/core.xml': strToU8(
      `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
        `<dc:title>${xmlText(o.title || '')}</dc:title><dc:creator>Inkpad</dc:creator>` +
        `<dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</dcterms:created>` +
        `</cp:coreProperties>`,
    ),
    'word/_rels/document.xml.rels': strToU8(
      `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
        `</Relationships>`,
    ),
    'word/document.xml': strToU8(documentXml(o)),
    'word/styles.xml': strToU8(stylesXml(o)),
  };
  return zipSync(files, { level: 6 });
}
