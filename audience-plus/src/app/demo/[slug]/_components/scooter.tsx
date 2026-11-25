/** A stylised scooter, drawn in SVG so the demo site needs no image assets. */
export function Scooter({ hue, className, id, flip = false }: { hue: [string, string]; className?: string; id: string; flip?: boolean }) {
  const g = `sc-${id}`;
  return (
    <svg viewBox="0 0 520 320" className={className} role="img" aria-label="Electric scooter illustration" style={flip ? { transform: "scaleX(-1)" } : undefined}>
      <defs>
        <linearGradient id={`${g}-body`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={hue[0]} />
          <stop offset="1" stopColor={hue[1]} />
        </linearGradient>
        <linearGradient id={`${g}-shine`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity=".55" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <radialGradient id={`${g}-shadow`} cx=".5" cy=".5" r=".5">
          <stop offset="0" stopColor="#000" stopOpacity=".35" />
          <stop offset="1" stopColor="#000" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx="262" cy="292" rx="230" ry="18" fill={`url(#${g}-shadow)`} />
      {/* rear wheel */}
      <circle cx="120" cy="238" r="52" fill="#0b0b12" />
      <circle cx="120" cy="238" r="30" fill="#1f1f2e" stroke="#3a3a52" strokeWidth="4" />
      <circle cx="120" cy="238" r="9" fill={hue[0]} />
      {/* front wheel */}
      <circle cx="412" cy="238" r="52" fill="#0b0b12" />
      <circle cx="412" cy="238" r="30" fill="#1f1f2e" stroke="#3a3a52" strokeWidth="4" />
      <circle cx="412" cy="238" r="9" fill={hue[0]} />
      {/* fork + handlebar */}
      <path d="M412 238 L372 92" stroke="#2a2a3c" strokeWidth="14" strokeLinecap="round" />
      <path d="M346 70 L402 62" stroke="#15151f" strokeWidth="12" strokeLinecap="round" />
      <rect x="360" y="52" width="34" height="16" rx="6" fill={hue[1]} />
      {/* rear body */}
      <path d="M60 206 C60 150 110 128 172 128 L300 128 C318 128 326 140 322 156 L312 206 Z" fill={`url(#${g}-body)`} />
      <path d="M80 170 C96 146 130 138 172 138 L296 138" stroke={`url(#${g}-shine)`} strokeWidth="10" strokeLinecap="round" fill="none" />
      {/* floorboard */}
      <path d="M190 206 L318 206 L336 176 L208 176 Z" fill="#1a1a26" />
      {/* front apron */}
      <path d="M318 206 C340 190 352 150 366 96 L392 100 C386 150 372 202 346 222 L300 222 Z" fill={`url(#${g}-body)`} />
      {/* seat */}
      <path d="M118 124 C140 102 250 100 290 112 C300 116 298 128 286 128 L128 132 C116 132 110 130 118 124 Z" fill="#101018" />
      {/* headlight + tail */}
      <ellipse cx="384" cy="118" rx="10" ry="16" fill="#fefce8" />
      <path d="M58 176 L72 170 L72 190 L58 186 Z" fill="#f43f5e" />
    </svg>
  );
}
