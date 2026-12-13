import type { FormEvent, ReactNode } from 'react';
import { useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { t, type Lang } from '../lib/i18n.js';

export function Login({ lang, langSwitch }: { lang: Lang; langSwitch: ReactNode }): ReactNode {
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [error, setError] = useState(false); const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault(); setBusy(true); setError(false);
    const { error: err } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    setBusy(false); setPassword('');
    if (err !== null) setError(true);
  };
  return (
    <main className="center">
      <form className="card" onSubmit={(e) => void submit(e)}>
        <h1>{t(lang, 'app')}</h1>
        <label>{t(lang, 'email')}<input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} dir="ltr" /></label>
        <label>{t(lang, 'password')}<input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} dir="ltr" /></label>
        {error && <div className="err" role="alert">{t(lang, 'bad')}</div>}
        <button className="primary" disabled={busy}>{t(lang, 'enter')}</button>
        <div className="row center-row">{langSwitch}</div>
      </form>
    </main>
  );
}
