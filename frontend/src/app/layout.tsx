import type { Metadata } from 'next';
import { Inter, Outfit } from 'next/font/google';
import './globals.css';
import { AuthProvider } from '@/lib/AuthContext';

const inter = Inter({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-inter',
  display: 'swap',
});

const outfit = Outfit({
  subsets: ['latin'],
  weight: ['600', '700', '800'],
  variable: '--font-outfit',
  display: 'swap',
});

const siteUrl =
  process.env.NEXT_PUBLIC_APP_URL ||
  (process.env.NODE_ENV === 'production' ? 'https://contunity.com' : 'http://localhost:3000');

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: "CONTUNITY.COM | What's Next For Your Career?",
    template: '%s | CONTUNITY.COM',
  },
  description: 'The unified career platform helping students, graduates, and professionals discover, prepare, and thrive in their dream careers.',
  keywords: ['Career Growth', 'Mentorship', 'Skills', 'Job Readiness', 'Professional Development', 'CONTUNITY.COM'],
  alternates: {
    canonical: '/',
  },
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: siteUrl,
    siteName: 'CONTUNITY.COM',
    title: "CONTUNITY.COM | What's Next For Your Career?",
    description: 'The unified career platform helping students, graduates, and professionals discover, prepare, and thrive in their dream careers.',
  },
  twitter: {
    card: 'summary_large_image',
    title: "CONTUNITY.COM | What's Next For Your Career?",
    description: 'The unified career platform helping students, graduates, and professionals discover, prepare, and thrive in their dream careers.',
  },
  icons: {
    icon: '/icon.svg',
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`scroll-smooth ${inter.variable} ${outfit.variable}`} suppressHydrationWarning>
      <body suppressHydrationWarning className="bg-[#F7F8FC] text-slate-900 antialiased min-h-screen flex flex-col selection:bg-brand-indigo/20 selection:text-brand-indigo font-sans">
        <AuthProvider>
          {children}
        </AuthProvider>
      </body>
    </html>
  );
}
