import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, User } from 'firebase/auth';
import { auth, googleAuthProvider } from '../lib/firebase';
import type { BankRole } from '../types/platform';

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  role: BankRole;
  setRole: (role: BankRole) => void;
  signInWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  apiFetch: (url: string, init?: RequestInit) => Promise<Response>;
  authError: string | null;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [role, setRole] = useState<BankRole>('admin');
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setLoading(false);
    });
    return () => unsub();
  }, []);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleAuthProvider);
    } catch (err: any) {
      setAuthError(err?.message || 'Google Sign-In failed. Please allow popups and try again.');
    }
  }, []);

  const logout = useCallback(async () => {
    await signOut(auth);
  }, []);

  const apiFetch = useCallback(
    async (url: string, init?: RequestInit) => {
      const currentUser = auth.currentUser;
      if (!currentUser) {
        throw new Error('Not authenticated');
      }
      const idToken = await currentUser.getIdToken();
      const headers = new Headers(init?.headers || {});
      headers.set('Authorization', `Bearer ${idToken}`);
      headers.set('X-Persona-Role', role);
      return fetch(url, {
        ...init,
        headers,
      });
    },
    [role]
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        role,
        setRole,
        signInWithGoogle,
        logout,
        apiFetch,
        authError,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
