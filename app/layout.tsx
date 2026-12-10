import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const siteUrl = "https://vantage-sage-mu.vercel.app";
const title = "Vantage: live Earth tracker";
const description =
  "A live 3D globe of every active satellite (about 16,900), about 5,500 aircraft and the past day's earthquakes. It spots emergencies and satellite passes.";
const previewImage = {
  url: "/og.png",
  width: 1200,
  height: 630,
  alt: "Vantage: a 3D globe covered in satellite and aircraft dots, with live counts on the left and a feed of spotted events on the right.",
};

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title,
  description,
  openGraph: {
    title,
    description,
    url: siteUrl,
    siteName: "Vantage",
    type: "website",
    images: [previewImage],
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
    images: [previewImage],
  },
};

export const viewport: Viewport = {
  themeColor: "#04060a",
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} dark h-full antialiased`}>
      <body className="h-full">{children}</body>
    </html>
  );
}
