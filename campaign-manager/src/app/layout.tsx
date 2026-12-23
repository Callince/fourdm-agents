import type { Metadata, Viewport } from "next";
import { Providers } from "@/components/providers";
// Fonts are bundled (fonts.css), not fetched from Google Fonts at build time — a failed download used to fail the build.
import "./fonts.css";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Campaign Manager", template: "%s · Campaign Manager" },
  description: "Agentic performance campaign planning: brief, connect, build, and watch the funnel fill.",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f6fb" },
    { media: "(prefers-color-scheme: dark)", color: "#07070e" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className="h-full antialiased">
      <body className="min-h-full">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
