import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  IMPORT_FIELDS,
  toCsv,
  type ImportCommitResult,
  type ImportField,
  type ImportMapping,
  type ImportOptions,
  type ImportParseResult,
  type ImportPreview,
  type ImportRowIssue,
  type ImportRowResult,
} from "@grocerypos/shared";
import { tryCall } from "../lib/api.js";
import { utf8 } from "../lib/catalog.js";
import { formatInteger } from "../lib/format.js";
import {
  useAppStore,
  useFormatContext,
  usePermission,
} from "../store/app.store.js";
import {
  Badge,
  Banner,
  Button,
  ConfirmModal,
  Modal,
  Select,
  Spinner,
} from "../components/ui.jsx";

const MAX_BYTES = 25 * 1024 * 1024;
type Step = "file" | "columns" | "check" | "done";
const STEPS: Step[] = ["file", "columns", "check", "done"];

/** The fields a shopkeeper must map for the import to make sense; everything else is optional. */
const NEEDS_NAME: ImportField = "nameAr";

/**
 * Import products from Excel or CSV (§4.4): choose file → match columns →
 * review every row → import.
 *
 * Nothing is written until the last click, and the review step shows exactly
 * what will happen to each row — new, updated, skipped or rejected with the
 * reason in plain words and the line number Excel shows.
 */
export function ImportWizard({ onClose }: { onClose: () => void }): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const toast = useAppStore((s) => s.toast);
  const canEditPrice = usePermission("product.edit_price");

  const [step, setStep] = useState<Step>("file");
  const [parsed, setParsed] = useState<ImportParseResult | null>(null);
  const [mapping, setMapping] = useState<ImportMapping>({});
  const [options, setOptions] = useState<ImportOptions>({
    existing: "skip",
    adjustExistingStock: false,
    createCategories: true,
  });
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [result, setResult] = useState<ImportCommitResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [confirmErrors, setConfirmErrors] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const parseIdRef = useRef<string | null>(null);

  // A half-finished import must not leave its file sitting in memory.
  useEffect(
    () => () => {
      const id = parseIdRef.current;
      if (id !== null) void tryCall("import:drop", { parseId: id });
    },
    [],
  );

  const saveFile = useCallback(
    async (suggestedName: string, bytes: Uint8Array): Promise<void> => {
      const r = await tryCall("files:saveAs", { suggestedName, bytes });
      if (r.ok) {
        if (r.data.saved)
          toast("ok", t("import.saved", { name: r.data.fileName ?? "" }));
      } else {
        toast("error", t(r.error.messageKey));
      }
    },
    [t, toast],
  );

  const downloadTemplate = async (format: "csv" | "xlsx"): Promise<void> => {
    const r = await tryCall("import:template", { format });
    if (!r.ok) {
      toast("error", t(r.error.messageKey));
      return;
    }
    await saveFile(r.data.fileName, r.data.bytes);
  };

  const readFile = async (file: File): Promise<void> => {
    setError(null);
    if (file.size > MAX_BYTES) {
      setError(t("import.error.too_large"));
      return;
    }
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const r = await tryCall("import:parse", { fileName: file.name, bytes });
      if (!r.ok) {
        setError(t(r.error.messageKey));
        return;
      }
      parseIdRef.current = r.data.parseId;
      setParsed(r.data);
      setMapping(r.data.suggestedMapping);
      setStep("columns");
    } finally {
      setBusy(false);
    }
  };

  const mappingProblem = (): string | null => {
    const used = new Set<number>();
    for (const field of IMPORT_FIELDS) {
      const column = mapping[field];
      if (column === undefined || column === null) continue;
      if (used.has(column)) return t("import.error.column_twice");
      used.add(column);
    }
    const name = mapping[NEEDS_NAME];
    const nameFr = mapping.nameFr;
    if (
      (name === undefined || name === null) &&
      (nameFr === undefined || nameFr === null)
    )
      return t("import.error.name_column_required");
    return null;
  };

  const runPreview = async (): Promise<void> => {
    if (parsed === null) return;
    const problem = mappingProblem();
    if (problem !== null) {
      setError(problem);
      return;
    }
    setError(null);
    setBusy(true);
    setPreview(null);
    setStep("check");
    try {
      const r = await tryCall("import:preview", {
        parseId: parsed.parseId,
        mapping,
        options,
      });
      if (r.ok) setPreview(r.data);
      else {
        setError(t(r.error.messageKey));
        setStep("columns");
      }
    } finally {
      setBusy(false);
    }
  };

  const commit = async (): Promise<void> => {
    if (parsed === null) return;
    setError(null);
    setBusy(true);
    try {
      const r = await tryCall("import:commit", {
        parseId: parsed.parseId,
        mapping,
        options,
      });
      if (r.ok) {
        parseIdRef.current = null; // the main process dropped it
        setResult(r.data);
        setStep("done");
      } else {
        setError(t(r.error.messageKey));
      }
    } finally {
      setBusy(false);
    }
  };

  const issueText = (i: ImportRowIssue, kind: "issue" | "warning"): string => {
    const base = t(`import.${kind}.${i.code}`);
    return i.detail !== undefined && i.detail !== ""
      ? `${base} (${i.detail})`
      : base;
  };

  const downloadErrors = async (): Promise<void> => {
    if (preview === null) return;
    const rows: string[][] = [
      [
        t("import.line"),
        t("products.nameAr"),
        t("products.barcodes"),
        t("import.countError"),
      ],
    ];
    for (const r of preview.errorRows) {
      rows.push([
        String(r.line),
        r.nameAr,
        r.barcode ?? "",
        r.issues.map((i) => issueText(i, "issue")).join(" | "),
      ]);
    }
    await saveFile(`${t("import.errorReportName")}.csv`, utf8(toCsv(rows)));
  };

  const num = (n: number): string => formatInteger(n, fmt);
  const stepIndex = STEPS.indexOf(step);
  const canCommit =
    preview !== null && preview.counts.new + preview.counts.update > 0 && !busy;

  const columnOptions = (parsed?.headers ?? []).map((h, i) => ({
    value: i,
    label: `${i + 1} — ${h === "" ? "…" : h}`,
  }));
  const FIELD_ORDER: ImportField[] = [
    "nameAr",
    "nameFr",
    "barcode",
    "price",
    "cost",
    "stock",
    "category",
    "unit",
    "wholesalePrice",
    "taxPercent",
    "minStock",
    "expiryDate",
    "sku",
    "unitsPerPack",
    "quickPick",
  ];

  return (
    <>
      <Modal
        size="xl"
        title={t("import.title")}
        onClose={step === "done" || !busy ? onClose : () => {}}
        footer={
          step === "file" ? (
            <Button onClick={onClose}>{t("app.cancel")}</Button>
          ) : step === "columns" ? (
            <>
              <Button onClick={() => setStep("file")} disabled={busy}>
                {t("app.back")}
              </Button>
              <Button
                variant="primary"
                onClick={() => void runPreview()}
                disabled={busy}
              >
                {t("app.next")}
              </Button>
            </>
          ) : step === "check" ? (
            <>
              <Button onClick={() => setStep("columns")} disabled={busy}>
                {t("app.back")}
              </Button>
              <Button
                variant="primary"
                disabled={!canCommit}
                onClick={() => {
                  if (preview !== null && preview.counts.error > 0)
                    setConfirmErrors(true);
                  else void commit();
                }}
              >
                {busy ? t("import.committing") : t("import.commit")}
              </Button>
            </>
          ) : (
            <Button variant="primary" onClick={onClose}>
              {t("import.finish")}
            </Button>
          )
        }
      >
        <div className="stepper" aria-hidden="true">
          {STEPS.map((s, i) => (
            <span
              key={s}
              className="step-dot"
              data-state={
                i < stepIndex ? "done" : i === stepIndex ? "current" : "todo"
              }
            />
          ))}
        </div>

        {error !== null && (
          <div style={{ marginBlockEnd: "var(--s-4)" }}>
            <Banner tone="danger">{error}</Banner>
          </div>
        )}

        {step === "file" && (
          <div className="stack">
            <div
              className="dropzone"
              data-over={dragging}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                const file = e.dataTransfer.files[0];
                if (file !== undefined) void readFile(file);
              }}
            >
              {busy ? (
                <Spinner label={t("import.reading")} />
              ) : (
                <>
                  <Button
                    variant="primary"
                    size="lg"
                    onClick={() => fileInput.current?.click()}
                  >
                    {t("import.choose")}
                  </Button>
                  <span className="muted">{t("import.drop")}</span>
                  <span className="small faint">{t("import.formats")}</span>
                </>
              )}
              <input
                ref={fileInput}
                type="file"
                hidden
                data-testid="import-file"
                accept=".xlsx,.xlsm,.csv,.txt,.tsv"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file !== undefined) void readFile(file);
                  e.target.value = "";
                }}
              />
            </div>
            <div className="row wrap">
              <span className="muted">{t("import.template")}:</span>
              <Button size="sm" onClick={() => void downloadTemplate("xlsx")}>
                {t("import.templateXlsx")}
              </Button>
              <Button size="sm" onClick={() => void downloadTemplate("csv")}>
                {t("import.templateCsv")}
              </Button>
            </div>
          </div>
        )}

        {step === "columns" && parsed !== null && (
          <div className="stack">
            <div className="row wrap small muted">
              <span>
                {t("import.file")}: <strong dir="ltr">{parsed.fileName}</strong>
              </span>
              <span>
                {t("import.rows")}: <strong>{num(parsed.rowCount)}</strong>
              </span>
            </div>
            {parsed.truncated && (
              <Banner tone="warn">{t("import.truncated")}</Banner>
            )}
            {parsed.warnings.map((w) => (
              <Banner key={w} tone="warn">
                {w}
              </Banner>
            ))}
            <p className="muted">{t("import.mappingHint")}</p>

            <div className="table-wrap scroll-y">
              <table className="table">
                <thead>
                  <tr>
                    <th />
                    <th>{t("import.sample")}</th>
                  </tr>
                </thead>
                <tbody>
                  {FIELD_ORDER.map((field) => {
                    const column = mapping[field];
                    const samples =
                      column === undefined || column === null
                        ? []
                        : parsed.sample.slice(0, 3).map((r) => r[column] ?? "");
                    return (
                      <tr key={field}>
                        <td style={{ minWidth: 300 }}>
                          <div className="small" style={{ marginBlockEnd: 4 }}>
                            <strong>{t(`import.field.${field}`)}</strong>
                          </div>
                          <Select<number>
                            value={column ?? -1}
                            onChange={(v) =>
                              setMapping((m) => ({
                                ...m,
                                [field]: v < 0 ? null : v,
                              }))
                            }
                            options={[
                              { value: -1, label: t("import.notMapped") },
                              ...columnOptions,
                            ]}
                          />
                        </td>
                        <td className="small muted clip" dir="auto">
                          {samples.filter((s) => s !== "").join("  ·  ")}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <h4 className="section-title">{t("import.optExisting")}</h4>
            <div className="row wrap">
              <label className="row">
                <input
                  type="radio"
                  name="existing"
                  checked={options.existing === "skip"}
                  onChange={() => setOptions({ ...options, existing: "skip" })}
                />
                {t("import.optSkip")}
              </label>
              <label className="row">
                <input
                  type="radio"
                  name="existing"
                  checked={options.existing === "update"}
                  onChange={() =>
                    setOptions({ ...options, existing: "update" })
                  }
                />
                {t("import.optUpdate")}
              </label>
              {options.existing === "update" && !canEditPrice && (
                <Badge tone="warn">{t("products.priceNeedsRight")}</Badge>
              )}
            </div>
            <label className="row">
              <input
                type="checkbox"
                checked={options.adjustExistingStock}
                onChange={(e) =>
                  setOptions({
                    ...options,
                    adjustExistingStock: e.target.checked,
                  })
                }
              />
              {t("import.optAdjustStock")}
            </label>
            <label className="row">
              <input
                type="checkbox"
                checked={options.createCategories}
                onChange={(e) =>
                  setOptions({ ...options, createCategories: e.target.checked })
                }
              />
              {t("import.optCreateCategories")}
            </label>
          </div>
        )}

        {step === "check" && (
          <div className="stack">
            {preview === null ? (
              <Spinner label={t("import.checking")} />
            ) : (
              <>
                <div className="count-grid">
                  <div className="count-tile">
                    <span className="small muted">{t("import.countNew")}</span>
                    <strong className="gain">{num(preview.counts.new)}</strong>
                  </div>
                  <div className="count-tile">
                    <span className="small muted">
                      {t("import.countUpdate")}
                    </span>
                    <strong>{num(preview.counts.update)}</strong>
                  </div>
                  <div className="count-tile">
                    <span className="small muted">{t("import.countSkip")}</span>
                    <strong>{num(preview.counts.skip)}</strong>
                  </div>
                  <div className="count-tile">
                    <span className="small muted">
                      {t("import.countError")}
                    </span>
                    <strong
                      className={preview.counts.error > 0 ? "neg" : undefined}
                    >
                      {num(preview.counts.error)}
                    </strong>
                  </div>
                  <div className="count-tile">
                    <span className="small muted">{t("import.countWarn")}</span>
                    <strong>{num(preview.counts.withWarnings)}</strong>
                  </div>
                  {preview.counts.newCategories > 0 && (
                    <div className="count-tile">
                      <span className="small muted">
                        {t("import.countCategories")}
                      </span>
                      <strong>{num(preview.counts.newCategories)}</strong>
                    </div>
                  )}
                </div>

                {preview.counts.error === 0 ? (
                  <Banner tone="ok">{t("import.noErrors")}</Banner>
                ) : (
                  <>
                    <div className="row-between wrap">
                      <h4>{t("import.errorsTitle")}</h4>
                      <Button size="sm" onClick={() => void downloadErrors()}>
                        {t("import.downloadErrors")}
                      </Button>
                    </div>
                    {preview.errorsTruncated && (
                      <p className="small muted">
                        {t("import.errorsTruncated")}
                      </p>
                    )}
                    <RowTable
                      rows={preview.errorRows}
                      issueText={issueText}
                      num={num}
                    />
                  </>
                )}

                {preview.rows.some((r) => r.status !== "error") && (
                  <RowTable
                    rows={preview.rows
                      .filter((r) => r.status !== "error")
                      .slice(0, 40)}
                    issueText={issueText}
                    num={num}
                    showStatus
                  />
                )}
              </>
            )}
          </div>
        )}

        {step === "done" && result !== null && (
          <div className="stack">
            <Banner tone="ok">{t("import.resultTitle")}</Banner>
            <div className="count-grid">
              <div className="count-tile">
                <span className="small muted">{t("import.created")}</span>
                <strong className="gain">{num(result.created)}</strong>
              </div>
              <div className="count-tile">
                <span className="small muted">{t("import.updated")}</span>
                <strong>{num(result.updated)}</strong>
              </div>
              <div className="count-tile">
                <span className="small muted">{t("import.skipped")}</span>
                <strong>{num(result.skipped)}</strong>
              </div>
              <div className="count-tile">
                <span className="small muted">{t("import.errors")}</span>
                <strong className={result.errors > 0 ? "neg" : undefined}>
                  {num(result.errors)}
                </strong>
              </div>
              <div className="count-tile">
                <span className="small muted">
                  {t("import.categoriesCreated")}
                </span>
                <strong>{num(result.categoriesCreated)}</strong>
              </div>
              <div className="count-tile">
                <span className="small muted">
                  {t("import.openingMovements")}
                </span>
                <strong>{num(result.openingMovements)}</strong>
              </div>
            </div>
            <p className="small muted">
              {t("import.took", {
                seconds: (result.durationMs / 1000).toFixed(1),
              })}
            </p>
          </div>
        )}
      </Modal>
      {confirmErrors && preview !== null && (
        <ConfirmModal
          title={t("import.commit")}
          message={t("import.confirmErrors", { count: preview.counts.error })}
          confirmLabel={t("import.commit")}
          onConfirm={() => {
            setConfirmErrors(false);
            void commit();
          }}
          onClose={() => setConfirmErrors(false)}
        />
      )}
    </>
  );
}

function RowTable({
  rows,
  issueText,
  num,
  showStatus = false,
}: {
  rows: ImportRowResult[];
  issueText: (i: ImportRowIssue, kind: "issue" | "warning") => string;
  num: (n: number) => string;
  showStatus?: boolean;
}): ReactNode {
  const { t } = useTranslation();
  return (
    <div className="table-wrap scroll-y">
      <table className="table">
        <thead>
          <tr>
            <th>{t("import.line")}</th>
            {showStatus && <th />}
            <th>{t("products.colName")}</th>
            <th>{t("products.colBarcode")}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.line}>
              <td className="num">{num(r.line)}</td>
              {showStatus && (
                <td>
                  <Badge
                    tone={
                      r.status === "new"
                        ? "ok"
                        : r.status === "update"
                          ? "primary"
                          : "default"
                    }
                  >
                    {t(`import.status.${r.status}`)}
                  </Badge>
                </td>
              )}
              <td className="clip">{r.nameAr}</td>
              <td className="mono small" dir="ltr">
                {r.barcode ?? "—"}
              </td>
              <td className="small">
                {r.issues.map((i, k) => (
                  <div key={`i${k}`} className="neg">
                    {issueText(i, "issue")}
                  </div>
                ))}
                {r.warnings.map((i, k) => (
                  <div key={`w${k}`} style={{ color: "var(--c-warn)" }}>
                    {issueText(i, "warning")}
                  </div>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
