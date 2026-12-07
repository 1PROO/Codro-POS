import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.tsx';
import { ar } from './i18n/ar.ts';

describe('Codro POS minimal Arabic RTL web app', () => {
  beforeEach(() => {
    window.history.pushState(null, '', '/');
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders Arabic RTL login when unauthenticated and never writes to localStorage or sessionStorage', async () => {
    const localSpy = vi.spyOn(Storage.prototype, 'setItem');
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url === '/api/me') {
        return Promise.resolve(new Response(null, { status: 401 }));
      }
      if (url === '/api/auth/login') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              user: {
                id: 'u1',
                storeId: 's1',
                username: 'owner1',
                fullName: 'أحمد المالك',
                role: 'owner',
                isActive: true,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
              store: {
                id: 's1',
                nameAr: 'سوبر ماركت النور',
                nameEn: 'Al Nour',
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: ar.login.title }),
      ).toBeTruthy();
    });

    const mainEl = screen.getByRole('main');
    expect(mainEl.getAttribute('dir')).toBe('rtl');

    fireEvent.change(screen.getByLabelText(ar.login.usernameLabel), {
      target: { value: 'owner1' },
    });
    fireEvent.change(screen.getByLabelText(ar.login.passwordLabel), {
      target: { value: 'Password123!' },
    });
    fireEvent.click(screen.getByRole('button', { name: ar.login.submit }));

    await waitFor(() => {
      expect(screen.getByText(ar.roles.owner)).toBeTruthy();
    });

    expect(localSpy).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/login',
      expect.objectContaining({ credentials: 'include' }),
    );
  });

  it('shows Arabic 403 forbidden notice when cashier navigates directly to /users', async () => {
    window.history.pushState(null, '', '/users');

    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url === '/api/me') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              user: {
                id: 'u2',
                storeId: 's1',
                username: 'cashier1',
                fullName: 'كاشير أول',
                role: 'cashier',
                isActive: true,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
              store: {
                id: 's1',
                nameAr: 'سوبر ماركت النور',
                nameEn: null,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url === '/api/users') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: { code: 'FORBIDDEN', message: 'Insufficient role' },
            }),
            { status: 403, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText(ar.users.forbiddenTitle)).toBeTruthy();
    });
  });
});
