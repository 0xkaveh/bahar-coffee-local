import type { Metadata } from "next";
import "@fontsource/vazirmatn/400.css";
import "@fontsource/vazirmatn/500.css";
import "@fontsource/vazirmatn/700.css";
import "./globals.css";
import "./invoice.css";
import "./polish.css";
import "./responsive.css";

export const metadata: Metadata = {
  title: "داشبورد قهوه بحار",
  description: "مدیریت مالی، فروش و انبار قهوه بحار",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="fa" dir="rtl"><body>{children}</body></html>;
}
