import type { Metadata } from "next";
import "@fontsource-variable/inter";
import "./globals.css";
import { LocaleProvider } from "@/lib/i18n";
import DateInputFormat from "@/components/DateInputFormat";

// Inter ships inside the app (@fontsource-variable/inter), so the build never
// needs fonts.gstatic.com and every computer shows the same letters.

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
