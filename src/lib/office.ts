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

type Tok =
  | { t: "num"; v: number }
  | { t: "sheet"; v: string }
  | { t: "cell"; col: number; row: number }
  | { t: "func"; v: string }
  | { t: "op"; v: string };

function colIndex(letters: string): number {
  return letters.toUpperCase().split("").reduce((a, c) => a * 26 + c.charCodeAt(0) - 64, 0) - 1;
}

function parseCellToken(s: string): { col: number; row: number } | null {
  const m = s.match(/^\$?([A-Za-z]+)\$?(\d+)$/);
  if (!m) return null;
  const row = Number(m[2]) - 1;
  const col = colIndex(m[1]);
  if (row < 0 || col < 0) return null;
  return { col, row };
}

function tokenizeFormula(src: string): Tok[] | null {
  const toks: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if ("+-*/():,".includes(ch)) {
      toks.push({ t: "op", v: ch });
      i++;
      continue;
    }
    if (ch === "'") {
      const end = src.indexOf("'", i + 1);
      if (end < 0 || src[end + 1] !== "!") return null;
      toks.push({ t: "sheet", v: src.slice(i + 1, end).trim().toUpperCase() });
      i = end + 2;
      continue;
    }
    const numM = src.slice(i).match(/^(?:\d+\.\d+|\d+|\.\d+)/);
    if (numM) {
      toks.push({ t: "num", v: Number(numM[0]) });
      i += numM[0].length;
      continue;
    }
    const unquotedSheetM = src.slice(i).match(/^([A-Za-z_][A-Za-z0-9_.-]*)!/);
    if (unquotedSheetM) {
      toks.push({ t: "sheet", v: unquotedSheetM[1].trim().toUpperCase() });
      i += unquotedSheetM[0].length;
      continue;
    }
    const idM = src.slice(i).match(/^\$?[A-Za-z]+\$?\d+|^[A-Za-z_][A-Za-z0-9_]*/);
    if (idM) {
      const word = idM[0];
      const next = src[i + word.length];
      if (next === "(") {
        toks.push({ t: "func", v: word.toUpperCase() });
      } else {
        const cell = parseCellToken(word);
        if (!cell) return null;
        toks.push({ t: "cell", col: cell.col, row: cell.row });
      }
      i += word.length;
      continue;
    }
    return null;
  }
  return toks;
}

function evalSimpleFormula(
  formula: string,
  curSheetKey: string,
  sheetMap: Map<string, unknown[][]>,
  visiting: Set<string>,
  cache: Map<string, number | undefined>
): number | undefined {
  const toks = tokenizeFormula(formula);
  if (!toks || !toks.length) return undefined;
  let pos = 0;

  const peek = () => toks[pos];
  const take = () => toks[pos++];
  const isOp = (v: string, idx = pos): boolean => {
    const t = toks[idx];
    return t?.t === "op" && t.v === v;
  };
  const takeOp = (): string => (take() as { t: "op"; v: string }).v;

  const evalCell = (sheetKey: string, row: number, col: number): number | undefined => {
    const k = `${sheetKey}!${row}:${col}`;
    if (cache.has(k)) return cache.get(k);
    if (visiting.has(k)) return undefined; // break circular formula references safely
    visiting.add(k);
    let val: number | undefined;
    try {
      const aoa = sheetMap.get(sheetKey);
      const raw = aoa?.[row]?.[col];
      if (typeof raw === "number" && Number.isFinite(raw)) val = raw;
      else if (typeof raw === "string" && raw.startsWith("=")) {
        val = evalSimpleFormula(raw.slice(1), sheetKey, sheetMap, visiting, cache);
      } else if (typeof raw === "string" && /^-?\d+(?:\.\d+)?$/.test(raw.trim())) {
        val = Number(raw.trim());
      }
    } finally {
      visiting.delete(k);
    }
    cache.set(k, val);
    return val;
  };

  const collectRange = (sheetKey: string, a: { col: number; row: number }, b: { col: number; row: number }): number[] => {
    const r1 = Math.min(a.row, b.row), r2 = Math.max(a.row, b.row);
    const c1 = Math.min(a.col, b.col), c2 = Math.max(a.col, b.col);
    const vals: number[] = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const v = evalCell(sheetKey, r, c);
        if (v !== undefined && Number.isFinite(v)) vals.push(v);
      }
    }
    return vals;
  };

  const parseExpr = (): number | undefined => {
    let left = parseTerm();
    if (left === undefined) return undefined;
    while (isOp("+") || isOp("-")) {
      const op = takeOp();
      const right = parseTerm();
      if (right === undefined) return undefined;
      left = op === "+" ? left + right : left - right;
    }
    return left;
  };

  const parseTerm = (): number | undefined => {
    let left = parseFactor();
    if (left === undefined) return undefined;
    while (isOp("*") || isOp("/")) {
      const op = takeOp();
      const right = parseFactor();
      if (right === undefined) return undefined;
      if (op === "/") {
        if (right === 0) return undefined;
        left = left / right;
      } else {
        left = left * right;
      }
    }
    return left;
  };

  const parseFactor = (): number | undefined => {
    const p = peek();
    if (p?.t === "op" && (p.v === "+" || p.v === "-")) {
      take();
      const v = parseFactor();
      return v === undefined ? undefined : p.v === "-" ? -v : v;
    }
    return parsePrimary();
  };

  const parsePrimary = (): number | undefined => {
    const p = peek();
    if (!p) return undefined;
    if (p.t === "num") { take(); return p.v; }
    if (p.t === "op" && p.v === "(") {
      take();
      const v = parseExpr();
      if (!isOp(")")) return undefined;
      take();
      return v;
    }
    if (p.t === "sheet") {
      const sheetTok = take() as { t: "sheet"; v: string };
      const c = peek();
      if (c?.t !== "cell") return undefined;
      take();
      return evalCell(sheetTok.v, c.row, c.col);
    }
    if (p.t === "cell") {
      take();
      return evalCell(curSheetKey, p.row, p.col);
    }
    if (p.t === "func") {
      const fn = (take() as { t: "func"; v: string }).v;
      if (!isOp("(")) return undefined;
      take();
      const args: number[] = [];
      if (!isOp(")")) {
        while (true) {
          // Check for range argument: [Sheet!]Cell:Cell
          const saved = pos;
          let targetSheet = curSheetKey;
          if (peek()?.t === "sheet") {
            targetSheet = (take() as { t: "sheet"; v: string }).v;
          }
          const c1 = peek();
          if (c1?.t === "cell" && isOp(":", pos + 1)) {
            take(); // c1
            take(); // :
            const c2 = peek();
            if (c2?.t !== "cell") return undefined;
            take();
            args.push(...collectRange(targetSheet, c1, c2));
          } else {
            pos = saved;
            const v = parseExpr();
            if (v !== undefined && Number.isFinite(v)) args.push(v);
          }
          if (isOp(",")) { take(); continue; }
          break;
        }
      }
      if (!isOp(")")) return undefined;
      take();
      if (fn === "SUM") return args.reduce((a, b) => a + b, 0);
      if (fn === "COUNT") return args.length;
      if (fn === "AVERAGE") return args.length ? args.reduce((a, b) => a + b, 0) / args.length : undefined;
      if (fn === "MIN") return args.length ? Math.min(...args) : undefined;
      if (fn === "MAX") return args.length ? Math.max(...args) : undefined;
      return undefined;
    }
    return undefined;
  };

  const out = parseExpr();
  if (pos !== toks.length) return undefined;
  return out !== undefined && Number.isFinite(out) ? out : undefined;
}

export function buildXlsxBase64(sheets: SheetSpec[]): { base64: string; size: number; summary: string } {
  const wb = XLSX.utils.book_new();
  const sheetMap = new Map<string, unknown[][]>();
  const normalized = sheets.map((s, idx) => {
    const name = (s.name || `Sheet${idx + 1}`).slice(0, 31);
    const aoa: unknown[][] = [s.headers, ...s.rows];
    sheetMap.set(name.toUpperCase(), aoa);
    if (s.name) sheetMap.set(s.name.trim().toUpperCase(), aoa);
    return { s, name, aoa };
  });
  const cache = new Map<string, number | undefined>();

  for (const { s, name, aoa } of normalized) {
    const sheetKey = name.toUpperCase();
    const ws = XLSX.utils.aoa_to_sheet([]);
    aoa.forEach((row, rIdx) => {
      row.forEach((val, cIdx) => {
        const ref = XLSX.utils.encode_cell({ r: rIdx, c: cIdx });
        if (typeof val === "string" && val.startsWith("=")) {
          const v = evalSimpleFormula(val.slice(1), sheetKey, sheetMap, new Set(), cache);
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
    XLSX.utils.book_append_sheet(wb, ws, name);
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
