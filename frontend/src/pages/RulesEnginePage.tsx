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
  listSemesters,
  listUniversities,
} from "@/features/academics/academicsApi";
import {
  createAcademicRule,
  createRuleAssignment,
  createRuleVersion,
  listAcademicRules,
  listRuleAssignments,
} from "@/features/rules/rulesApi";
import { listSubjects } from "@/features/subjects/subjectsApi";
import { extractApiErrorMessage } from "@/services/api";

export function RulesEnginePage() {
  const qc = useQueryClient();
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);

  const universities = useQuery({ queryKey: ["universities"], queryFn: listUniversities });
  const years = useQuery({ queryKey: ["academic-years"], queryFn: listAcademicYears });
  const semesters = useQuery({ queryKey: ["semesters"], queryFn: listSemesters });
  const courses = useQuery({ queryKey: ["courses"], queryFn: listCourses });
  const classes = useQuery({ queryKey: ["classes"], queryFn: listClassSections });
  const subjects = useQuery({ queryKey: ["subjects"], queryFn: listSubjects });
  const rules = useQuery({ queryKey: ["academic-rules"], queryFn: listAcademicRules });
  const assignments = useQuery({ queryKey: ["rule-assignments"], queryFn: listRuleAssignments });

  const [assignForm, setAssignForm] = useState({
    rule_version: "",
    academic_year: "",
    semester: "",
    course: "",
    class_section: "",
    subject: "",
  });

  const [ruleForm, setRuleForm] = useState({
    university: "",
    name: "",
    rule_type: "COMBINED" as "ATTENDANCE" | "INTERNAL_ASSESSMENT" | "COMBINED",
  });

  const [verForm, setVerForm] = useState({
    ruleId: "",
    effective_from: "",
    min_required_percentage: "75.00",
    attendance_internal_max: "5.00",
    od_counts_as_present: true,
    test1_name: "Internal Test 1",
    test1_max_marks: "50.00",
    test2_name: "Internal Test 2",
    test2_max_marks: "80.00",
    assessment_internal_max: "5.00",
    rounding_mode: "HALF_UP" as "HALF_UP" | "CEILING" | "FLOOR" | "NONE",
  });

  const ruleMut = useMutation({
    mutationFn: createAcademicRule,
    onSuccess: (created) => {
      qc.invalidateQueries({ queryKey: ["academic-rules"] });
      setVerForm((v) => ({ ...v, ruleId: created.id }));
      setFeedback({ type: "ok", msg: "Academic rule created. Now publish its first version." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const verMut = useMutation({
    mutationFn: () =>
      createRuleVersion(verForm.ruleId, {
        effective_from: verForm.effective_from,
        config: {
          min_required_percentage: verForm.min_required_percentage,
          attendance_internal_max: verForm.attendance_internal_max,
          od_counts_as_present: verForm.od_counts_as_present,
          test1_name: verForm.test1_name,
          test1_max_marks: verForm.test1_max_marks,
          test2_name: verForm.test2_name,
          test2_max_marks: verForm.test2_max_marks,
          assessment_internal_max: verForm.assessment_internal_max,
          rounding_mode: verForm.rounding_mode,
        },
      }),
    onSuccess: (rv) => {
      qc.invalidateQueries({ queryKey: ["academic-rules"] });
      setFeedback({ type: "ok", msg: `Published rule version v${rv.version_number}.` });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const assignMut = useMutation({
    mutationFn: () =>
      createRuleAssignment({
        rule_version: assignForm.rule_version,
        academic_year: assignForm.academic_year,
        semester: assignForm.semester,
        course: assignForm.course || null,
        class_section: assignForm.class_section || null,
        subject: assignForm.subject || null,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["rule-assignments"] });
      setFeedback({ type: "ok", msg: "Rule version assigned to academic scope." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const allVersions = (rules.data || []).flatMap((r) =>
    r.versions.map((v) => ({ id: v.id, label: `${r.name} v${v.version_number}` }))
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Academic Rules Engine</h1>
        <p className="text-sm text-muted-foreground">
          Configure versioned attendance eligibility, OD/exemption policies, rounding, and Best-of-Two internal mark limits.
        </p>
      </div>

      {feedback && (
        <div role={feedback.type === "err" ? "alert" : "status"} className={`rounded-md border px-4 py-2 text-sm ${feedback.type === "err" ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700"}`}>
          {feedback.msg}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader><CardTitle className="text-base">1. Create Rule</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div>
              <Label>University</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={ruleForm.university} onChange={(e) => setRuleForm({ ...ruleForm, university: e.target.value })}>
                <option value="">Select university...</option>
                {(universities.data || []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </div>
            <div><Label>Rule Name</Label><Input value={ruleForm.name} onChange={(e) => setRuleForm({ ...ruleForm, name: e.target.value })} placeholder="UG 2026 Policy" /></div>
            <Button disabled={ruleMut.isPending} onClick={() => ruleMut.mutate(ruleForm)}>Create Rule</Button>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader><CardTitle className="text-base">2. Publish New Rule Version</CardTitle></CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-3">
            <div>
              <Label>Rule</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={verForm.ruleId} onChange={(e) => setVerForm({ ...verForm, ruleId: e.target.value })}>
                <option value="">Select rule...</option>
                {(rules.data || []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </div>
            <div><Label>Effective From</Label><Input type="date" value={verForm.effective_from} onChange={(e) => setVerForm({ ...verForm, effective_from: e.target.value })} /></div>
            <div>
              <Label>Rounding Mode</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={verForm.rounding_mode} onChange={(e) => setVerForm({ ...verForm, rounding_mode: e.target.value as "HALF_UP" })}>
                <option value="HALF_UP">Half Up</option>
                <option value="CEILING">Ceiling</option>
                <option value="FLOOR">Floor</option>
                <option value="NONE">None</option>
              </select>
            </div>
            <div><Label>Min Attendance %</Label><Input value={verForm.min_required_percentage} onChange={(e) => setVerForm({ ...verForm, min_required_percentage: e.target.value })} /></div>
            <div><Label>Attendance Internal Max</Label><Input value={verForm.attendance_internal_max} onChange={(e) => setVerForm({ ...verForm, attendance_internal_max: e.target.value })} /></div>
            <div><Label>Best-of-Two Internal Max</Label><Input value={verForm.assessment_internal_max} onChange={(e) => setVerForm({ ...verForm, assessment_internal_max: e.target.value })} /></div>
            <div><Label>Test 1 Max Marks</Label><Input value={verForm.test1_max_marks} onChange={(e) => setVerForm({ ...verForm, test1_max_marks: e.target.value })} /></div>
            <div><Label>Test 2 Max Marks</Label><Input value={verForm.test2_max_marks} onChange={(e) => setVerForm({ ...verForm, test2_max_marks: e.target.value })} /></div>
            <div className="flex items-end">
              <Button className="w-full" disabled={!verForm.ruleId || verMut.isPending} onClick={() => verMut.mutate()}>
                Create Version
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Configured Rules & Versions</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {(rules.data || []).map((r) => (
            <div key={r.id} className="rounded border p-3 text-sm">
              <p className="font-semibold">{r.name} ({r.rule_type})</p>
              <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                {r.versions.map((v) => (
                  <li key={v.id}>
                    <strong>v{v.version_number}</strong> (from {v.effective_from}) — Min Att: {v.config.min_required_percentage}%, Att Max: {v.config.attendance_internal_max}, Test1/Test2 Max: {v.config.test1_max_marks}/{v.config.test2_max_marks}, CIA Max: {v.config.assessment_internal_max}, Rounding: {v.config.rounding_mode}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">3. Assign Rule Version to Academic Scope</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6 items-end">
            <div>
              <Label>Rule Version</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={assignForm.rule_version} onChange={(e) => setAssignForm({ ...assignForm, rule_version: e.target.value })}>
                <option value="">Select version...</option>
                {allVersions.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
              </select>
            </div>
            <div>
              <Label>Academic Year</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={assignForm.academic_year} onChange={(e) => setAssignForm({ ...assignForm, academic_year: e.target.value })}>
                <option value="">Select year...</option>
                {(years.data || []).map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
              </select>
            </div>
            <div>
              <Label>Semester</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={assignForm.semester} onChange={(e) => setAssignForm({ ...assignForm, semester: e.target.value })}>
                <option value="">Select semester...</option>
                {(semesters.data || []).map((s) => <option key={s.id} value={s.id}>{s.academic_year_name} - {s.name}</option>)}
              </select>
            </div>
            <div>
              <Label>Course (Optional)</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={assignForm.course} onChange={(e) => setAssignForm({ ...assignForm, course: e.target.value })}>
                <option value="">All Courses</option>
                {(courses.data || []).map((c) => <option key={c.id} value={c.id}>{c.code}</option>)}
              </select>
            </div>
            <div>
              <Label>Class / Subject (Opt)</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={assignForm.class_section} onChange={(e) => setAssignForm({ ...assignForm, class_section: e.target.value })}>
                <option value="">All Classes</option>
                {(classes.data || []).map((c) => <option key={c.id} value={c.id}>{c.course_code} {c.name}</option>)}
              </select>
            </div>
            <div>
              <Label>Subject (Optional)</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={assignForm.subject} onChange={(e) => setAssignForm({ ...assignForm, subject: e.target.value })}>
                <option value="">All Subjects</option>
                {(subjects.data || []).map((s) => <option key={s.id} value={s.id}>{s.code}</option>)}
              </select>
            </div>
          </div>
          <Button disabled={!assignForm.rule_version || !assignForm.academic_year || !assignForm.semester || assignMut.isPending} onClick={() => assignMut.mutate()}>
            Assign Rule Version
          </Button>

          <ul className="divide-y text-xs">
            {(assignments.data || []).map((a) => (
              <li key={a.id} className="py-1.5 flex justify-between">
                <span><strong>{a.rule_name} v{a.version_number}</strong></span>
                <span className="text-muted-foreground">Year: {a.academic_year.slice(0, 8)} • Sem: {a.semester.slice(0, 8)} {a.subject ? "• Subject-specific" : a.class_section ? "• Class-specific" : a.course ? "• Course-specific" : "• Semester-wide"}</span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
