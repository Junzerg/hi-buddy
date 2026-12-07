import { BrandLogo } from './BrandLogo.tsx'
import { BRAND_NAME_PATH, BRAND_NAME_WIDTH } from './brand-artwork.ts'
import type { IconProps } from './icons/props.ts'

/** Display options for the product wordmark. */
export interface BrandWordmarkProps extends IconProps {
  /** Whether to include the leading H mark; defaults to true. */
  includeMark?: boolean | undefined
}

/**
 * Render the AIdeaBuddy wordmark.
 * @param props - Artwork height, optional class, and whether to include the mark.
 * @returns Decorative brand artwork.
 */
export function BrandWordmark({ size = 24, className, includeMark = true }: BrandWordmarkProps) {
  const nameOffset = includeMark ? 30 : 0
  const width = nameOffset + BRAND_NAME_WIDTH
  return (
    <svg width={(size * width) / 24} height={size} className={className} viewBox={`0 0 ${width} 24`}
      fill="none" aria-hidden="true">
      {includeMark && <BrandLogo size={24} />}
      <path d={BRAND_NAME_PATH} fill="currentColor" transform={`translate(${nameOffset} 0)`} />
    </svg>
  )
}
