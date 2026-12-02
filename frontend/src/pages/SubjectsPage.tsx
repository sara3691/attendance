import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  listAcademicYears,
  listClassSections,
  listCourses,
  listDepartments,
  listSemesters,
} from "@/features/academics/academicsApi";
import { useAuth } from "@/features/auth/AuthContext";
import { listStaff } from "@/features/staff/staffApi";
import {
  createStaffAssignment,
  createSubject,
  listStaffAssignments,
  listSubjects,
} from "@/features/subjects/subjectsApi";
import { extractApiErrorMessage } from "@/services/api";

export function SubjectsPage() {
  const qc = useQueryClient();
  const { hasAnyRole } = useAuth();
  const isAdmin = hasAnyRole(["SUPER_ADMIN", "UNIVERSITY_ADMIN", "DEPARTMENT_ADMIN"]);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);

  const departments = useQuery({ queryKey: ["departments"], queryFn: listDepartments });
  const courses = useQuery({ queryKey: ["courses"], queryFn: listCourses });
  const years = useQuery({ queryKey: ["academic-years"], queryFn: listAcademicYears });
  const semesters = useQuery({ queryKey: ["semesters"], queryFn: listSemesters });
  const classes = useQuery({ queryKey: ["classes"], queryFn: listClassSections });
  const staff = useQuery({ queryKey: ["staff"], queryFn: () => listStaff(), enabled: isAdmin });
  const subjects = useQuery({ queryKey: ["subjects"], queryFn: listSubjects });
  const assignments = useQuery({ queryKey: ["staff-assignments"], queryFn: () => listStaffAssignments() });

  const [subForm, setSubForm] = useState({
    department: "",
    course: "",
    academic_year: "",
    semester: "",
    code: "",
    name: "",
    subject_type: "THEORY" as "THEORY" | "PRACTICAL" | "CONFIGURABLE",
    max_internal_marks: "25.00",
  });

  const [assignForm, setAssignForm] = useState({
    staff: "",
    class_section: "",
    subject: "",
    is_primary: true,
  });

  const subMut = useMutation({
    mutationFn: createSubject,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["subjects"] });
      setFeedback({ type: "ok", msg: "Subject created." });
      setSubForm((f) => ({ ...f, code: "", name: "" }));
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const assignMut = useMutation({
    mutationFn: createStaffAssignment,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["staff-assignments"] });
      setFeedback({ type: "ok", msg: "Staff assigned to subject & class." });
      setAssignForm({ staff: "", class_section: "", subject: "", is_primary: true });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const selectedClassObj = (classes.data || []).find((c) => c.id === assignForm.class_section);
  const filteredCourses = (courses.data || []).filter(
    (c) => !subForm.department || c.department === subForm.department
  );
  const filteredSemesters = (semesters.data || []).filter(
    (s) => !subForm.academic_year || s.academic_year === subForm.academic_year
  );
  const filteredAssignSubjects = (subjects.data || []).filter(
    (sb) =>
      !selectedClassObj ||
      (sb.course === selectedClassObj.course && sb.semester === selectedClassObj.semester)
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Subjects & Staff Assignments</h1>
        <p className="text-sm text-muted-foreground">
          {isAdmin
            ? "Define subjects and authorize teaching staff for specific classes and subjects."
            : "View your assigned classes and subjects."}
        </p>
      </div>

      {feedback && (
        <div role={feedback.type === "err" ? "alert" : "status"} className={`rounded-md border px-4 py-2 text-sm ${feedback.type === "err" ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700"}`}>
          {feedback.msg}
        </div>
      )}

      {isAdmin && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader><CardTitle className="text-base">Create Subject</CardTitle></CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label>Department</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={subForm.department} onChange={(e) => setSubForm({ ...subForm, department: e.target.value, course: "" })}>
                  <option value="">Select department...</option>
                  {(departments.data || []).map((d) => <option key={d.id} value={d.id}>{d.code} - {d.name}</option>)}
                </select>
              </div>
              <div>
                <Label>Course</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={subForm.course} onChange={(e) => setSubForm({ ...subForm, course: e.target.value })}>
                  <option value="">Select course...</option>
                  {filteredCourses.map((c) => <option key={c.id} value={c.id}>{c.code} - {c.name}</option>)}
                </select>
              </div>
              <div>
                <Label>Academic Year</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={subForm.academic_year} onChange={(e) => setSubForm({ ...subForm, academic_year: e.target.value, semester: "" })}>
                  <option value="">Select academic year...</option>
                  {(years.data || []).map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
                </select>
              </div>
              <div>
                <Label>Semester</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={subForm.semester} onChange={(e) => setSubForm({ ...subForm, semester: e.target.value })}>
                  <option value="">Select semester...</option>
                  {filteredSemesters.map((s) => <option key={s.id} value={s.id}>{s.academic_year_name} - {s.name}</option>)}
                </select>
              </div>
              <div><Label>Subject Code</Label><Input value={subForm.code} onChange={(e) => setSubForm({ ...subForm, code: e.target.value })} placeholder="CS101" /></div>
              <div><Label>Subject Name</Label><Input value={subForm.name} onChange={(e) => setSubForm({ ...subForm, name: e.target.value })} placeholder="Data Structures" /></div>
              <div>
                <Label>Type</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={subForm.subject_type} onChange={(e) => setSubForm({ ...subForm, subject_type: e.target.value as "THEORY" | "PRACTICAL" | "CONFIGURABLE" })}>
                  <option value="THEORY">Theory</option>
                  <option value="PRACTICAL">Practical</option>
                  <option value="CONFIGURABLE">Configurable</option>
                </select>
              </div>
              <div><Label>Max Internal Marks</Label><Input value={subForm.max_internal_marks} onChange={(e) => setSubForm({ ...subForm, max_internal_marks: e.target.value })} /></div>
              <div className="sm:col-span-2">
                <Button disabled={subMut.isPending} onClick={() => subMut.mutate(subForm)}>Create Subject</Button>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">Assign Staff to Class & Subject</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div>
                <Label>Staff Member</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={assignForm.staff} onChange={(e) => setAssignForm({ ...assignForm, staff: e.target.value })}>
                  <option value="">Select staff...</option>
                  {(staff.data || []).map((st) => <option key={st.id} value={st.id}>{st.employee_code} - {st.full_name}</option>)}
                </select>
              </div>
              <div>
                <Label>Class Section</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={assignForm.class_section} onChange={(e) => setAssignForm({ ...assignForm, class_section: e.target.value, subject: "" })}>
                  <option value="">Select class...</option>
                  {(classes.data || []).map((c) => <option key={c.id} value={c.id}>{c.course_code} {c.name} ({c.semester_name})</option>)}
                </select>
              </div>
              <div>
                <Label>Subject</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={assignForm.subject} onChange={(e) => setAssignForm({ ...assignForm, subject: e.target.value })}>
                  <option value="">Select subject...</option>
                  {filteredAssignSubjects.map((sb) => <option key={sb.id} value={sb.id}>{sb.code} - {sb.name} ({sb.semester_name})</option>)}
                </select>
              </div>
              <Button disabled={assignMut.isPending} onClick={() => assignMut.mutate(assignForm)}>Assign Staff</Button>
            </CardContent>
          </Card>
        </div>
      )}

      <Card>
        <CardHeader><CardTitle className="text-base">Active Staff-Subject Assignments</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-muted-foreground"><th className="py-2">Staff</th><th>Class</th><th>Subject</th><th>Primary</th></tr></thead>
              <tbody>
                {(assignments.data || []).map((a) => (
                  <tr key={a.id} className="border-b">
                    <td className="py-2 font-medium">{a.staff_employee_code} — {a.staff_name}</td>
                    <td>{a.class_section_label}</td>
                    <td>{a.subject_code} — {a.subject_name}</td>
                    <td>{a.is_primary ? "Yes" : "Co-Instructor"}</td>
                  </tr>
                ))}
                {!assignments.isLoading && (assignments.data || []).length === 0 && (
                  <tr><td colSpan={4} className="py-6 text-center text-muted-foreground">No assignments found.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
