/* Built-in agent skills / capabilities, loaded on demand via `load_capability` and `read_skill_file`. */

export interface Skill {
  name: string;
  summary: string;
  instructions: string;
  files?: Record<string, string>;
}

export const SKILLS: Skill[] = [
  {
    name: "pptx",
    summary: "Story-first PowerPoint (.pptx) decks with takeaway titles, varied layouts and speaker notes.",
    instructions: `# Presentation Skill (\`pptx\`)

Use \`create_presentation\` to deliver a real, editable \`.pptx\` file.

## Craft rules
1. **Takeaway titles, not labels**: write *"Retention doubled after onboarding changes"* instead of *"Retention metrics"*.
2. **One idea per slide**: keep bullets concise (<= 12 words each, max 4 bullets per slide).
3. **Vary layouts**: alternate between title/closing dark slides, big-stat callouts (\`stat: { value, label }\`), and structured bullet slides.
4. **Speaker notes**: add concise talking points in \`notes\` on content slides without repeating the bullets verbatim.
5. **Check overflow**: keep titles under ~65 characters so text never wraps clumsily.`,
    files: {
      "references/layouts.md": `# Slide layout patterns

- **Cover / Outro**: \`dark: true\`, short title + 1-line subtitle.
- **Big Number**: \`stat: { value: "$4.2B", label: "..." }\` + takeaway \`title\`.
- **Argument**: takeaway \`title\`, optional \`subtitle\`, 3–4 crisp \`bullets\`.
- **Comparison**: frame bullets as contrasting pairs (\`Before → After\`).`,
    },
  },
  {
    name: "xlsx",
    summary: "Analyst-grade Excel (.xlsx) workbooks with separated inputs, live formulas and zero hard-coded totals.",
    instructions: `# Spreadsheet Skill (\`xlsx\`)

Use \`create_spreadsheet\` to build real multi-sheet \`.xlsx\` files.

## Rules
1. **Separate Assumptions from Calculations**: put editable inputs on an \`Assumptions\` or \`Inputs\` tab and reference them from model sheets.
2. **Never hard-code calculated totals**: prefix formulas with \`=\` (e.g. \`=SUM(B2:B8)\`, \`=AVERAGE(C2:C10)\`, \`=B2*(1+$B$2)\`).
3. **No formula errors**: double-check row/column letters (remember row 1 is the header row!).
4. **Include a summary row/column**: end financial or budget tables with a clear \`Total\` row.`,
    files: {
      "references/formulas.md": `# Supported formula conventions

- Row 1 is always headers; data starts at row 2 (\`B2\`).
- Column totals in row N over 7 rows: \`=SUM(B2:B8)\`.
- Row totals across Jan–Jun (B..G): \`=SUM(B2:G2)\`.
- Cross-sheet references: \`='Monthly Budget'!B9\`.`,
    },
  },
  {
    name: "docx",
    summary: "Editorial Word (.docx) documents with clear prose, proper heading hierarchy and structured tables.",
    instructions: `# Document Writer Skill (\`docx\`)

Use \`create_document\` to produce a real \`.docx\` file.

## Craft rules
1. **Specific, human prose**: cut AI filler (*"In today's fast-paced landscape"*, *"delve into"*). Lead with facts and decisions.
2. **Clear hierarchy**: start with a concise Executive Summary, then H1/H2 sections, short paragraphs, scannable bullet lists, and structured tables for schedules or metrics.
3. **Deliverable-ready**: include title, date/context subtitle, and concrete next steps.`,
  },
  {
    name: "frontend",
    summary: "Deliberately designed single-file websites, apps and interactive tools with live HTML preview.",
    instructions: `# Frontend & Website Builder Skill (\`frontend\`)

Use \`write_file\` with a complete, self-contained \`index.html\` (inline CSS + JS) so it opens immediately in the live preview.

## Craft rules
1. **Intentional design**: pick a cohesive palette (high contrast, 1 primary accent, warm or dark surface), clear typographic hierarchy, and generous spacing.
2. **Responsive down to 375px**: use \`clamp()\`, CSS Grid \`auto-fit\`, and clean mobile wrapping without horizontal overflow.
3. **Zero broken interactions**: wire all controls (buttons, tabs, localStorage persistence, audio/canvas) and verify JS syntax with \`run_javascript\`.`,
  },
  {
    name: "data-analysis",
    summary: "Statistical analysis in Python (Pyodide: pandas, numpy, scipy, matplotlib) with labelled charts.",
    instructions: `# Data Analysis Skill (\`data-analysis\`)

Use \`run_python\` to inspect attached CSV/Excel/JSON data with real code — never guess numbers.

## Rules
1. **Verify workspace filenames first** or read attached files directly from the current working directory.
2. **Save plots to PNG**: configure \`matplotlib.use('Agg')\` and \`plt.savefig('chart.png', dpi=150, bbox_inches='tight')\` — any \`.png\` written to \`/workspace\` appears automatically in the chat and files panel.
3. **Numbers first, limits plain**: report sample size, missing values, effect sizes/CIs alongside any p-values.`,
  },
  {
    name: "image-svg",
    summary: "Art-directed FLUX image generation and crisp hand-authored animated SVGs.",
    instructions: `# Image & SVG Skill (\`image-svg\`)

- **Photos, illustrations, posters**: call \`generate_image\` with a detailed art-directed prompt (subject, framing, lighting, palette, texture, exact quoted text if any).
- **Icons, logos, diagrams, animated scenes**: write a clean \`.svg\` via \`write_file\` with explicit \`viewBox\`, crisp geometry, and optional SMIL \`<animate>\` / \`<animateTransform>\`.`,
    files: {
      "references/svg-patterns.md": `# SVG tips

- Always set \`xmlns="http://www.w3.org/2000/svg"\` and explicit \`viewBox="0 0 W H"\`.
- Group moving parts in \`<g>\` with \`<animateTransform>\` for smooth motion.`,
    },
  },
  {
    name: "theme-studio",
    summary: "Restyle the entire ϑbsidian app using CSS design tokens and Google Fonts.",
    instructions: `# Theme Studio Skill (\`theme-studio\`)

Use \`create_theme\` (or \`theme_edit\` to tweak an active custom theme) with a complete, legible token set layered over Minimalist.

Read \`theme-studio/THEMES.md\` with \`read_skill_file\` if you need the full token reference.`,
    files: {
      "THEMES.md": `# ϑbsidian Theme Tokens

## Essential tokens
- \`--bg\`, \`--bg-2\`, \`--bg-rgb\` (\`r, g, b\` triplet)
- \`--panel\` (translucent rgba), \`--panel-rgb\`, \`--panel-solid\`
- \`--sidebar-bg\`, \`--appbar-bg\`, \`--input-bg\`, \`--code-bg\`
- \`--stroke-rgb\` (\`255, 255, 255\` for dark UIs; \`20, 20, 25\` for light UIs)
- \`--text\`, \`--text-strong\`, \`--muted\`
- \`--accent\`, \`--accent-rgb\`, \`--accent-2\`, \`--accent-2-rgb\`
- \`--bubble-user\`, \`--bubble-user-text\`
- \`--radius\`, \`--font\`, \`--display\`, \`--mono\`
- \`--bg-gradient\`, \`--bg-image\`, \`--bg-overlay\``,
    },
  },
];

export function findSkill(name: string): Skill | undefined {
  const n = name.trim().toLowerCase();
  return SKILLS.find((s) => s.name === n) || SKILLS.find((s) => s.name.includes(n) || s.summary.toLowerCase().includes(n));
}

export function skillCatalogLine(): string {
  return SKILLS.map((s) => `- ${s.name}: ${s.summary}`).join("\n");
}
