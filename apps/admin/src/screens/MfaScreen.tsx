import type { FormEvent, ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { cleanCode } from '../lib/gate.js';
import { supabase } from '../lib/supabase.js';

interface Enrollment { factorId: string; qr: string; secret: string }

/** Second factor: scan a QR with an authenticator app once, then type the 6-digit code at every login. */
export function MfaScreen({ mode, onDone }: { mode: 'enroll' | 'verify'; onDone: () => Promise<void> }): ReactNode {
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [factorId, setFactorId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const { data: list } = await supabase.auth.mfa.listFactors();
      if (mode === 'verify') {
        const f = list?.totp[0];
        if (!cancelled) { if (f === undefined) setError('لا يوجد عامل تحقق مسجَّل.'); else setFactorId(f.id); }
        return;
      }
      // Remove half-finished enrolments from an earlier attempt, then start a fresh one.
      for (const f of (list?.all ?? []).filter((x) => x.status === 'unverified')) await supabase.auth.mfa.unenroll({ factorId: f.id });
      const { data, error: err } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: `admin-${Date.now()}` });
      if (cancelled) return;
      if (err !== null || data === null) setError('تعذّر بدء التسجيل. حاول مرة أخرى.');
      else { setEnrollment({ factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret }); setFactorId(data.id); }
    })();
    return () => { cancelled = true; };
  }, [mode]);

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const clean = cleanCode(code);
    if (clean === null) { setError('الرمز من 6 أرقام.'); return; }
    if (factorId === null) return;
    setBusy(true);
    setError(null);
    const { error: err } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: clean });
    setBusy(false);
    setCode('');
    if (err !== null) setError('الرمز غير صحيح أو انتهت صلاحيته.');
    else await onDone();
  };

  return (
    <div className="center">
      <form className="card panel" onSubmit={(e) => void submit(e)}>
        <h1>{mode === 'enroll' ? 'تفعيل التحقق بخطوتين' : 'رمز التحقق'}</h1>
        {mode === 'enroll' ? (
          <>
            <p className="muted">1) ثبّت تطبيق مصادقة (Google Authenticator أو Microsoft Authenticator). 2) امسح الصورة. 3) اكتب الرمز الظاهر.</p>
            {enrollment !== null && (
              <>
                <img className="qr" alt="QR" src={enrollment.qr} />
                <p className="muted">أو أدخل هذا المفتاح يدويًا: <code>{enrollment.secret}</code></p>
              </>
            )}
          </>
        ) : (
          <p className="muted">افتح تطبيق المصادقة واكتب الرمز المكوّن من 6 أرقام.</p>
        )}
        <label>الرمز<input inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={code} onChange={(e) => setCode(e.target.value)} dir="ltr" autoFocus /></label>
        {error !== null && <div className="err" role="alert">{error}</div>}
        <button className="primary" disabled={busy || factorId === null}>تأكيد</button>
        <button type="button" onClick={() => void supabase.auth.signOut()}>خروج</button>
      </form>
    </div>
  );
}
