/* ϑbsidian brand mark: cleaved negative-space obsidian crystal aperture (no outer box, theme-adaptive). */
export function logoMarkSvg(_suffix = "a", size = 32): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="${size}" height="${size}" fill="none" aria-hidden="true">
  <path d="M16 2.5 26 9.5v5.1l-4.4-1.3V11.2L16 7.4l-5.6 3.8v7.1L6 20.6V9.5L16 2.5Z" fill="currentColor" fill-opacity=".95"/>
  <path d="M16 29.5 6 22.5v-1.2l4.4-2.2v1.7L16 24.6l5.6-3.8v-4.2l4.4-1.3v7.2L16 29.5Z" fill="currentColor" fill-opacity=".55"/>
  <path d="M11.6 15.6 20.4 13.4v2.9L11.6 18.5Z" fill="currentColor" fill-opacity=".88"/>
</svg>
`;
}

export const LOGO_MARK_SVG = logoMarkSvg("nav", 32);
