import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import QRCode from "qrcode";
import {
  ArrowUpRight,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Plus,
  Printer,
  QrCode,
  Search,
  Settings2,
  Trash2,
  UserPlus,
  X,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PaginationBar } from "@/components/ui/pagination";
import { listClassSections, listDepartments } from "@/features/academics/academicsApi";
import { useAuth } from "@/features/auth/AuthContext";
import {
  createEnrollmentRequest,
  createStudent,
  createStudentCustomField,
  deleteStudentCustomField,
  listEnrollmentRequests,
  listStudentCustomFields,
  listStudents,
  promoteStudents,
  reviewEnrollmentRequest,
} from "@/features/students/studentsApi";
import { extractApiErrorMessage } from "@/services/api";
import type { CustomFieldType, Student, StudentCustomField } from "@/types/academics";

function StudentQrBadge({ payload, size = 140 }: { payload: string; size?: number }) {
  const [dataUrl, setDataUrl] = useState<string>("");

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(payload, {
      width: size * 2,
      margin: 2,
      errorCorrectionLevel: "M",
    })
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch(() => {
        if (active) setDataUrl("");
      });
    return () => {
      active = false;
    };
  }, [payload, size]);

  if (!dataUrl) {
    return (
      <div
        style={{ width: size, height: size }}
        className="flex items-center justify-center rounded border bg-muted text-[11px] text-muted-foreground"
      >
        Generating QR...
      </div>
    );
  }
  return <img src={dataUrl} alt={`QR Code ${payload}`} width={size} height={size} className="rounded border bg-white p-1" />;
}

export function StudentsPage() {
  const qc = useQueryClient();
  const { hasAnyRole } = useAuth();
  const isAdmin = hasAnyRole(["SUPER_ADMIN", "UNIVERSITY_ADMIN", "DEPARTMENT_ADMIN"]);

  const [search, setSearch] = useState("");
  const [classFilter, setClassFilter] = useState("");
  const [page, setPage] = useState(1);
  const [selectedEnrollmentIds, setSelectedEnrollmentIds] = useState<string[]>([]);
  const [targetClassId, setTargetClassId] = useState("");
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);
  const [showManual, setShowManual] = useState(false);
  const [showFieldBuilder, setShowFieldBuilder] = useState(false);
  const [showRequestForm, setShowRequestForm] = useState(false);
  const [qrStudent, setQrStudent] = useState<Student | null>(null);
  const [showBatchQr, setShowBatchQr] = useState(false);

  const departments = useQuery({ queryKey: ["departments"], queryFn: listDepartments, enabled: isAdmin });
  const defaultDeptId = departments.data?.[0]?.id || "";
  const classes = useQuery({ queryKey: ["classes"], queryFn: listClassSections });
  const customFieldsQuery = useQuery({
    queryKey: ["student-custom-fields"],
    queryFn: listStudentCustomFields,
  });
  const studentsQuery = useQuery({
    queryKey: ["students", search, classFilter, page],
    queryFn: () =>
      listStudents({
        search: search || undefined,
        class_section: classFilter || undefined,
        page,
        page_size: 25,
      }),
  });
  const requestsQuery = useQuery({
    queryKey: ["enrollment-requests"],
    queryFn: () => listEnrollmentRequests(),
  });

  const [form, setForm] = useState({
    registration_number: "",
    full_name: "",
    class_section: "",
    roll_number: "",
    email: "",
    phone: "",
    date_of_birth: "",
    guardian_name: "",
  });
  const [customValues, setCustomValues] = useState<Record<string, unknown>>({});

  const [fieldForm, setFieldForm] = useState({
    label: "",
    field_type: "TEXT" as CustomFieldType,
    optionsText: "",
    placeholder: "",
    is_required: false,
  });

  const [reqForm, setReqForm] = useState({
    class_section: "",
    registration_number: "",
    full_name: "",
    roll_number: "",
    email: "",
    phone: "",
    reason: "",
  });

  const createFieldMut = useMutation({
    mutationFn: () =>
      createStudentCustomField({
        department: defaultDeptId || undefined,
        label: fieldForm.label,
        field_type: fieldForm.field_type,
        options:
          fieldForm.field_type === "SELECT"
            ? fieldForm.optionsText
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean)
            : [],
        placeholder: fieldForm.placeholder,
        is_required: fieldForm.is_required,
      }),
    onSuccess: (created) => {
      qc.invalidateQueries({ queryKey: ["student-custom-fields"] });
      setFieldForm({
        label: "",
        field_type: "TEXT",
        optionsText: "",
        placeholder: "",
        is_required: false,
      });
      setFeedback({ type: "ok", msg: `Added custom student field '${created.label}' (${created.field_type}).` });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const deleteFieldMut = useMutation({
    mutationFn: (id: string) => deleteStudentCustomField(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["student-custom-fields"] });
      setFeedback({ type: "ok", msg: "Custom field removed from enrollment form." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const createMut = useMutation({
    mutationFn: () => {
      const clsObj = (classes.data || []).find((c) => c.id === form.class_section);
      return createStudent({
        department: clsObj?.department_id || defaultDeptId || undefined,
        class_section: form.class_section,
        registration_number: form.registration_number,
        full_name: form.full_name,
        roll_number: form.roll_number,
        email: form.email,
        phone: form.phone,
        date_of_birth: form.date_of_birth || null,
        guardian_name: form.guardian_name,
        metadata: customValues,
      });
    },
    onSuccess: (created) => {
      qc.invalidateQueries({ queryKey: ["students"] });
      qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
      setFeedback({
        type: "ok",
        msg: `Student ${created.registration_number} enrolled with QR generated.`,
      });
      setForm({
        registration_number: "",
        full_name: "",
        class_section: "",
        roll_number: "",
        email: "",
        phone: "",
        date_of_birth: "",
        guardian_name: "",
      });
      setCustomValues({});
      setShowManual(false);
      setQrStudent(created);
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const reqMut = useMutation({
    mutationFn: createEnrollmentRequest,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["enrollment-requests"] });
      qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
      setFeedback({ type: "ok", msg: "Enrollment request submitted to Department Admin for approval." });
      setReqForm({ class_section: "", registration_number: "", full_name: "", roll_number: "", email: "", phone: "", reason: "" });
      setShowRequestForm(false);
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const reviewReqMut = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: "APPROVED" | "REJECTED" }) =>
      reviewEnrollmentRequest(id, { decision }),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["enrollment-requests"] });
      qc.invalidateQueries({ queryKey: ["students"] });
      qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
      setFeedback({
        type: "ok",
        msg:
          res.status === "APPROVED"
            ? `Approved enrollment for ${res.registration_number} (${res.full_name}).`
            : `Rejected enrollment request for ${res.registration_number}.`,
      });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const promoteMut = useMutation({
    mutationFn: promoteStudents,
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["students"] });
      setSelectedEnrollmentIds([]);
      setTargetClassId("");
      setFeedback({ type: "ok", msg: `Promoted ${res.promoted_count} student(s) while preserving master identities and QR tokens.` });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const toggleEnrollment = (id: string) => {
    setSelectedEnrollmentIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const downloadQrPng = async (st: Student) => {
    try {
      const payload = st.qr_payload || `PUCS:STU:${st.qr_token || st.id}`;
      const url = await QRCode.toDataURL(payload, { width: 400, margin: 2 });
      const a = document.createElement("a");
      a.href = url;
      a.download = `${st.registration_number}_qr.png`;
      a.click();
    } catch (err) {
      setFeedback({ type: "err", msg: extractApiErrorMessage(err) });
    }
  };

  const customFields = customFieldsQuery.data || [];

  const renderCustomFieldInput = (cf: StudentCustomField) => {
    const val = customValues[cf.field_key];
    if (cf.field_type === "BOOLEAN") {
      return (
        <div key={cf.id} className="flex items-end pb-2">
          <label className="flex items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={Boolean(val)}
              onChange={(e) =>
                setCustomValues((prev) => ({ ...prev, [cf.field_key]: e.target.checked }))
              }
            />
            {cf.label} {cf.is_required ? "*" : ""}
          </label>
        </div>
      );
    }
    if (cf.field_type === "SELECT") {
      return (
        <div key={cf.id}>
          <Label>
            {cf.label} {cf.is_required ? "*" : ""}
          </Label>
          <select
            className="mt-1 h-10 w-full rounded-md border px-3 text-sm"
            value={String(val ?? "")}
            onChange={(e) =>
              setCustomValues((prev) => ({ ...prev, [cf.field_key]: e.target.value }))
            }
          >
            <option value="">Select {cf.label}...</option>
            {cf.options.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        </div>
      );
    }
    if (cf.field_type === "TEXTAREA") {
      return (
        <div key={cf.id}>
          <Label>
            {cf.label} {cf.is_required ? "*" : ""}
          </Label>
          <textarea
            className="mt-1 w-full rounded-md border px-3 py-2 text-sm"
            rows={2}
            placeholder={cf.placeholder}
            value={String(val ?? "")}
            onChange={(e) =>
              setCustomValues((prev) => ({ ...prev, [cf.field_key]: e.target.value }))
            }
          />
        </div>
      );
    }

    const htmlType =
      cf.field_type === "NUMBER"
        ? "number"
        : cf.field_type === "DATE"
          ? "date"
          : cf.field_type === "EMAIL"
            ? "email"
            : cf.field_type === "PHONE"
              ? "tel"
              : "text";

    return (
      <div key={cf.id}>
        <Label>
          {cf.label} {cf.is_required ? "*" : ""}
        </Label>
        <Input
          type={htmlType}
          placeholder={cf.placeholder}
          value={String(val ?? "")}
          onChange={(e) =>
            setCustomValues((prev) => ({ ...prev, [cf.field_key]: e.target.value }))
          }
        />
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Students, Custom Fields &amp; QR IDs</h1>
          <p className="text-sm text-muted-foreground">
            Periyar University — Computer Science Department student roster, dynamic custom fields, and attendance QR cards.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setShowRequestForm((s) => !s)}>
            <UserPlus className="mr-1.5 h-4 w-4" /> Request Student Enrollment
          </Button>
          {isAdmin && (
            <>
              <Button variant="outline" onClick={() => setShowFieldBuilder((s) => !s)}>
                <Settings2 className="mr-1.5 h-4 w-4" /> Custom Fields ({customFields.length})
              </Button>
              <Button variant="outline" onClick={() => setShowManual((s) => !s)}>
                <Plus className="mr-1.5 h-4 w-4" /> Manual Entry
              </Button>
              <Link to="/students/import">
                <Button>
                  <FileSpreadsheet className="mr-1.5 h-4 w-4" /> Excel Import Wizard
                </Button>
              </Link>
            </>
          )}
        </div>
      </div>

      {feedback && (
        <div role={feedback.type === "err" ? "alert" : "status"} className={`rounded-md border px-4 py-2 text-sm ${feedback.type === "err" ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700"}`}>
          {feedback.msg}
        </div>
      )}

      {qrStudent && (
        <Card className="border-primary/40 bg-primary/5">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="flex items-center gap-2 text-base">
              <QrCode className="h-4 w-4 text-primary" /> Student Attendance QR Card
            </CardTitle>
            <Button variant="ghost" size="icon" aria-label="Close QR card" onClick={() => setQrStudent(null)}>
              <X className="h-4 w-4" />
            </Button>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center gap-6">
            <StudentQrBadge payload={qrStudent.qr_payload || `PUCS:STU:${qrStudent.qr_token || qrStudent.id}`} size={150} />
            <div className="space-y-1.5 text-sm">
              <div className="flex items-center gap-2">
                <img src="/periyar-logo.jpg" alt="Periyar University" className="h-7 w-7 rounded-full bg-white object-contain" />
                <div>
                  <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
                    Periyar University • Computer Science Dept
                  </p>
                </div>
              </div>
              <p className="text-lg font-bold">{qrStudent.full_name}</p>
              <p className="font-mono text-sm font-semibold text-primary">{qrStudent.registration_number}</p>
              <p className="text-xs text-muted-foreground">
                {qrStudent.enrollments[0]
                  ? `${qrStudent.enrollments[0].course_code} ${qrStudent.enrollments[0].class_section_name} • Roll ${qrStudent.enrollments[0].roll_number || "—"}`
                  : "Unenrolled"}
              </p>
              <div className="flex gap-2 pt-2">
                <Button size="sm" onClick={() => downloadQrPng(qrStudent)}>
                  <Download className="mr-1.5 h-3.5 w-3.5" /> Download QR PNG
                </Button>
                <Button size="sm" variant="outline" onClick={() => window.print()}>
                  <Printer className="mr-1.5 h-3.5 w-3.5" /> Print Card
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {showBatchQr && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-base">
              Printable Class QR Cards ({(studentsQuery.data?.results || []).length} students on page)
            </CardTitle>
            <div className="flex gap-2">
              <Button size="sm" onClick={() => window.print()}>
                <Printer className="mr-1.5 h-3.5 w-3.5" /> Print All Cards
              </Button>
              <Button size="sm" variant="outline" onClick={() => setShowBatchQr(false)}>
                Close
              </Button>
            </div>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {(studentsQuery.data?.results || []).map((st) => {
              const enr = st.enrollments.find((e) => e.status === "ACTIVE") || st.enrollments[0];
              return (
                <div key={st.id} className="flex items-center gap-3 rounded-lg border bg-background p-3">
                  <StudentQrBadge payload={st.qr_payload || `PUCS:STU:${st.qr_token || st.id}`} size={92} />
                  <div className="min-w-0 text-xs space-y-0.5">
                    <p className="font-bold truncate">{st.full_name}</p>
                    <p className="font-mono font-semibold text-primary">{st.registration_number}</p>
                    <p className="text-muted-foreground">
                      {enr ? `${enr.course_code} ${enr.class_section_name} • Roll ${enr.roll_number || "—"}` : "—"}
                    </p>
                    <p className="text-[10px] text-muted-foreground">Periyar University • CS</p>
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {isAdmin && showFieldBuilder && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Manage Custom Student Enrollment Fields</CardTitle>
            <p className="text-xs text-muted-foreground">
              Add any extra fields you need (e.g., Blood Group, Bus Route, ABC ID, Aadhaar/Scholarship). Newly added fields automatically appear in Manual Student Enrollment.
            </p>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 items-end">
              <div>
                <Label htmlFor="cf-label">Field Label</Label>
                <Input
                  id="cf-label"
                  value={fieldForm.label}
                  onChange={(e) => setFieldForm({ ...fieldForm, label: e.target.value })}
                  placeholder="e.g. Blood Group"
                />
              </div>
              <div>
                <Label htmlFor="cf-type">Input Type</Label>
                <select
                  id="cf-type"
                  className="mt-1 h-10 w-full rounded-md border px-2 text-sm"
                  value={fieldForm.field_type}
                  onChange={(e) =>
                    setFieldForm({ ...fieldForm, field_type: e.target.value as CustomFieldType })
                  }
                >
                  <option value="TEXT">Text (Single Line)</option>
                  <option value="NUMBER">Number</option>
                  <option value="DATE">Date Picker</option>
                  <option value="EMAIL">Email</option>
                  <option value="PHONE">Phone Number</option>
                  <option value="TEXTAREA">Long Text / Address</option>
                  <option value="SELECT">Dropdown (Select Options)</option>
                  <option value="BOOLEAN">Checkbox (Yes / No)</option>
                </select>
              </div>
              {fieldForm.field_type === "SELECT" ? (
                <div>
                  <Label htmlFor="cf-options">Options (comma-separated)</Label>
                  <Input
                    id="cf-options"
                    value={fieldForm.optionsText}
                    onChange={(e) => setFieldForm({ ...fieldForm, optionsText: e.target.value })}
                    placeholder="O+, A+, B+, AB+"
                  />
                </div>
              ) : (
                <div>
                  <Label htmlFor="cf-placeholder">Placeholder (Optional)</Label>
                  <Input
                    id="cf-placeholder"
                    value={fieldForm.placeholder}
                    onChange={(e) => setFieldForm({ ...fieldForm, placeholder: e.target.value })}
                    placeholder="Hint shown in input"
                  />
                </div>
              )}
              <div className="flex items-center pb-2">
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={fieldForm.is_required}
                    onChange={(e) => setFieldForm({ ...fieldForm, is_required: e.target.checked })}
                  />
                  Required Field
                </label>
              </div>
              <Button
                disabled={
                  !fieldForm.label.trim() ||
                  (fieldForm.field_type === "SELECT" &&
                    !fieldForm.optionsText.split(",").some((s) => s.trim())) ||
                  createFieldMut.isPending
                }
                onClick={() => createFieldMut.mutate()}
              >
                {createFieldMut.isPending ? "Creating..." : "Create Field"}
              </Button>
            </div>

            {customFields.length > 0 && (
              <div className="border-t pt-3">
                <p className="mb-2 text-xs font-semibold uppercase text-muted-foreground">
                  Active Custom Fields
                </p>
                <div className="flex flex-wrap gap-2">
                  {customFields.map((cf) => (
                    <div key={cf.id} className="flex items-center gap-2 rounded-md border bg-muted/30 px-2.5 py-1 text-xs">
                      <span className="font-semibold">{cf.label}</span>
                      <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                        {cf.field_type}
                      </span>
                      {cf.is_required && <span className="text-rose-700 font-semibold">*Required</span>}
                      <button
                        type="button"
                        aria-label={`Remove ${cf.label}`}
                        className="ml-1 rounded p-0.5 text-destructive hover:bg-destructive/10"
                        onClick={() => deleteFieldMut.mutate(cf.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {showRequestForm && (
        <Card>
          <CardHeader><CardTitle className="text-base">Request Student Addition / Late Enrollment</CardTitle></CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <Label>Target Class Section</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={reqForm.class_section} onChange={(e) => setReqForm({ ...reqForm, class_section: e.target.value })}>
                <option value="">Select class...</option>
                {(classes.data || []).map((c) => <option key={c.id} value={c.id}>{c.course_code} {c.name} ({c.semester_name})</option>)}
              </select>
            </div>
            <div><Label>Registration Number</Label><Input value={reqForm.registration_number} onChange={(e) => setReqForm({ ...reqForm, registration_number: e.target.value })} placeholder="PU2026CS099" /></div>
            <div><Label>Student Full Name</Label><Input value={reqForm.full_name} onChange={(e) => setReqForm({ ...reqForm, full_name: e.target.value })} /></div>
            <div><Label>Roll Number (Optional)</Label><Input value={reqForm.roll_number} onChange={(e) => setReqForm({ ...reqForm, roll_number: e.target.value })} /></div>
            <div><Label>Email (Optional)</Label><Input type="email" value={reqForm.email} onChange={(e) => setReqForm({ ...reqForm, email: e.target.value })} /></div>
            <div><Label>Reason for Addition</Label><Input value={reqForm.reason} onChange={(e) => setReqForm({ ...reqForm, reason: e.target.value })} placeholder="e.g. Late transfer / admission list" /></div>
            <div className="sm:col-span-2 lg:col-span-3 flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowRequestForm(false)}>Cancel</Button>
              <Button disabled={reqMut.isPending || !reqForm.class_section || !reqForm.registration_number || !reqForm.full_name || reqForm.reason.trim().length < 3} onClick={() => reqMut.mutate(reqForm)}>
                {reqMut.isPending ? "Submitting..." : "Submit Request"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {isAdmin && showManual && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-base">Manual Student &amp; Initial Enrollment</CardTitle>
            <Button size="sm" variant="outline" onClick={() => setShowFieldBuilder(true)}>
              <Plus className="mr-1 h-3.5 w-3.5" /> Add Custom Field
            </Button>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <Label>Class Section</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={form.class_section} onChange={(e) => setForm({ ...form, class_section: e.target.value })}>
                <option value="">Select class...</option>
                {(classes.data || []).map((c) => <option key={c.id} value={c.id}>{c.course_code} {c.name} ({c.semester_name})</option>)}
              </select>
            </div>
            <div><Label>Registration Number</Label><Input value={form.registration_number} onChange={(e) => setForm({ ...form, registration_number: e.target.value })} placeholder="PU2026CS001" /></div>
            <div><Label>Full Name</Label><Input value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} /></div>
            <div><Label>Roll Number</Label><Input value={form.roll_number} onChange={(e) => setForm({ ...form, roll_number: e.target.value })} /></div>
            <div><Label>Email</Label><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
            <div><Label>Phone</Label><Input type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="+91-98..." /></div>
            <div><Label>Date of Birth</Label><Input type="date" value={form.date_of_birth} onChange={(e) => setForm({ ...form, date_of_birth: e.target.value })} /></div>
            <div><Label>Guardian Name</Label><Input value={form.guardian_name} onChange={(e) => setForm({ ...form, guardian_name: e.target.value })} /></div>

            {customFields.map(renderCustomFieldInput)}

            <div className="sm:col-span-2 lg:col-span-3 flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setShowManual(false)}>Cancel</Button>
              <Button disabled={createMut.isPending || !form.class_section || !form.registration_number || !form.full_name} onClick={() => createMut.mutate()}>
                {createMut.isPending ? "Saving..." : "Save Student & Generate QR"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {(requestsQuery.data?.results || []).length > 0 && (
        <Card>
          <CardHeader><CardTitle className="text-base">Staff Student Enrollment Requests ({requestsQuery.data?.count ?? 0})</CardTitle></CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-2">Reg No</th>
                  <th>Name</th>
                  <th>Class</th>
                  <th>Requested By</th>
                  <th>Reason</th>
                  <th>Status</th>
                  {isAdmin && <th>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {(requestsQuery.data?.results || []).map((req) => (
                  <tr key={req.id} className="border-b">
                    <td className="py-2 font-medium">{req.registration_number}</td>
                    <td>{req.full_name}</td>
                    <td>{req.class_section_label}</td>
                    <td>{req.requested_by_name}</td>
                    <td className="text-xs text-muted-foreground">{req.reason}</td>
                    <td>
                      <span className={`font-semibold text-xs ${req.status === "APPROVED" ? "text-emerald-700" : req.status === "REJECTED" ? "text-destructive" : "text-amber-700"}`}>
                        {req.status}
                      </span>
                    </td>
                    {isAdmin && (
                      <td className="flex gap-1 py-1.5">
                        {req.status === "PENDING" && (
                          <>
                            <Button size="sm" disabled={reviewReqMut.isPending} onClick={() => reviewReqMut.mutate({ id: req.id, decision: "APPROVED" })}>
                              <CheckCircle2 className="mr-1 h-3.5 w-3.5" /> Approve
                            </Button>
                            <Button size="sm" variant="outline" disabled={reviewReqMut.isPending} onClick={() => reviewReqMut.mutate({ id: req.id, decision: "REJECTED" })}>
                              <XCircle className="mr-1 h-3.5 w-3.5" /> Reject
                            </Button>
                          </>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <CardTitle className="text-base">Student Roster ({studentsQuery.data?.count ?? 0})</CardTitle>
          <div className="flex flex-wrap gap-2">
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                className="pl-8 w-56"
                placeholder="Search reg no or name..."
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                  setSelectedEnrollmentIds([]);
                }}
              />
            </div>
            <select
              className="h-10 rounded-md border px-3 text-sm"
              value={classFilter}
              onChange={(e) => {
                setClassFilter(e.target.value);
                setPage(1);
                setSelectedEnrollmentIds([]);
              }}
            >
              <option value="">All Classes</option>
              {(classes.data || []).map((c) => (
                <option key={c.id} value={c.id}>{c.course_code} {c.name} ({c.semester_name})</option>
              ))}
            </select>
            <Button variant="outline" size="sm" onClick={() => setShowBatchQr((b) => !b)}>
              <QrCode className="mr-1.5 h-4 w-4" /> Class QR Sheet
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {isAdmin && selectedEnrollmentIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 rounded-md border bg-muted/40 p-3">
              <span className="text-sm font-medium">{selectedEnrollmentIds.length} active enrollment(s) selected</span>
              <select
                className="h-9 rounded-md border bg-background px-2 text-sm"
                value={targetClassId}
                onChange={(e) => setTargetClassId(e.target.value)}
              >
                <option value="">Select target semester class...</option>
                {(classes.data || []).map((c) => (
                  <option key={c.id} value={c.id}>{c.course_code} {c.name} ({c.semester_name})</option>
                ))}
              </select>
              <Button
                size="sm"
                disabled={!targetClassId || promoteMut.isPending}
                onClick={() =>
                  promoteMut.mutate({
                    source_enrollment_ids: selectedEnrollmentIds,
                    target_class_section: targetClassId,
                  })
                }
              >
                <ArrowUpRight className="mr-1 h-4 w-4" /> Promote Selected
              </Button>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  {isAdmin && <th className="py-2 w-8">Sel</th>}
                  <th>Reg No</th>
                  <th>Name</th>
                  <th>Latest Enrollment</th>
                  {customFields.slice(0, 2).map((cf) => (
                    <th key={cf.id}>{cf.label}</th>
                  ))}
                  <th>QR ID</th>
                </tr>
              </thead>
              <tbody>
                {(studentsQuery.data?.results || []).map((st) => {
                  const activeEnr = st.enrollments.find((e) => e.status === "ACTIVE") || st.enrollments[0];
                  return (
                    <tr key={st.id} className="border-b">
                      {isAdmin && (
                        <td className="py-2">
                          {activeEnr && activeEnr.status === "ACTIVE" && (
                            <input
                              type="checkbox"
                              aria-label={`Select ${st.registration_number}`}
                              checked={selectedEnrollmentIds.includes(activeEnr.id)}
                              onChange={() => toggleEnrollment(activeEnr.id)}
                            />
                          )}
                        </td>
                      )}
                      <td className="py-2 font-medium">{st.registration_number}</td>
                      <td>{st.full_name}</td>
                      <td>
                        {activeEnr ? `${activeEnr.course_code} ${activeEnr.class_section_name} (${activeEnr.semester_name}) — ${activeEnr.status}` : "—"}
                      </td>
                      {customFields.slice(0, 2).map((cf) => {
                        const rawVal = st.metadata?.[cf.field_key];
                        return (
                          <td key={cf.id} className="text-xs text-muted-foreground">
                            {rawVal === undefined || rawVal === null || rawVal === ""
                              ? "—"
                              : typeof rawVal === "boolean"
                                ? rawVal ? "Yes" : "No"
                                : String(rawVal)}
                          </td>
                        );
                      })}
                      <td className="py-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setQrStudent(st)}
                        >
                          <QrCode className="mr-1 h-3.5 w-3.5" /> QR Code
                        </Button>
                      </td>
                    </tr>
                  );
                })}
                {!studentsQuery.isLoading && (studentsQuery.data?.results || []).length === 0 && (
                  <tr>
                    <td colSpan={isAdmin ? 5 + Math.min(2, customFields.length) : 4 + Math.min(2, customFields.length)} className="py-8 text-center text-muted-foreground">
                      No students found. Add manually, request enrollment, or use Excel Import.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <PaginationBar
            page={page}
            pageSize={25}
            totalCount={studentsQuery.data?.count ?? 0}
            onPageChange={(next) => {
              setPage(next);
              setSelectedEnrollmentIds([]);
            }}
          />
        </CardContent>
      </Card>
    </div>
  );
}
