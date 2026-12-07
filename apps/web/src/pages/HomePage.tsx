import type { MeResponse } from '@codro/shared';
import { ar } from '../i18n/ar.ts';

interface HomePageProps {
  session: MeResponse;
  onNavigate: (
    path:
      | '/pos'
      | '/users'
      | '/products'
      | '/scale-configs'
      | '/stock'
      | '/settings',
  ) => void;
  onLogout: () => void;
}

export function HomePage({ session, onNavigate, onLogout }: HomePageProps) {
  const { user, store } = session;
  const isOwner = user.role === 'owner';
  const isManagerOrOwner = user.role === 'owner' || user.role === 'manager';

  return (
    <main className="page-shell" dir="rtl">
      <header className="topbar">
        <div>
          <strong>{ar.appName}</strong>
          <span className="sep">•</span>
          <span>{store.nameAr}</span>
        </div>
        <nav className="topbar-actions" aria-label={ar.nav.home}>
          <button
            type="button"
            className="btn-primary"
            data-testid="nav-pos"
            onClick={() => onNavigate('/pos')}
          >
            {ar.nav.pos}
          </button>
          <button
            type="button"
            className="btn-secondary"
            data-testid="nav-products"
            onClick={() => onNavigate('/products')}
          >
            {ar.nav.products}
          </button>
          {isManagerOrOwner && (
            <>
              <button
                type="button"
                className="btn-secondary"
                data-testid="nav-stock"
                onClick={() => onNavigate('/stock')}
              >
                {ar.nav.stock}
              </button>
              <button
                type="button"
                className="btn-secondary"
                data-testid="nav-scale-configs"
                onClick={() => onNavigate('/scale-configs')}
              >
                {ar.nav.scaleConfigs}
              </button>
            </>
          )}
          {isOwner && (
            <>
              <button
                type="button"
                className="btn-secondary"
                data-testid="nav-settings"
                onClick={() => onNavigate('/settings')}
              >
                {ar.nav.settings}
              </button>
              <button
                type="button"
                className="btn-secondary"
                data-testid="nav-users"
                onClick={() => onNavigate('/users')}
              >
                {ar.nav.users}
              </button>
            </>
          )}
          <button
            type="button"
            className="btn-danger"
            data-testid="nav-logout"
            onClick={onLogout}
          >
            {ar.nav.logout}
          </button>
        </nav>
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
      </section>

      <section className="card" data-testid="home-nav-cards">
        <h2>{ar.home.quickNavTitle}</h2>
        <div className="nav-cards-grid">
          <button
            type="button"
            className="nav-card"
            data-testid="home-card-pos"
            onClick={() => onNavigate('/pos')}
          >
            <strong>{ar.nav.pos}</strong>
            <span className="muted small-text">{ar.home.posCardDesc}</span>
          </button>

          <button
            type="button"
            className="nav-card"
            data-testid="home-card-products"
            onClick={() => onNavigate('/products')}
          >
            <strong>{ar.nav.products}</strong>
            <span className="muted small-text">{ar.home.productsCardDesc}</span>
          </button>

          {isManagerOrOwner && (
            <>
              <button
                type="button"
                className="nav-card"
                data-testid="home-card-stock"
                onClick={() => onNavigate('/stock')}
              >
                <strong>{ar.nav.stock}</strong>
                <span className="muted small-text">
                  {ar.home.stockCardDesc}
                </span>
              </button>

              <button
                type="button"
                className="nav-card"
                data-testid="home-card-scale-configs"
                onClick={() => onNavigate('/scale-configs')}
              >
                <strong>{ar.nav.scaleConfigs}</strong>
                <span className="muted small-text">
                  {ar.home.scaleConfigsCardDesc}
                </span>
              </button>
            </>
          )}

          {isOwner && (
            <>
              <button
                type="button"
                className="nav-card"
                data-testid="home-card-settings"
                onClick={() => onNavigate('/settings')}
              >
                <strong>{ar.nav.settings}</strong>
                <span className="muted small-text">
                  {ar.home.settingsCardDesc}
                </span>
              </button>

              <button
                type="button"
                className="nav-card"
                data-testid="home-card-users"
                onClick={() => onNavigate('/users')}
              >
                <strong>{ar.nav.users}</strong>
                <span className="muted small-text">
                  {ar.home.usersCardDesc}
                </span>
              </button>
            </>
          )}
        </div>
      </section>
    </main>
  );
}
