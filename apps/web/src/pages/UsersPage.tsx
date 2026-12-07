import { useEffect, useState, type FormEvent } from 'react';
import type { CreatableUserRole, MeResponse, SafeUser } from '@codro/shared';
import { ar } from '../i18n/ar.ts';
import {
  ApiError,
  createUser,
  formatApiErrorMessage,
  listUsers,
  updateUser,
} from '../lib/api.ts';

interface UsersPageProps {
  session: MeResponse;
  onNavigateHome: () => void;
  onLogout: () => void;
  onUnauthorized: () => void;
}

export function UsersPage({
  session,
  onNavigateHome,
  onLogout,
  onUnauthorized,
}: UsersPageProps) {
  const [users, setUsers] = useState<SafeUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<CreatableUserRole>('cashier');
  const [password, setPassword] = useState('');
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    let cancelled = false;
    listUsers()
      .then((data) => {
        if (!cancelled) {
          setUsers(data.users);
          setForbidden(false);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        if (err instanceof ApiError && err.status === 403) {
          setForbidden(true);
          return;
        }
        setError(formatApiErrorMessage(err));
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [onUnauthorized]);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSuccessMsg(null);
    setCreating(true);
    try {
      const { user } = await createUser({
        fullName,
        username,
        role,
        password,
      });
      setUsers((prev) => [...prev, user]);
      setFullName('');
      setUsername('');
      setPassword('');
      setRole('cashier');
      setSuccessMsg(ar.users.createdSuccess);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatApiErrorMessage(err));
    } finally {
      setCreating(false);
    }
  }

  async function handleToggleActive(target: SafeUser) {
    setError(null);
    setSuccessMsg(null);
    try {
      const { user } = await updateUser(target.id, {
        isActive: !target.isActive,
      });
      setUsers((prev) => prev.map((u) => (u.id === user.id ? user : u)));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatApiErrorMessage(err));
    }
  }

  return (
    <main className="page-shell" dir="rtl">
      <header className="topbar">
        <div>
          <strong>{ar.appName}</strong>
          <span className="sep">•</span>
          <span>{session.store.nameAr}</span>
        </div>
        <div className="topbar-actions">
          <button
            type="button"
            className="btn-secondary"
            onClick={onNavigateHome}
          >
            {ar.users.backHome}
          </button>
          <button type="button" className="btn-danger" onClick={onLogout}>
            {ar.nav.logout}
          </button>
        </div>
      </header>

      {loading && <div className="card">{ar.loading}</div>}

      {!loading && forbidden && (
        <section className="card alert-error" role="alert">
          <h1>{ar.users.forbiddenTitle}</h1>
          <p>{ar.users.forbiddenMessage}</p>
        </section>
      )}

      {!loading && !forbidden && (
        <div className="stack-lg">
          <section className="card">
            <h2>{ar.users.createTitle}</h2>
            <form onSubmit={(e) => void handleCreate(e)} className="form-grid">
              <label className="field">
                <span>{ar.users.fullNameLabel}</span>
                <input
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  required
                />
              </label>

              <label className="field">
                <span>{ar.users.usernameLabel}</span>
                <input
                  type="text"
                  dir="ltr"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                />
              </label>

              <label className="field">
                <span>{ar.users.roleLabel}</span>
                <select
                  value={role}
                  onChange={(e) => setRole(e.target.value as CreatableUserRole)}
                >
                  <option value="cashier">{ar.roles.cashier}</option>
                  <option value="manager">{ar.roles.manager}</option>
                </select>
              </label>

              <label className="field">
                <span>{ar.users.passwordLabel}</span>
                <input
                  type="password"
                  dir="ltr"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  minLength={8}
                  required
                />
              </label>

              <div className="form-actions">
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={creating}
                >
                  {creating ? ar.users.creating : ar.users.createSubmit}
                </button>
              </div>
            </form>

            {error && (
              <div role="alert" className="alert-error">
                {error}
              </div>
            )}
            {successMsg && (
              <div role="status" className="alert-success">
                {successMsg}
              </div>
            )}
          </section>

          <section className="card">
            <h2>{ar.users.listTitle}</h2>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{ar.users.colName}</th>
                    <th>{ar.users.colUsername}</th>
                    <th>{ar.users.colRole}</th>
                    <th>{ar.users.colStatus}</th>
                    <th>{ar.users.colAction}</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => {
                    const isSelf = u.id === session.user.id;
                    return (
                      <tr key={u.id}>
                        <td>{u.fullName}</td>
                        <td dir="ltr">{u.username}</td>
                        <td>
                          <span className="badge">{ar.roles[u.role]}</span>
                        </td>
                        <td>
                          <span
                            className={
                              u.isActive ? 'status-active' : 'status-inactive'
                            }
                          >
                            {u.isActive
                              ? ar.users.statusActive
                              : ar.users.statusInactive}
                          </span>
                        </td>
                        <td>
                          {isSelf ? (
                            <span className="muted">{ar.users.selfBadge}</span>
                          ) : (
                            <button
                              type="button"
                              className={
                                u.isActive ? 'btn-danger' : 'btn-secondary'
                              }
                              onClick={() => void handleToggleActive(u)}
                            >
                              {u.isActive
                                ? ar.users.deactivate
                                : ar.users.activate}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
