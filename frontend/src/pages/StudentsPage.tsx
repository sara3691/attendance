import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ArrowUpRight, CheckCircle2, FileSpreadsheet, Plus, Search, UserPlus, XCircle } from "lucide-react";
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
  listEnrollmentRequests,
  listStudents,
  promoteStudents,
  reviewEnrollmentRequest,
} from "@/features/students/studentsApi";
import { extractApiErrorMessage } from "@/services/api";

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
  const [showRequestForm, setShowRequestForm] = useState(false);

  const departments = useQuery({ queryKey: ["departments"], queryFn: listDepartments, enabled: isAdmin });
  const classes = useQuery({ queryKey: ["classes"], queryFn: listClassSections });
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
    department: "",
    registration_number: "",
    full_name: "",
    class_section: "",
    roll_number: "",
    email: "",
    phone: "",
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

  const createMut = useMutation({
    mutationFn: createStudent,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["students"] });
      qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
      setFeedback({ type: "ok", msg: "Student enrolled successfully." });
      setForm({ department: "", registration_number: "", full_name: "", class_section: "", roll_number: "", email: "", phone: "" });
      setShowManual(false);
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const reqMut = useMutation({
    mutationFn: createEnrollmentRequest,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["enrollment-requests"] });
      qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
      setFeedback({ type: "ok", msg: "Enrollment request submitted to Department/University Admin for approval." });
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
      setFeedback({ type: "ok", msg: `Promoted ${res.promoted_count} student(s) while preserving master identities and historical enrollments.` });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const toggleEnrollment = (id: string) => {
    setSelectedEnrollmentIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Students & Enrollments</h1>
          <p className="text-sm text-muted-foreground">
            {isAdmin
              ? "Manage master student identities, semester enrollments, promotions, and staff enrollment requests."
              : "View assigned class rosters and submit student enrollment addition requests to Admin."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setShowRequestForm((s) => !s)}>
            <UserPlus className="mr-1.5 h-4 w-4" /> Request Student Enrollment
          </Button>
          {isAdmin && (
            <>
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
            <div><Label>Registration Number</Label><Input value={reqForm.registration_number} onChange={(e) => setReqForm({ ...reqForm, registration_number: e.target.value })} placeholder="GTU2026099" /></div>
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
          <CardHeader><CardTitle className="text-base">Manual Student & Initial Enrollment</CardTitle></CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <Label>Department</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })}>
                <option value="">Select department...</option>
                {(departments.data || []).map((d) => <option key={d.id} value={d.id}>{d.code} - {d.name}</option>)}
              </select>
            </div>
            <div>
              <Label>Class Section</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={form.class_section} onChange={(e) => setForm({ ...form, class_section: e.target.value })}>
                <option value="">Select class...</option>
                {(classes.data || []).map((c) => <option key={c.id} value={c.id}>{c.course_code} {c.name} ({c.semester_name})</option>)}
              </select>
            </div>
            <div><Label>Registration Number</Label><Input value={form.registration_number} onChange={(e) => setForm({ ...form, registration_number: e.target.value })} placeholder="GTU2026001" /></div>
            <div><Label>Full Name</Label><Input value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} /></div>
            <div><Label>Roll Number</Label><Input value={form.roll_number} onChange={(e) => setForm({ ...form, roll_number: e.target.value })} /></div>
            <div><Label>Email</Label><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
            <div className="sm:col-span-2 lg:col-span-3 flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowManual(false)}>Cancel</Button>
              <Button disabled={createMut.isPending} onClick={() => createMut.mutate(form)}>
                {createMut.isPending ? "Saving..." : "Save Student"}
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
                  <th>Department</th>
                  <th>Latest Enrollment</th>
                  <th>History</th>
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
                      <td>{st.department_name}</td>
                      <td>
                        {activeEnr ? `${activeEnr.course_code} ${activeEnr.class_section_name} (${activeEnr.semester_name}) — ${activeEnr.status}` : "—"}
                      </td>
                      <td className="text-muted-foreground">{st.enrollments.length} record(s)</td>
                    </tr>
                  );
                })}
                {!studentsQuery.isLoading && (studentsQuery.data?.results || []).length === 0 && (
                  <tr>
                    <td colSpan={isAdmin ? 6 : 5} className="py-8 text-center text-muted-foreground">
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
