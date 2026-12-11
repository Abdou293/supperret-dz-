import type { ReactNode } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { configured, supabase } from './lib/supabase.js';
import { gateStep, IDLE_LIMIT_MS, isIdleExpired, type GateInput } from './lib/gate.js';
import { LoginScreen } from './screens/LoginScreen.js';
import { MfaScreen } from './screens/MfaScreen.js';
import { Dashboard } from './screens/Dashboard.js';

const EMPTY: GateInput = { signedIn: false, currentLevel: null, nextLevel: null, isAdmin: null };

export function App(): ReactNode {
  const [gate, setGate] = useState<GateInput>(EMPTY);
  const [loading, setLoading] = useState(true);
  const lastActivity = useRef(Date.now());

  const refresh = useCallback(async () => {
    const { data: s } = await supabase.auth.getSession();
    if (s.session === null) { setGate(EMPTY); setLoading(false); return; }
    const { data: lvl } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    const current = lvl?.currentLevel === 'aal2' ? 'aal2' : 'aal1';
    let isAdmin: boolean | null = null;
    if (current === 'aal2') {
      const { data, error } = await supabase.from('admins').select('user_id').maybeSingle();
      isAdmin = error === null && data !== null;
    }
    setGate({ signedIn: true, currentLevel: current, nextLevel: lvl?.nextLevel === 'aal2' ? 'aal2' : 'aal1', isAdmin });
    setLoading(false);
  }, []);

  useEffect(() => {
    void refresh();
    const { data } = supabase.auth.onAuthStateChange(() => { void refresh(); });
    return () => data.subscription.unsubscribe();
  }, [refresh]);

  // Auto sign-out after inactivity.
  useEffect(() => {
    if (!gate.signedIn) return;
    const bump = (): void => { lastActivity.current = Date.now(); };
    const events = ['pointerdown', 'keydown', 'visibilitychange'] as const;
    events.forEach((e) => window.addEventListener(e, bump));
    const timer = window.setInterval(() => {
      if (isIdleExpired(lastActivity.current, Date.now(), IDLE_LIMIT_MS)) void supabase.auth.signOut();
    }, 15_000);
    return () => { events.forEach((e) => window.removeEventListener(e, bump)); window.clearInterval(timer); };
  }, [gate.signedIn]);

  if (!configured) {
    return <div className="center"><div className="card panel"><h1>الإعداد ناقص</h1><p className="muted">أنشئ ملف <code>.env.local</code> من <code>.env.example</code> وضع عنوان مشروع Supabase والمفتاح العام (anon).</p></div></div>;
  }
  if (loading) return <div className="center muted">…</div>;

  const step = gateStep(gate);
  if (step === 'login') return <LoginScreen onDone={refresh} />;
  if (step === 'mfa-enroll' || step === 'mfa-verify') return <MfaScreen mode={step === 'mfa-enroll' ? 'enroll' : 'verify'} onDone={refresh} />;
  if (step === 'checking') return <div className="center muted">…</div>;
  if (step === 'denied') {
    return (
      <div className="center"><div className="card panel">
        <h1>غير مصرّح</h1>
        <p className="muted">هذا الحساب ليس ضمن قائمة مديري النظام.</p>
        <button onClick={() => void supabase.auth.signOut()}>تسجيل الخروج</button>
      </div></div>
    );
  }
  return <Dashboard onSignOut={() => void supabase.auth.signOut()} />;
}
