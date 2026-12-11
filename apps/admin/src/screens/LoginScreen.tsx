import type { FormEvent, ReactNode } from 'react';
import { useState } from 'react';
import { supabase } from '../lib/supabase.js';

export function LoginScreen({ onDone }: { onDone: () => Promise<void> }): ReactNode {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error: err } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    setBusy(false);
    setPassword('');
    // One generic message: never reveal whether the email exists.
    if (err !== null) setError('بيانات الدخول غير صحيحة، أو تم تجاوز عدد المحاولات. حاول لاحقًا.');
    else await onDone();
  };

  return (
    <div className="center">
      <form className="card panel" onSubmit={(e) => void submit(e)}>
        <h1>لوحة إدارة GroceryPOS</h1>
        <p className="muted">دخول المدير فقط. بعد كلمة السر سيُطلب رمز تطبيق المصادقة.</p>
        <label>البريد الإلكتروني<input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} dir="ltr" /></label>
        <label>كلمة السر<input type="password" autoComplete="current-password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} dir="ltr" /></label>
        {error !== null && <div className="err" role="alert">{error}</div>}
        <button className="primary" disabled={busy}>دخول</button>
      </form>
    </div>
  );
}
