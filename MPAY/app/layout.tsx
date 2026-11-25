import type { Metadata, Viewport } from 'next';
import './style.css';

export const metadata: Metadata = {
  title: 'MPAY | Global Money. Local Access.',
  description: 'A digital wallet sandbox for Vanuatu.',
  manifest: '/manifest.webmanifest',
};
export const viewport: Viewport = { themeColor: '#081E29' };

export default function Layout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
