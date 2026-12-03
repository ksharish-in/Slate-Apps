/**
 * Lightweight client-side History API router supporting protected routes,
 * query strings, and dynamic segments (e.g. /invite/:token).
 */

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

interface RouterContextValue {
  pathname: string;
  search: string;
  hash: string;
  searchParams: URLSearchParams;
  navigationId: number;
  navigate: (to: string, options?: { replace?: boolean }) => void;
}

const RouterContext = createContext<RouterContextValue | null>(null);

function isAskSlatePath(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  return (
    normalized === '/command-center/ask' ||
    normalized === '/command-center/ask-slate' ||
    normalized === '/ask' ||
    normalized === '/ask-slate'
  );
}

export function RouterProvider({ children }: { children: React.ReactNode }) {
  const [locationState, setLocationState] = useState(() => ({
    pathname: window.location.pathname || '/',
    search: window.location.search || '',
    hash: window.location.hash || '',
    navigationId: 0,
  }));

  useEffect(() => {
    const onPopState = () => {
      setLocationState((prev) => ({
        pathname: window.location.pathname || '/',
        search: window.location.search || '',
        hash: window.location.hash || '',
        navigationId: prev.navigationId + 1,
      }));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((to: string, options?: { replace?: boolean }) => {
    const url = new URL(to, window.location.origin);
    if (options?.replace) {
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    } else {
      window.history.pushState({}, '', `${url.pathname}${url.search}${url.hash}`);
    }
    setLocationState((prev) => ({
      pathname: url.pathname,
      search: url.search,
      hash: url.hash,
      navigationId: prev.navigationId + 1,
    }));

    if (url.hash) {
      const targetId = decodeURIComponent(url.hash.slice(1));
      window.setTimeout(() => {
        const el = document.getElementById(targetId);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }, 90);
    } else if (!isAskSlatePath(url.pathname)) {
      window.requestAnimationFrame(() => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    }
  }, []);

  const value = useMemo<RouterContextValue>(
    () => ({
      pathname: locationState.pathname,
      search: locationState.search,
      hash: locationState.hash,
      searchParams: new URLSearchParams(locationState.search),
      navigationId: locationState.navigationId,
      navigate,
    }),
    [locationState, navigate],
  );

  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

export function useRouter(): RouterContextValue {
  const ctx = useContext(RouterContext);
  if (!ctx) {
    throw new Error('useRouter must be used inside RouterProvider');
  }
  return ctx;
}

export function AppLink({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: React.ReactNode;
}) {
  const { navigate } = useRouter();
  return (
    <a
      href={href}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
          return;
        }
        e.preventDefault();
        navigate(href);
      }}
    >
      {children}
    </a>
  );
}
