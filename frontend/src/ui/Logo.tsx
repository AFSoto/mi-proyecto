/** Cauce mark: a channel with water flowing through it (inline SVG, no assets). */
export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="9" fill="var(--brand-ink)" />
      <path d="M6 12c4-4 8 4 12 0s6-3 8-1" fill="none" stroke="var(--brand-accent)" strokeWidth="2.6" strokeLinecap="round" />
      <path d="M6 18c4-4 8 4 12 0s6-3 8-1" fill="none" stroke="var(--brand-accent-2)" strokeWidth="2.6" strokeLinecap="round" />
      <path d="M6 24c4-4 8 4 12 0s6-3 8-1" fill="none" stroke="#ffffff" strokeOpacity="0.55" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}

export function Brand({ href, size = 28 }: { href?: string; size?: number }) {
  const inner = (
    <>
      <LogoMark size={size} />
      <span className="brand-name">Cauce</span>
    </>
  );
  return href ? (
    <a className="brand" href={href} aria-label="Cauce, home">
      {inner}
    </a>
  ) : (
    <span className="brand">{inner}</span>
  );
}
