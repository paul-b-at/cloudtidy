import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import type { ReactNode } from 'react';
import { SmoothScroll } from '@/components/smooth-scroll';
import './globals.css';

const inter = localFont({
  src: '../node_modules/@fontsource-variable/inter/files/inter-latin-opsz-normal.woff2',
  weight: '100 900',
  variable: '--font-inter',
});

const title = 'cloudtidy: sorts your documents, on your Mac',
  description =
    'Drop invoices, contracts, bank statements, lecture notes and photos into one folder of iCloud Drive. cloudtidy reads them on your Mac and sorts them. Free and open source.';

export const metadata: Metadata = {
  metadataBase: new URL(process.env.SITE_URL ?? 'http://localhost:3200'),
  title,
  description,
  openGraph: { type: 'website', title, description },
  twitter: { card: 'summary_large_image', title, description },
};

export const viewport: Viewport = {
  colorScheme: 'light dark',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#fff' },
    { media: '(prefers-color-scheme: dark)', color: '#0b0b0d' },
  ],
};

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body>
        <SmoothScroll />
        {children}
      </body>
    </html>
  );
}
