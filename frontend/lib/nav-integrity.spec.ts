import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NAV_GROUPS, NAV_ITEMS, ROUTE_ACCESS, enabledFeatures, isFeatureOn, isNavActive } from "./nav";
import { t } from "./i18n";
import { PERMISSION_LABELS } from "./permission-labels";

const ROOT = process.cwd();

function pageFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...pageFiles(full));
    else if (entry === "page.tsx") out.push(full);
  }
  return out;
}

function hrefToPage(href: string): string {
  const clean = href.split("?")[0].replace(/^\//, "");
  return path.join(ROOT, "app", clean, "page.tsx");
}

describe("navigation integrity", () => {
  it("has the approved variant A shape: 5 groups, 21 items shown by default", () => {
    expect(NAV_GROUPS).toHaveLength(5);
    expect(NAV_GROUPS.every((group) => group.headingKey)).toBe(true);
    const shown = NAV_ITEMS.filter((item) => isFeatureOn(item, enabledFeatures("")));
    expect(shown).toHaveLength(21);
    expect(NAV_ITEMS.filter((item) => item.feature).map((item) => item.href).sort()).toEqual(
      ["/app/hotel-matching", "/app/marketing", "/app/supplier-updates"],
    );
  });

  it("feature switch turns hidden sections back on", () => {
    const all = enabledFeatures("catalog-ops, marketing");
    expect(NAV_ITEMS.filter((item) => isFeatureOn(item, all))).toHaveLength(24);
    expect(enabledFeatures("unknown,marketing").has("marketing")).toBe(true);
    expect(enabledFeatures("unknown").size).toBe(0);
  });

  it("pages that left the menu keep their address and access rule", () => {
    for (const href of ["/app/finance/overview", "/app/my-status", "/app/help"]) {
      expect(NAV_ITEMS.some((item) => item.href === href), href).toBe(false);
      expect(ROUTE_ACCESS.some((rule) => rule.prefix === href), href).toBe(true);
    }
    const decision = NAV_ITEMS.find((item) => item.href === "/app/command-center")!;
    expect(isNavActive(decision, "/app/finance/overview")).toBe(true);
  });

  it("has no duplicate hrefs or label keys", () => {
    const hrefs = NAV_ITEMS.map((item) => item.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    const labels = NAV_ITEMS.map((item) => item.labelKey);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("every nav href points to a real, non-redirect page", () => {
    const allPages = new Set(pageFiles(path.join(ROOT, "app", "app")).map((file) => path.resolve(file)));
    for (const item of NAV_ITEMS) {
      const page = hrefToPage(item.href);
      expect(allPages.has(path.resolve(page)), `missing page for ${item.href}`).toBe(true);
      const source = readFileSync(page, "utf8");
      expect(source, `redirect stub used by nav: ${item.href}`).not.toMatch(/\bredirect\s*\(/);
    }
  });

  it("every label and group heading resolves in RU/AZ/EN", () => {
    for (const locale of ["ru", "az", "en"] as const) {
      for (const item of NAV_ITEMS) {
        expect(t(item.labelKey, locale), `${item.labelKey} @ ${locale}`).not.toBe(item.labelKey);
      }
      for (const group of NAV_GROUPS) {
        if (!group.headingKey) continue;
        expect(t(group.headingKey, locale), `${group.headingKey} @ ${locale}`).not.toBe(group.headingKey);
      }
    }
  });

  it("every permission is in the display catalog", () => {
    const codes = [...new Set(NAV_ITEMS.flatMap((item) => item.permissions ?? []))];
    for (const code of codes) {
      expect(PERMISSION_LABELS[code]?.ru, `missing label for ${code}`).toBeTruthy();
    }
  });

  it("every nav href has a route access rule", () => {
    for (const item of NAV_ITEMS) {
      const match = ROUTE_ACCESS.find(
        (rule) => item.href === rule.prefix || item.href.startsWith(`${rule.prefix}/`),
      );
      expect(match, `missing ROUTE_ACCESS for ${item.href}`).toBeTruthy();
    }
  });

  it("resolves exactly one active nav item for every nav href", () => {
    for (const item of NAV_ITEMS) {
      const active = NAV_ITEMS.filter((candidate) => isNavActive(candidate, item.href));
      expect(active, `ambiguous active item for ${item.href}: ${active.map((a) => a.href).join(",")}`).toHaveLength(1);
    }
  });
});
