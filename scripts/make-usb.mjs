// Copies the freshly built installer into USB_PACKAGE/ as Setup.exe, ready to copy to a USB stick.
import { copyFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const releaseDir = join(root, 'apps', 'desktop', 'release');
const found = existsSync(releaseDir) ? readdirSync(releaseDir).filter((f) => /^GroceryPOS-DZ-Setup-.*\.exe$/.test(f)).sort() : [];
if (found.length === 0) {
  console.error('لم أجد ملف التثبيت. شغّل أولًا:  npm run build:win');
  process.exit(1);
}
const latest = found[found.length - 1];
copyFileSync(join(releaseDir, latest), join(root, 'USB_PACKAGE', 'Setup.exe'));
console.log(`تم: ${latest}  ->  USB_PACKAGE\\Setup.exe`);
console.log('انسخ محتويات مجلد USB_PACKAGE كاملة إلى الفلاشة (Setup.exe + README_AR.txt + مجلد licenses إن وُجد).');
