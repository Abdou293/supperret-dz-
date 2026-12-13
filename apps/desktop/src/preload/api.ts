/**
 * THE IPC CONTRACT.
 *
 * This file is the single place where the renderer and the main process agree
 * on what can be asked and what comes back. It is imported by all three
 * bundles (main, preload, renderer) and contains TYPES ONLY plus the channel
 * name list — no logic, no Node, no Electron.
 *
 * Architecture rule (§2): the renderer NEVER touches the database. It can only
 * call the channels listed here, each of which is implemented by a main-process
 * handler that re-checks permissions server-side.
 */

import type {
  AdjustStockInput,
  AppBootstrap,
  AppSettings,
  AppUser,
  AuditEntry,
  AuthSession,
  BarcodeHit,
  CashMovementInput,
  CollectDebtInput,
  CustomerDetail,
  CustomerEdit,
  PartnerStatement,
  PurchaseDetail,
  PurchaseInput,
  PurchaseListItem,
  SupplierInput,
  BackupInfo,
  CashReport,
  DashboardData,
  DebtsReport,
  ExportFormat,
  ExportTable,
  ProductsReport,
  ReportPeriod,
  SalesReport,
  StockReport,
  SupplierPaymentInput,
  SupplierSummary,
  CloseShiftInput,
  CustomerInput,
  CustomerSummary,
  FinalizeSaleInput,
  HeldCartSummary,
  HoldCartInput,
  PosLookup,
  ReturnSaleInput,
  SaleDetail,
  SaleFilter,
  SaleListItem,
  ShiftSummary,
  ShiftView,
  VoidSaleInput,
  Category,
  ImportCommitResult,
  ImportMapping,
  ImportOptions,
  ImportParseResult,
  ImportPreview,
  IpcResult,
  LicenseStatus,
  OpeningStockInput,
  Permission,
  ProductDetail,
  ProductFilter,
  ProductInput,
  ProductListItem,
  ProductPage,
  ProductPatch,
  ReceiveStockInput,
  Role,
  StockAlertSummary,
  StockCard,
  StocktakeDetail,
  StocktakeLineView,
  StocktakeSummary,
  StoreProfile,
  SyncStatus,
  WasteInput,
} from '@grocerypos/shared';

/** A user shown on the login screen. Never carries PIN material. */
export interface LoginCandidate {
  id: string;
  name: string;
  role: string;
  locked: boolean;
}

export interface LoginRequest {
  userId: string;
  pin: string;
}

export type LoginResponse =
  | { ok: true; session: AuthSession }
  | {
      ok: false;
      reason: 'invalid_pin' | 'locked' | 'inactive' | 'not_found';
      attemptsLeft: number;
      lockedUntil: string | null;
    };

export interface FirstRunRequest {
  storeName: string;
  addressLine?: string | null;
  phone?: string | null;
  taxId?: string | null;
  receiptFooter?: string | null;
  logoDataUrl?: string | null;
  currencyLabel?: string;
  ownerName: string;
  ownerPin: string;
  settings?: Partial<AppSettings>;
}

export interface FirstRunResponse {
  store: StoreProfile;
  ownerUserId: string;
  settings: AppSettings;
}

export interface CreateUserRequest {
  name: string;
  role: Role;
  pin: string;
  grants?: Permission[];
  revoked?: Permission[];
  maxDiscountBp?: number | null;
  maxDiscountCentimes?: number | null;
}

export interface UpdateUserRequest {
  id: string;
  name?: string;
  role?: Role;
  grants?: Permission[];
  revoked?: Permission[];
  active?: boolean;
  maxDiscountBp?: number | null;
  maxDiscountCentimes?: number | null;
}

export interface AuditListRequest {
  fromIso?: string;
  toIso?: string;
  action?: string;
  actionPrefix?: string;
  userId?: string;
  entityId?: string;
  limit?: number;
  offset?: number;
}

export interface IntegrityResponse {
  ok: boolean;
  problems: string[];
  stockMismatchCount: number;
  balanceMismatchCount: number;
  foreignKeyViolationCount: number;
  durationMs: number;
}

export interface UpdateStoreRequest {
  name?: string;
  addressLine?: string | null;
  phone?: string | null;
  taxId?: string | null;
  receiptFooter?: string | null;
  logoDataUrl?: string | null;
  currencyLabel?: string;
}

export interface SaveCategoryRequest {
  id?: string;
  nameAr: string;
  nameFr?: string | null;
  sortOrder?: number;
  color?: string | null;
}

export interface SearchProductsRequest {
  query: string;
  limit?: number;
  includeInactive?: boolean;
  categoryId?: string | null;
}

export interface CreateProductRequest {
  product: ProductInput;
  /** First count. Needs `stock.receive` on top of `product.create`. */
  opening?: OpeningStockInput | null;
}

export interface StockCardRequest {
  productId: string;
  limit?: number;
  offset?: number;
}

export interface StockOpResult {
  /** Quantity on hand after the operation, in thousandths. */
  balanceThousandths: number;
}

export interface CountRequest {
  stocktakeId: string;
  productId: string;
  countedQtyThousandths: number;
  note?: string | null;
}

export interface ApplyStocktakeResult {
  adjustedProducts: number;
  unchangedProducts: number;
  /** Value of the net change at average cost; `null` when the user may not see costs. */
  netValueCentimes: number | null;
}

/** Bytes of a file the user picked, handed to the main process (never a path). */
export interface ImportParseRequest {
  fileName: string;
  bytes: Uint8Array;
}

export interface ImportRunRequest {
  parseId: string;
  mapping: ImportMapping;
  options: ImportOptions;
}

export interface TemplateFile {
  fileName: string;
  bytes: Uint8Array;
}

export interface SaveFileRequest {
  suggestedName: string;
  bytes: Uint8Array;
}

export interface SaveFileResponse {
  saved: boolean;
  /** Only the file NAME is returned — enough for a toast, no path leakage into the UI state. */
  fileName: string | null;
}

/**
 * Every channel, with its request and response types.
 * Adding a channel here and forgetting the handler is a compile error, and
 * vice versa — see `assertAllChannelsHandled` in `src/main/ipc/register.ts`.
 */
export interface ApiMap {
  'app:bootstrap': { req: void; res: AppBootstrap };
  'app:integrityCheck': { req: { quick?: boolean } | void; res: IntegrityResponse };
  'app:openDataFolder': { req: void; res: { opened: boolean } };

  'settings:read': { req: void; res: AppSettings };
  'settings:write': { req: Partial<AppSettings>; res: AppSettings };

  'firstRun:complete': { req: FirstRunRequest; res: FirstRunResponse };

  'store:read': { req: void; res: StoreProfile | null };
  'store:update': { req: UpdateStoreRequest; res: StoreProfile };

  'auth:candidates': { req: void; res: LoginCandidate[] };
  'auth:login': { req: LoginRequest; res: LoginResponse };
  'auth:logout': { req: void; res: { ok: true } };
  'auth:session': { req: void; res: AuthSession | null };
  'auth:unlock': { req: { userId: string }; res: { ok: true } };

  'users:list': { req: { includeInactive?: boolean } | void; res: AppUser[] };
  'users:create': { req: CreateUserRequest; res: AppUser };
  'users:update': { req: UpdateUserRequest; res: AppUser };
  'users:changePin': { req: { userId: string; newPin: string }; res: { ok: true } };

  'audit:list': { req: AuditListRequest | void; res: AuditEntry[] };
  'audit:count': { req: Omit<AuditListRequest, 'limit' | 'offset'> | void; res: number };

  'categories:list': { req: void; res: Category[] };
  'categories:save': { req: SaveCategoryRequest; res: Category };
  'categories:delete': { req: { id: string }; res: { movedProducts: number } };

  'products:search': { req: SearchProductsRequest; res: ProductListItem[] };
  'products:list': { req: ProductFilter | void; res: ProductPage };
  'products:get': { req: { id: string }; res: ProductDetail };
  'products:byBarcode': { req: { barcode: string }; res: BarcodeHit | null };
  'products:create': { req: CreateProductRequest; res: ProductDetail };
  'products:update': { req: { id: string; patch: ProductPatch }; res: ProductDetail };
  'products:delete': { req: { id: string }; res: { ok: true } };

  'stock:receive': { req: ReceiveStockInput; res: StockOpResult };
  'stock:adjust': { req: AdjustStockInput; res: StockOpResult };
  'stock:waste': { req: WasteInput; res: StockOpResult };
  'stock:card': { req: StockCardRequest; res: StockCard };
  'stock:alerts': { req: { limit?: number } | void; res: StockAlertSummary };

  'stocktake:list': { req: void; res: StocktakeSummary[] };
  'stocktake:start': { req: { label?: string | null }; res: StocktakeSummary };
  'stocktake:get': { req: { id: string }; res: StocktakeDetail };
  'stocktake:count': { req: CountRequest; res: StocktakeLineView };
  'stocktake:clear': { req: { stocktakeId: string; productId: string }; res: { ok: true } };
  'stocktake:apply': { req: { id: string }; res: ApplyStocktakeResult };
  'stocktake:cancel': { req: { id: string }; res: { ok: true } };

  'import:parse': { req: ImportParseRequest; res: ImportParseResult };
  'import:preview': { req: ImportRunRequest; res: ImportPreview };
  'import:commit': { req: ImportRunRequest; res: ImportCommitResult };
  'import:drop': { req: { parseId: string }; res: { ok: true } };
  'import:template': { req: { format: 'csv' | 'xlsx' }; res: TemplateFile };

  'files:saveAs': { req: SaveFileRequest; res: SaveFileResponse };

  'print:printers': { req: void; res: string[] };
  'print:receipt': { req: { saleId: string; duplicate?: boolean; preview?: boolean; labels: Record<string, string> }; res: { html: string | null } };
  'print:labels': { req: { items: { productId: string; copies: number }[]; widthMm: number; heightMm: number; preview?: boolean }; res: { html: string | null } };
  'print:test': { req: void; res: void };
  'drawer:open': { req: void; res: void };
  'suppliers:list': { req: { query?: string; includeInactive?: boolean }; res: SupplierSummary[] };
  'suppliers:save': { req: SupplierInput; res: SupplierSummary };
  'suppliers:statement': { req: { id: string }; res: PartnerStatement<SupplierSummary> };
  'suppliers:pay': { req: SupplierPaymentInput; res: SupplierSummary };
  'purchases:create': { req: PurchaseInput; res: PurchaseDetail };
  'purchases:list': { req: { supplierId?: string; limit?: number }; res: PurchaseListItem[] };
  'purchases:get': { req: { id: string }; res: PurchaseDetail };
  'customers:list': { req: { query?: string; debtOnly?: boolean; includeInactive?: boolean }; res: CustomerDetail[] };
  'customers:update': { req: CustomerEdit; res: CustomerDetail };
  'customers:creditLimit': { req: { id: string; limitCentimes: number }; res: CustomerDetail };
  'customers:collect': { req: CollectDebtInput; res: CustomerDetail };
  'customers:writeOff': { req: { id: string; amountCentimes: number; reason: string }; res: CustomerDetail };
  'customers:statement': { req: { id: string }; res: PartnerStatement<CustomerDetail> };
  'dashboard:get': { req: void; res: DashboardData };
  'reports:sales': { req: ReportPeriod; res: SalesReport };
  'reports:products': { req: ReportPeriod; res: ProductsReport };
  'reports:stock': { req: void; res: StockReport };
  'reports:cash': { req: ReportPeriod; res: CashReport };
  'reports:debts': { req: void; res: DebtsReport };
  'reports:export': { req: { table: ExportTable; format: ExportFormat }; res: { saved: boolean; fileName: string | null } };
  'backup:list': { req: void; res: BackupInfo[] };
  'backup:create': { req: void; res: BackupInfo };
  'backup:export': { req: { fileName: string }; res: { saved: boolean; fileName: string | null } };
  'backup:restore': { req: { fileName: string | null }; res: { staged: boolean; storeName: string | null } };
  'backup:restart': { req: void; res: void };
  'pos:lookup': { req: { code: string }; res: PosLookup };
  'pos:quickPicks': { req: void; res: ProductListItem[] };
  'sales:finalize': { req: FinalizeSaleInput; res: SaleDetail };
  'sales:get': { req: { id: string }; res: SaleDetail };
  'sales:list': { req: SaleFilter; res: SaleListItem[] };
  'sales:void': { req: VoidSaleInput; res: SaleDetail };
  'sales:return': { req: ReturnSaleInput; res: SaleDetail };
  'shifts:current': { req: void; res: ShiftView | null };
  'shifts:open': { req: { openingCashCentimes: number; note?: string | null }; res: ShiftView };
  'shifts:close': { req: CloseShiftInput; res: ShiftSummary };
  'shifts:cash': { req: CashMovementInput; res: ShiftSummary };
  'shifts:summary': { req: { shiftId: string }; res: ShiftSummary };
  'shifts:list': { req: void; res: ShiftView[] };
  'carts:hold': { req: HoldCartInput; res: HeldCartSummary };
  'carts:list': { req: void; res: HeldCartSummary[] };
  'carts:resume': { req: { id: string }; res: { payload: string } };
  'carts:discard': { req: { id: string }; res: void };
  'customers:search': { req: { query: string }; res: CustomerSummary[] };
  'customers:create': { req: CustomerInput; res: CustomerSummary };

  'license:status': { req: void; res: LicenseStatus };
  'demo:set': { req: { on: boolean }; res: void };
  'license:apply': { req: { text: string | null }; res: { applied: boolean; status: LicenseStatus } };
  'sync:status': { req: void; res: SyncStatus };
  'sync:enroll': { req: { code: string }; res: { joined: boolean } };
  'sync:run': { req: void; res: { ran: boolean; pushed: number; pulled: number; error: string | null; needsPins: boolean } };
  'sync:disconnect': { req: void; res: void };
  'sync:pendingUsers': { req: void; res: { id: string; name: string; role: string }[] };
  'sync:setPin': { req: { userId: string; pin: string }; res: void };
  'update:check': { req: void; res: { picked: boolean; ok: boolean; version: string | null; notes: string | null; reason: string | null } };
  'update:install': { req: void; res: void };
  'diagnostics:export': { req: void; res: { savedAs: string | null } };
}

export type Channel = keyof ApiMap;
export type RequestOf<K extends Channel> = ApiMap[K]['req'];
export type ResponseOf<K extends Channel> = ApiMap[K]['res'];

/**
 * The allow-list the preload bridge checks before forwarding anything.
 * A channel not in this array simply cannot be invoked from the renderer.
 */
export const CHANNELS = [
  'app:bootstrap',
  'app:integrityCheck',
  'app:openDataFolder',
  'settings:read',
  'settings:write',
  'firstRun:complete',
  'store:read',
  'store:update',
  'auth:candidates',
  'auth:login',
  'auth:logout',
  'auth:session',
  'auth:unlock',
  'users:list',
  'users:create',
  'users:update',
  'users:changePin',
  'audit:list',
  'audit:count',
  'categories:list',
  'categories:save',
  'categories:delete',
  'products:search',
  'products:list',
  'products:get',
  'products:byBarcode',
  'products:create',
  'products:update',
  'products:delete',
  'stock:receive',
  'stock:adjust',
  'stock:waste',
  'stock:card',
  'stock:alerts',
  'stocktake:list',
  'stocktake:start',
  'stocktake:get',
  'stocktake:count',
  'stocktake:clear',
  'stocktake:apply',
  'stocktake:cancel',
  'import:parse',
  'import:preview',
  'import:commit',
  'import:drop',
  'import:template',
  'files:saveAs',
  'print:printers',
  'print:receipt',
  'print:labels',
  'print:test',
  'drawer:open',
  'suppliers:list',
  'suppliers:save',
  'suppliers:statement',
  'suppliers:pay',
  'purchases:create',
  'purchases:list',
  'purchases:get',
  'customers:list',
  'customers:update',
  'customers:creditLimit',
  'customers:collect',
  'customers:writeOff',
  'customers:statement',
  'dashboard:get',
  'reports:sales',
  'reports:products',
  'reports:stock',
  'reports:cash',
  'reports:debts',
  'reports:export',
  'backup:list',
  'backup:create',
  'backup:export',
  'backup:restore',
  'backup:restart',
  'pos:lookup',
  'pos:quickPicks',
  'sales:finalize',
  'sales:get',
  'sales:list',
  'sales:void',
  'sales:return',
  'shifts:current',
  'shifts:open',
  'shifts:close',
  'shifts:cash',
  'shifts:summary',
  'shifts:list',
  'carts:hold',
  'carts:list',
  'carts:resume',
  'carts:discard',
  'customers:search',
  'customers:create',
  'license:status',
  'license:apply',
  'demo:set',
  'sync:status',
  'sync:enroll',
  'sync:run',
  'sync:disconnect',
  'sync:pendingUsers',
  'sync:setPin',
  'update:check',
  'update:install',
  'diagnostics:export',
] as const satisfies readonly Channel[];

/** Events the main process pushes to the renderer (one-way). */
export const EVENTS = ['session:changed', 'sync:changed', 'license:changed', 'app:alert'] as const;
export type EventName = (typeof EVENTS)[number];

export interface EventPayloads {
  'session:changed': AuthSession | null;
  'sync:changed': SyncStatus;
  'license:changed': LicenseStatus;
  'app:alert': { level: 'info' | 'warn' | 'error'; messageKey: string; details?: Record<string, unknown> };
}

/** The object `window.api` exposes. */
export interface DesktopApi {
  invoke: <K extends Channel>(channel: K, payload?: RequestOf<K>) => Promise<IpcResult<ResponseOf<K>>>;
  on: <E extends EventName>(event: E, listener: (payload: EventPayloads[E]) => void) => () => void;
  platform: NodeJS.Platform;
  appVersion: string;
}
