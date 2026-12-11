# لوحة إدارة البائع (apps/admin) — Vendor admin panel

**الحالة:** مبنية محليًا فقط. لم يُنشأ أي شيء في سحابة Supabase بعد (ينتظر موافقة صريحة).

## الأمان
- دخول: بريد + كلمة سر **ثم** رمز TOTP إجباري (aal2). يُفرض في الواجهة **وفي قاعدة البيانات** (`is_admin()` تتحقق من `aal2` ووجود الصف في `admins`).
- المفتاح العام (anon) فقط في المتصفح. مفتاح service-role لا يدخل أي تطبيق أبدًا.
- RLS مفعّلة ومفروضة على كل الجداول؛ مالك المتجر يقرأ صفوفه فقط ولا يكتب شيئًا في جداول الإدارة.
- سجل العمليات `admin_audit` للإضافة فقط (trigger يمنع التعديل والحذف).
- خروج تلقائي بعد 20 دقيقة خمول. رسالة خطأ دخول موحّدة (لا تكشف وجود البريد).
- لا تُخزَّن هنا المفاتيح الخاصة ولا نصوص التراخيص — بيانات وصفية فقط.

## اختبار محليًا (بدون سحابة)
```bash
bash supabase/tests/run.sh          # Postgres مؤقت + 29 فحص RLS
npm -w @grocerypos/admin test       # اختبارات بوابة الدخول
npm -w @grocerypos/admin run build
```

## عند الموافقة على إنشاء مشروع Supabase (لاحقًا)
1. نطبّق `supabase/migrations/*` على المشروع الجديد.
2. تفعيل MFA (TOTP) في Authentication → Providers.
3. إنشاء مستخدم المدير من Dashboard، ثم في SQL Editor:
   `insert into public.admins(user_id) values ('<uuid المستخدم>');`
4. `apps/admin/.env.local` ← `VITE_SUPABASE_URL` و `VITE_SUPABASE_ANON_KEY` (المفتاح العام فقط).
5. `npm -w @grocerypos/admin run dev` ثم افتح http://localhost:5174 .
