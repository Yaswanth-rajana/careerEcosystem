import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  const siteUrl = (
    process.env.NEXT_PUBLIC_APP_URL ||
    (process.env.NODE_ENV === 'production' ? 'https://contunity.com' : 'http://localhost:3000')
  ).replace(/\/+$/, '');

  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/', '/jobs', '/careers', '/mentors', '/employers'],
        disallow: ['/api/', '/onboarding', '/dashboard', '/reset-password', '/forgot-password'],
      },
    ],
    sitemap: `${siteUrl}/sitemap.xml`,
  };
}
