import { decodePDFRawStream, PDFArray, PDFDocument, PDFRawStream } from 'pdf-lib';

/** Read the invoice renderer's hex Tj text from page content only. Let pdf-lib use the
 * stream lengths: a compressed payload can end in a CR just before the separator LF. */
export async function drawn(bytes: Uint8Array): Promise<string> {
  const pdf = await PDFDocument.load(bytes);
  let out = '';
  for (const page of pdf.getPages()) {
    const contents = page.node.Contents();
    if (!contents) continue;
    for (const entry of contents instanceof PDFArray ? contents.asArray() : [contents]) {
      const stream = pdf.context.lookup(entry);
      if (!(stream instanceof PDFRawStream)) throw new Error('Invalid PDF page content stream');
      const content = Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
      for (const word of content.matchAll(/<([0-9A-Fa-f]+)> Tj/g))
        out += `${Buffer.from(word[1]!, 'hex').toString('latin1')}\n`;
    }
  }
  return out;
}
