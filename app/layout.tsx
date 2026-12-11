import "./globals.css";
import type { ReactNode } from "react";

export const metadata = {
  title: "Seoul Commute Home Finder",
  description: "Find homes in Seoul you can reach from your workplace in X minutes, with prices and commute by every mode.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
