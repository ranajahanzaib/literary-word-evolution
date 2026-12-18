import type { Metadata } from "next";
import Script from "next/script";
import CommandPalette from "./CommandPalette";
import QueryProvider from "./QueryProvider";
import "./globals.css";

export const metadata: Metadata = {
  title: "Lexicon Atlas — Every word has a history",
  description:
    "Explore corpus-observed frequency and historical passages from PG-19.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <body>
        <a className="skip-link" href="#top">
          Skip to main content
        </a>
        <Script id="atlas-preferences" strategy="beforeInteractive">
          {`try { const savedTheme = localStorage.getItem("lexicon-atlas-theme"); if (savedTheme === "light" || savedTheme === "dark") document.documentElement.dataset.theme = savedTheme; if (localStorage.getItem("lexicon-atlas-reduced-motion") === "true") document.documentElement.dataset.reducedMotion = "true"; } catch {}`}
        </Script>
        <QueryProvider>
          {children}
          <CommandPalette />
        </QueryProvider>
      </body>
    </html>
  );
}
