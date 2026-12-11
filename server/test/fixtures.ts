import { PDFDocument, StandardFonts } from "pdf-lib";

/** A PDF with a heading, a paragraph and a 4-column table laid out by absolute positions, like real reports. */
export async function tablePdf(): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([612, 792]);
  page.drawText("Quarterly Revenue Report", { x: 50, y: 740, size: 20, font });
  page.drawText("Revenue grew in every region except EMEA, where currency effects offset volume gains.", { x: 50, y: 710, size: 10, font });
  const cols = [50, 200, 320, 440];
  const rows = [
    ["Region", "Q1 2024", "Q2 2024", "Change"],
    ["North America", "$4.2M", "$4.9M", "+16.7%"],
    ["EMEA", "$3.1M", "$2.9M", "-6.5%"],
    ["APAC", "$1.8M", "$2.2M", "+22.2%"],
  ];
  rows.forEach((r, i) => r.forEach((cell, j) => page.drawText(cell, { x: cols[j], y: 670 - i * 18, size: 10, font })));
  return Buffer.from(await pdf.save());
}

export async function textPdf(lines: string[]): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([612, 792]);
  lines.forEach((l, i) => page.drawText(l, { x: 50, y: 740 - i * 14, size: 10, font }));
  return Buffer.from(await pdf.save());
}
