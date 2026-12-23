import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { Providers } from "@/components/providers";
import "./globals.css";

// The three typefaces are kept in the app (src/app/fonts) so a build never depends on a font download.
const display = localFont({ src: "./fonts/bricolage-grotesque-latin.woff2", variable: "--font-display-face", weight: "500 800", display: "swap" });
const body = localFont({ src: "./fonts/mona-sans-latin.woff2", variable: "--font-body", weight: "200 900", display: "swap" });
const mono = localFont({ src: "./fonts/geist-mono-latin.woff2", variable: "--font-mono-face", weight: "100 900", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Performance Audit Manager", template: "%s · Performance Audit Manager" },
  description: "A brand's full performance audit end to end: brief, connect, an eleven-stage pipeline with gates, campaign forensics, audience and funnel, competitors, and the next campaign plan.",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f6fb" },
    { media: "(prefers-color-scheme: dark)", color: "#07070e" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={`${display.variable} ${body.variable} ${mono.variable} h-full antialiased`}>
      <body className="min-h-full">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
