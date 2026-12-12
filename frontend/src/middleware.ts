import { NextResponse, type NextRequest } from 'next/server';

const PROTECTED_ROUTES = ['/dashboard', '/profile', '/my-path', '/tools/'];
const AUTH_ROUTES = ['/login', '/register', '/reset-password'];
const SESSION_COOKIE = 'career_session';

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const token = request.cookies.get(SESSION_COOKIE)?.value;

  const isProtectedRoute = PROTECTED_ROUTES.some((route) => pathname.startsWith(route));
  const isOnboardingRoute = pathname.startsWith('/onboarding');
  const isAuthRoute = AUTH_ROUTES.some((route) => pathname.startsWith(route));

  // 1. Authenticated user visiting the root landing page -> /dashboard
  if (pathname === '/' && token) {
    return NextResponse.redirect(new URL('/dashboard', request.url));
  }

  // 2. Pass through non-restricted routes immediately
  if (!isProtectedRoute && !isOnboardingRoute && !isAuthRoute) {
    return NextResponse.next();
  }

  // 3. Unauthenticated user attempting to access protected or onboarding routes
  if (!token) {
    if (isProtectedRoute || isOnboardingRoute) {
      const loginUrl = new URL('/login', request.url);
      loginUrl.searchParams.set('from', pathname);
      return NextResponse.redirect(loginUrl);
    }
    return NextResponse.next();
  }

  // 4. Authenticated user attempting to access auth routes (login / register / reset-password)
  if (isAuthRoute) {
    if (request.nextUrl.searchParams.has('from')) {
      // Stale or invalid session was rejected by protected route; clear bad cookie and render login page
      const response = NextResponse.next();
      response.cookies.delete(SESSION_COOKIE);
      return response;
    }
    return NextResponse.redirect(new URL('/dashboard', request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/',
    '/dashboard/:path*',
    '/profile/:path*',
    '/my-path/:path*',
    '/tools/:path+',
    '/onboarding/:path*',
    '/login',
    '/register',
    '/reset-password',
  ],
};
