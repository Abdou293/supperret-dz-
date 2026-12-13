import { AppError, toCsv, type AuthSession, type IpcResult, type Permission } from '@grocerypos/shared';
import { serializeError } from '@grocerypos/shared';
import { deleteCategory, listCategories, saveCategory } from '../services/categories.service.js';
import { findByBarcode, getProduct, listProducts, searchProducts } from '../services/product-queries.js';
import { createProduct, deleteProduct, updateProduct } from '../services/products.service.js';
import { adjustStock, receiveStock, recordWaste, stockAlerts, stockCard } from '../services/stock.service.js';
import {
  applyStocktake,
  cancelStocktake,
  clearCount,
  countProduct,
  getStocktake,
  listStocktakes,
  startStocktake,
} from '../services/stocktake.service.js';
import { commitImport, importTemplateRows, parseImportFile, previewImport } from '../services/import.service.js';
import { writeXlsx } from '../files/xlsx.js';
import { checkIntegrity } from '../db/integrity.js';
import { readSettings, writeSettings } from '../services/settings.service.js';
import { completeFirstRun, readStore, updateStore } from '../services/store.service.js';
import { login, logout, loginCandidates, requirePermission, unlockUser } from '../services/auth.service.js';
import { changePin, createUser, listUsers, updateUser } from '../services/users.service.js';
import { countAudit, listAudit, AUDIT_ACTIONS, writeAudit } from '../services/audit.service.js';
import { labelsHtml, openDrawer, printLabels, printReceipt, printTestPage, receiptHtml } from '../services/print.service.js';
import { lookupCode, quickPicks } from '../services/pos.service.js';
import { finalizeSale, getSale, listSales, returnSale, voidSale } from '../services/sales.service.js';
import { addCashMovement, closeShift, currentShift, getShiftSummary, listShifts, openShift } from '../services/shifts.service.js';
import { discardCart, holdCart, listHeldCarts, resumeCart } from '../services/carts.service.js';
import { collectDebt, createCustomer, customerStatement, listCustomers, searchCustomers, setCreditLimit, updateCustomer, writeOffDebt } from '../services/customers.service.js';
import { listSuppliers, paySupplier, saveSupplier, supplierStatement } from '../services/suppliers.service.js';
import { createPurchase, getPurchase, listPurchases } from '../services/purchases.service.js';
import { cashReport, dashboard, debtsReport, productsReport, salesReport, stockReport, type ReportViewer } from '../services/reports.service.js';
import { createBackup, listBackups, readBackup, stageRestore } from '../services/backup.service.js';
import { exportFileName, tableToCsvBytes, tableToHtml, tableToXlsx, validateTable } from '../services/export.service.js';
import { statSync, readFileSync } from 'node:fs';
import { activateLicense } from '../services/license.service.js';
import { checkUpdate, type UpdateCheck } from '../services/update.service.js';
import { buildDiagnostics } from '../services/diagnostics.service.js';
import { disconnectSync, enrollDevice, setLocalPinOnce, usersWithoutPin } from '../services/sync.service.js';
import { demoSaleAllowed, setDemoRequested } from '../services/demo.service.js';
import type { AppRuntime } from '../app-runtime.js';
import type { Channel, RequestOf, ResponseOf } from '../../preload/api.js';

/**
 * The IPC handlers.
 *
 * Two rules, enforced for every channel:
 *  1. PERMISSIONS ARE CHECKED HERE. The renderer hides buttons as a courtesy;
 *     this is the real gate, and it reads the session the main process holds,
 *     not anything the renderer sent.
 *  2. NOTHING THROWS ACROSS IPC. Every handler's result is wrapped into
 *     `{ ok, data } | { ok, error }` by `register.ts`, so a failure arrives in
 *     the UI as an Arabic message instead of an unhandled rejection.
 */

export type Handler<K extends Channel> = (
  app: AppRuntime,
  payload: RequestOf<K>,
) => ResponseOf<K> | Promise<ResponseOf<K>>;

const MAX_SAVE_BYTES = 64 * 1024 * 1024;

/** The caller as the services want it, for audit trails. */
function actorOf(session: AuthSession): { userId: string; userName: string } {
  return { userId: session.userId, userName: session.userName };
}

/** Cost prices are hidden from anyone without `product.view_cost`, in every response. */
function mayViewCost(session: AuthSession): boolean {
  return session.permissions.includes('product.view_cost');
}

/** Passes when the session holds AT LEAST ONE of the permissions (the till reads products without `product.view`). */
function requireAny(session: AuthSession | null, permissions: readonly Permission[]): AuthSession {
  if (session !== null && permissions.some((p) => session.permissions.includes(p))) return session;
  // Delegates to the standard error (not authenticated / permission denied) using the first one.
  return requirePermission(session, permissions[0] as Permission);
}

/** Product reads are open to anyone who can look at the catalogue OR ring up a sale. */
const READ_PRODUCTS: readonly Permission[] = ['product.view', 'pos.sell'];

export type HandlerMap = { [K in Channel]: Handler<K> };

export const handlers: HandlerMap = {
  'app:bootstrap': (app) => app.bootstrap(),

  'app:integrityCheck': (app, payload) => {
    requirePermission(app.currentSession(), 'settings.view');
    const report = checkIntegrity(app.db, { quick: payload?.quick ?? false });
    return {
      ok: report.ok,
      problems: report.problems,
      stockMismatchCount: report.stockMismatches.length,
      balanceMismatchCount: report.balanceMismatches.length,
      foreignKeyViolationCount: report.foreignKeyViolations.length,
      durationMs: report.durationMs,
    };
  },

  'app:openDataFolder': async (app) => {
    requirePermission(app.currentSession(), 'settings.view');
    return { opened: await app.platform.openPath(app.paths.dataDir) };
  },

  'settings:read': (app) => readSettings(app.db),

  'settings:write': (app, patch) => {
    const session = requirePermission(app.currentSession(), 'settings.edit');
    const before = readSettings(app.db);
    const after = writeSettings(app.db, patch, app.ctx.now());
    if (app.ctx.storeId !== null) {
      const changed: Record<string, { from: unknown; to: unknown }> = {};
      for (const key of Object.keys(patch) as (keyof typeof after)[]) {
        if (before[key] !== after[key]) changed[String(key)] = { from: before[key], to: after[key] };
      }
      if (Object.keys(changed).length > 0) {
        writeAudit(app.ctx, {
          action: AUDIT_ACTIONS.settingsChanged,
          userId: session.userId,
          userName: session.userName,
          metadata: changed,
        });
      }
    }
    return after;
  },

  'firstRun:complete': (app, input) => {
    if (readStore(app.db) !== null) {
      throw new AppError('CONFLICT', 'first run already completed', { messageKey: 'firstRun.error.alreadyDone' });
    }
    const result = completeFirstRun(app.ctx, input);
    app.platform.emit('license:changed', app.licenseStatus());
    return result;
  },

  'store:read': (app) => readStore(app.db),

  'store:update': (app, input) => {
    const session = requirePermission(app.currentSession(), 'settings.edit');
    return updateStore(app.ctx, input, { id: session.userId, name: session.userName });
  },

  'auth:candidates': (app) => {
    app.requireStore();
    return loginCandidates(app.ctx);
  },

  'auth:login': (app, input) => {
    app.requireStore();
    const result = login(app.ctx, input);
    if (result.ok) {
      app.setSession(result.session);
      return { ok: true, session: result.session };
    }
    return {
      ok: false,
      reason: result.reason,
      attemptsLeft: result.attemptsLeft,
      lockedUntil: result.lockedUntil,
    };
  },

  'auth:logout': (app) => {
    logout(app.ctx, app.currentSession());
    app.setSession(null);
    return { ok: true };
  },

  'auth:session': (app) => app.currentSession(),

  'auth:unlock': (app, input) => {
    const session = requirePermission(app.currentSession(), 'user.manage');
    unlockUser(app.ctx, input.userId, session);
    return { ok: true };
  },

  'users:list': (app, payload) => {
    requirePermission(app.currentSession(), 'user.view');
    return listUsers(app.db, app.requireStore(), { includeInactive: payload?.includeInactive ?? false });
  },

  'users:create': (app, input) => {
    const session = requirePermission(app.currentSession(), 'user.manage');
    return createUser(app.ctx, { ...input, actorUserId: session.userId, actorUserName: session.userName });
  },

  'users:update': (app, input) => {
    const session = requirePermission(app.currentSession(), 'user.manage');
    return updateUser(app.ctx, { ...input, actorUserId: session.userId, actorUserName: session.userName });
  },

  'users:changePin': (app, input) => {
    const session = app.currentSession();
    // A user may always change their OWN PIN; changing someone else's needs user.manage.
    if (session === null || session.userId !== input.userId) {
      requirePermission(session, 'user.manage');
    }
    changePin(app.ctx, {
      userId: input.userId,
      newPin: input.newPin,
      actorUserId: session?.userId ?? null,
      actorUserName: session?.userName ?? null,
    });
    return { ok: true };
  },

  'audit:list': (app, query) => {
    requirePermission(app.currentSession(), 'report.audit');
    return listAudit(app.db, app.requireStore(), query ?? {});
  },

  'audit:count': (app, query) => {
    requirePermission(app.currentSession(), 'report.audit');
    return countAudit(app.db, app.requireStore(), query ?? {});
  },

  'categories:list': (app) => {
    requireAny(app.currentSession(), READ_PRODUCTS);
    return listCategories(app.ctx);
  },

  'categories:save': (app, input) => {
    const session = requirePermission(app.currentSession(), 'product.edit');
    return saveCategory(app.ctx, input, actorOf(session));
  },

  'categories:delete': (app, { id }) => {
    const session = requirePermission(app.currentSession(), 'product.edit');
    return deleteCategory(app.ctx, id, actorOf(session));
  },

  'products:search': (app, input) => {
    const session = requireAny(app.currentSession(), READ_PRODUCTS);
    return searchProducts(app.ctx, input.query, {
      limit: input.limit,
      includeInactive: input.includeInactive,
      categoryId: input.categoryId,
      canViewCost: mayViewCost(session),
    });
  },

  'products:list': (app, filter) => {
    const session = requireAny(app.currentSession(), READ_PRODUCTS);
    return listProducts(app.ctx, filter ?? {}, mayViewCost(session));
  },

  'products:get': (app, { id }) => {
    const session = requireAny(app.currentSession(), READ_PRODUCTS);
    return getProduct(app.ctx, id, mayViewCost(session));
  },

  'products:byBarcode': (app, { barcode }) => {
    const session = requireAny(app.currentSession(), READ_PRODUCTS);
    return findByBarcode(app.ctx, barcode, mayViewCost(session));
  },

  'products:create': (app, { product, opening }) => {
    const session = requirePermission(app.currentSession(), 'product.create');
    // Setting a first quantity is a stock operation in its own right.
    if (opening !== undefined && opening !== null) requirePermission(session, 'stock.receive');
    const created = createProduct(app.ctx, product, { opening, actor: actorOf(session) });
    return mayViewCost(session) ? created : getProduct(app.ctx, created.id, false);
  },

  'products:update': (app, { id, patch }) => {
    const session = requirePermission(app.currentSession(), 'product.edit');
    const updated = updateProduct(app.ctx, id, patch, {
      actor: actorOf(session),
      canEditPrice: session.permissions.includes('product.edit_price'),
    });
    return mayViewCost(session) ? updated : getProduct(app.ctx, id, false);
  },

  'products:delete': (app, { id }) => {
    const session = requirePermission(app.currentSession(), 'product.delete');
    deleteProduct(app.ctx, id, actorOf(session));
    return { ok: true };
  },

  'stock:receive': (app, input) => {
    const session = requirePermission(app.currentSession(), 'stock.receive');
    const { balanceThousandths } = receiveStock(app.ctx, input, actorOf(session));
    return { balanceThousandths };
  },

  'stock:adjust': (app, input) => {
    const session = requirePermission(app.currentSession(), 'stock.adjust');
    const { balanceThousandths } = adjustStock(app.ctx, input, actorOf(session));
    return { balanceThousandths };
  },

  'stock:waste': (app, input) => {
    const session = requirePermission(app.currentSession(), 'stock.waste');
    const { balanceThousandths } = recordWaste(app.ctx, input, actorOf(session));
    return { balanceThousandths };
  },

  'stock:card': (app, input) => {
    const session = requirePermission(app.currentSession(), 'stock.view');
    return stockCard(app.ctx, input.productId, {
      limit: input.limit,
      offset: input.offset,
      canViewCost: mayViewCost(session),
    });
  },

  'stock:alerts': (app, input) => {
    requirePermission(app.currentSession(), 'stock.view');
    return stockAlerts(app.ctx, { limit: input?.limit });
  },

  'stocktake:list': (app) => {
    const session = requirePermission(app.currentSession(), 'stock.stocktake');
    return listStocktakes(app.ctx, mayViewCost(session));
  },

  'stocktake:start': (app, input) => {
    const session = requirePermission(app.currentSession(), 'stock.stocktake');
    return startStocktake(app.ctx, input, actorOf(session));
  },

  'stocktake:get': (app, { id }) => {
    const session = requirePermission(app.currentSession(), 'stock.stocktake');
    return getStocktake(app.ctx, id, mayViewCost(session));
  },

  'stocktake:count': (app, input) => {
    requirePermission(app.currentSession(), 'stock.stocktake');
    return countProduct(app.ctx, input);
  },

  'stocktake:clear': (app, { stocktakeId, productId }) => {
    requirePermission(app.currentSession(), 'stock.stocktake');
    clearCount(app.ctx, stocktakeId, productId);
    return { ok: true };
  },

  'stocktake:apply': (app, { id }) => {
    // Applying changes stock levels, so it needs the adjust right too, not just permission to count.
    const session = requirePermission(app.currentSession(), 'stock.stocktake');
    requirePermission(session, 'stock.adjust');
    const result = applyStocktake(app.ctx, id, actorOf(session));
    return { ...result, netValueCentimes: mayViewCost(session) ? result.netValueCentimes : null };
  },

  'stocktake:cancel': (app, { id }) => {
    const session = requirePermission(app.currentSession(), 'stock.stocktake');
    cancelStocktake(app.ctx, id, actorOf(session));
    return { ok: true };
  },

  'import:parse': (app, input) => {
    requirePermission(app.currentSession(), 'product.import');
    app.requireStore();
    return parseImportFile(app.imports, { fileName: input.fileName, bytes: input.bytes });
  },

  'import:preview': (app, input) => {
    requirePermission(app.currentSession(), 'product.import');
    return previewImport(app.ctx, app.imports, input);
  },

  'import:commit': (app, input) => {
    const session = requirePermission(app.currentSession(), 'product.import');
    return commitImport(app.ctx, app.imports, input, actorOf(session), {
      canEditPrice: session.permissions.includes('product.edit_price'),
    });
  },

  'import:drop': (app, { parseId }) => {
    requirePermission(app.currentSession(), 'product.import');
    app.imports.drop(parseId);
    return { ok: true };
  },

  'import:template': (app, { format }) => {
    requirePermission(app.currentSession(), 'product.import');
    const rows = importTemplateRows();
    if (format === 'xlsx') {
      return {
        fileName: 'products-template.xlsx',
        bytes: writeXlsx(rows, { sheetName: 'products', rtl: true, header: true, textColumns: [0] }),
      };
    }
    return { fileName: 'products-template.csv', bytes: new TextEncoder().encode(toCsv(rows)) };
  },

  'files:saveAs': async (app, input) => {
    // Any logged-in user may export what they can already see; the dialog is the user's own choice of location.
    const session = app.currentSession();
    if (session === null) requirePermission(session, 'report.export');
    if (!(input.bytes instanceof Uint8Array) || input.bytes.byteLength > MAX_SAVE_BYTES) {
      throw new AppError('VALIDATION', 'file too large to save', { messageKey: 'errors.file_too_large' });
    }
    const { savedAs } = await app.platform.saveFile({
      suggestedName: input.suggestedName,
      bytes: input.bytes,
      defaultDir: app.paths.exportsDir,
    });
    return { saved: savedAs !== null, fileName: savedAs === null ? null : (savedAs.split(/[\\/]/).pop() ?? null) };
  },

  'print:printers': async (app) => {
    requireAny(app.currentSession(), ['settings.printer', 'pos.sell', 'product.view']);
    return app.platform.listPrinters();
  },
  'print:receipt': async (app, input) => {
    requirePermission(app.currentSession(), input.duplicate === true ? 'pos.reprint_receipt' : 'pos.sell');
    if (input.preview === true) return { html: receiptHtml(app.ctx, input.saleId, input.labels, input.duplicate === true) };
    await printReceipt(app.ctx, app.platform, input.saleId, input.labels, input.duplicate === true);
    return { html: null };
  },
  'print:labels': async (app, input) => {
    requirePermission(app.currentSession(), 'product.view');
    const size = { widthMm: input.widthMm, heightMm: input.heightMm };
    if (input.preview === true) return { html: labelsHtml(app.ctx, input.items, size) };
    await printLabels(app.ctx, app.platform, input.items, size);
    return { html: null };
  },
  'print:test': async (app) => {
    requirePermission(app.currentSession(), 'settings.printer');
    await printTestPage(app.ctx, app.platform);
  },
  'drawer:open': async (app) => {
    await openDrawer(app.ctx, app.platform, requirePermission(app.currentSession(), 'pos.open_drawer'));
  },
  'dashboard:get': (app) => {
    requirePermission(app.currentSession(), 'report.sales');
    return dashboard(app.ctx, viewerOf(app));
  },
  'reports:sales': (app, input) => {
    requirePermission(app.currentSession(), 'report.sales');
    return salesReport(app.ctx, input, viewerOf(app));
  },
  'reports:products': (app, input) => {
    requirePermission(app.currentSession(), 'report.sales');
    return productsReport(app.ctx, input, viewerOf(app));
  },
  'reports:stock': (app) => {
    requirePermission(app.currentSession(), 'report.stock');
    return stockReport(app.ctx, viewerOf(app));
  },
  'reports:cash': (app, input) => {
    requirePermission(app.currentSession(), 'report.cash');
    return cashReport(app.ctx, input);
  },
  'reports:debts': (app) => {
    requirePermission(app.currentSession(), 'report.sales');
    return debtsReport(app.ctx);
  },
  'reports:export': async (app, input) => {
    const session = requirePermission(app.currentSession(), 'report.export');
    validateTable(input.table);
    let bytes: Uint8Array;
    if (input.format === 'xlsx') bytes = tableToXlsx(input.table);
    else if (input.format === 'csv') bytes = tableToCsvBytes(input.table);
    else if (input.format === 'pdf') {
      if (app.platform.htmlToPdf === undefined) throw new AppError('VALIDATION', 'pdf not available', { messageKey: 'reports.error.no_pdf' });
      bytes = await app.platform.htmlToPdf(tableToHtml(input.table));
    } else throw new AppError('VALIDATION', 'bad format', { messageKey: 'validation.invalid' });
    const { savedAs } = await app.platform.saveFile({ suggestedName: exportFileName(input.table.title, input.format, new Date().toISOString().slice(0, 10)), bytes, defaultDir: app.paths.exportsDir });
    writeAudit(app.ctx, { action: AUDIT_ACTIONS.reportExported, userId: session.userId, userName: session.userName, entityTable: null, entityId: null, metadata: { title: input.table.title.slice(0, 80), format: input.format, saved: savedAs !== null } });
    return { saved: savedAs !== null, fileName: savedAs === null ? null : (savedAs.split(/[\\/]/).pop() ?? null) };
  },
  'backup:list': (app) => {
    requirePermission(app.currentSession(), 'backup.create');
    return listBackups(app.ctx);
  },
  'backup:create': (app) => createBackup(app.ctx, 'manual', requirePermission(app.currentSession(), 'backup.create')),
  'backup:export': async (app, input) => {
    requirePermission(app.currentSession(), 'backup.create');
    const bytes = readBackup(app.ctx, input.fileName);
    const { savedAs } = await app.platform.saveFile({ suggestedName: input.fileName, bytes, defaultDir: app.paths.exportsDir });
    return { saved: savedAs !== null, fileName: savedAs === null ? null : (savedAs.split(/[\\/]/).pop() ?? null) };
  },
  'backup:restore': async (app, input) => {
    const session = requirePermission(app.currentSession(), 'backup.restore');
    if (input.fileName !== null) return { staged: true, ...(await stageRestore(app.ctx, { fileName: input.fileName }, session)) };
    const picked = app.platform.pickDatabaseFile === undefined ? null : await app.platform.pickDatabaseFile();
    if (picked === null) return { staged: false, storeName: null };
    return { staged: true, ...(await stageRestore(app.ctx, { absolutePath: picked }, session)) };
  },
  'backup:restart': (app) => {
    requirePermission(app.currentSession(), 'backup.restore');
    app.platform.relaunch?.();
  },
  'suppliers:list': (app, input) => {
    requirePermission(app.currentSession(), 'supplier.view');
    return listSuppliers(app.ctx, input.query ?? '', input.includeInactive === true);
  },
  'suppliers:save': (app, input) => saveSupplier(app.ctx, input, requirePermission(app.currentSession(), 'supplier.manage')),
  'suppliers:statement': (app, input) => {
    requirePermission(app.currentSession(), 'supplier.view');
    return supplierStatement(app.ctx, input.id);
  },
  'suppliers:pay': (app, input) => paySupplier(app.ctx, input, requirePermission(app.currentSession(), 'supplier.pay')),
  'purchases:create': (app, input) => createPurchase(app.ctx, input, requirePermission(app.currentSession(), 'stock.receive')),
  'purchases:list': (app, input) => {
    requirePermission(app.currentSession(), 'stock.receive');
    return listPurchases(app.ctx, input);
  },
  'purchases:get': (app, input) => {
    requirePermission(app.currentSession(), 'stock.receive');
    return getPurchase(app.ctx, input.id);
  },
  'customers:list': (app, input) => {
    requirePermission(app.currentSession(), 'customer.view');
    return listCustomers(app.ctx, input);
  },
  'customers:update': (app, input) => updateCustomer(app.ctx, input, requirePermission(app.currentSession(), 'customer.manage')),
  'customers:creditLimit': (app, input) => setCreditLimit(app.ctx, input.id, input.limitCentimes, requirePermission(app.currentSession(), 'customer.set_credit_limit')),
  'customers:collect': (app, input) => collectDebt(app.ctx, input, requirePermission(app.currentSession(), 'customer.collect_debt')),
  'customers:writeOff': (app, input) => writeOffDebt(app.ctx, input.id, input.amountCentimes, input.reason, requirePermission(app.currentSession(), 'customer.set_credit_limit')),
  'customers:statement': (app, input) => {
    requirePermission(app.currentSession(), 'customer.view');
    return customerStatement(app.ctx, input.id);
  },
  'pos:lookup': (app, input) => {
    requirePermission(app.currentSession(), 'pos.sell');
    return lookupCode(app.ctx, input.code);
  },
  'pos:quickPicks': (app) => {
    requirePermission(app.currentSession(), 'pos.sell');
    return quickPicks(app.ctx);
  },
  'sales:finalize': (app, input) => {
    const session = requirePermission(app.currentSession(), 'pos.sell');
    if (!demoSaleAllowed(app.ctx)) throw new AppError('LICENSE_EXPIRED', 'demo sales limit reached', { messageKey: 'errors.demo_limit' });
    return finalizeSale(app.ctx, input, session);
  },
  'sales:get': (app, input) => {
    requireAny(app.currentSession(), ['pos.sell', 'pos.return', 'pos.void_sale', 'pos.reprint_receipt']);
    return getSale(app.ctx, input.id);
  },
  'sales:list': (app, input) => {
    const session = requireAny(app.currentSession(), ['pos.sell', 'pos.return', 'pos.void_sale', 'pos.reprint_receipt']);
    return listSales(app.ctx, input, session);
  },
  'sales:void': (app, input) => voidSale(app.ctx, input, requirePermission(app.currentSession(), 'pos.void_sale')),
  'sales:return': (app, input) => returnSale(app.ctx, input, requirePermission(app.currentSession(), 'pos.return')),
  'shifts:current': (app) => {
    requireAny(app.currentSession(), ['pos.sell', 'shift.open', 'shift.close']);
    return currentShift(app.ctx);
  },
  'shifts:open': (app, input) => openShift(app.ctx, input, requirePermission(app.currentSession(), 'shift.open')),
  'shifts:close': (app, input) => closeShift(app.ctx, input, requirePermission(app.currentSession(), 'shift.close')),
  'shifts:cash': (app, input) => {
    const session = requireAny(app.currentSession(), ['shift.cash_in', 'shift.cash_out']);
    return addCashMovement(app.ctx, input, session);
  },
  'shifts:summary': (app, input) => {
    const session = requireAny(app.currentSession(), ['pos.sell', 'shift.close', 'shift.view_others']);
    return getShiftSummary(app.ctx, input.shiftId, session);
  },
  'shifts:list': (app) => {
    const session = requireAny(app.currentSession(), ['shift.close', 'shift.view_others']);
    return listShifts(app.ctx, session);
  },
  'carts:hold': (app, input) => holdCart(app.ctx, input, requirePermission(app.currentSession(), 'pos.hold_cart')),
  'carts:list': (app) => {
    requirePermission(app.currentSession(), 'pos.hold_cart');
    return listHeldCarts(app.ctx);
  },
  'carts:resume': (app, input) => ({ payload: resumeCart(app.ctx, input.id, requirePermission(app.currentSession(), 'pos.hold_cart')) }),
  'carts:discard': (app, input) => {
    discardCart(app.ctx, input.id, requirePermission(app.currentSession(), 'pos.hold_cart'));
  },
  'customers:search': (app, input) => {
    requireAny(app.currentSession(), ['customer.view', 'pos.sell']);
    return searchCustomers(app.ctx, input.query);
  },
  'customers:create': (app, input) => createCustomer(app.ctx, input, requirePermission(app.currentSession(), 'customer.manage')),

  'license:status': (app) => app.licenseStatus(),
  // Enter / leave the isolated demo shop. Only the real owner decides; the app restarts into the other database.
  'demo:set': (app, input) => {
    requirePermission(app.currentSession(), 'settings.edit');
    setDemoRequested(app.rootDataDir, input.on === true);
    app.platform.relaunch?.();
  },
  // Allowed in read-only mode on purpose: an expired shop must be able to activate its licence.
  'license:apply': async (app, input) => {
    const session = requirePermission(app.currentSession(), 'settings.edit');
    let text = input.text;
    if (text === null) {
      const path = app.platform.pickLicenseFile === undefined ? null : await app.platform.pickLicenseFile();
      if (path === null) return { applied: false, status: app.licenseStatus() };
      if (statSync(path).size > 20_000) throw new AppError('LICENSE_INVALID', 'licence file too large', { messageKey: 'license.error.format' });
      text = readFileSync(path, 'utf8');
    }
    const payload = activateLicense(app.db, app.machineId, text, app.ctx.now());
    writeAudit(app.ctx, { action: AUDIT_ACTIONS.licenseApplied, userId: session.userId, userName: session.userName, metadata: { licenseId: payload.license_id, ownerRef: payload.owner_ref } });
    const status = app.licenseStatus();
    app.platform.emit('license:changed', status);
    return { applied: true, status };
  },

  'sync:status': (app) => app.syncStatus(),
  // Offline update from a USB stick: pick update.manifest → signature + version + installer hash are checked → backup → open the installer.
  'update:check': async (app) => {
    requirePermission(app.currentSession(), 'settings.edit');
    const path = (await app.platform.pickUpdateManifest?.()) ?? null;
    if (path === null) return { picked: false, ok: false, version: null, notes: null, reason: null };
    const r: UpdateCheck = await checkUpdate(path, app.ctx.appVersion);
    app.pendingUpdate = r.ok ? r.file : null;
    return r.ok ? { picked: true, ok: true, version: r.version, notes: r.notes, reason: null } : { picked: true, ok: false, version: null, notes: null, reason: r.reason };
  },
  'update:install': async (app) => {
    const session = requirePermission(app.currentSession(), 'settings.edit');
    if (app.pendingUpdate === null) throw new AppError('CONFLICT', 'no verified update is waiting', { messageKey: 'update.error.none' });
    await createBackup(app.ctx, 'before-update', session);
    const file = app.pendingUpdate;
    app.pendingUpdate = null;
    await app.platform.openPath(file);
  },
  'diagnostics:export': async (app) => {
    requirePermission(app.currentSession(), 'settings.edit');
    const text = buildDiagnostics(app.ctx, { machineId: app.machineId, licenseState: app.licenseStatus().state });
    return app.platform.saveFile({ suggestedName: `grocerypos-diagnostics-${app.ctx.now().slice(0, 10)}.json`, bytes: new TextEncoder().encode(text), defaultDir: app.paths.exportsDir });
  },
  // A PC that has no shop yet (joining an existing store) may enrol without logging in; a configured shop needs its owner.
  'sync:enroll': async (app, input) => {
    if (readStore(app.db) !== null) requirePermission(app.currentSession(), 'settings.edit');
    if (app.cloud === null) throw new AppError('SYNC_DISABLED', 'this build has no cloud address', { messageKey: 'sync.error.not_configured' });
    return enrollDevice(app.ctx, app.cloud, input.code, app.machineId);
  },
  'sync:run': async (app) => {
    if (readStore(app.db) !== null) requirePermission(app.currentSession(), 'settings.edit');
    const r = await app.syncNow();
    return { ran: r !== null, pushed: r?.pushed ?? 0, pulled: r?.pulled ?? 0, error: r?.error ?? null, needsPins: usersWithoutPin(app.ctx).length > 0 };
  },
  'sync:disconnect': (app) => {
    requirePermission(app.currentSession(), 'settings.edit');
    disconnectSync(app.ctx);
    app.platform.emit('sync:changed', app.syncStatus());
  },
  // Login-screen helpers for a till that just joined: which users still need a PIN here, and setting it (never overrides one).
  'sync:pendingUsers': (app) => {
    const anyPin = app.db.prepare('SELECT 1 FROM users WHERE length(pin_hash) > 0 LIMIT 1').get() !== undefined;
    if (anyPin) requirePermission(app.currentSession(), 'user.manage');
    return usersWithoutPin(app.ctx);
  },
  // Without a session this works ONLY on a till where nobody has a PIN yet (a just-joined PC); afterwards the owner does it.
  'sync:setPin': (app, input) => {
    const anyPin = app.db.prepare('SELECT 1 FROM users WHERE length(pin_hash) > 0 LIMIT 1').get() !== undefined;
    if (anyPin) requirePermission(app.currentSession(), 'user.manage');
    setLocalPinOnce(app.ctx, input.userId, input.pin);
  },
};

/** Channels that change shop data: refused once the trial has ended without a licence. */
function viewerOf(app: AppRuntime): ReportViewer {
  return { canSeeProfit: app.currentSession()?.permissions.includes('report.profit') === true };
}

const WRITE_CHANNELS: ReadonlySet<Channel> = new Set<Channel>([
  'categories:save', 'categories:delete', 'products:create', 'products:update', 'products:delete',
  'stock:receive', 'stock:adjust', 'stock:waste',
  'stocktake:start', 'stocktake:count', 'stocktake:clear', 'stocktake:apply', 'stocktake:cancel',
  'import:commit',
  'sales:finalize', 'sales:void', 'sales:return',
  'shifts:open', 'shifts:close', 'shifts:cash',
  'carts:hold', 'carts:resume', 'carts:discard',
  'customers:create', 'customers:update', 'customers:creditLimit', 'customers:collect', 'customers:writeOff',
  'suppliers:save', 'suppliers:pay', 'purchases:create',
]);

/** Runs a handler and wraps the outcome for the wire. Never throws. */
export async function callHandler<K extends Channel>(
  app: AppRuntime,
  channel: K,
  payload: RequestOf<K>,
): Promise<IpcResult<ResponseOf<K>>> {
  const handler = handlers[channel] as Handler<K> | undefined;
  if (handler === undefined) {
    return {
      ok: false,
      error: {
        code: 'VALIDATION',
        messageKey: 'errors.unknown_channel',
        message: `no handler for channel "${String(channel)}"`,
      },
    };
  }
  try {
    if (WRITE_CHANNELS.has(channel) && app.licenseStatus().readOnly) {
      throw new AppError('READ_ONLY_MODE', 'the trial has ended: the app is read-only', { messageKey: 'errors.read_only_mode' });
    }
    const data = await handler(app, payload);
    return { ok: true, data };
  } catch (error) {
    const serialized = serializeError(error);
    const level = serialized.code === 'PERMISSION_DENIED' || serialized.code === 'VALIDATION' ? 'warn' : 'error';
    app.log[level](`ipc ${String(channel)} failed`, { code: serialized.code, message: serialized.message });
    return { ok: false, error: serialized };
  }
}
