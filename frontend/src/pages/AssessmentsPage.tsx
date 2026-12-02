import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Calculator, CheckCircle2, Edit3, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { listClassSections } from "@/features/academics/academicsApi";
import {
  correctCycleMark,
  createAssessmentCycle,
  finalizeAssessmentCycle,
  listAssessmentCycles,
  listCycleMarks,
  listCycleResults,
  previewBestOfTwo,
  recalculateAssessmentCycle,
  saveCycleMarks,
} from "@/features/assessments/assessmentsApi";
import { useAuth } from "@/features/auth/AuthContext";
import { listAcademicRules } from "@/features/rules/rulesApi";
import { listSubjects } from "@/features/subjects/subjectsApi";
import { extractApiErrorMessage } from "@/services/api";
import type { TestMarkStatusType } from "@/types/assessments";

export function AssessmentsPage() {
  const qc = useQueryClient();
  const { hasAnyRole } = useAuth();
  const isAdmin = hasAnyRole(["SUPER_ADMIN", "UNIVERSITY_ADMIN", "DEPARTMENT_ADMIN"]);
  const isUnivAdmin = hasAnyRole(["SUPER_ADMIN", "UNIVERSITY_ADMIN"]);

  const [selectedCycleId, setSelectedCycleId] = useState("");
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);
  const [draftEdits, setDraftEdits] = useState<
    Record<string, { status: TestMarkStatusType; obtained_marks: string }>
  >({});
  const [corrTarget, setCorrTarget] = useState<{
    assessment_test: string;
    student_enrollment: string;
    label: string;
    new_status: TestMarkStatusType;
    new_marks: string;
    reason: string;
  } | null>(null);
  const [recalcRuleId, setRecalcRuleId] = useState("");
  const [recalcReason, setRecalcReason] = useState("");

  const classes = useQuery({ queryKey: ["classes"], queryFn: listClassSections, enabled: isAdmin });
  const subjects = useQuery({ queryKey: ["subjects"], queryFn: listSubjects });
  const rules = useQuery({ queryKey: ["academic-rules"], queryFn: listAcademicRules });
  const cycles = useQuery({ queryKey: ["assessment-cycles"], queryFn: listAssessmentCycles });

  const activeCycle = (cycles.data || []).find((c) => c.id === selectedCycleId) || (cycles.data || [])[0];

  const marksQuery = useQuery({
    queryKey: ["cycle-marks", activeCycle?.id],
    queryFn: () => listCycleMarks(activeCycle!.id),
    enabled: Boolean(activeCycle?.id),
  });

  const previewQuery = useQuery({
    queryKey: ["cycle-preview", activeCycle?.id],
    queryFn: () => previewBestOfTwo(activeCycle!.id),
    enabled: Boolean(activeCycle?.id),
  });

  const resultsQuery = useQuery({
    queryKey: ["cycle-results", activeCycle?.id],
    queryFn: () => listCycleResults(activeCycle!.id),
    enabled: Boolean(activeCycle?.id && activeCycle.status === "FINALIZED"),
  });

  const [cycleForm, setCycleForm] = useState({
    class_section: "",
    subject: "",
    rule_version: "",
    name: "CIA 2026-27",
    include_model_exam: false,
    model_exam_max_marks: "100.00",
  });

  const createMut = useMutation({
    mutationFn: () =>
      createAssessmentCycle({
        class_section: cycleForm.class_section,
        subject: cycleForm.subject,
        rule_version: cycleForm.rule_version,
        name: cycleForm.name,
        ...(cycleForm.include_model_exam
          ? { include_model_exam: true, model_exam_max_marks: cycleForm.model_exam_max_marks }
          : {}),
      }),
    onSuccess: (created) => {
      qc.invalidateQueries({ queryKey: ["assessment-cycles"] });
      setSelectedCycleId(created.id);
      setDraftEdits({});
      setFeedback({
        type: "ok",
        msg: `Assessment cycle created with ${created.tests.length} exam(s).`,
      });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const saveMarksMut = useMutation({
    mutationFn: () => {
      const entries = (marksQuery.data || []).map((m) => {
        const key = `${m.assessment_test}:${m.student_enrollment}`;
        const edit = draftEdits[key];
        const status = edit?.status ?? m.status;
        const obtained = edit?.obtained_marks ?? (m.obtained_marks ?? "");
        return {
          assessment_test: m.assessment_test,
          student_enrollment: m.student_enrollment,
          status,
          obtained_marks: status === "SCORED" ? obtained : null,
        };
      });
      return saveCycleMarks(activeCycle!.id, entries);
    },
    onSuccess: () => {
      setDraftEdits({});
      qc.invalidateQueries({ queryKey: ["cycle-marks", activeCycle?.id] });
      qc.invalidateQueries({ queryKey: ["cycle-preview", activeCycle?.id] });
      setFeedback({ type: "ok", msg: "Marks saved and preview recalculated." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const corrMut = useMutation({
    mutationFn: () =>
      correctCycleMark(activeCycle!.id, {
        assessment_test: corrTarget!.assessment_test,
        student_enrollment: corrTarget!.student_enrollment,
        new_status: corrTarget!.new_status,
        new_marks: corrTarget!.new_status === "SCORED" ? corrTarget!.new_marks : null,
        reason: corrTarget!.reason,
      }),
    onSuccess: () => {
      setCorrTarget(null);
      qc.invalidateQueries({ queryKey: ["cycle-marks", activeCycle?.id] });
      qc.invalidateQueries({ queryKey: ["cycle-preview", activeCycle?.id] });
      qc.invalidateQueries({ queryKey: ["cycle-results", activeCycle?.id] });
      setFeedback({ type: "ok", msg: "Audited mark correction applied and finalized snapshot synced." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const finalizeMut = useMutation({
    mutationFn: () => finalizeAssessmentCycle(activeCycle!.id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["assessment-cycles"] });
      qc.invalidateQueries({ queryKey: ["cycle-preview", activeCycle?.id] });
      qc.invalidateQueries({ queryKey: ["cycle-results", activeCycle?.id] });
      setFeedback({ type: "ok", msg: "Assessment cycle finalized and snapshots saved." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const recalcMut = useMutation({
    mutationFn: () =>
      recalculateAssessmentCycle(activeCycle!.id, {
        rule_version: recalcRuleId,
        reason: recalcReason,
      }),
    onSuccess: () => {
      setRecalcReason("");
      qc.invalidateQueries({ queryKey: ["assessment-cycles"] });
      qc.invalidateQueries({ queryKey: ["cycle-preview", activeCycle?.id] });
      qc.invalidateQueries({ queryKey: ["cycle-results", activeCycle?.id] });
      setFeedback({ type: "ok", msg: "Finalized cycle recalculated with updated rule version." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const allRuleVersions = (rules.data || []).flatMap((r) =>
    r.versions.map((v) => ({ id: v.id, label: `${r.name} v${v.version_number}` }))
  );
  const selectedClsObj = (classes.data || []).find((c) => c.id === cycleForm.class_section);
  const filteredCycleSubjects = (subjects.data || []).filter(
    (s) => !selectedClsObj || (s.course === selectedClsObj.course && s.semester === selectedClsObj.semester)
  );
  const hasModelExam = Boolean(
    previewQuery.data?.has_model_exam ||
      activeCycle?.tests.some((t) => t.test_type === "MODEL" || t.test_number === 3)
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Internal Assessment (Best-of-One CIA + Separate Model Exam)</h1>
        <p className="text-sm text-muted-foreground">
          Tests 1 & 2 are evaluated via Best-of-One to CIA internal marks; Model Exam is converted separately; Attendance adds to Total Internal Marks.
        </p>
      </div>

      {feedback && (
        <div role={feedback.type === "err" ? "alert" : "status"} className={`rounded-md border px-4 py-2 text-sm ${feedback.type === "err" ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700"}`}>
          {feedback.msg}
        </div>
      )}

      {isAdmin && (
        <Card>
          <CardHeader><CardTitle className="text-base">Create Assessment Cycle</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-5 items-end">
              <div>
                <Label>Class</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={cycleForm.class_section} onChange={(e) => setCycleForm({ ...cycleForm, class_section: e.target.value, subject: "" })}>
                  <option value="">Select class...</option>
                  {(classes.data || []).map((c) => <option key={c.id} value={c.id}>{c.course_code} {c.name}</option>)}
                </select>
              </div>
              <div>
                <Label>Subject</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={cycleForm.subject} onChange={(e) => setCycleForm({ ...cycleForm, subject: e.target.value })}>
                  <option value="">Select subject...</option>
                  {filteredCycleSubjects.map((s) => <option key={s.id} value={s.id}>{s.code} - {s.name}</option>)}
                </select>
              </div>
              <div>
                <Label>Rule Version</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={cycleForm.rule_version} onChange={(e) => setCycleForm({ ...cycleForm, rule_version: e.target.value })}>
                  <option value="">Select rule version...</option>
                  {allRuleVersions.map((rv) => <option key={rv.id} value={rv.id}>{rv.label}</option>)}
                </select>
              </div>
              <div><Label>Cycle Name</Label><Input value={cycleForm.name} onChange={(e) => setCycleForm({ ...cycleForm, name: e.target.value })} /></div>
              <Button disabled={!cycleForm.class_section || !cycleForm.subject || !cycleForm.rule_version || createMut.isPending} onClick={() => createMut.mutate()}>Create Cycle</Button>
            </div>
            <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
              <label className="flex items-center gap-1.5 font-medium text-foreground">
                <input type="checkbox" checked={cycleForm.include_model_exam} onChange={(e) => setCycleForm({ ...cycleForm, include_model_exam: e.target.checked })} />
                Include Separate Model Exam (Test 3)
              </label>
              {cycleForm.include_model_exam && (
                <div className="flex items-center gap-2">
                  <Label>Model Max Marks:</Label>
                  <Input className="h-8 w-24" value={cycleForm.model_exam_max_marks} onChange={(e) => setCycleForm({ ...cycleForm, model_exam_max_marks: e.target.value })} />
                </div>
              )}
              <span>(Also automatically included when chosen Rule Version has Model Internal Max &gt; 0)</span>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="flex flex-wrap gap-2">
        {(cycles.data || []).map((c) => (
          <Button
            key={c.id}
            variant={activeCycle?.id === c.id ? "default" : "outline"}
            size="sm"
            onClick={() => {
              setSelectedCycleId(c.id);
              setDraftEdits({});
              setCorrTarget(null);
            }}
          >
            {c.class_section_label} — {c.subject_code} ({c.status})
          </Button>
        ))}
      </div>

      {activeCycle && (
        <div className="space-y-6">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="text-base">
                Test Marks Entry — {activeCycle.subject_code} ({activeCycle.status})
              </CardTitle>
              {activeCycle.status === "OPEN" && (
                <Button size="sm" disabled={saveMarksMut.isPending} onClick={() => saveMarksMut.mutate()}>
                  Save Marks
                </Button>
              )}
            </CardHeader>
            <CardContent className="space-y-4 overflow-x-auto">
              {corrTarget && (
                <div className="rounded-md border bg-muted/40 p-3 space-y-2 text-sm">
                  <p className="font-semibold">Audited Correction: {corrTarget.label}</p>
                  <div className="grid gap-2 sm:grid-cols-4 items-end">
                    <div>
                      <Label>New Status</Label>
                      <select className="mt-1 h-9 w-full rounded border px-2 text-xs" value={corrTarget.new_status} onChange={(e) => setCorrTarget({ ...corrTarget, new_status: e.target.value as TestMarkStatusType })}>
                        <option value="SCORED">Scored</option>
                        <option value="ABSENT">Absent</option>
                        <option value="EXEMPTED">Exempted</option>
                      </select>
                    </div>
                    <div>
                      <Label>New Marks</Label>
                      <Input type="number" step="0.01" disabled={corrTarget.new_status !== "SCORED"} className="h-9" value={corrTarget.new_marks} onChange={(e) => setCorrTarget({ ...corrTarget, new_marks: e.target.value })} />
                    </div>
                    <div>
                      <Label>Mandatory Reason</Label>
                      <Input className="h-9" value={corrTarget.reason} onChange={(e) => setCorrTarget({ ...corrTarget, reason: e.target.value })} placeholder="Revaluation / entry fix" />
                    </div>
                    <div className="flex gap-2">
                      <Button size="sm" disabled={corrMut.isPending || corrTarget.reason.trim().length < 3} onClick={() => corrMut.mutate()}>Save Correction</Button>
                      <Button size="sm" variant="outline" onClick={() => setCorrTarget(null)}>Cancel</Button>
                    </div>
                  </div>
                </div>
              )}

              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2">Reg No</th>
                    <th>Student</th>
                    <th>Test / Exam</th>
                    <th>Status</th>
                    <th>Obtained Marks</th>
                    {isAdmin && activeCycle.status === "FINALIZED" && <th>Action</th>}
                  </tr>
                </thead>
                <tbody>
                  {(marksQuery.data || []).map((m) => {
                    const testObj = activeCycle.tests.find((t) => t.id === m.assessment_test);
                    const key = `${m.assessment_test}:${m.student_enrollment}`;
                    const curStatus = draftEdits[key]?.status ?? m.status;
                    const curMarks = draftEdits[key]?.obtained_marks ?? (m.obtained_marks ?? "");
                    const testLabel = testObj
                      ? testObj.test_type === "MODEL"
                        ? `Model: ${testObj.name} (/${testObj.max_marks})`
                        : `T${testObj.test_number}: ${testObj.name} (/${testObj.max_marks})`
                      : "Test";
                    return (
                      <tr key={m.id} className="border-b">
                        <td className="py-2 font-medium">{m.registration_number}</td>
                        <td>{m.full_name}</td>
                        <td>{testLabel}</td>
                        <td>
                          <select
                            disabled={activeCycle.status === "FINALIZED"}
                            className="h-9 rounded border px-2 text-xs"
                            value={curStatus}
                            onChange={(e) =>
                              setDraftEdits((prev) => ({
                                ...prev,
                                [key]: { status: e.target.value as TestMarkStatusType, obtained_marks: curMarks },
                              }))
                            }
                          >
                            <option value="SCORED">Scored</option>
                            <option value="ABSENT">Absent</option>
                            <option value="EXEMPTED">Exempted</option>
                            <option value="PENDING">Pending</option>
                            <option value="MISSING">Missing</option>
                          </select>
                        </td>
                        <td>
                          <Input
                            type="number"
                            step="0.01"
                            disabled={activeCycle.status === "FINALIZED" || curStatus !== "SCORED"}
                            className="h-9 w-28"
                            value={curStatus === "SCORED" ? curMarks : ""}
                            onChange={(e) =>
                              setDraftEdits((prev) => ({
                                ...prev,
                                [key]: { status: curStatus, obtained_marks: e.target.value },
                              }))
                            }
                          />
                        </td>
                        {isAdmin && activeCycle.status === "FINALIZED" && (
                          <td>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                setCorrTarget({
                                  assessment_test: m.assessment_test,
                                  student_enrollment: m.student_enrollment,
                                  label: `${m.registration_number} — ${testLabel}`,
                                  new_status: m.status,
                                  new_marks: m.obtained_marks ?? "",
                                  reason: "",
                                })
                              }
                            >
                              <Edit3 className="mr-1 h-3.5 w-3.5" /> Correct
                            </Button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <CardTitle className="text-base flex items-center gap-2">
                <Calculator className="h-4 w-4 text-primary" />
                {activeCycle.status === "FINALIZED" ? "Finalized Internal Marks Snapshot" : "Live Calculation Preview"}
              </CardTitle>
              <div className="flex flex-wrap gap-2 items-center">
                {isUnivAdmin && activeCycle.status === "OPEN" && (
                  <Button size="sm" disabled={finalizeMut.isPending} onClick={() => finalizeMut.mutate()}>
                    <CheckCircle2 className="mr-1.5 h-4 w-4" /> Finalize Cycle Results
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent className="space-y-4 overflow-x-auto">
              {(previewQuery.data?.blocking_issues || []).length > 0 && (
                <div className="rounded border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800">
                  Blocking issues before finalization: {previewQuery.data!.blocking_issues.join(" | ")}
                </div>
              )}
              {isUnivAdmin && activeCycle.status === "FINALIZED" && (
                <div className="flex flex-wrap items-end gap-2 rounded-md border bg-muted/30 p-3 text-xs">
                  <div>
                    <Label>Recalculate with Rule Version</Label>
                    <select className="mt-1 h-9 rounded border px-2 text-xs" value={recalcRuleId} onChange={(e) => setRecalcRuleId(e.target.value)}>
                      <option value="">Select target rule version...</option>
                      {allRuleVersions.map((rv) => <option key={rv.id} value={rv.id}>{rv.label}</option>)}
                    </select>
                  </div>
                  <div className="flex-1 min-w-[200px]">
                    <Label>Audited Recalculation Reason</Label>
                    <Input className="h-9" value={recalcReason} onChange={(e) => setRecalcReason(e.target.value)} placeholder="e.g. Revised Senate weightage rule" />
                  </div>
                  <Button size="sm" disabled={!recalcRuleId || recalcReason.trim().length < 3 || recalcMut.isPending} onClick={() => recalcMut.mutate()}>
                    <RefreshCw className="mr-1 h-3.5 w-3.5" /> Recalculate Snapshot
                  </Button>
                </div>
              )}

              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2">Reg No</th>
                    <th>Student</th>
                    <th>Test 1</th>
                    <th>Test 2</th>
                    <th>Best of 1 %</th>
                    <th>CIA Marks</th>
                    {hasModelExam && <th>Model Exam</th>}
                    {hasModelExam && <th>Model Marks</th>}
                    <th>Att %</th>
                    <th>Att Marks</th>
                    <th>Total Internal</th>
                  </tr>
                </thead>
                <tbody>
                  {activeCycle.status === "FINALIZED" && (resultsQuery.data || []).length > 0
                    ? resultsQuery.data!.map((r) => (
                        <tr key={r.id} className="border-b">
                          <td className="py-2 font-medium">{r.registration_number}</td>
                          <td>{r.full_name}</td>
                          <td>{r.test1_percentage ? `${r.test1_percentage}%` : "—"}</td>
                          <td>{r.test2_percentage ? `${r.test2_percentage}%` : "—"}</td>
                          <td className="font-semibold text-primary">
                            {r.best_of_two_percentage ? `${r.best_of_two_percentage}% (T${r.selected_test_number})` : "—"}
                          </td>
                          <td>{r.assessment_internal_marks}</td>
                          {hasModelExam && <td>{r.model_exam_percentage ? `${r.model_exam_percentage}%` : "—"}</td>}
                          {hasModelExam && <td>{r.model_internal_marks}</td>}
                          <td>{r.attendance_percentage ? `${r.attendance_percentage}%` : "N/A"}</td>
                          <td>{r.attendance_internal_marks}</td>
                          <td className="font-bold">{r.total_internal_marks}</td>
                        </tr>
                      ))
                    : (previewQuery.data?.rows || []).map((r) => (
                        <tr key={r.student_enrollment} className="border-b">
                          <td className="py-2 font-medium">{r.registration_number}</td>
                          <td>{r.full_name}</td>
                          <td>{r.test1_obtained ? `${r.test1_obtained}/${r.test1_max} (${r.test1_percentage}%)` : r.test1_status}</td>
                          <td>{r.test2_obtained ? `${r.test2_obtained}/${r.test2_max} (${r.test2_percentage}%)` : r.test2_status}</td>
                          <td className="font-semibold text-primary">
                            {r.best_of_two_percentage ? `${r.best_of_two_percentage}% (T${r.selected_test_number})` : "—"}
                          </td>
                          <td>{r.assessment_internal_marks}</td>
                          {hasModelExam && (
                            <td>
                              {r.model_exam_obtained
                                ? `${r.model_exam_obtained}/${r.model_exam_max} (${r.model_exam_percentage}%)`
                                : (r.model_exam_status ?? "—")}
                            </td>
                          )}
                          {hasModelExam && <td>{r.model_internal_marks ?? "0.00"}</td>}
                          <td>{r.attendance_percentage ? `${r.attendance_percentage}%` : "N/A"}</td>
                          <td>{r.attendance_internal_marks}</td>
                          <td className="font-bold">{r.total_internal_marks}</td>
                        </tr>
                      ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
