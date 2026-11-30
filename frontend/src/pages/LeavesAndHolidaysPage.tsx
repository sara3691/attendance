import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { listUniversities } from "@/features/academics/academicsApi";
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
import { listStaffColleagues } from "@/features/staff/staffApi";
import { fetchMyPersonalSchedule } from "@/features/timetable/timetableApi";
import { extractApiErrorMessage } from "@/services/api";

export function LeavesAndHolidaysPage() {
  const qc = useQueryClient();
  const { hasAnyRole } = useAuth();
  const isAdmin = hasAnyRole(["SUPER_ADMIN", "UNIVERSITY_ADMIN", "DEPARTMENT_ADMIN"]);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);

  const leaves = useQuery({ queryKey: ["leaves"], queryFn: listLeaves });
  const substitutions = useQuery({ queryKey: ["substitutions"], queryFn: listSubstitutions });
  const holidays = useQuery({ queryKey: ["holidays"], queryFn: listHolidays });
  const universities = useQuery({ queryKey: ["universities"], queryFn: listUniversities, enabled: isAdmin });
  const staffList = useQuery({ queryKey: ["staff-colleagues"], queryFn: listStaffColleagues });
  const mySchedule = useQuery({ queryKey: ["my-schedule"], queryFn: fetchMyPersonalSchedule });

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
    date: "",
    holiday_type: "FULL_DAY" as "FULL_DAY" | "HALF_DAY_MORNING" | "HALF_DAY_AFTERNOON" | "SPECIAL_WORKING_DAY",
    title: "",
  });

  const leaveMut = useMutation({
    mutationFn: createLeave,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["leaves"] });
      setFeedback({ type: "ok", msg: "Leave request submitted." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const reviewLeaveMut = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: "APPROVED" | "REJECTED" }) =>
      reviewLeave(id, { decision }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["leaves"] }),
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const subMut = useMutation({
    mutationFn: createSubstitution,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["substitutions"] });
      setFeedback({ type: "ok", msg: "Substitute request submitted." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const reviewSubMut = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: "APPROVED" | "REJECTED" }) =>
      reviewSubstitution(id, { decision }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["substitutions"] }),
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const holMut = useMutation({
    mutationFn: createHoliday,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["holidays"] });
      setFeedback({ type: "ok", msg: "Holiday calendar updated." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Leaves, Substitutions & Holidays</h1>
        <p className="text-sm text-muted-foreground">
          Manage staff leave, single-session substitute approvals, and academic holiday calendar.
        </p>
      </div>

      {feedback && (
        <div role={feedback.type === "err" ? "alert" : "status"} className={`rounded-md border px-4 py-2 text-sm ${feedback.type === "err" ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700"}`}>
          {feedback.msg}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="text-base">Staff Leave Request</CardTitle></CardHeader>
          <CardContent className="space-y-3">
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
            <Button disabled={leaveMut.isPending} onClick={() => leaveMut.mutate(leaveForm)}>Submit Leave Request</Button>

            <div className="border-t pt-3 space-y-2 text-sm">
              {(leaves.data || []).map((l) => (
                <div key={l.id} className="flex items-center justify-between rounded border p-2">
                  <div>
                    <p className="font-medium">{l.staff_name} ({l.start_date} to {l.end_date})</p>
                    <p className="text-xs text-muted-foreground">{l.reason} — <strong>{l.status}</strong></p>
                  </div>
                  {isAdmin && l.status === "PENDING" && (
                    <div className="flex gap-1">
                      <Button size="sm" onClick={() => reviewLeaveMut.mutate({ id: l.id, decision: "APPROVED" })}>Approve</Button>
                      <Button size="sm" variant="outline" onClick={() => reviewLeaveMut.mutate({ id: l.id, decision: "REJECTED" })}>Reject</Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Substitute Requests</CardTitle></CardHeader>
          <CardContent className="space-y-3">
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
                  {(staffList.data || []).map((st) => <option key={st.id} value={st.id}>{st.full_name}</option>)}
                </select>
              </div>
            </div>
            <div><Label>Reason</Label><Input value={subForm.reason} onChange={(e) => setSubForm({ ...subForm, reason: e.target.value })} /></div>
            <Button disabled={subMut.isPending} onClick={() => subMut.mutate(subForm)}>Request Substitute</Button>

            <div className="border-t pt-3 space-y-2 text-sm">
              {(substitutions.data || []).map((sr) => (
                <div key={sr.id} className="flex items-center justify-between rounded border p-2">
                  <div>
                    <p className="font-medium">{sr.academic_date} P{sr.period_number} {sr.subject_code} → {sr.proposed_substitute_name}</p>
                    <p className="text-xs text-muted-foreground">By {sr.requesting_staff_name} — <strong>{sr.status}</strong></p>
                  </div>
                  {isAdmin && sr.status === "PENDING" && (
                    <div className="flex gap-1">
                      <Button size="sm" onClick={() => reviewSubMut.mutate({ id: sr.id, decision: "APPROVED" })}>Approve</Button>
                      <Button size="sm" variant="outline" onClick={() => reviewSubMut.mutate({ id: sr.id, decision: "REJECTED" })}>Reject</Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Holiday & Special Working Day Calendar</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {isAdmin && (
            <div className="grid gap-3 sm:grid-cols-5 items-end">
              <div>
                <Label>University</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={holForm.university} onChange={(e) => setHolForm({ ...holForm, university: e.target.value })}>
                  <option value="">Select...</option>
                  {(universities.data || []).map((u) => <option key={u.id} value={u.id}>{u.code}</option>)}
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
              <div><Label>Title</Label><Input value={holForm.title} onChange={(e) => setHolForm({ ...holForm, title: e.target.value })} /></div>
              <Button disabled={holMut.isPending} onClick={() => holMut.mutate(holForm)}>Save Holiday</Button>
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
