import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ClipboardCheck, Lock, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  cancelAttendanceSession,
  correctAttendanceRecords,
  listAttendanceSessions,
  openAttendanceSession,
  submitAttendanceSession,
} from "@/features/attendance/attendanceApi";
import { useAuth } from "@/features/auth/AuthContext";
import { fetchMyPersonalSchedule } from "@/features/timetable/timetableApi";
import { extractApiErrorMessage } from "@/services/api";
import type { AttendanceSession, AttendanceStatusType } from "@/types/attendance";

export function AttendancePage() {
  const qc = useQueryClient();
  const { hasAnyRole } = useAuth();
  const isAdmin = hasAnyRole(["SUPER_ADMIN", "UNIVERSITY_ADMIN", "DEPARTMENT_ADMIN"]);

  const [selectedTtSessionId, setSelectedTtSessionId] = useState("");
  const [academicDate, setAcademicDate] = useState("");
  const [activeSession, setActiveSession] = useState<AttendanceSession | null>(null);
  const [statusMap, setStatusMap] = useState<Record<string, AttendanceStatusType>>({});
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [correctionReason, setCorrectionReason] = useState("");
  const [cancelReason, setCancelReason] = useState("");
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);

  const mySchedule = useQuery({ queryKey: ["my-schedule"], queryFn: fetchMyPersonalSchedule });
  const sessionsQuery = useQuery({ queryKey: ["attendance-sessions"], queryFn: listAttendanceSessions });

  const hydrateSession = (sess: AttendanceSession) => {
    setActiveSession(sess);
    const map: Record<string, AttendanceStatusType> = {};
    for (const r of sess.records) {
      map[r.student_enrollment] = r.status === "PENDING" ? "PRESENT" : r.status;
    }
    setStatusMap(map);
    setConfirmSubmit(false);
  };

  const openMut = useMutation({
    mutationFn: () =>
      openAttendanceSession({
        timetable_session: selectedTtSessionId,
        academic_date: academicDate || undefined,
      }),
    onSuccess: (sess) => {
      setFeedback(null);
      hydrateSession(sess);
      qc.invalidateQueries({ queryKey: ["attendance-sessions"] });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const submitMut = useMutation({
    mutationFn: () =>
      submitAttendanceSession(activeSession!.id, {
        lock_immediately: true,
        records: activeSession!.records.map((r) => ({
          student_enrollment: r.student_enrollment,
          status: statusMap[r.student_enrollment] || "PRESENT",
        })),
      }),
    onSuccess: (sess) => {
      hydrateSession(sess);
      qc.invalidateQueries({ queryKey: ["attendance-sessions"] });
      setFeedback({ type: "ok", msg: "Attendance submitted and locked successfully." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const correctMut = useMutation({
    mutationFn: () =>
      correctAttendanceRecords(activeSession!.id, {
        reason: correctionReason,
        corrections: activeSession!.records.map((r) => ({
          student_enrollment: r.student_enrollment,
          status: statusMap[r.student_enrollment] || r.status,
        })),
      }),
    onSuccess: (sess) => {
      hydrateSession(sess);
      setCorrectionReason("");
      qc.invalidateQueries({ queryKey: ["attendance-sessions"] });
      setFeedback({ type: "ok", msg: "Attendance correction recorded with audit log." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const cancelMut = useMutation({
    mutationFn: () => cancelAttendanceSession(activeSession!.id, cancelReason),
    onSuccess: (sess) => {
      hydrateSession(sess);
      setCancelReason("");
      qc.invalidateQueries({ queryKey: ["attendance-sessions"] });
      setFeedback({ type: "ok", msg: "Session cancelled (excluded from conducted totals)." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const availableSessions = mySchedule.data?.sessions || [];
  const substituteAssignments = mySchedule.data?.substitute_assignments || [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Period-wise Attendance</h1>
        <p className="text-sm text-muted-foreground">
          Mark attendance for authorized timetable sessions (server timezone: Asia/Kolkata).
        </p>
      </div>

      {feedback && (
        <div role={feedback.type === "err" ? "alert" : "status"} className={`rounded-md border px-4 py-2 text-sm ${feedback.type === "err" ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700"}`}>
          {feedback.msg}
        </div>
      )}

      <Card>
        <CardHeader><CardTitle className="text-base">Open Attendance Session</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-3 items-end">
          <div>
            <Label htmlFor="tt-session">Assigned Period</Label>
            <select
              id="tt-session"
              className="mt-1 h-10 w-full rounded-md border px-3 text-sm"
              value={selectedTtSessionId}
              onChange={(e) => setSelectedTtSessionId(e.target.value)}
            >
              <option value="">Select scheduled period...</option>
              {availableSessions.map((s) => (
                <option key={s.id} value={s.id}>
                  P{s.period_number} ({s.start_time.slice(0, 5)}) — {s.subject_code} — {s.class_section_label}
                </option>
              ))}
              {substituteAssignments.map((sub) => (
                <option key={`sub-${sub.id}`} value={sub.timetable_session.id}>
                  [Substitute {sub.valid_date}] P{sub.timetable_session.period_number} ({sub.timetable_session.start_time.slice(0, 5)}) — {sub.timetable_session.subject_code} — {sub.timetable_session.class_section_label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="att-date">Academic Date (optional; defaults to server today)</Label>
            <Input id="att-date" type="date" value={academicDate} onChange={(e) => setAcademicDate(e.target.value)} />
          </div>
          <Button disabled={!selectedTtSessionId || openMut.isPending} onClick={() => openMut.mutate()}>
            <ClipboardCheck className="mr-1.5 h-4 w-4" />
            {openMut.isPending ? "Loading Roster..." : "Load Student Roster"}
          </Button>
        </CardContent>
      </Card>

      {activeSession && (
        <Card>
          <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle className="text-base">
                {activeSession.subject_code} — {activeSession.subject_name} ({activeSession.class_section_label})
              </CardTitle>
              <p className="text-xs text-muted-foreground">
                Date: {activeSession.academic_date} | Period {activeSession.period_number} ({activeSession.start_time.slice(0, 5)}–{activeSession.end_time.slice(0, 5)}) | Status: <strong>{activeSession.status}</strong>
              </p>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2">Roll</th>
                    <th>Reg No</th>
                    <th>Student Name</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {activeSession.records.map((rec) => {
                    const current = statusMap[rec.student_enrollment] || rec.status;
                    const disabled = activeSession.status !== "PENDING" && !isAdmin;
                    return (
                      <tr key={rec.id} className="border-b">
                        <td className="py-2">{rec.roll_number || "—"}</td>
                        <td className="font-medium">{rec.registration_number}</td>
                        <td>{rec.full_name}</td>
                        <td>
                          <select
                            disabled={disabled || activeSession.status === "CANCELLED"}
                            className="h-9 rounded-md border px-2 text-sm"
                            value={current}
                            onChange={(e) =>
                              setStatusMap((prev) => ({
                                ...prev,
                                [rec.student_enrollment]: e.target.value as AttendanceStatusType,
                              }))
                            }
                          >
                            <option value="PRESENT">Present</option>
                            <option value="ABSENT">Absent</option>
                            <option value="OD">OD / Official Duty</option>
                            <option value="EXEMPTED">Exempted</option>
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {activeSession.status === "PENDING" && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-muted/30 p-3">
                {!confirmSubmit ? (
                  <Button onClick={() => setConfirmSubmit(true)}>Review & Confirm Attendance</Button>
                ) : (
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-sm font-medium">
                      Confirm submitting attendance for {activeSession.records.length} student(s)?
                    </span>
                    <Button disabled={submitMut.isPending} onClick={() => submitMut.mutate()}>
                      <CheckCircle2 className="mr-1.5 h-4 w-4" /> Submit & Lock
                    </Button>
                    <Button variant="outline" onClick={() => setConfirmSubmit(false)}>Cancel</Button>
                  </div>
                )}
              </div>
            )}

            {isAdmin && activeSession.status === "LOCKED" && (
              <div className="grid gap-3 sm:grid-cols-2 border-t pt-4">
                <div className="space-y-2 rounded-md border p-3">
                  <Label>Admin Auditable Correction Reason</Label>
                  <Input value={correctionReason} onChange={(e) => setCorrectionReason(e.target.value)} placeholder="Mandatory reason for correction..." />
                  <Button size="sm" disabled={!correctionReason.trim() || correctMut.isPending} onClick={() => correctMut.mutate()}>
                    <Lock className="mr-1 h-4 w-4" /> Apply Audited Correction
                  </Button>
                </div>
                <div className="space-y-2 rounded-md border p-3">
                  <Label>Cancel Session Reason</Label>
                  <Input value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} placeholder="Reason for cancelling session..." />
                  <Button size="sm" variant="destructive" disabled={!cancelReason.trim() || cancelMut.isPending} onClick={() => cancelMut.mutate()}>
                    <XCircle className="mr-1 h-4 w-4" /> Cancel Session
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader><CardTitle className="text-base">Recent Attendance Sessions</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-muted-foreground"><th className="py-2">Date</th><th>Period</th><th>Class</th><th>Subject</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>
                {(sessionsQuery.data || []).map((s) => (
                  <tr key={s.id} className="border-b">
                    <td className="py-2">{s.academic_date}</td>
                    <td>P{s.period_number}</td>
                    <td>{s.class_section_label}</td>
                    <td>{s.subject_code}</td>
                    <td className="font-medium">{s.status}</td>
                    <td><Button size="sm" variant="outline" onClick={() => hydrateSession(s)}>View</Button></td>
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
