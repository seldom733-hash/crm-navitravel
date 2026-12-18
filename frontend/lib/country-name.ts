/** Shows an ISO-3166 alpha-2 code (e.g. "IT") as a localized country name; other values pass through. */
export function countryName(value: string | null | undefined, locale: string): string {
  const raw = (value ?? "").trim();
  if (!raw) return "—";
  if (!/^[A-Z]{2}$/.test(raw)) return raw;
  try {
    const lang = locale === "az" ? "az" : locale === "en" ? "en" : "ru";
    return new Intl.DisplayNames([lang], { type: "region" }).of(raw) ?? raw;
  } catch {
    return raw;
  }
}
