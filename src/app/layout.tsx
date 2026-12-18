import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Little Photo Club | Photo Boarding Pass",
  description: "Take two snapshots and print a little memory to take with you.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
