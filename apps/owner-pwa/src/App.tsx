import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { configured, supabase } from './lib/supabase.js';
import { dirOf, t, type Lang } from './lib/i18n.js';
import { Login } from './screens/Login.js';
import { Home } from './screens/Home.js';
import { Products } from './screens/Products.js';

type Tab = 'stats' | 'products';

export function App(): ReactNode {
  const [lang, setLang] = useState<Lang>((localStorage.getItem('gpos-lang') as Lang | null) ?? 'ar');
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<Tab>('stats');
  const [storeId, setStoreId] = useState<string | null>(null);

  useEffect(() => { document.documentElement.lang = lang; document.documentElement.dir = dirOf(lang); localStorage.setItem('gpos-lang', lang); }, [lang]);
  useEffect(() => {
    void supabase.auth.getSession().then(({ data }) => { setSession(data.session); setReady(true); });
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  const langSwitch = <button className="link" onClick={() => setLang(lang === 'ar' ? 'fr' : 'ar')}>{lang === 'ar' ? 'Français' : 'العربية'}</button>;
  if (!configured) return <main className="center"><div className="card"><p>{t(lang, 'notConfigured')}</p></div></main>;
  if (!ready) return <main className="center muted">{t(lang, 'loading')}</main>;
  if (session === null) return <Login lang={lang} langSwitch={langSwitch} />;

  return (
    <div className="shell">
      <header>
        <b>{t(lang, 'app')}</b>
        <span className="row">{langSwitch}<button className="link" onClick={() => void supabase.auth.signOut()}>{t(lang, 'logout')}</button></span>
      </header>
      <main>
        {tab === 'stats' ? <Home lang={lang} storeId={storeId} onStore={setStoreId} /> : <Products lang={lang} storeId={storeId} />}
      </main>
      <nav>
        <button aria-current={tab === 'stats'} onClick={() => setTab('stats')}>{t(lang, 'stats')}</button>
        <button aria-current={tab === 'products'} onClick={() => setTab('products')}>{t(lang, 'products')}</button>
      </nav>
    </div>
  );
}
