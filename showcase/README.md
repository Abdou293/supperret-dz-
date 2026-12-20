<div align="center">

# 🛒 GroceryPOS DZ

**نظام إدارة المحل — يعمل بدون إنترنت · Offline-first grocery store management for Algeria**

![post](post.png)

</div>

> 🔒 هذا مستودع عرض فقط (لقطات وشرح). الكود المصدري خاص.
> This is a showcase repository (screenshots + overview). The source code is private.

---

## العربية

برنامج مبيعات ومخزون للمحلات الجزائرية، يُثبَّت على حاسوب Windows ويعمل **بالكامل بدون إنترنت**، بدفعة واحدة وترخيص دائم (بدون اشتراك شهري).

**المزايا**
- 🧾 نقطة بيع سريعة بالباركود، ودفع نقدي أو بطاقة أو دين
- 🖨️ إيصالات مصمَّمة لطابعة حرارية 80mm
- 📦 مخزون، تنبيهات، جرد، استيراد من Excel/CSV
- 🚚 مشتريات وموردون، 👥 زبائن وديون
- 📈 تقارير (PDF / Excel)
- 🌐 واجهة عربية (RTL) وفرنسية، ووضع داكن
- 👤 مستخدمون وصلاحيات + سجل عمليات
- 💾 نسخ احتياطي واستعادة
- 🔑 ترخيص دائم مربوط بالجهاز، يُتحقق منه بدون إنترنت (توقيع Ed25519)
- ☁️ مزامنة سحابية **اختيارية** وتطبيق هاتف للمالك (قيد التجهيز للإطلاق)

**الحالة:** النسخة المحلية مكتملة برمجيًا واختباراتها الآلية ناجحة. اختبار العتاد الحقيقي (الطابعة وقارئ الباركود) على Windows يجري قبل أول تسليم.

📩 للطلب أو عرض مباشر: _(أضف وسيلة التواصل هنا)_

## English

A point-of-sale and inventory system for Algerian grocery stores. Installs on Windows and works **100% offline**, sold once with a lifetime, machine-bound licence — no subscription.

**Highlights**
- Barcode POS (cash / card / customer credit), 80mm thermal receipt layout
- Inventory, alerts, stocktake, Excel/CSV import; purchases, suppliers, customer credit; PDF/Excel reports
- Arabic (RTL) + French UI, dark mode; users, roles and audit log; backup & restore
- Offline licence verification with Ed25519 signatures
- **Optional** cloud sync (strict per-owner Row Level Security) and an owner phone app (PWA) — in pre-launch

**Built with:** Electron · React · TypeScript (strict) · SQLite · Supabase (Postgres, RLS, Edge Functions) · Vitest — 500+ automated checks, including tests proving one owner can never read another's data.

**Status:** the offline product is feature-complete and automatically tested; real-hardware testing (printer, scanner) on Windows is under way before the first delivery.

---

## 📸 Screenshots

All screenshots use **demo data only**.

### Desktop app
| | |
|---|---|
| ![](screenshots/app-1-dashboard.png) | ![](screenshots/app-2-pos-payment.png) |
| ![](screenshots/app-3-receipt.png) | ![](screenshots/app-4-reports.png) |
| ![](screenshots/app-6-stock.png) | ![](screenshots/app-5-dark-french.png) |

### Vendor tools (private to the seller)
Local licence dashboard — issue lifetime activation keys and build the installer with no command line:

![](screenshots/license-dashboard.png)

Vendor admin panel (login + TOTP required; illustrative data):

![](screenshots/admin-1-overview.png)
![](screenshots/admin-2-owners.png)

### Owner phone app (PWA, illustrative data)
<img src="screenshots/owner-phone-1-stats.png" width="260"> <img src="screenshots/owner-phone-2-products.png" width="260">

---
© All rights reserved. No licence to copy, modify or redistribute is granted.
