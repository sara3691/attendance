import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, CheckCircle2, ClipboardCheck, Lock, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PaginationBar } from "@/components/ui/pagination";
import { listClassSections } from "@/features/academics/academicsApi";
import {
  cancelAttendanceSession,
  correctAttendanceRecords,
  listAttendanceSessionsPaginated,
  openAttendanceSession,
  openExtraAttendanceSession,
  submitAttendanceSession,
} from "@/features/attendance/attendanceApi";
import { useAuth } from "@/features/auth/AuthContext";
import { listSubjects } from "@/features/subjects/subjectsApi";
import {
  fetchMyPersonalSchedule,
  fetchTodaysEffectiveSessions,
  listTimetableVersions,
} from "@/features/timetable/timetableApi";
import { extractApiErrorMessage } from "@/services/api";
import type { AttendanceSession, AttendanceStatusType } from "@/types/attendance";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function AttendancePage() {
  const qc = useQueryClient();
  const { hasAnyRole } = useAuth();
  const isAdmin = hasAnyRole(["SUPER_ADMIN", "UNIVERSITY_ADMIN", "DEPARTMENT_ADMIN"]);

  const [selectedOptionKey, setSelectedOptionKey] = useState("");
  const [academicDate, setAcademicDate] = useState("");
  const [activeSession, setActiveSession] = useState<AttendanceSession | null>(null);
  const [statusMap, setStatusMap] = useState<Record<string, AttendanceStatusType>>({});
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [correctionReason, setCorrectionReason] = useState("");
  const [cancelReason, setCancelReason] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [page, setPage] = useState(1);
  const [showExtraForm, setShowExtraForm] = useState(false);
  const [extraForm, setExtraForm] = useState({
    class_section: "",
    subject: "",
    period_number: 7,
    start_time: "15:30",
    end_time: "16:20",
    academic_date: "",
  });
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);

  const mySchedule = useQuery({ queryKey: ["my-schedule"], queryFn: fetchMyPersonalSchedule });
  const todaysEffective = useQuery({
    queryKey: ["todays-effective-sessions"],
    queryFn: () => fetchTodaysEffectiveSessions(),
  });
  const classes = useQuery({ queryKey: ["classes"], queryFn: listClassSections });
  const subjects = useQuery({ queryKey: ["subjects"], queryFn: listSubjects });
  const publishedVersions = useQuery({
    queryKey: ["timetable-versions", "all-published"],
    queryFn: () => listTimetableVersions(),
    enabled: isAdmin,
  });
  const sessionsQuery = useQuery({
    queryKey: ["attendance-sessions", page, statusFilter],
    queryFn: () =>
      listAttendanceSessionsPaginated({
        page,
        page_size: 25,
        status: statusFilter || undefined,
      }),
  });

  const hydrateSession = (sess: AttendanceSession) => {
    setActiveSession(sess);
    const map: Record<string, AttendanceStatusType> = {};
    for (const r of sess.records) {
      map[r.student_enrollment] = r.status === "PENDING" ? "PRESENT" : r.status;
    }
    setStatusMap(map);
    setConfirmSubmit(false);
    setCorrectionReason("");
    setCancelReason("");
  };

  const invalidateAttendanceRelated = () => {
    qc.invalidateQueries({ queryKey: ["attendance-sessions"] });
    qc.invalidateQueries({ queryKey: ["my-schedule"] });
    qc.invalidateQueries({ queryKey: ["todays-effective-sessions"] });
    qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
  };

  const openMut = useMutation({
    mutationFn: (overridePayload?: { timetable_session: string; academic_date?: string }) => {
      if (overridePayload) return openAttendanceSession(overridePayload);
      const ttId = selectedOptionKey.includes(":") ? selectedOptionKey.split(":")[1]! : selectedOptionKey;
      return openAttendanceSession({
        timetable_session: ttId,
        academic_date: academicDate || undefined,
      });
    },
    onSuccess: (sess) => {
      setFeedback(null);
      hydrateSession(sess);
      invalidateAttendanceRelated();
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const openExtraMut = useMutation({
    mutationFn: () =>
      openExtraAttendanceSession({
        class_section: extraForm.class_section,
        subject: extraForm.subject,
        period_number: extraForm.period_number,
        start_time: `${extraForm.start_time}:00`,
        end_time: `${extraForm.end_time}:00`,
        academic_date: extraForm.academic_date || undefined,
      }),
    onSuccess: (sess) => {
      setFeedback({ type: "ok", msg: "Extra attendance session opened. Mark statuses below and submit." });
      hydrateSession(sess);
      setShowExtraForm(false);
      invalidateAttendanceRelated();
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
      invalidateAttendanceRelated();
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
      invalidateAttendanceRelated();
      setFeedback({ type: "ok", msg: "Attendance correction recorded with audit log." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const cancelMut = useMutation({
    mutationFn: () => cancelAttendanceSession(activeSession!.id, cancelReason),
    onSuccess: (sess) => {
      hydrateSession(sess);
      invalidateAttendanceRelated();
      setFeedback({ type: "ok", msg: "Session cancelled (excluded from conducted totals)." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const availableSessions = mySchedule.data?.sessions || [];
  const substituteAssignments = mySchedule.data?.substitute_assignments || [];
  const adminPublishedSessions = isAdmin
    ? (publishedVersions.data || [])
        .filter((v) => v.status === "PUBLISHED")
        .flatMap((v) => v.sessions.filter((s) => !s.is_break && s.subject))
    : [];

  const extraClsObj = (classes.data || []).find((c) => c.id === extraForm.class_section);
  const filteredExtraSubjects = (subjects.data || []).filter(
    (sb) => !extraClsObj || (sb.course === extraClsObj.course && sb.semester === extraClsObj.semester)
  );

  const handleSelectOption = (val: string) => {
    setSelectedOptionKey(val);
    if (val.startsWith("sub:")) {
      const subId = val.split(":")[2];
      const match = substituteAssignments.find((s) => s.id === subId);
      if (match) setAcademicDate(match.valid_date);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Period-wise Attendance</h1>
          <p className="text-sm text-muted-foreground">
            Mark attendance for scheduled periods, unexpected working Saturdays, or extra classes (Asia/Kolkata).
          </p>
        </div>
        <Button variant="outline" onClick={() => setShowExtraForm((s) => !s)}>
          <CalendarPlus className="mr-1.5 h-4 w-4" /> Open Extra / Make-up Class
        </Button>
      </div>

      {feedback && (
        <div role={feedback.type === "err" ? "alert" : "status"} className={`rounded-md border px-4 py-2 text-sm ${feedback.type === "err" ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700"}`}>
          {feedback.msg}
        </div>
      )}

      {(todaysEffective.data?.sessions || []).length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Today&apos;s Effective Schedule ({todaysEffective.data!.date} — {WEEKDAYS[todaysEffective.data!.weekday] ?? ""})
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {todaysEffective.data!.sessions.map((s) => (
              <div key={`${s.id}-${s.is_substitute ? "sub" : "reg"}`} className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm">
                <div>
                  <p className="font-semibold">
                    P{s.period_number} ({s.start_time.slice(0, 5)}–{s.end_time.slice(0, 5)}) • {s.subject_code}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {s.class_section_label}
                    {s.is_substitute ? " • Substitute" : ""}
                    {s.effective_source && s.effective_source !== "REGULAR" ? ` • ${s.effective_source}` : ""}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant={s.attendance_status === "LOCKED" || s.attendance_status === "SUBMITTED" ? "outline" : "default"}
                  disabled={openMut.isPending || s.attendance_status === "LOCKED" || s.attendance_status === "SUBMITTED"}
                  onClick={() => openMut.mutate({ timetable_session: s.id, academic_date: todaysEffective.data!.date })}
                >
                  {s.attendance_status === "NOT_OPENED" ? "Open" : s.attendance_status}
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {showExtraForm && (
        <Card>
          <CardHeader><CardTitle className="text-base">Open Extra / Unscheduled Class Session</CardTitle></CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-3 items-end">
            <div>
              <Label>Class Section</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={extraForm.class_section} onChange={(e) => setExtraForm({ ...extraForm, class_section: e.target.value, subject: "" })}>
                <option value="">Select class...</option>
                {(classes.data || []).map((c) => <option key={c.id} value={c.id}>{c.course_code} {c.name} ({c.semester_name})</option>)}
              </select>
            </div>
            <div>
              <Label>Subject</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={extraForm.subject} onChange={(e) => setExtraForm({ ...extraForm, subject: e.target.value })}>
                <option value="">Select subject...</option>
                {filteredExtraSubjects.map((sb) => <option key={sb.id} value={sb.id}>{sb.code} - {sb.name}</option>)}
              </select>
            </div>
            <div><Label>Date (defaults to today)</Label><Input type="date" value={extraForm.academic_date} onChange={(e) => setExtraForm({ ...extraForm, academic_date: e.target.value })} /></div>
            <div><Label>Period Number</Label><Input type="number" min={1} max={20} value={extraForm.period_number} onChange={(e) => setExtraForm({ ...extraForm, period_number: Number(e.target.value) })} /></div>
            <div><Label>Start Time</Label><Input type="time" value={extraForm.start_time} onChange={(e) => setExtraForm({ ...extraForm, start_time: e.target.value })} /></div>
            <div><Label>End Time</Label><Input type="time" value={extraForm.end_time} onChange={(e) => setExtraForm({ ...extraForm, end_time: e.target.value })} /></div>
            <div className="sm:col-span-3 flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowExtraForm(false)}>Cancel</Button>
              <Button disabled={!extraForm.class_section || !extraForm.subject || openExtraMut.isPending} onClick={() => openExtraMut.mutate()}>
                {openExtraMut.isPending ? "Opening..." : "Open Extra Roster"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader><CardTitle className="text-base">Open Attendance by Session & Date</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-3 items-end">
          <div>
            <Label htmlFor="tt-session">Timetable Period</Label>
            <select
              id="tt-session"
              className="mt-1 h-10 w-full rounded-md border px-3 text-sm"
              value={selectedOptionKey}
              onChange={(e) => handleSelectOption(e.target.value)}
            >
              <option value="">Select scheduled period...</option>
              {availableSessions.map((s) => (
                <option key={s.id} value={`tt:${s.id}`}>
                  [{WEEKDAYS[s.day_of_week] ?? s.day_of_week}] P{s.period_number} ({s.start_time.slice(0, 5)}) — {s.subject_code} — {s.class_section_label}
                </option>
              ))}
              {substituteAssignments.map((sub) => (
                <option key={`sub-${sub.id}`} value={`sub:${sub.timetable_session.id}:${sub.id}`}>
                  [Substitute {sub.valid_date}] P{sub.timetable_session.period_number} ({sub.timetable_session.start_time.slice(0, 5)}) — {sub.timetable_session.subject_code} — {sub.timetable_session.class_section_label}
                </option>
              ))}
              {adminPublishedSessions
                .filter((s) => !availableSessions.some((a) => a.id === s.id))
                .map((s) => (
                  <option key={`adm-${s.id}`} value={`tt:${s.id}`}>
                    [Admin {WEEKDAYS[s.day_of_week] ?? s.day_of_week}] P{s.period_number} ({s.start_time.slice(0, 5)}) — {s.subject_code} — {s.class_section_label}
                  </option>
                ))}
            </select>
          </div>
          <div>
            <Label htmlFor="att-date">Academic Date (optional; defaults to server today)</Label>
            <Input id="att-date" type="date" value={academicDate} onChange={(e) => setAcademicDate(e.target.value)} />
          </div>
          <Button disabled={!selectedOptionKey || openMut.isPending} onClick={() => openMut.mutate(undefined)}>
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
                {activeSession.is_extra_session ? " [EXTRA CLASS]" : ""}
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
                    <th>History</th>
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
                        <td className="text-xs text-muted-foreground">
                          {rec.correction_logs.length > 0
                            ? `${rec.correction_logs[0]!.previous_status}→${rec.correction_logs[0]!.new_status} (${rec.correction_logs[0]!.reason})`
                            : "—"}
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

            {isAdmin && (activeSession.status === "LOCKED" || activeSession.status === "SUBMITTED") && (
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
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <CardTitle className="text-base">Recent Attendance Sessions ({sessionsQuery.data?.count ?? 0})</CardTitle>
          <select
            className="h-9 rounded-md border px-2 text-sm"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All Statuses</option>
            <option value="LOCKED">Locked</option>
            <option value="SUBMITTED">Submitted</option>
            <option value="PENDING">Pending</option>
            <option value="CANCELLED">Cancelled</option>
          </select>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-muted-foreground"><th className="py-2">Date</th><th>Period</th><th>Class</th><th>Subject</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>
                {(sessionsQuery.data?.results || []).map((s) => (
                  <tr key={s.id} className="border-b">
                    <td className="py-2">{s.academic_date}</td>
                    <td>P{s.period_number}{s.is_extra_session ? " (Extra)" : ""}</td>
                    <td>{s.class_section_label}</td>
                    <td>{s.subject_code}</td>
                    <td className="font-medium">{s.status}</td>
                    <td><Button size="sm" variant="outline" onClick={() => hydrateSession(s)}>View</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <PaginationBar
            page={page}
            pageSize={25}
            totalCount={sessionsQuery.data?.count ?? 0}
            onPageChange={setPage}
          />
        </CardContent>
      </Card>
    </div>
  );
}
