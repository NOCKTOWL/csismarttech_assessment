import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Yardline | Factory Traffic Control",
  description: "Live factory junction monitoring and safe traffic controls.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
