import { useCallback, useEffect, useState } from 'react';
import type { MeResponse } from '@codro/shared';
import { ar } from './i18n/ar.ts';
import { fetchMe, logout } from './lib/api.ts';
import { HomePage } from './pages/HomePage.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { UsersPage } from './pages/UsersPage.tsx';

type RoutePath = '/' | '/login' | '/users';

function normalizePath(pathname: string): RoutePath {
  if (pathname === '/users') return '/users';
  if (pathname === '/login') return '/login';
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
          navigate(path === '/users' ? '/users' : '/');
        }}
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

  return (
    <HomePage
      session={session}
      onNavigateUsers={() => navigate('/users')}
      onLogout={() => void handleLogout()}
    />
  );
}
