/**
 * Brand name shown in the sidebar and page headers.
 *
 * It used to be read from the storefront page constructor; the CRM has no
 * storefront, so the brand is fixed here.
 */
export const BRAND_NAME = "Navitravel";

interface BrandingData {
  brandName: string;
  logo: null;
}

const BRANDING: BrandingData = { brandName: BRAND_NAME, logo: null };

/** Kept as a hook so the callers stay unchanged. */
export function useGlobalBranding(): BrandingData & { loading: boolean } {
  return { ...BRANDING, loading: false };
}
