import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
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
  deleteRuleAssignment,
  listAcademicRules,
  listRuleAssignments,
  patchAcademicRule,
  patchRuleAssignment,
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
    exempted_treatment: "EXCLUDE_FROM_DENOMINATOR" as
      | "EXCLUDE_FROM_DENOMINATOR"
      | "COUNT_AS_PRESENT"
      | "INCLUDE_IN_DENOMINATOR",
    test1_name: "Internal Test 1",
    test1_max_marks: "50.00",
    test2_name: "Internal Test 2",
    test2_max_marks: "50.00",
    assessment_internal_max: "10.00",
    model_exam_name: "Model Exam",
    model_exam_max_marks: "100.00",
    model_internal_max: "5.00",
    absent_policy: "TREAT_AS_ZERO" as "TREAT_AS_ZERO" | "EXCLUDE",
    exempted_policy: "USE_OTHER_VALID_TEST" as "USE_OTHER_VALID_TEST" | "TREAT_AS_ZERO" | "EXCLUDE",
    rounding_mode: "HALF_UP" as "HALF_UP" | "CEILING" | "FLOOR" | "NONE",
  });

  const ruleMut = useMutation({
    mutationFn: createAcademicRule,
    onSuccess: (created) => {
      qc.invalidateQueries({ queryKey: ["academic-rules"] });
      setVerForm((v) => ({ ...v, ruleId: created.id }));
      setRuleForm((f) => ({ ...f, name: "" }));
      setFeedback({ type: "ok", msg: "Academic rule created. Now publish its first version." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const toggleRuleMut = useMutation({
    mutationFn: ({ id, is_active }: { id: string; is_active: boolean }) =>
      patchAcademicRule(id, { is_active }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["academic-rules"] }),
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
          exempted_treatment: verForm.exempted_treatment,
          test1_name: verForm.test1_name,
          test1_max_marks: verForm.test1_max_marks,
          test2_name: verForm.test2_name,
          test2_max_marks: verForm.test2_max_marks,
          assessment_internal_max: verForm.assessment_internal_max,
          model_exam_name: verForm.model_exam_name,
          model_exam_max_marks: verForm.model_exam_max_marks,
          model_internal_max: verForm.model_internal_max,
          absent_policy: verForm.absent_policy,
          exempted_policy: verForm.exempted_policy,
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

  const toggleAssignMut = useMutation({
    mutationFn: ({ id, is_active }: { id: string; is_active: boolean }) =>
      patchRuleAssignment(id, { is_active }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["rule-assignments"] }),
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const deleteAssignMut = useMutation({
    mutationFn: (id: string) => deleteRuleAssignment(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["rule-assignments"] });
      setFeedback({ type: "ok", msg: "Rule assignment removed." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const allVersions = (rules.data || []).flatMap((r) =>
    r.versions.map((v) => ({ id: v.id, label: `${r.name} v${v.version_number}` }))
  );
  const filteredSemesters = (semesters.data || []).filter(
    (s) => !assignForm.academic_year || s.academic_year === assignForm.academic_year
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Academic Rules Engine</h1>
        <p className="text-sm text-muted-foreground">
          Configure attendance thresholds, OD/exemption policies, Best-of-One internal tests (Tests 1 & 2), and separate Model Exam conversion weights.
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
            <div>
              <Label>Rule Type</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={ruleForm.rule_type} onChange={(e) => setRuleForm({ ...ruleForm, rule_type: e.target.value as "COMBINED" })}>
                <option value="COMBINED">Combined (Attendance + CIA + Model)</option>
                <option value="INTERNAL_ASSESSMENT">Internal Assessment Only</option>
                <option value="ATTENDANCE">Attendance Only</option>
              </select>
            </div>
            <Button disabled={!ruleForm.university || !ruleForm.name.trim() || ruleMut.isPending} onClick={() => ruleMut.mutate(ruleForm)}>Create Rule</Button>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader><CardTitle className="text-base">2. Publish New Rule Version (Best-of-One CIA + Separate Model Exam)</CardTitle></CardHeader>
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
            <div className="flex flex-col justify-end pb-1">
              <label className="flex items-center gap-2 text-xs font-medium">
                <input type="checkbox" checked={verForm.od_counts_as_present} onChange={(e) => setVerForm({ ...verForm, od_counts_as_present: e.target.checked })} />
                Count OD as Present
              </label>
            </div>
            <div>
              <Label>Exempted Att Treatment</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-2 text-xs" value={verForm.exempted_treatment} onChange={(e) => setVerForm({ ...verForm, exempted_treatment: e.target.value as "EXCLUDE_FROM_DENOMINATOR" })}>
                <option value="EXCLUDE_FROM_DENOMINATOR">Exclude from Conducted</option>
                <option value="COUNT_AS_PRESENT">Count as Present</option>
                <option value="INCLUDE_IN_DENOMINATOR">Include in Denominator Only</option>
              </select>
            </div>
            <div><Label>Test 1 Max Marks</Label><Input value={verForm.test1_max_marks} onChange={(e) => setVerForm({ ...verForm, test1_max_marks: e.target.value })} /></div>
            <div><Label>Test 2 Max Marks</Label><Input value={verForm.test2_max_marks} onChange={(e) => setVerForm({ ...verForm, test2_max_marks: e.target.value })} /></div>
            <div><Label>Best-of-1 CIA Internal Max</Label><Input value={verForm.assessment_internal_max} onChange={(e) => setVerForm({ ...verForm, assessment_internal_max: e.target.value })} /></div>
            <div><Label>Model Exam Max Marks</Label><Input value={verForm.model_exam_max_marks} onChange={(e) => setVerForm({ ...verForm, model_exam_max_marks: e.target.value })} /></div>
            <div><Label>Model Internal Max (0 = disabled)</Label><Input value={verForm.model_internal_max} onChange={(e) => setVerForm({ ...verForm, model_internal_max: e.target.value })} /></div>
            <div>
              <Label>Absent Policy (Tests)</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-2 text-xs" value={verForm.absent_policy} onChange={(e) => setVerForm({ ...verForm, absent_policy: e.target.value as "TREAT_AS_ZERO" })}>
                <option value="TREAT_AS_ZERO">Treat as Zero (0%)</option>
                <option value="EXCLUDE">Use Other Valid Test</option>
              </select>
            </div>
            <div>
              <Label>Exempted Policy (Tests)</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-2 text-xs" value={verForm.exempted_policy} onChange={(e) => setVerForm({ ...verForm, exempted_policy: e.target.value as "USE_OTHER_VALID_TEST" })}>
                <option value="USE_OTHER_VALID_TEST">Use Other Valid Test</option>
                <option value="TREAT_AS_ZERO">Treat as Zero</option>
                <option value="EXCLUDE">Exclude</option>
              </select>
            </div>
            <div className="flex items-end">
              <Button className="w-full" disabled={!verForm.ruleId || !verForm.effective_from || verMut.isPending} onClick={() => verMut.mutate()}>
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
            <div key={r.id} className="rounded border p-3 text-sm space-y-2">
              <div className="flex items-center justify-between">
                <p className="font-semibold">{r.name} ({r.rule_type}) — {r.is_active ? "ACTIVE" : "INACTIVE"}</p>
                <Button size="sm" variant="outline" disabled={toggleRuleMut.isPending} onClick={() => toggleRuleMut.mutate({ id: r.id, is_active: !r.is_active })}>
                  {r.is_active ? "Deactivate" : "Activate"}
                </Button>
              </div>
              <ul className="space-y-1 text-xs text-muted-foreground">
                {r.versions.map((v) => (
                  <li key={v.id}>
                    <strong>v{v.version_number}</strong> (from {v.effective_from}) — Att Min: {v.config.min_required_percentage}%, Att Internal Max: {v.config.attendance_internal_max}, Test1/Test2 Max: {v.config.test1_max_marks}/{v.config.test2_max_marks} → CIA Max: {v.config.assessment_internal_max}, Model Max: {v.config.model_exam_max_marks ?? "100.00"} → Model Internal Max: {v.config.model_internal_max ?? "0.00"}, Rounding: {v.config.rounding_mode}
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
              <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={assignForm.academic_year} onChange={(e) => setAssignForm({ ...assignForm, academic_year: e.target.value, semester: "" })}>
                <option value="">Select year...</option>
                {(years.data || []).map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
              </select>
            </div>
            <div>
              <Label>Semester</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={assignForm.semester} onChange={(e) => setAssignForm({ ...assignForm, semester: e.target.value })}>
                <option value="">Select semester...</option>
                {filteredSemesters.map((s) => <option key={s.id} value={s.id}>{s.academic_year_name} - {s.name}</option>)}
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
              <Label>Class (Optional)</Label>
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
              <li key={a.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <strong>{a.rule_name} v{a.version_number}</strong>
                  <span className="ml-2 text-muted-foreground">
                    [{a.is_active ? "ACTIVE" : "INACTIVE"}] • Year: {a.academic_year.slice(0, 8)} • Sem: {a.semester.slice(0, 8)}{" "}
                    {a.subject ? "• Subject-specific" : a.class_section ? "• Class-specific" : a.course ? "• Course-specific" : "• Semester-wide"}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <Button size="sm" variant="outline" disabled={toggleAssignMut.isPending} onClick={() => toggleAssignMut.mutate({ id: a.id, is_active: !a.is_active })}>
                    {a.is_active ? "Disable" : "Enable"}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={deleteAssignMut.isPending} onClick={() => deleteAssignMut.mutate(a.id)}>
                    <Trash2 className="h-3.5 w-3.5 text-destructive" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
