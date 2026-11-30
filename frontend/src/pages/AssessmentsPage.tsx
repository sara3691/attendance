import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Calculator, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { listClassSections } from "@/features/academics/academicsApi";
import {
  createAssessmentCycle,
  finalizeAssessmentCycle,
  listAssessmentCycles,
  listCycleMarks,
  previewBestOfTwo,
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

  const [cycleForm, setCycleForm] = useState({
    class_section: "",
    subject: "",
    rule_version: "",
    name: "CIA 2026-27",
  });

  const createMut = useMutation({
    mutationFn: createAssessmentCycle,
    onSuccess: (created) => {
      qc.invalidateQueries({ queryKey: ["assessment-cycles"] });
      setSelectedCycleId(created.id);
      setFeedback({ type: "ok", msg: "Assessment cycle created with 2 tests." });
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
      qc.invalidateQueries({ queryKey: ["cycle-marks", activeCycle?.id] });
      qc.invalidateQueries({ queryKey: ["cycle-preview", activeCycle?.id] });
      setFeedback({ type: "ok", msg: "Marks saved and Best-of-Two preview recalculated." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const finalizeMut = useMutation({
    mutationFn: () => finalizeAssessmentCycle(activeCycle!.id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["assessment-cycles"] });
      qc.invalidateQueries({ queryKey: ["cycle-preview", activeCycle?.id] });
      setFeedback({ type: "ok", msg: "Assessment cycle finalized and snapshots saved." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const allRuleVersions = (rules.data || []).flatMap((r) =>
    r.versions.map((v) => ({ id: v.id, label: `${r.name} v${v.version_number}` }))
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Internal Assessment (Best of Two)</h1>
        <p className="text-sm text-muted-foreground">
          Enter Test 1 & Test 2 marks, compare normalized percentages, combine with Attendance Internal Marks, and finalize snapshots.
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
          <CardContent className="grid gap-3 sm:grid-cols-5 items-end">
            <div>
              <Label>Class</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={cycleForm.class_section} onChange={(e) => setCycleForm({ ...cycleForm, class_section: e.target.value })}>
                <option value="">Select class...</option>
                {(classes.data || []).map((c) => <option key={c.id} value={c.id}>{c.course_code} {c.name}</option>)}
              </select>
            </div>
            <div>
              <Label>Subject</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={cycleForm.subject} onChange={(e) => setCycleForm({ ...cycleForm, subject: e.target.value })}>
                <option value="">Select subject...</option>
                {(subjects.data || []).map((s) => <option key={s.id} value={s.id}>{s.code} - {s.name}</option>)}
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
            <Button disabled={createMut.isPending} onClick={() => createMut.mutate(cycleForm)}>Create Cycle</Button>
          </CardContent>
        </Card>
      )}

      <div className="flex flex-wrap gap-2">
        {(cycles.data || []).map((c) => (
          <Button
            key={c.id}
            variant={activeCycle?.id === c.id ? "default" : "outline"}
            size="sm"
            onClick={() => setSelectedCycleId(c.id)}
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
            <CardContent className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2">Reg No</th>
                    <th>Student</th>
                    <th>Test</th>
                    <th>Status</th>
                    <th>Obtained Marks</th>
                  </tr>
                </thead>
                <tbody>
                  {(marksQuery.data || []).map((m) => {
                    const testObj = activeCycle.tests.find((t) => t.id === m.assessment_test);
                    const key = `${m.assessment_test}:${m.student_enrollment}`;
                    const curStatus = draftEdits[key]?.status ?? m.status;
                    const curMarks = draftEdits[key]?.obtained_marks ?? (m.obtained_marks ?? "");
                    return (
                      <tr key={m.id} className="border-b">
                        <td className="py-2 font-medium">{m.registration_number}</td>
                        <td>{m.full_name}</td>
                        <td>{testObj ? `T${testObj.test_number}: ${testObj.name} (/${testObj.max_marks})` : "Test"}</td>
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
                <Calculator className="h-4 w-4 text-primary" /> Best-of-Two & Attendance Internal Preview
              </CardTitle>
              {isUnivAdmin && activeCycle.status === "OPEN" && (
                <Button size="sm" disabled={finalizeMut.isPending} onClick={() => finalizeMut.mutate()}>
                  <CheckCircle2 className="mr-1.5 h-4 w-4" /> Finalize Cycle Results
                </Button>
              )}
            </CardHeader>
            <CardContent className="space-y-3 overflow-x-auto">
              {(previewQuery.data?.blocking_issues || []).length > 0 && (
                <div className="rounded border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800">
                  Blocking issues before finalization: {previewQuery.data!.blocking_issues.join(" | ")}
                </div>
              )}
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2">Reg No</th>
                    <th>Student</th>
                    <th>Test 1</th>
                    <th>Test 2</th>
                    <th>Best %</th>
                    <th>CIA Marks</th>
                    <th>Att %</th>
                    <th>Att Marks</th>
                    <th>Total Internal</th>
                  </tr>
                </thead>
                <tbody>
                  {(previewQuery.data?.rows || []).map((r) => (
                    <tr key={r.student_enrollment} className="border-b">
                      <td className="py-2 font-medium">{r.registration_number}</td>
                      <td>{r.full_name}</td>
                      <td>{r.test1_obtained ? `${r.test1_obtained}/${r.test1_max} (${r.test1_percentage}%)` : r.test1_status}</td>
                      <td>{r.test2_obtained ? `${r.test2_obtained}/${r.test2_max} (${r.test2_percentage}%)` : r.test2_status}</td>
                      <td className="font-semibold text-primary">
                        {r.best_of_two_percentage ? `${r.best_of_two_percentage}% (T${r.selected_test_number})` : "—"}
                      </td>
                      <td>{r.assessment_internal_marks}</td>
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
