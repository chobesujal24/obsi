import * as XLSX from "xlsx";
import PptxGenJS from "pptxgenjs";
import { Document, Packer, Paragraph, HeadingLevel, TextRun, Table, TableRow, TableCell, WidthType } from "docx";

export interface SheetSpec {
  name: string;
  headers: string[];
  rows: (string | number)[][];
}

export interface SlideSpec {
  title: string;
  subtitle?: string;
  bullets?: string[];
  stat?: { value: string; label: string };
  notes?: string;
  dark?: boolean;
}

export interface DocSection {
  heading?: string;
  level?: 1 | 2;
  paragraphs?: string[];
  bullets?: string[];
  table?: { headers: string[]; rows: string[][] };
}

export interface DocSpec {
  title: string;
  subtitle?: string;
  sections: DocSection[];
}

export function base64ToUint8(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function evalSimpleFormula(f: string, aoa: unknown[][]): number | undefined {
  const m = f.match(/^SUM\(([A-Z]+)(\d+):([A-Z]+)(\d+)\)$/i);
  if (!m) return undefined;
  const col = (s: string) => s.toUpperCase().split("").reduce((a, c) => a * 26 + c.charCodeAt(0) - 64, 0) - 1;
  const c1 = col(m[1]), r1 = +m[2] - 1, c2 = col(m[3]), r2 = +m[4] - 1;
  let sum = 0;
  for (let r = r1; r <= r2; r++) {
    for (let c = c1; c <= c2; c++) {
      const v = aoa[r]?.[c];
      if (typeof v === "number") sum += v;
      else if (typeof v === "string" && v.startsWith("=")) sum += evalSimpleFormula(v.slice(1), aoa) ?? 0;
    }
  }
  return sum;
}

export function buildXlsxBase64(sheets: SheetSpec[]): { base64: string; size: number; summary: string } {
  const wb = XLSX.utils.book_new();
  for (const s of sheets) {
    const aoa: unknown[][] = [s.headers, ...s.rows];
    const ws = XLSX.utils.aoa_to_sheet([]);
    aoa.forEach((row, rIdx) => {
      row.forEach((val, cIdx) => {
        const ref = XLSX.utils.encode_cell({ r: rIdx, c: cIdx });
        if (typeof val === "string" && val.startsWith("=")) {
          const v = evalSimpleFormula(val.slice(1), aoa);
          ws[ref] = v !== undefined ? { t: "n", f: val.slice(1), v } : { t: "n", f: val.slice(1) };
        } else if (typeof val === "number") {
          ws[ref] = { t: "n", v: val };
        } else {
          ws[ref] = { t: "s", v: String(val ?? "") };
        }
      });
    });
    ws["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(0, aoa.length - 1), c: Math.max(0, (s.headers.length || 1) - 1) } });
    ws["!cols"] = s.headers.map((h, ci) => {
      const maxLen = Math.max(String(h).length, ...s.rows.map((r) => String(r[ci] ?? "").length), 8);
      return { wch: Math.min(32, maxLen + 3) };
    });
    XLSX.utils.book_append_sheet(wb, ws, (s.name || "Sheet1").slice(0, 31));
  }
  const base64 = XLSX.write(wb, { type: "base64", bookType: "xlsx" }) as string;
  return { base64, size: Math.round((base64.length * 3) / 4), summary: `${sheets.length} sheet(s)` };
}

export function parseWorkbookBase64(b64: string): { name: string; rows: (string | number)[][] }[] {
  try {
    const wb = XLSX.read(b64, { type: "base64" });
    return wb.SheetNames.map((name) => {
      const ws = wb.Sheets[name];
      const rows = XLSX.utils.sheet_to_json<(string | number)[]>(ws, { header: 1, raw: false, defval: "" });
      return { name, rows };
    });
  } catch {
    return [];
  }
}

export async function buildPptxBase64(title: string, slides: SlideSpec[], theme?: { bg?: string; fg?: string; accent?: string }): Promise<{ base64: string; size: number }> {
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE";
  pptx.title = title;
  const bgLight = (theme?.bg || "#F8F8FA").replace("#", "");
  const fgLight = (theme?.fg || "#141418").replace("#", "");
  const accent = (theme?.accent || "#2563EB").replace("#", "");

  slides.forEach((s, idx) => {
    const slide = pptx.addSlide();
    const dark = s.dark ?? (idx === 0 || idx === slides.length - 1);
    slide.background = { color: dark ? "0D0F14" : bgLight };
    const textCol = dark ? "FFFFFF" : fgLight;
    const subCol = dark ? "A8B0C0" : "5A6070";

    if (s.stat) {
      slide.addText(s.stat.value, { x: 0.9, y: 1.8, w: 11.5, h: 1.8, fontSize: 64, bold: true, color: accent, fontFace: "Inter" });
      slide.addText(s.title, { x: 0.9, y: 3.6, w: 11.5, h: 0.8, fontSize: 28, bold: true, color: textCol, fontFace: "Inter" });
      if (s.stat.label) slide.addText(s.stat.label, { x: 0.9, y: 4.4, w: 11.5, h: 0.8, fontSize: 18, color: subCol, fontFace: "Inter" });
    } else if (idx === 0) {
      slide.addText(s.title, { x: 0.9, y: 2.3, w: 11.5, h: 1.6, fontSize: 44, bold: true, color: textCol, fontFace: "Inter" });
      if (s.subtitle || s.bullets?.length) {
        slide.addText(s.subtitle || s.bullets!.join("  ·  "), { x: 0.9, y: 4.0, w: 11.5, h: 0.8, fontSize: 20, color: subCol, fontFace: "Inter" });
      }
    } else {
      slide.addText(s.title, { x: 0.8, y: 0.6, w: 11.7, h: 0.9, fontSize: 28, bold: true, color: textCol, fontFace: "Inter" });
      if (s.subtitle) slide.addText(s.subtitle, { x: 0.8, y: 1.45, w: 11.7, h: 0.5, fontSize: 15, color: subCol, fontFace: "Inter" });
      if (s.bullets?.length) {
        slide.addText(
          s.bullets.map((b) => ({ text: b, options: { bullet: true, breakLine: true, paraSpaceAfter: 10 } })),
          { x: 0.85, y: s.subtitle ? 2.1 : 1.75, w: 11.5, h: 4.6, fontSize: 18, color: textCol, fontFace: "Inter", valign: "top" }
        );
      }
    }
    slide.addText(`${idx + 1}`, { x: 12.1, y: 6.9, w: 0.8, h: 0.4, fontSize: 11, color: subCol, align: "right" });
    if (s.notes) slide.addNotes(s.notes);
  });

  const base64 = (await pptx.write({ outputType: "base64" })) as string;
  return { base64, size: Math.round((base64.length * 3) / 4) };
}

export async function buildDocxBase64(spec: DocSpec): Promise<{ base64: string; size: number }> {
  const children: (Paragraph | Table)[] = [
    new Paragraph({ text: spec.title, heading: HeadingLevel.TITLE }),
  ];
  if (spec.subtitle) {
    children.push(new Paragraph({ children: [new TextRun({ text: spec.subtitle, italics: true, color: "666666" })], spacing: { after: 240 } }));
  }
  for (const sec of spec.sections) {
    if (sec.heading) {
      children.push(new Paragraph({ text: sec.heading, heading: sec.level === 2 ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_1, spacing: { before: 240, after: 120 } }));
    }
    for (const p of sec.paragraphs || []) {
      children.push(new Paragraph({ text: p, spacing: { after: 140 } }));
    }
    for (const b of sec.bullets || []) {
      children.push(new Paragraph({ text: b, bullet: { level: 0 }, spacing: { after: 80 } }));
    }
    if (sec.table) {
      const rows = [
        new TableRow({
          children: sec.table.headers.map((h) => new TableCell({ width: { size: Math.floor(100 / Math.max(1, sec.table!.headers.length)), type: WidthType.PERCENTAGE }, children: [new Paragraph({ children: [new TextRun({ text: h, bold: true })] })] })),
        }),
        ...sec.table.rows.map((r) => new TableRow({
          children: r.map((c) => new TableCell({ children: [new Paragraph(String(c))] })),
        })),
      ];
      children.push(new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }));
    }
  }
  const doc = new Document({ sections: [{ children }] });
  const base64 = await Packer.toBase64String(doc);
  return { base64, size: Math.round((base64.length * 3) / 4) };
}
