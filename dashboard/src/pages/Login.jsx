import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Lock, Mail } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../hooks/useAuth';
import { API_BASE } from '../lib/api';
import { AVALISA_CHARACTER_IMAGE } from '../lib/brandAssets';
import { clearNext, safeNext, stashNext, withNext } from '../lib/authNext';
import '../styles/luxury.css';
import { usePageMeta } from '../hooks/usePageMeta';
import { useSlowHint, WAKING_SERVER_HINT } from '../hooks/useSlowHint';

export default function Login() {
  usePageMeta({ title: 'Welcome back | Avalisa PO Bot' });
  const { login } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [form, setForm] = useState({ email: '', password: '', remember: true });
  const [loading, setLoading] = useState(false);
  const slowServer = useSlowHint(loading);

  useEffect(() => {
    const authError = searchParams.get('authError');
    if (authError) toast.error(authError.replaceAll('_', ' '));
  }, [searchParams]);

  function startSocialAuth(provider) {
    const next = searchParams.get('next');
    const from = next && next.startsWith('/') && !next.startsWith('//') ? `login&next=${encodeURIComponent(next)}` : 'login';
    // The backend OAuth state cannot carry `next`, so park it for /auth/callback.
    stashNext(safeNext(next));
    window.location.href = `${API_BASE}/api/auth/oauth/${provider}?from=${from}`;
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setLoading(true);
    try {
      await login(form.email, form.password);
      toast.success('Welcome back.');
      // Continue to wherever the visitor started (e.g. /webapp) instead of always
      // dropping them on the dashboard. Same-site paths only — never an absolute URL.
      const next = searchParams.get('next');
      clearNext();
      navigate(next && next.startsWith('/') && !next.startsWith('//') ? next : '/dashboard');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Login failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="lux-auth-page">
      <section className="lux-auth-shell">
        <form className="lux-auth-card" onSubmit={handleSubmit}>
          <div className="lux-auth-brand"><img className="brand-signature brand-signature--auth" src="/images/brand/avalisa-signature-logo-gold.png" alt="Avalisa PO Bot" /></div>
          <h1>Welcome back</h1>
          <p>Sign in to your dashboard and keep your Pocket Option workflow synced.</p>

          <label><Mail size={15} /> Email<input type="email" required autoComplete="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode="email" placeholder="you@example.com" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} /></label>
          <label><Lock size={15} /> Password<input type="password" required autoComplete="current-password" placeholder="••••••••" value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} /></label>

          <div className="lux-auth-options">
            <label><input type="checkbox" checked={form.remember} onChange={(e) => setForm((f) => ({ ...f, remember: e.target.checked }))} /> Remember me</label>
            <Link to="/forgot-password">Forgot password?</Link>
          </div>

          <button type="submit" disabled={loading}>{loading ? 'Signing in...' : 'Sign In'}</button>
          {slowServer && <p role="status">{WAKING_SERVER_HINT}</p>}
          <div className="lux-auth-social-row">
            <button type="button" className="lux-auth-social" onClick={() => startSocialAuth('google')}>
              <span className="lux-auth-provider-icon is-google">G</span>
              Continue with Google
            </button>
            <button type="button" className="lux-auth-social" onClick={() => startSocialAuth('facebook')}>
              <span className="lux-auth-provider-icon is-facebook">f</span>
              Continue with Facebook
            </button>
          </div>
          <p className="lux-auth-switch">No account? <Link to={withNext('/register', searchParams.get('next'))}>Create Avalisa account</Link></p>
        </form>

        <aside className="lux-auth-visual lux-auth-visual--login">
          <img className="lux-auth-visual__scene" src={AVALISA_CHARACTER_IMAGE} alt="Avalisa in a floor-length gold gown" />
        </aside>
      </section>
    </main>
  );
}
