/* ϑbsidian brand mark: a faceted obsidian shard with a theta cut into it. */
export function logoMarkSvg(suffix = "a", size = 32): string {
  const b = `ob-body-${suffix}`, e = `ob-edge-${suffix}`, g = `ob-glow-${suffix}`, s = `ob-shade-${suffix}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" width="${size}" height="${size}" fill="none" aria-hidden="true">
  <defs>
    <linearGradient id="${b}" x1="7" y1="3" x2="33" y2="37" gradientUnits="userSpaceOnUse">
      <stop stop-color="#43435A"/><stop offset=".42" stop-color="#191922"/><stop offset="1" stop-color="#07070B"/>
    </linearGradient>
    <linearGradient id="${e}" x1="5" y1="5" x2="35" y2="35" gradientUnits="userSpaceOnUse">
      <stop stop-color="#D8CCFF"/><stop offset=".5" stop-color="#8B8BFF"/><stop offset="1" stop-color="#38E8F0"/>
    </linearGradient>
    <radialGradient id="${g}" cx="0" cy="0" r="1" gradientTransform="translate(14 10) rotate(48) scale(24)">
      <stop stop-color="#FFFFFF" stop-opacity=".34"/><stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="${s}" x1="20" y1="20" x2="20" y2="38" gradientUnits="userSpaceOnUse">
      <stop stop-color="#000000" stop-opacity="0"/><stop offset="1" stop-color="#000000" stop-opacity=".45"/>
    </linearGradient>
  </defs>
  <path d="M20 2.4 34.6 10.5v19L20 37.6 5.4 29.5v-19L20 2.4Z" fill="url(#${b})" stroke="url(#${e})" stroke-width="1.4" stroke-linejoin="round"/>
  <path d="M20 2.4 34.6 10.5 20 18.6 5.4 10.5 20 2.4Z" fill="url(#${g})"/>
  <path d="M20 2.4v35.2M5.4 10.5l29.2 19M34.6 10.5l-29.2 19" stroke="#FFFFFF" stroke-opacity=".075" stroke-width=".7"/>
  <path d="M20 18.6 34.6 10.5v19L20 37.6 5.4 29.5v-19L20 18.6Z" fill="url(#${s})"/>
  <ellipse cx="20" cy="20.6" rx="5.55" ry="7.15" stroke="#F5F4FF" stroke-opacity=".94" stroke-width="1.85"/>
  <path d="M14.65 20.1h10.7" stroke="#F5F4FF" stroke-opacity=".94" stroke-width="1.85" stroke-linecap="round"/>
</svg>`;
}
export const LOGO_MARK_SVG = logoMarkSvg("nav", 32);
