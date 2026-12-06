import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const sans = Inter({ subsets: ["latin"], variable: "--font-sans", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-mono", display: "swap" });

export const metadata: Metadata = {
  title: "Yardline | Factory Traffic Control",
  description: "Live factory junction monitoring and safe traffic controls.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body className="bg-[radial-gradient(900px_520px_at_6%_-12%,color-mix(in_srgb,var(--accent)_15%,transparent),transparent_62%),radial-gradient(760px_460px_at_104%_0%,color-mix(in_srgb,var(--green)_8%,transparent),transparent_60%)] bg-bg bg-fixed font-sans text-sm leading-normal text-fg antialiased tabular-nums">
        {children}
      </body>
    </html>
  );
}
