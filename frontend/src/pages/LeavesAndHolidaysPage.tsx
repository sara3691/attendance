import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { listDepartments, listUniversities } from "@/features/academics/academicsApi";
import { useAuth } from "@/features/auth/AuthContext";
import {
  createHoliday,
  createLeave,
  createSubstitution,
  listHolidays,
  listLeaves,
  listSubstitutions,
  reviewLeave,
  reviewSubstitution,
} from "@/features/holidays/holidaysApi";
import { listStaff, listStaffColleagues } from "@/features/staff/staffApi";
import { fetchMyPersonalSchedule } from "@/features/timetable/timetableApi";
import { extractApiErrorMessage } from "@/services/api";

export function LeavesAndHolidaysPage() {
  const qc = useQueryClient();
  const { user, hasAnyRole } = useAuth();
  const isAdmin = hasAnyRole(["SUPER_ADMIN", "UNIVERSITY_ADMIN", "DEPARTMENT_ADMIN"]);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);

  const leaves = useQuery({ queryKey: ["leaves"], queryFn: listLeaves });
  const substitutions = useQuery({ queryKey: ["substitutions"], queryFn: listSubstitutions });
  const holidays = useQuery({ queryKey: ["holidays"], queryFn: listHolidays });
  const universities = useQuery({ queryKey: ["universities"], queryFn: listUniversities, enabled: isAdmin });
  const departments = useQuery({ queryKey: ["departments"], queryFn: listDepartments, enabled: isAdmin });
  const staffDirectory = useQuery({ queryKey: ["staff"], queryFn: () => listStaff(), enabled: isAdmin });
  const staffList = useQuery({ queryKey: ["staff-colleagues"], queryFn: listStaffColleagues });
  const mySchedule = useQuery({ queryKey: ["my-schedule"], queryFn: fetchMyPersonalSchedule });

  const myStaffRecord = isAdmin
    ? (staffDirectory.data || []).find((s) => s.user === user?.id)
    : undefined;
  const canSubmitAsStaff = !isAdmin || Boolean(myStaffRecord);
  const colleagueOptions = (staffList.data || []).filter((st) => st.id !== myStaffRecord?.id);

  const [leaveForm, setLeaveForm] = useState({
    start_date: "",
    end_date: "",
    leave_type: "CASUAL" as "CASUAL" | "MEDICAL" | "ON_DUTY" | "EARNED" | "OTHER",
    reason: "",
  });

  const [subForm, setSubForm] = useState({
    proposed_substitute: "",
    timetable_session: "",
    academic_date: "",
    reason: "",
  });

  const [holForm, setHolForm] = useState({
    university: "",
    department: "",
    date: "",
    holiday_type: "FULL_DAY" as "FULL_DAY" | "HALF_DAY_MORNING" | "HALF_DAY_AFTERNOON" | "SPECIAL_WORKING_DAY",
    title: "",
  });

  const leaveMut = useMutation({
    mutationFn: createLeave,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["leaves"] });
      qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
      setLeaveForm({ start_date: "", end_date: "", leave_type: "CASUAL", reason: "" });
      setFeedback({ type: "ok", msg: "Leave request submitted." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const reviewLeaveMut = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: "APPROVED" | "REJECTED" }) =>
      reviewLeave(id, { decision }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["leaves"] });
      qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const subMut = useMutation({
    mutationFn: createSubstitution,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["substitutions"] });
      qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
      setSubForm({ proposed_substitute: "", timetable_session: "", academic_date: "", reason: "" });
      setFeedback({ type: "ok", msg: "Substitute request submitted." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const reviewSubMut = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: "APPROVED" | "REJECTED" }) =>
      reviewSubstitution(id, { decision }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["substitutions"] });
      qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const holMut = useMutation({
    mutationFn: () =>
      createHoliday({
        university: holForm.university,
        department: holForm.department || null,
        date: holForm.date,
        holiday_type: holForm.holiday_type,
        title: holForm.title,
      }),
    onSuccess: (created) => {
      qc.invalidateQueries({ queryKey: ["holidays"] });
      qc.invalidateQueries({ queryKey: ["attendance-sessions"] });
      qc.invalidateQueries({ queryKey: ["todays-effective-sessions"] });
      qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
      setHolForm((f) => ({ ...f, date: "", title: "" }));
      const cancelled = created.auto_cancelled_sessions ?? 0;
      setFeedback({
        type: "ok",
        msg:
          cancelled > 0
            ? `Holiday calendar updated. Auto-cancelled ${cancelled} already opened session(s) so this holiday is excluded from total conducted dates.`
            : "Holiday calendar updated (excluded from total conducted dates).",
      });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const filteredHolDepts = (departments.data || []).filter(
    (d) => !holForm.university || d.university === holForm.university
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Leaves, Substitutions & Holidays</h1>
        <p className="text-sm text-muted-foreground">
          Manage staff leave, single-session substitute approvals, and unexpected or scheduled holiday declarations.
        </p>
      </div>

      {feedback && (
        <div role={feedback.type === "err" ? "alert" : "status"} className={`rounded-md border px-4 py-2 text-sm ${feedback.type === "err" ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700"}`}>
          {feedback.msg}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="text-base">{canSubmitAsStaff ? "Staff Leave Request" : "Pending & Recent Leave Requests"}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {canSubmitAsStaff ? (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <div><Label>Start Date</Label><Input type="date" value={leaveForm.start_date} onChange={(e) => setLeaveForm({ ...leaveForm, start_date: e.target.value })} /></div>
                  <div><Label>End Date</Label><Input type="date" value={leaveForm.end_date} onChange={(e) => setLeaveForm({ ...leaveForm, end_date: e.target.value })} /></div>
                </div>
                <div>
                  <Label>Leave Type</Label>
                  <Select
                    className="mt-1"
                    value={leaveForm.leave_type}
                    onChange={(e) =>
                      setLeaveForm({
                        ...leaveForm,
                        leave_type: e.target.value as "CASUAL" | "MEDICAL" | "ON_DUTY" | "EARNED" | "OTHER",
                      })
                    }
                  >
                    <option value="CASUAL">Casual Leave</option>
                    <option value="MEDICAL">Medical Leave</option>
                    <option value="ON_DUTY">On Duty (OD)</option>
                    <option value="EARNED">Earned Leave</option>
                    <option value="OTHER">Other</option>
                  </Select>
                </div>
                <div><Label>Reason</Label><Input value={leaveForm.reason} onChange={(e) => setLeaveForm({ ...leaveForm, reason: e.target.value })} /></div>
                <Button disabled={leaveMut.isPending || !leaveForm.start_date || !leaveForm.end_date || !leaveForm.reason.trim()} onClick={() => leaveMut.mutate(leaveForm)}>
                  Submit Leave Request
                </Button>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">Review staff leave applications below.</p>
            )}

            <div className="border-t pt-3 space-y-2 text-sm">
              {(leaves.data || []).map((l) => (
                <div key={l.id} className="flex items-center justify-between rounded border p-2">
                  <div>
                    <p className="font-medium">{l.staff_name} ({l.start_date} to {l.end_date})</p>
                    <p className="text-xs text-muted-foreground">{l.reason} — <strong>{l.status}</strong></p>
                  </div>
                  {isAdmin && l.status === "PENDING" && (
                    <div className="flex gap-1">
                      <Button size="sm" disabled={reviewLeaveMut.isPending} onClick={() => reviewLeaveMut.mutate({ id: l.id, decision: "APPROVED" })}>Approve</Button>
                      <Button size="sm" variant="outline" disabled={reviewLeaveMut.isPending} onClick={() => reviewLeaveMut.mutate({ id: l.id, decision: "REJECTED" })}>Reject</Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">{canSubmitAsStaff ? "Substitute Requests" : "Substitute Request Queue"}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {canSubmitAsStaff ? (
              <>
                <div>
                  <Label>My Timetable Session</Label>
                  <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={subForm.timetable_session} onChange={(e) => setSubForm({ ...subForm, timetable_session: e.target.value })}>
                    <option value="">Select session...</option>
                    {(mySchedule.data?.sessions || []).map((s) => (
                      <option key={s.id} value={s.id}>P{s.period_number} {s.subject_code} ({s.class_section_label})</option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div><Label>Date</Label><Input type="date" value={subForm.academic_date} onChange={(e) => setSubForm({ ...subForm, academic_date: e.target.value })} /></div>
                  <div>
                    <Label>Substitute Staff</Label>
                    <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={subForm.proposed_substitute} onChange={(e) => setSubForm({ ...subForm, proposed_substitute: e.target.value })}>
                      <option value="">Select staff...</option>
                      {colleagueOptions.map((st) => <option key={st.id} value={st.id}>{st.full_name}</option>)}
                    </select>
                  </div>
                </div>
                <div><Label>Reason</Label><Input value={subForm.reason} onChange={(e) => setSubForm({ ...subForm, reason: e.target.value })} /></div>
                <Button disabled={subMut.isPending || !subForm.timetable_session || !subForm.academic_date || !subForm.proposed_substitute || !subForm.reason.trim()} onClick={() => subMut.mutate(subForm)}>
                  Request Substitute
                </Button>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">Approve or reject incoming staff substitution requests below.</p>
            )}

            <div className="border-t pt-3 space-y-2 text-sm">
              {(substitutions.data || []).map((sr) => (
                <div key={sr.id} className="flex items-center justify-between rounded border p-2">
                  <div>
                    <p className="font-medium">{sr.academic_date} P{sr.period_number} {sr.subject_code} → {sr.proposed_substitute_name}</p>
                    <p className="text-xs text-muted-foreground">By {sr.requesting_staff_name} — <strong>{sr.status}</strong></p>
                  </div>
                  {isAdmin && sr.status === "PENDING" && (
                    <div className="flex gap-1">
                      <Button size="sm" disabled={reviewSubMut.isPending} onClick={() => reviewSubMut.mutate({ id: sr.id, decision: "APPROVED" })}>Approve</Button>
                      <Button size="sm" variant="outline" disabled={reviewSubMut.isPending} onClick={() => reviewSubMut.mutate({ id: sr.id, decision: "REJECTED" })}>Reject</Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Unexpected Holiday & Special Working Day Calendar</CardTitle>
          <p className="text-xs text-muted-foreground">
            Declaring a holiday automatically cancels any non-finalized sessions on that date so holiday dates never add to conducted class totals.
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          {isAdmin && (
            <div className="grid gap-3 sm:grid-cols-6 items-end">
              <div>
                <Label>University</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={holForm.university} onChange={(e) => setHolForm({ ...holForm, university: e.target.value, department: "" })}>
                  <option value="">Select...</option>
                  {(universities.data || []).map((u) => <option key={u.id} value={u.id}>{u.code}</option>)}
                </select>
              </div>
              <div>
                <Label>Department (Opt)</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={holForm.department} onChange={(e) => setHolForm({ ...holForm, department: e.target.value })}>
                  <option value="">University-wide</option>
                  {filteredHolDepts.map((d) => <option key={d.id} value={d.id}>{d.code}</option>)}
                </select>
              </div>
              <div><Label>Date</Label><Input type="date" value={holForm.date} onChange={(e) => setHolForm({ ...holForm, date: e.target.value })} /></div>
              <div>
                <Label>Type</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={holForm.holiday_type} onChange={(e) => setHolForm({ ...holForm, holiday_type: e.target.value as "FULL_DAY" })}>
                  <option value="FULL_DAY">Full Day Holiday</option>
                  <option value="HALF_DAY_MORNING">Half Day (Morning)</option>
                  <option value="HALF_DAY_AFTERNOON">Half Day (Afternoon)</option>
                  <option value="SPECIAL_WORKING_DAY">Special Working Day</option>
                </select>
              </div>
              <div><Label>Title</Label><Input value={holForm.title} onChange={(e) => setHolForm({ ...holForm, title: e.target.value })} placeholder="e.g. Sudden Rain Holiday" /></div>
              <Button disabled={!holForm.university || !holForm.date || !holForm.title.trim() || holMut.isPending} onClick={() => holMut.mutate()}>Save Holiday</Button>
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-muted-foreground"><th className="py-2">Date</th><th>Title</th><th>Type</th><th>Scope</th></tr></thead>
              <tbody>
                {(holidays.data || []).map((h) => (
                  <tr key={h.id} className="border-b">
                    <td className="py-2 font-medium">{h.date}</td>
                    <td>{h.title}</td>
                    <td>{h.holiday_type}</td>
                    <td>{h.class_section_name || h.department_name || "University-wide"}</td>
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
