// The Codebit glyph, without the tile of the app icon, in the text color.
// scripts/icon.mjs draws the same one on the same 256 px canvas.
export function CodebitMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="50 50 156 156" aria-hidden>
      <path
        d="M161 68 92 112v32l69 44"
        fill="none"
        stroke="currentColor"
        strokeWidth={31}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="150" y="113" width="30" height="30" rx="6" fill="currentColor" />
    </svg>
  );
}
