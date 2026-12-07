import { useCallback, useEffect, useState } from 'react';
import type { MeResponse } from '@codro/shared';
import { ar } from './i18n/ar.ts';
import { fetchMe, logout } from './lib/api.ts';
import { HomePage } from './pages/HomePage.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { PosPage } from './pages/PosPage.tsx';
import { ProductsPage } from './pages/ProductsPage.tsx';
import { ScaleConfigsPage } from './pages/ScaleConfigsPage.tsx';
import { StockReceivePage } from './pages/StockReceivePage.tsx';
import { StoreSettingsPage } from './pages/StoreSettingsPage.tsx';
import { UsersPage } from './pages/UsersPage.tsx';

export type RoutePath =
  | '/'
  | '/login'
  | '/pos'
  | '/users'
  | '/products'
  | '/scale-configs'
  | '/stock'
  | '/settings';

function normalizePath(pathname: string): RoutePath {
  if (pathname === '/pos') return '/pos';
  if (pathname === '/users') return '/users';
  if (pathname === '/login') return '/login';
  if (pathname === '/products') return '/products';
  if (pathname === '/scale-configs') return '/scale-configs';
  if (pathname === '/stock') return '/stock';
  if (pathname === '/settings') return '/settings';
  return '/';
}

export function App() {
  const [path, setPath] = useState<RoutePath>(() =>
    normalizePath(window.location.pathname),
  );
  const [session, setSession] = useState<MeResponse | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);

  const navigate = useCallback((nextPath: RoutePath) => {
    if (window.location.pathname !== nextPath) {
      window.history.pushState(null, '', nextPath);
    }
    setPath(nextPath);
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setPath(normalizePath(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchMe()
      .then((data) => {
        if (!cancelled) {
          setSession(data);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSession(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setCheckingAuth(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleLogout = useCallback(async () => {
    try {
      await logout();
    } catch {
      // Ignore network/session errors during logout
    } finally {
      setSession(null);
      navigate('/login');
    }
  }, [navigate]);

  const handleUnauthorized = useCallback(() => {
    setSession(null);
    navigate('/login');
  }, [navigate]);

  if (checkingAuth) {
    return (
      <main className="page-center" dir="rtl">
        <div className="card">{ar.loading}</div>
      </main>
    );
  }

  if (!session) {
    return (
      <LoginPage
        onSuccess={(nextSession) => {
          setSession(nextSession);
          navigate(path !== '/login' ? path : '/');
        }}
      />
    );
  }

  if (path === '/pos') {
    return (
      <PosPage
        session={session}
        onNavigate={navigate}
        onLogout={() => void handleLogout()}
        onUnauthorized={handleUnauthorized}
      />
    );
  }

  if (path === '/users') {
    return (
      <UsersPage
        session={session}
        onNavigateHome={() => navigate('/')}
        onLogout={() => void handleLogout()}
        onUnauthorized={handleUnauthorized}
      />
    );
  }

  if (path === '/products') {
    return (
      <ProductsPage
        session={session}
        onNavigate={navigate}
        onLogout={() => void handleLogout()}
        onUnauthorized={handleUnauthorized}
      />
    );
  }

  if (path === '/scale-configs') {
    return (
      <ScaleConfigsPage
        session={session}
        onNavigate={navigate}
        onLogout={() => void handleLogout()}
        onUnauthorized={handleUnauthorized}
      />
    );
  }

  if (path === '/stock') {
    return (
      <StockReceivePage
        session={session}
        onNavigate={navigate}
        onLogout={() => void handleLogout()}
        onUnauthorized={handleUnauthorized}
      />
    );
  }

  if (path === '/settings') {
    return (
      <StoreSettingsPage
        session={session}
        onNavigate={navigate}
        onLogout={() => void handleLogout()}
        onUnauthorized={handleUnauthorized}
      />
    );
  }

  return (
    <HomePage
      session={session}
      onNavigate={navigate}
      onLogout={() => void handleLogout()}
    />
  );
}
