import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, FileSpreadsheet, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { listClassSections } from "@/features/academics/academicsApi";
import {
  commitExcelImport,
  downloadErrorReport,
  inspectExcelSheet,
  listImportHistory,
  previewExcelImport,
  uploadStudentExcel,
} from "@/features/imports/importsApi";
import { extractApiErrorMessage } from "@/services/api";
import type { ExcelImportJob, ExcelPreviewResponse } from "@/types/academics";

const SYSTEM_FIELD_DEFINITIONS = [
  { key: "registration_number", label: "Registration Number", required: true },
  { key: "full_name", label: "Student Full Name", required: true },
  { key: "roll_number", label: "Roll Number", required: false },
  { key: "email", label: "Email", required: false },
  { key: "phone", label: "Phone", required: false },
  { key: "date_of_birth", label: "Date of Birth", required: false },
  { key: "guardian_name", label: "Guardian Name", required: false },
];

export function StudentImportPage() {
  const qc = useQueryClient();
  const [classSectionId, setClassSectionId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [job, setJob] = useState<ExcelImportJob | null>(null);
  const [selectedSheet, setSelectedSheet] = useState("");
  const [columnMapping, setColumnMapping] = useState<Record<string, string>>({});
  const [duplicatePolicy, setDuplicatePolicy] = useState<"FAIL_ON_DUPLICATE" | "SKIP_DUPLICATES">("FAIL_ON_DUPLICATE");
  const [skipInvalidRows, setSkipInvalidRows] = useState(false);
  const [preview, setPreview] = useState<ExcelPreviewResponse | null>(null);
  const [committedJob, setCommittedJob] = useState<ExcelImportJob | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const classes = useQuery({ queryKey: ["classes"], queryFn: listClassSections });
  const history = useQuery({ queryKey: ["import-history"], queryFn: listImportHistory });

  const uploadMut = useMutation({
    mutationFn: () => {
      if (!file || !classSectionId) throw new Error("Select a class section and an .xlsx file.");
      return uploadStudentExcel(file, classSectionId);
    },
    onSuccess: (data) => {
      setErrorMsg(null);
      setJob(data);
      setSelectedSheet(data.selected_sheet);
      setPreview(null);
      setCommittedJob(null);
      // Auto-suggest obvious header matches without assuming fixed order
      const autoMap: Record<string, string> = {};
      for (const field of SYSTEM_FIELD_DEFINITIONS) {
        const match = data.detected_headers.find(
          (h) => h.toLowerCase().replace(/[^a-z0-9]/g, "") === field.key.replace(/_/g, "")
        );
        if (match) autoMap[field.key] = match;
      }
      setColumnMapping(autoMap);
    },
    onError: (err) => setErrorMsg(extractApiErrorMessage(err)),
  });

  const inspectMut = useMutation({
    mutationFn: (sheet: string) => inspectExcelSheet(job!.id, sheet),
    onSuccess: (data) => {
      setErrorMsg(null);
      setJob(data);
      setSelectedSheet(data.selected_sheet);
      setPreview(null);
      const autoMap: Record<string, string> = {};
      for (const field of SYSTEM_FIELD_DEFINITIONS) {
        const match = data.detected_headers.find(
          (h) => h.toLowerCase().replace(/[^a-z0-9]/g, "") === field.key.replace(/_/g, "")
        );
        if (match) autoMap[field.key] = match;
      }
      setColumnMapping(autoMap);
    },
    onError: (err) => setErrorMsg(extractApiErrorMessage(err)),
  });

  const previewMut = useMutation({
    mutationFn: () =>
      previewExcelImport(job!.id, {
        selected_sheet: selectedSheet,
        column_mapping: columnMapping,
        duplicate_policy: duplicatePolicy,
      }),
    onSuccess: (data) => {
      setErrorMsg(null);
      setPreview(data);
    },
    onError: (err) => setErrorMsg(extractApiErrorMessage(err)),
  });

  const commitMut = useMutation({
    mutationFn: () => commitExcelImport(job!.id, skipInvalidRows),
    onSuccess: (data) => {
      setErrorMsg(null);
      setCommittedJob(data);
      qc.invalidateQueries({ queryKey: ["import-history"] });
      qc.invalidateQueries({ queryKey: ["students"] });
    },
    onError: (err) => setErrorMsg(extractApiErrorMessage(err)),
  });

  const handleDownloadErrors = async () => {
    if (!job) return;
    setErrorMsg(null);
    try {
      const blob = await downloadErrorReport(job.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `import_errors_${job.id}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorMsg(extractApiErrorMessage(err));
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Excel Student Import Wizard</h1>
        <p className="text-sm text-muted-foreground">
          Upload an .xlsx workbook, select worksheet, map columns dynamically, preview row validation, and commit transactionally.
        </p>
      </div>

      {errorMsg && (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-2 text-sm text-destructive">
          {errorMsg}
        </div>
      )}

      {/* Step 1: Upload */}
      <Card>
        <CardHeader><CardTitle className="text-base">Step 1: Upload Workbook & Target Class</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-3 items-end">
          <div>
            <Label htmlFor="target-class">Target Class Section</Label>
            <select
              id="target-class"
              className="mt-1 h-10 w-full rounded-md border px-3 text-sm"
              value={classSectionId}
              onChange={(e) => setClassSectionId(e.target.value)}
            >
              <option value="">Select class...</option>
              {(classes.data || []).map((c) => (
                <option key={c.id} value={c.id}>{c.course_code} {c.name} ({c.semester_name})</option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="excel-file">Excel File (.xlsx, max 10 MB)</Label>
            <input
              id="excel-file"
              type="file"
              accept=".xlsx"
              className="mt-1 block w-full text-sm"
              onChange={(e) => setFile(e.target.files?.[0] || null)}
            />
          </div>
          <Button disabled={uploadMut.isPending || !file || !classSectionId} onClick={() => uploadMut.mutate()}>
            <Upload className="mr-1.5 h-4 w-4" />
            {uploadMut.isPending ? "Reading Workbook..." : "Upload & Inspect"}
          </Button>
        </CardContent>
      </Card>

      {/* Step 2-5: Sheet & Column Mapping */}
      {job && !committedJob && (
        <Card>
          <CardHeader><CardTitle className="text-base">Step 2: Worksheet & Column Mapping ({job.original_filename})</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="sheet-select">Worksheet</Label>
                <select
                  id="sheet-select"
                  className="mt-1 h-10 w-full rounded-md border px-3 text-sm"
                  value={selectedSheet}
                  onChange={(e) => inspectMut.mutate(e.target.value)}
                >
                  {job.available_sheets.map((sh) => <option key={sh} value={sh}>{sh}</option>)}
                </select>
              </div>
              <div>
                <Label htmlFor="dup-policy">Duplicate Registration Policy</Label>
                <select
                  id="dup-policy"
                  className="mt-1 h-10 w-full rounded-md border px-3 text-sm"
                  value={duplicatePolicy}
                  onChange={(e) => setDuplicatePolicy(e.target.value as "FAIL_ON_DUPLICATE" | "SKIP_DUPLICATES")}
                >
                  <option value="FAIL_ON_DUPLICATE">Fail Entire Import if Duplicates Exist</option>
                  <option value="SKIP_DUPLICATES">Skip Duplicate Rows & Import Valid Rows</option>
                </select>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {SYSTEM_FIELD_DEFINITIONS.map((field) => (
                <div key={field.key}>
                  <Label htmlFor={`map-${field.key}`}>
                    {field.label} {field.required && <span className="text-destructive">*</span>}
                  </Label>
                  <select
                    id={`map-${field.key}`}
                    className="mt-1 h-10 w-full rounded-md border px-3 text-sm"
                    value={columnMapping[field.key] || ""}
                    onChange={(e) =>
                      setColumnMapping((prev) => ({ ...prev, [field.key]: e.target.value }))
                    }
                  >
                    <option value="">-- Not Mapped --</option>
                    {job.detected_headers.map((h) => (
                      <option key={h} value={h}>{h}</option>
                    ))}
                  </select>
                </div>
              ))}
            </div>

            <Button disabled={previewMut.isPending} onClick={() => previewMut.mutate()}>
              <FileSpreadsheet className="mr-1.5 h-4 w-4" />
              {previewMut.isPending ? "Validating Rows..." : "Validate & Preview"}
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Step 6-11: Preview, Row Errors, Error Report & Commit */}
      {preview && !committedJob && (
        <Card>
          <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <CardTitle className="text-base">Step 3: Validation Preview & Confirmation</CardTitle>
            {preview.has_error_report && (
              <Button variant="outline" size="sm" onClick={handleDownloadErrors}>
                <Download className="mr-1.5 h-4 w-4" /> Download Error Report (.xlsx)
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-sm">
              <div className="rounded border p-3"><p className="text-muted-foreground">Total Rows</p><p className="text-xl font-bold">{preview.summary.total_rows}</p></div>
              <div className="rounded border p-3"><p className="text-muted-foreground">Valid</p><p className="text-xl font-bold text-emerald-600">{preview.summary.valid_rows}</p></div>
              <div className="rounded border p-3"><p className="text-muted-foreground">Duplicates</p><p className="text-xl font-bold text-amber-600">{preview.summary.duplicate_rows}</p></div>
              <div className="rounded border p-3"><p className="text-muted-foreground">Errors</p><p className="text-xl font-bold text-destructive">{preview.summary.failed_rows}</p></div>
            </div>

            <div className="overflow-x-auto max-h-72 overflow-y-auto border rounded">
              <table className="w-full text-xs">
                <thead className="bg-muted/50 sticky top-0">
                  <tr className="border-b text-left"><th className="p-2">Row</th><th className="p-2">Status</th><th className="p-2">Reg No</th><th className="p-2">Full Name</th><th className="p-2">Issues</th></tr>
                </thead>
                <tbody>
                  {preview.preview_rows.map((r) => (
                    <tr key={r.row_number} className="border-b">
                      <td className="p-2">{r.row_number}</td>
                      <td className="p-2 font-semibold">{r.status}</td>
                      <td className="p-2">{r.registration_number || "—"}</td>
                      <td className="p-2">{r.full_name || "—"}</td>
                      <td className="p-2 text-destructive">{r.errors.join("; ") || "OK"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {preview.summary.failed_rows > 0 && (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={skipInvalidRows} onChange={(e) => setSkipInvalidRows(e.target.checked)} />
                Explicitly skip {preview.summary.failed_rows} invalid row(s) and import remaining valid rows
              </label>
            )}

            <Button disabled={commitMut.isPending} onClick={() => commitMut.mutate()}>
              {commitMut.isPending ? "Committing..." : "Confirm & Commit Import"}
            </Button>
          </CardContent>
        </Card>
      )}

      {committedJob && (
        <Card className="border-emerald-500/40">
          <CardHeader><CardTitle className="text-base text-emerald-700">Import Completed</CardTitle></CardHeader>
          <CardContent className="text-sm space-y-1">
            <p>Inserted: <strong>{committedJob.inserted_rows}</strong> | Skipped: <strong>{committedJob.skipped_rows}</strong> | Duplicates: <strong>{committedJob.duplicate_rows}</strong> | Failed: <strong>{committedJob.failed_rows}</strong></p>
          </CardContent>
        </Card>
      )}

      {/* Import History */}
      <Card>
        <CardHeader><CardTitle className="text-base">Import History</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-muted-foreground"><th className="py-2">File</th><th>Class</th><th>Status</th><th>Inserted</th><th>Skipped</th><th>Uploader</th></tr></thead>
              <tbody>
                {(history.data || []).map((h) => (
                  <tr key={h.id} className="border-b">
                    <td className="py-2 font-medium">{h.original_filename}</td>
                    <td>{h.class_section_name}</td>
                    <td>{h.status}</td>
                    <td>{h.inserted_rows}</td>
                    <td>{h.skipped_rows}</td>
                    <td>{h.uploaded_by_name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
