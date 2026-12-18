import type { Metadata } from "next";
import "./globals.css";
import { LocaleProvider } from "@/lib/i18n";
import DateInputFormat from "@/components/DateInputFormat";

// Build environments without access to fonts.gstatic.com must not fail.
// The display/body stacks are declared in globals.css and fall back to the
// system fonts when Manrope/Playfair are not installed.

export const metadata: Metadata = {
  title: "Navitravel CRM",
  description: "Navitravel CRM — внутренняя система турагентства для сотрудников.",
};

/**
 * Root layout without an internal shell:
 *   /      → redirect into the workspace (anonymous → /login)
 *   /app/* → internal app shell (auth/RBAC)
 *   /login → staff sign-in
 */
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="az">
      <body>
        <LocaleProvider>{children}</LocaleProvider>
        <DateInputFormat />
      </body>
    </html>
  );
}
