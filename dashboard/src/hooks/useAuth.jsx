import { useState, useEffect, createContext, useContext } from 'react';
import api from '../lib/api';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(() => {
    try { return JSON.parse(localStorage.getItem('user')); } catch { return null; }
  });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const token = localStorage.getItem('jwt');
    if (!token) { setLoading(false); return; }

    api.get('/api/auth/me')
      .then(res => { setUser(res.data); localStorage.setItem('user', JSON.stringify(res.data)); })
      .catch(err => {
        // Sign out only when the server answered and refused the session:
        // 401 = bad/expired token or deleted user (middleware), 404 = user gone (/me).
        // Offline, timeout or 5xx while the backend wakes: keep the session.
        const status = err?.response?.status;
        if (status === 401 || status === 404) {
          localStorage.removeItem('jwt');
          localStorage.removeItem('user');
          setUser(null);
        }
      })
      .finally(() => setLoading(false));
  }, []);

  async function login(email, password) {
    const { data } = await api.post('/api/auth/login', { email, password });
    localStorage.setItem('jwt', data.token);
    localStorage.setItem('user', JSON.stringify(data.user));
    setUser(data.user);
    return data;
  }

  async function register(email, password) {
    const { data } = await api.post('/api/auth/register', { email, password });
    localStorage.setItem('jwt', data.token);
    localStorage.setItem('user', JSON.stringify(data.user));
    setUser(data.user);
    return data;
  }

  function logout() {
    localStorage.removeItem('jwt');
    localStorage.removeItem('user');
    setUser(null);
  }

  return (
    <AuthContext.Provider value={{ user, loading, login, register, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
