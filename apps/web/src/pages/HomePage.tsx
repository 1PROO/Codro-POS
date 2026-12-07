import type { MeResponse } from '@codro/shared';
import { ar } from '../i18n/ar.ts';

interface HomePageProps {
  session: MeResponse;
  onNavigateUsers: () => void;
  onLogout: () => void;
}

export function HomePage({
  session,
  onNavigateUsers,
  onLogout,
}: HomePageProps) {
  const { user, store } = session;

  return (
    <main className="page-shell" dir="rtl">
      <header className="topbar">
        <div>
          <strong>{ar.appName}</strong>
          <span className="sep">•</span>
          <span>{store.nameAr}</span>
        </div>
        <div className="topbar-actions">
          {user.role === 'owner' && (
            <button
              type="button"
              className="btn-secondary"
              onClick={onNavigateUsers}
            >
              {ar.nav.users}
            </button>
          )}
          <button type="button" className="btn-danger" onClick={onLogout}>
            {ar.nav.logout}
          </button>
        </div>
      </header>

      <section className="card">
        <h1>
          {ar.home.welcome}، {user.fullName}
        </h1>
        <dl className="details-grid">
          <div>
            <dt>{ar.home.storeLabel}</dt>
            <dd>{store.nameAr}</dd>
          </div>
          <div>
            <dt>{ar.home.usernameLabel}</dt>
            <dd dir="ltr">{user.username}</dd>
          </div>
          <div>
            <dt>{ar.home.roleLabel}</dt>
            <dd>
              <span className="badge">{ar.roles[user.role]}</span>
            </dd>
          </div>
        </dl>

        <p className="muted">{ar.home.phaseNotice}</p>

        {user.role === 'owner' && (
          <div className="actions-row">
            <button
              type="button"
              className="btn-primary"
              onClick={onNavigateUsers}
            >
              {ar.home.manageUsersCta}
            </button>
          </div>
        )}
      </section>
    </main>
  );
}
