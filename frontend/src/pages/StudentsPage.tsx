import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ArrowUpRight, FileSpreadsheet, Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { listClassSections, listDepartments } from "@/features/academics/academicsApi";
import { createStudent, listStudents, promoteStudents } from "@/features/students/studentsApi";
import { extractApiErrorMessage } from "@/services/api";

export function StudentsPage() {
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [classFilter, setClassFilter] = useState("");
  const [selectedEnrollmentIds, setSelectedEnrollmentIds] = useState<string[]>([]);
  const [targetClassId, setTargetClassId] = useState("");
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);
  const [showManual, setShowManual] = useState(false);

  const departments = useQuery({ queryKey: ["departments"], queryFn: listDepartments });
  const classes = useQuery({ queryKey: ["classes"], queryFn: listClassSections });
  const studentsQuery = useQuery({
    queryKey: ["students", search, classFilter],
    queryFn: () =>
      listStudents({
        search: search || undefined,
        class_section: classFilter || undefined,
      }),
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

  const createMut = useMutation({
    mutationFn: createStudent,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["students"] });
      setFeedback({ type: "ok", msg: "Student enrolled successfully." });
      setForm({ department: "", registration_number: "", full_name: "", class_section: "", roll_number: "", email: "", phone: "" });
      setShowManual(false);
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const promoteMut = useMutation({
    mutationFn: promoteStudents,
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["students"] });
      setSelectedEnrollmentIds([]);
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
            Manage master student identities, semester enrollments, and promotions.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setShowManual((s) => !s)}>
            <Plus className="mr-1.5 h-4 w-4" /> Manual Entry
          </Button>
          <Link to="/students/import">
            <Button>
              <FileSpreadsheet className="mr-1.5 h-4 w-4" /> Excel Import Wizard
            </Button>
          </Link>
        </div>
      </div>

      {feedback && (
        <div role={feedback.type === "err" ? "alert" : "status"} className={`rounded-md border px-4 py-2 text-sm ${feedback.type === "err" ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700"}`}>
          {feedback.msg}
        </div>
      )}

      {showManual && (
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
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <select
              className="h-10 rounded-md border px-3 text-sm"
              value={classFilter}
              onChange={(e) => setClassFilter(e.target.value)}
            >
              <option value="">All Classes</option>
              {(classes.data || []).map((c) => (
                <option key={c.id} value={c.id}>{c.course_code} {c.name} ({c.semester_name})</option>
              ))}
            </select>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {selectedEnrollmentIds.length > 0 && (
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
                  <th className="py-2 w-8">Sel</th>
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
                      <td className="font-medium">{st.registration_number}</td>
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
                    <td colSpan={6} className="py-8 text-center text-muted-foreground">
                      No students found. Add manually or use the Excel Import Wizard.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
