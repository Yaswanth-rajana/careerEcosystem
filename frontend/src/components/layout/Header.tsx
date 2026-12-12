'use client';

import React, { useRef, useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Button } from '@/components/design-system/Button';
import { Badge } from '@/components/design-system/Badge';
import { Menu, X, Compass, ArrowRight, User, LogOut, LayoutDashboard, ChevronDown, ChevronRight, Calendar } from 'lucide-react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { PillNav, type PillNavItem } from './PillNav';
import { useAuth } from '@/lib/AuthContext';
import { type AuthUser } from '@/lib/auth';
import {
  getSavedTargetRoles,
  setSavedTargetRole,
  findCareerSlugByTitle,
  getSavedRoleBySlug,
  type SavedRoleItem,
} from '@/lib/careers/saved-roles';

export type HeaderUser = Pick<AuthUser, 'id' | 'name' | 'email'> &
  Partial<Pick<AuthUser, 'role' | 'isOnboarded' | 'avatarUrl'>>;

export interface HeaderProps {
  user?: HeaderUser | null;
  targetRole?: string | null;
  onLogout?: () => void;
  hideJobsNav?: boolean;
}

export const Header: React.FC<HeaderProps> = ({
  user: initialUser,
  targetRole,
  onLogout,
  hideJobsNav,
}) => {
  const pathname = usePathname();
  const router = useRouter();
  const { user: contextUser, isLoading, logout: contextLogout } = useAuth();

  const currentUser = initialUser !== undefined ? initialUser : contextUser;

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [userDropdownOpen, setUserDropdownOpen] = useState(false);
  const [savedRoles, setSavedRoles] = useState<SavedRoleItem[]>([]);
  const shouldReduceMotion = useReducedMotion();
  const dropdownRef = useRef<HTMLDivElement | null>(null);


  // Close dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setUserDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Listen to target roles changes and sync provided targetRole if logged in
  useEffect(() => {
    const updateSavedRoles = () => {
      if (!currentUser) {
        setSavedRoles([]);
        return;
      }
      const currentSaved = getSavedTargetRoles();
      setSavedRoles(currentSaved);
    };

    updateSavedRoles();

    // If logged in, a targetRole is provided, and no local saved roles exist (and user hasn't explicitly cleared them)
    if (currentUser && targetRole) {
      const currentSaved = getSavedTargetRoles();
      const isUserExplicitlyCleared =
        typeof window !== 'undefined' &&
        localStorage.getItem('pathway_user_explicitly_cleared_roles') === 'true';

      if (currentSaved.length === 0 && !isUserExplicitlyCleared) {
        const matchedSlug = findCareerSlugByTitle(targetRole);
        if (matchedSlug) {
          const roleItem = getSavedRoleBySlug(matchedSlug);
          if (roleItem) {
            const updated = setSavedTargetRole({
              slug: roleItem.slug,
              title: roleItem.title,
              category: roleItem.category,
            });
            setSavedRoles(updated);
          }
        }
      }
    }

    window.addEventListener('pathway_selected_roles_changed', updateSavedRoles);
    window.addEventListener('pathway_selected_role_changed', updateSavedRoles);
    return () => {
      window.removeEventListener('pathway_selected_roles_changed', updateSavedRoles);
      window.removeEventListener('pathway_selected_role_changed', updateSavedRoles);
    };
  }, [currentUser, targetRole]);


  const handleLogout = async () => {
    setUserDropdownOpen(false);
    setMobileMenuOpen(false);
    setSavedRoles([]);
    if (typeof window !== 'undefined') {
      localStorage.removeItem('pathway_selected_roles');
      localStorage.removeItem('pathway_selected_role');
      window.dispatchEvent(new Event('pathway_selected_roles_changed'));
    }
    if (onLogout) {
      onLogout();
    } else {
      await contextLogout();
      router.push('/');
      router.refresh();
    }
  };


  const primaryPathHref = savedRoles.length > 0
    ? `/careers/${savedRoles[savedRoles.length - 1].slug}`
    : '/my-path';

  const myPathSubItems = savedRoles.map((r) => ({
    label: r.title,
    href: `/careers/${r.slug}`,
    category: r.category,
  }));

  const shouldHideJobs = Boolean(hideJobsNav);

  const navItems: PillNavItem[] = [
    currentUser
      ? { label: 'Dashboard', href: '/dashboard' }
      : { label: 'Home', href: '/' },
    { label: 'Explore', href: '/explore' },
    {
      label: 'My Path',
      href: primaryPathHref,
      badge: savedRoles.length > 1 ? `${savedRoles.length}` : undefined,
      subItems: myPathSubItems.length > 0 ? myPathSubItems : undefined,
    },
    ...(process.env.NEXT_PUBLIC_ENABLE_FULL_ECOSYSTEM === 'true'
      ? [
          { label: 'Learn', href: '/learn' },
          { label: 'Mentors', href: '/mentors' },
        ]
      : []),
    ...(!shouldHideJobs ? [{ label: 'Jobs', href: '/jobs' }] : []),
    { label: 'Tools', href: '/tools' },
  ];

  return (
    <header className="sticky top-0 z-40 w-full border-b border-slate-200/80 bg-white/90 backdrop-blur-xl transition-colors">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">

        {/* CONTUNITY.COM Brand Logo with CSS 360° Spin Hover */}
        <Link
          href={currentUser ? '/dashboard' : '/'}
          className="flex items-center gap-2.5 group shrink-0 focus:outline-none"
        >
          <div
            className="w-8 h-8 rounded-xl bg-blue-600 flex items-center justify-center shadow-sm group-hover:scale-105 group-hover:rotate-[360deg] group-focus-visible:scale-105 group-focus-visible:rotate-[360deg] transition-all duration-500 ease-out motion-reduce:transform-none motion-reduce:transition-none"
          >
            <Compass className="w-4.5 h-4.5 text-white" />
          </div>
          <div className="flex flex-col">
            <span className="font-display font-extrabold text-base sm:text-lg tracking-tight text-[#0F172A] flex items-center gap-0.5">
              CONTUNITY<span className="text-blue-600 font-normal">.COM</span>
            </span>
          </div>
        </Link>

        {/* Desktop GSAP Animated Pill Navigation Bar */}
        <PillNav items={navItems} activeHref={pathname} />

        {/* Right Action Controls */}
        <div className="hidden md:flex items-center gap-2.5 shrink-0">
          {isLoading && initialUser === undefined ? (
            /* Subtle Loading Skeleton while checking session */
            <div className="w-24 h-9 rounded-full bg-slate-200/50 animate-pulse" />
          ) : currentUser ? (
            /* ACCOUNT ICON & USER DROPDOWN MENU */
            <div className="relative" ref={dropdownRef}>
              <button
                type="button"
                onClick={() => setUserDropdownOpen(!userDropdownOpen)}
                className="flex items-center gap-2 pl-1.5 pr-3.5 py-1.5 rounded-full border border-slate-200 hover:border-blue-600/60 bg-slate-50 text-[#0F172A] transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 shadow-sm"
                aria-expanded={userDropdownOpen}
                aria-label="User account menu"
              >
                {/* Account Circle Icon / Avatar */}
                <div className="w-7 h-7 rounded-full bg-blue-600 text-white flex items-center justify-center font-bold text-xs shadow-sm">
                  {currentUser.name ? currentUser.name.charAt(0).toUpperCase() : <User className="w-4 h-4" />}
                </div>
                <span className="text-sm font-semibold max-w-[120px] truncate">
                  {currentUser.name.split(' ')[0]}
                </span>
                <ChevronDown className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-200 ${userDropdownOpen ? 'rotate-180' : ''}`} />
              </button>

              {/* Account Dropdown Menu */}
              <AnimatePresence>
                {userDropdownOpen && (
                  <motion.div
                    initial={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.96 }}
                    animate={shouldReduceMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
                    exit={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.96 }}
                    transition={{ duration: 0.15 }}
                    className="absolute right-0 mt-2 w-56 rounded-2xl bg-white border border-slate-200 shadow-2xl py-2 z-50 text-left"
                  >
                    {/* User Info Header */}
                    <div className="px-4 py-2.5 border-b border-slate-100">
                      <p className="text-xs font-bold text-[#0F172A] truncate">
                        {currentUser.name}
                      </p>
                      <p className="text-[11px] text-slate-500 truncate">
                        {currentUser.email}
                      </p>
                    </div>

                    {/* Links */}
                    <div className="py-1">
                      <Link
                        href="/dashboard"
                        onClick={() => setUserDropdownOpen(false)}
                        className="flex items-center gap-2.5 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors"
                      >
                        <LayoutDashboard className="w-4 h-4 text-blue-600" />
                        <span>Dashboard</span>
                      </Link>

                      <Link
                        href="/profile"
                        onClick={() => setUserDropdownOpen(false)}
                        className="flex items-center gap-2.5 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors"
                      >
                        <User className="w-4 h-4 text-blue-600" />
                        <span>Profile & Settings</span>
                      </Link>

                      {process.env.NEXT_PUBLIC_ENABLE_FULL_ECOSYSTEM === 'true' && (
                        <Link
                          href="/mentors/bookings"
                          onClick={() => setUserDropdownOpen(false)}
                          className="flex items-center gap-2.5 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors"
                        >
                          <Calendar className="w-4 h-4 text-blue-600" />
                          <span>Mentorship Sessions</span>
                        </Link>
                      )}
                    </div>

                    {/* Logout Option */}
                    <div className="pt-1 border-t border-slate-100">
                      <button
                        type="button"
                        onClick={handleLogout}
                        className="w-full flex items-center gap-2.5 px-4 py-2 text-xs font-semibold text-red-600 hover:bg-red-50 transition-colors text-left"
                      >
                        <LogOut className="w-4 h-4" />
                        <span>Sign Out</span>
                      </button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          ) : (
            /* UNAUTHENTICATED: SIGN IN & GET STARTED BUTTONS */
            <div className="flex items-center gap-2">
              <Link href="/login">
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-[#0F172A] hover:bg-slate-100 font-semibold"
                >
                  Sign In
                </Button>
              </Link>
              <Link href="/register" prefetch={true}>
                <Button
                  variant="primary"
                  size="sm"
                  rightIcon={<ArrowRight className="w-4 h-4 text-white" />}
                  className="bg-blue-600 hover:bg-blue-700 text-white font-bold shadow-sm px-4 py-2"
                >
                  Get Started
                </Button>
              </Link>
            </div>
          )}
        </div>

        {/* Mobile Hamburger Menu Button */}
        <div className="flex md:hidden items-center gap-2">
          <button
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className="p-2 rounded-xl border border-slate-200 text-[#0F172A]"
            aria-label="Toggle navigation menu"
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Menu Drawer */}
      <AnimatePresence>
        {mobileMenuOpen && (
          <motion.div
            initial={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, height: 0 }}
            animate={shouldReduceMotion ? { opacity: 1 } : { opacity: 1, height: 'auto' }}
            exit={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, height: 'auto' }}
            className="md:hidden border-b border-slate-200 bg-white px-4 py-4 space-y-3"
          >
            <div className="grid gap-1">
              {navItems.map((item) => (
                <div key={item.label} className="space-y-1">
                  <Link
                    href={item.href}
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-medium text-[#0F172A] hover:bg-slate-100"
                  >
                    <span>{item.label}</span>
                    {item.badge && <Badge variant="neutral" size="sm">{item.badge}</Badge>}
                  </Link>

                  {/* Render Sub-Items on Mobile if present */}
                  {item.subItems && item.subItems.length > 0 && (
                    <div className="pl-6 pr-2 space-y-1 pb-1">
                      {item.subItems.map((sub) => (
                        <Link
                          key={sub.href}
                          href={sub.href}
                          onClick={() => setMobileMenuOpen(false)}
                          className="flex items-center justify-between px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-700 hover:bg-indigo-50"
                        >
                          <span>• {sub.label}</span>
                          <ChevronRight className="w-3 h-3 text-slate-400" />
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="pt-3 border-t border-slate-100 flex flex-col gap-2">
              {isLoading && initialUser === undefined ? (
                <div className="w-full h-10 rounded-xl bg-slate-200/50 animate-pulse" />
              ) : currentUser ? (
                <>
                  <div className="px-3 py-2 text-xs font-semibold text-slate-500">
                    Signed in as <span className="text-[#0F172A] font-bold">{currentUser.name}</span>
                  </div>
                  <Link href="/dashboard" onClick={() => setMobileMenuOpen(false)}>
                    <Button variant="primary" className="w-full" leftIcon={<LayoutDashboard className="w-4 h-4" />}>
                      Dashboard
                    </Button>
                  </Link>
                  <Link href="/profile" onClick={() => setMobileMenuOpen(false)}>
                    <Button variant="outline" className="w-full" leftIcon={<User className="w-4 h-4" />}>
                      Profile & Settings
                    </Button>
                  </Link>
                  <Button variant="ghost" className="w-full text-red-500 hover:bg-red-500/10" onClick={handleLogout} leftIcon={<LogOut className="w-4 h-4" />}>
                    Sign Out
                  </Button>
                </>
              ) : (
                <>
                  <Link href="/login" onClick={() => setMobileMenuOpen(false)}>
                    <Button variant="outline" className="w-full">Sign In</Button>
                  </Link>
                  <Link href="/register" onClick={() => setMobileMenuOpen(false)}>
                    <Button variant="primary" className="w-full">Get Started</Button>
                  </Link>
                </>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </header>
  );
};
