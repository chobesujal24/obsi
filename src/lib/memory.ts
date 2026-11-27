/* Notebook-style cross-chat memory (MEMORY.md + topic markdown files), matching the original ϑbsidian model. */

export interface MemoryFile {
  name: string;
  content: string;
  updated: number;
}

export interface MemoryNotebook {
  main: string;
  files: MemoryFile[];
}

export const emptyMemory = (): MemoryNotebook => ({ main: "", files: [] });

/** Accepts either the new MemoryNotebook shape or legacy string[] and normalises it. */
export function normaliseMemory(raw: unknown): MemoryNotebook {
  if (!raw) return emptyMemory();
  if (Array.isArray(raw)) {
    const items = raw.map((x) => String(x || "").trim()).filter(Boolean);
    return items.length ? { main: items.map((x) => `- ${x}`).join("\n"), files: [] } : emptyMemory();
  }
  if (typeof raw === "object") {
    const o = raw as Partial<MemoryNotebook>;
    return {
      main: typeof o.main === "string" ? o.main : "",
      files: Array.isArray(o.files)
        ? o.files.filter((f) => f && typeof f.name === "string" && typeof f.content === "string")
        : [],
    };
  }
  return emptyMemory();
}

export function cleanMemName(file?: string): string {
  const n = (file || "MEMORY.md").trim().replace(/^\/+/, "").replace(/[^a-zA-Z0-9._-]/g, "_");
  if (!n || /^memory(\.md)?$/i.test(n)) return "MEMORY.md";
  return n.endsWith(".md") ? n : `${n}.md`;
}

export function isMainMem(name: string): boolean {
  return name.toUpperCase() === "MEMORY.MD";
}

export function readMemoryText(nb: MemoryNotebook, file?: string): string {
  if (!file) {
    const parts: string[] = [];
    if (nb.main.trim()) parts.push(`# MEMORY.md\n\n${nb.main.trim()}`);
    if (nb.files.length) {
      parts.push(
        `## Topic files (${nb.files.length})\n` +
          nb.files.map((f) => `- ${f.name} (${f.content.length} chars)`).join("\n")
      );
    }
    return parts.join("\n\n") || "(Memory is empty.)";
  }
  const name = cleanMemName(file);
  if (isMainMem(name)) return nb.main.trim() || "(MEMORY.md is empty.)";
  const found = nb.files.find((f) => f.name.toLowerCase() === name.toLowerCase());
  return found ? found.content : `No memory file named ${name}.`;
}

export function writeMemoryEntry(
  nb: MemoryNotebook,
  opts: { file?: string; content: string; old_text?: string; append?: boolean }
): { next: MemoryNotebook; file: string; mode: "edited" | "saved"; error?: string } {
  const file = cleanMemName(opts.file);
  const content = opts.content.trim();
  const prevText = isMainMem(file)
    ? nb.main
    : nb.files.find((f) => f.name.toLowerCase() === file.toLowerCase())?.content || "";

  let nextText = "";
  let mode: "edited" | "saved" = "saved";

  if (opts.old_text) {
    if (!prevText.includes(opts.old_text)) {
      return { next: nb, file, mode: "edited", error: `Could not find the text to replace in ${file}.` };
    }
    nextText = prevText.replace(opts.old_text, content);
    mode = "edited";
  } else if (opts.append !== false && prevText.trim()) {
    // Avoid exact duplicate lines/blocks when appending
    const norm = content.replace(/^[-*]\s*/, "").trim();
    const lines = prevText.split("\n").map((l) => l.replace(/^[-*]\s*/, "").trim().toLowerCase());
    if (lines.includes(norm.toLowerCase())) {
      nextText = prevText;
    } else {
      nextText = `${prevText.trimEnd()}\n${content.startsWith("#") || content.startsWith("-") ? content : `- ${content}`}`;
    }
    mode = "edited";
  } else {
    nextText = isMainMem(file) && !content.startsWith("#") && !content.startsWith("-") && !content.includes("\n")
      ? `- ${content}`
      : content;
    mode = prevText.trim() ? "edited" : "saved";
  }

  if (isMainMem(file)) {
    return { next: { ...nb, main: nextText }, file, mode };
  }
  const rest = nb.files.filter((f) => f.name.toLowerCase() !== file.toLowerCase());
  return { next: { ...nb, files: [...rest, { name: file, content: nextText, updated: Date.now() }] }, file, mode };
}

export function deleteMemoryEntry(
  nb: MemoryNotebook,
  opts: { file?: string; match?: string }
): { next: MemoryNotebook; file: string; summary: string } {
  const file = cleanMemName(opts.file);
  if (opts.match) {
    const q = opts.match.toLowerCase();
    const filterLines = (t: string) =>
      t
        .split("\n")
        .filter((l) => !l.toLowerCase().includes(q))
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    if (isMainMem(file)) {
      return { next: { ...nb, main: filterLines(nb.main) }, file, summary: `Removed notes matching “${opts.match}” from MEMORY.md.` };
    }
    const target = nb.files.find((f) => f.name.toLowerCase() === file.toLowerCase());
    if (!target) return { next: nb, file, summary: `No memory file named ${file}.` };
    const updated = filterLines(target.content);
    const files = updated
      ? nb.files.map((f) => (f.name === target.name ? { ...f, content: updated, updated: Date.now() } : f))
      : nb.files.filter((f) => f.name !== target.name);
    return { next: { ...nb, files }, file: target.name, summary: `Updated ${target.name}.` };
  }
  if (isMainMem(file)) {
    return { next: { ...nb, main: "" }, file, summary: "Cleared MEMORY.md." };
  }
  return {
    next: { ...nb, files: nb.files.filter((f) => f.name.toLowerCase() !== file.toLowerCase()) },
    file,
    summary: `Deleted ${file}.`,
  };
}

export function searchMemoryNotebook(nb: MemoryNotebook, query: string): string {
  const q = query.trim().toLowerCase();
  if (!q) return readMemoryText(nb);
  const terms = q.split(/\s+/).filter(Boolean);
  const hits: string[] = [];
  const scan = (name: string, text: string) => {
    const lines = text.split("\n").filter((l) => terms.some((t) => l.toLowerCase().includes(t)));
    if (lines.length) hits.push(`### ${name}\n${lines.map((l) => (l.startsWith("-") ? l : `- ${l}`)).join("\n")}`);
  };
  if (nb.main.trim()) scan("MEMORY.md", nb.main);
  for (const f of nb.files) scan(f.name, f.content);
  return hits.length ? hits.join("\n\n") : `No memory entries matched “${query}”.`;
}
