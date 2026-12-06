import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import jsQR from "jsqr";
import {
  CalendarPlus,
  Camera,
  CameraOff,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Lock,
  QrCode,
  XCircle,
} from "lucide-react";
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
  scanStudentQrAttendance,
  submitAttendanceSession,
} from "@/features/attendance/attendanceApi";
import { useAuth } from "@/features/auth/AuthContext";
import { listSubjects } from "@/features/subjects/subjectsApi";
import { fetchTodaysEffectiveSessions } from "@/features/timetable/timetableApi";
import { extractApiErrorMessage } from "@/services/api";
import type { AttendanceSession, AttendanceStatusType } from "@/types/attendance";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function QrCameraScanner({
  onDecode,
  disabled,
}: {
  onDecode: (qrCode: string) => void;
  disabled?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastScanRef = useRef<{ code: string; ts: number }>({ code: "", ts: 0 });
  const onDecodeRef = useRef(onDecode);
  const disabledRef = useRef(disabled);
  onDecodeRef.current = onDecode;
  disabledRef.current = disabled;
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  useEffect(() => {
    if (!cameraActive) return;
    let stream: MediaStream | null = null;
    let rafId = 0;
    let cancelled = false;

    const start = async () => {
      setCameraError(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError("Camera API is unavailable in this browser. Use manual/USB QR input below.");
        setCameraActive(false);
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }

        const tick = () => {
          if (cancelled) return;
          const video = videoRef.current;
          const canvas = canvasRef.current;
          if (!disabledRef.current && video && canvas && video.readyState === video.HAVE_ENOUGH_DATA) {
            const w = video.videoWidth;
            const h = video.videoHeight;
            if (w > 0 && h > 0) {
              canvas.width = w;
              canvas.height = h;
              const ctx = canvas.getContext("2d", { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(video, 0, 0, w, h);
                const imageData = ctx.getImageData(0, 0, w, h);
                const result = jsQR(imageData.data, w, h, { inversionAttempts: "dontInvert" });
                if (result?.data) {
                  const now = Date.now();
                  if (
                    result.data !== lastScanRef.current.code ||
                    now - lastScanRef.current.ts > 2500
                  ) {
                    lastScanRef.current = { code: result.data, ts: now };
                    onDecodeRef.current(result.data);
                  }
                }
              }
            }
          }
          rafId = window.setTimeout(tick, 180);
        };
        rafId = window.setTimeout(tick, 200);
      } catch (err) {
        setCameraError(
          err instanceof Error
            ? `Camera permission/device error: ${err.message}`
            : "Could not access camera."
        );
        setCameraActive(false);
      }
    };

    start();

    return () => {
      cancelled = true;
      window.clearTimeout(rafId);
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
    };
  }, [cameraActive]);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant={cameraActive ? "destructive" : "default"}
          disabled={disabled}
          onClick={() => setCameraActive((v) => !v)}
        >
          {cameraActive ? (
            <>
              <CameraOff className="mr-1.5 h-4 w-4" /> Stop Camera Scanner
            </>
          ) : (
            <>
              <Camera className="mr-1.5 h-4 w-4" /> Start Camera QR Scanner
            </>
          )}
        </Button>
        {cameraActive && (
          <span className="text-xs font-medium text-emerald-700">
            Scanning live video frames — hold student QR card in front of camera
          </span>
        )}
      </div>

      {cameraError && (
        <p className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-800">
          {cameraError}
        </p>
      )}

      {cameraActive && (
        <div className="relative overflow-hidden rounded-lg border bg-black max-w-sm">
          <video ref={videoRef} playsInline muted className="w-full h-56 object-cover" />
          <canvas ref={canvasRef} className="hidden" />
        </div>
      )}
    </div>
  );
}

export function AttendancePage() {
  const qc = useQueryClient();
  const { hasAnyRole } = useAuth();
  const isAdmin = hasAnyRole(["SUPER_ADMIN", "UNIVERSITY_ADMIN", "DEPARTMENT_ADMIN"]);

  const [selectedDate, setSelectedDate] = useState("");
  const [selectedCourseId, setSelectedCourseId] = useState("");
  const [selectedSubjectId, setSelectedSubjectId] = useState("");
  const [activeSession, setActiveSession] = useState<AttendanceSession | null>(null);
  const [statusMap, setStatusMap] = useState<Record<string, AttendanceStatusType>>({});
  const [manualQrInput, setManualQrInput] = useState("");
  const [scanLog, setScanLog] = useState<Array<{ text: string; ok: boolean }>>([]);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [correctionReason, setCorrectionReason] = useState("");
  const [cancelReason, setCancelReason] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [page, setPage] = useState(1);
  const [showExtraForm, setShowExtraForm] = useState(false);
  const [extraForm, setExtraForm] = useState({
    class_section: "",
    subject: "",
    period_number: 6,
    start_time: "14:20",
    end_time: "15:10",
    academic_date: "",
  });
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);

  const todaysEffective = useQuery({
    queryKey: ["todays-effective-sessions", selectedDate],
    queryFn: () => fetchTodaysEffectiveSessions(selectedDate ? { date: selectedDate } : undefined),
  });
  const classes = useQuery({ queryKey: ["classes"], queryFn: listClassSections });
  const subjects = useQuery({ queryKey: ["subjects"], queryFn: listSubjects });
  const sessionsQuery = useQuery({
    queryKey: ["attendance-sessions", page, statusFilter],
    queryFn: () =>
      listAttendanceSessionsPaginated({
        page,
        page_size: 25,
        status: statusFilter || undefined,
      }),
  });

  const hydrateSession = (sess: AttendanceSession, keepPending = true) => {
    setActiveSession(sess);
    const map: Record<string, AttendanceStatusType> = {};
    for (const r of sess.records) {
      map[r.student_enrollment] = keepPending ? r.status : r.status === "PENDING" ? "ABSENT" : r.status;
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

  const effectiveSessions = todaysEffective.data?.sessions || [];

  // Step 1: Course options derived strictly from today's scheduled sessions for this staff/admin
  const courseOptions = useMemo(() => {
    const map = new Map<string, { id: string; code: string; name: string }>();
    for (const s of effectiveSessions) {
      if (s.course_id && !map.has(s.course_id)) {
        map.set(s.course_id, {
          id: s.course_id,
          code: s.course_code || "",
          name: s.course_name || s.course_code || "Course",
        });
      }
    }
    return Array.from(map.values());
  }, [effectiveSessions]);

  const activeCourseId =
    selectedCourseId && courseOptions.some((c) => c.id === selectedCourseId)
      ? selectedCourseId
      : courseOptions[0]?.id || "";

  // Step 2: Subject options filtered to selected Course
  const subjectOptions = useMemo(() => {
    const map = new Map<string, { id: string; code: string; name: string }>();
    for (const s of effectiveSessions) {
      if (activeCourseId && s.course_id !== activeCourseId) continue;
      if (s.subject && !map.has(s.subject)) {
        map.set(s.subject, {
          id: s.subject,
          code: s.subject_code || "",
          name: s.subject_name || s.subject_code || "Subject",
        });
      }
    }
    return Array.from(map.values());
  }, [effectiveSessions, activeCourseId]);

  const activeSubjectId =
    selectedSubjectId && subjectOptions.some((sb) => sb.id === selectedSubjectId)
      ? selectedSubjectId
      : subjectOptions[0]?.id || "";

  // Step 3: ONLY scheduled hours on this date matching chosen Course & Subject
  const filteredScheduledHours = useMemo(
    () =>
      effectiveSessions.filter(
        (s) =>
          (!activeCourseId || s.course_id === activeCourseId) &&
          (!activeSubjectId || s.subject === activeSubjectId)
      ),
    [effectiveSessions, activeCourseId, activeSubjectId]
  );

  const openMut = useMutation({
    mutationFn: (payload: { timetable_session: string; academic_date?: string }) =>
      openAttendanceSession(payload),
    onSuccess: (sess) => {
      setFeedback({ type: "ok", msg: `Opened Period ${sess.period_number} (${sess.subject_code}). Scan student QR codes or mark roster below.` });
      setScanLog([]);
      hydrateSession(sess, true);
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
      setFeedback({ type: "ok", msg: "Extra attendance session opened. Scan QR or mark statuses below." });
      setScanLog([]);
      hydrateSession(sess, true);
      setShowExtraForm(false);
      invalidateAttendanceRelated();
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const scanQrMut = useMutation({
    mutationFn: ({ sessionId, qrCode }: { sessionId: string; qrCode: string }) =>
      scanStudentQrAttendance(sessionId, { qr_code: qrCode, status: "PRESENT" }),
    onSuccess: (res) => {
      const stu = res.scanned_student;
      const msg = res.already_marked
        ? `Already marked Present: ${stu.registration_number} — ${stu.full_name}`
        : `Marked Present: ${stu.registration_number} — ${stu.full_name} (${res.present_count}/${res.total_count})`;
      setFeedback({ type: "ok", msg });
      setScanLog((prev) => [{ text: msg, ok: true }, ...prev.slice(0, 7)]);
      setManualQrInput("");
      hydrateSession(res.session, true);
      invalidateAttendanceRelated();
    },
    onError: (err) => {
      const msg = extractApiErrorMessage(err);
      setFeedback({ type: "err", msg });
      setScanLog((prev) => [{ text: msg, ok: false }, ...prev.slice(0, 7)]);
    },
  });

  const submitMut = useMutation({
    mutationFn: () =>
      submitAttendanceSession(activeSession!.id, {
        lock_immediately: true,
        records: activeSession!.records.map((r) => {
          const st = statusMap[r.student_enrollment];
          return {
            student_enrollment: r.student_enrollment,
            status: !st || st === "PENDING" ? "ABSENT" : st,
          };
        }),
      }),
    onSuccess: (sess) => {
      hydrateSession(sess, false);
      invalidateAttendanceRelated();
      setFeedback({ type: "ok", msg: "Attendance submitted and locked successfully." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const correctMut = useMutation({
    mutationFn: () =>
      correctAttendanceRecords(activeSession!.id, {
        reason: correctionReason,
        corrections: activeSession!.records.map((r) => {
          const st = statusMap[r.student_enrollment] || r.status;
          return {
            student_enrollment: r.student_enrollment,
            status: st === "PENDING" ? "ABSENT" : st,
          };
        }),
      }),
    onSuccess: (sess) => {
      hydrateSession(sess, false);
      invalidateAttendanceRelated();
      setFeedback({ type: "ok", msg: "Attendance correction recorded with audit log." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const cancelMut = useMutation({
    mutationFn: () => cancelAttendanceSession(activeSession!.id, cancelReason),
    onSuccess: (sess) => {
      hydrateSession(sess, false);
      invalidateAttendanceRelated();
      setFeedback({ type: "ok", msg: "Session cancelled (excluded from conducted totals)." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const extraClsObj = (classes.data || []).find((c) => c.id === extraForm.class_section);
  const filteredExtraSubjects = (subjects.data || []).filter(
    (sb) => !extraClsObj || (sb.course === extraClsObj.course && sb.semester === extraClsObj.semester)
  );

  const presentCount = activeSession
    ? activeSession.records.filter(
        (r) => statusMap[r.student_enrollment] === "PRESENT" || statusMap[r.student_enrollment] === "OD"
      ).length
    : 0;
  const pendingCount = activeSession
    ? activeSession.records.filter((r) => (statusMap[r.student_enrollment] || "PENDING") === "PENDING").length
    : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Scheduled Hour &amp; QR Attendance</h1>
          <p className="text-sm text-muted-foreground">
            Choose Course, Subject &amp; your scheduled hour for that day, then scan student QR cards or review roster.
          </p>
        </div>
        {isAdmin && (
          <Button variant="outline" onClick={() => setShowExtraForm((s) => !s)}>
            <CalendarPlus className="mr-1.5 h-4 w-4" /> Open Extra / Make-up Class
          </Button>
        )}
      </div>

      {feedback && (
        <div role={feedback.type === "err" ? "alert" : "status"} className={`rounded-md border px-4 py-2 text-sm ${feedback.type === "err" ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700"}`}>
          {feedback.msg}
        </div>
      )}

      {isAdmin && showExtraForm && (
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

      {/* Course -> Subject -> Scheduled Hours of That Day */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ClipboardCheck className="h-4 w-4 text-primary" />
            Select Course, Subject &amp; Today&apos;s Scheduled Hour
            {todaysEffective.data && (
              <span className="ml-auto text-xs font-normal text-muted-foreground">
                {todaysEffective.data.date} ({WEEKDAYS[todaysEffective.data.weekday] ?? ""})
              </span>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <Label htmlFor="att-course">1. Choose Course</Label>
              <select
                id="att-course"
                className="mt-1 h-10 w-full rounded-md border px-3 text-sm"
                value={activeCourseId}
                onChange={(e) => {
                  setSelectedCourseId(e.target.value);
                  setSelectedSubjectId("");
                }}
              >
                {courseOptions.length === 0 && <option value="">No scheduled courses on this day</option>}
                {courseOptions.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code} — {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <Label htmlFor="att-subject">2. Choose Subject</Label>
              <select
                id="att-subject"
                className="mt-1 h-10 w-full rounded-md border px-3 text-sm"
                value={activeSubjectId}
                onChange={(e) => setSelectedSubjectId(e.target.value)}
              >
                {subjectOptions.length === 0 && <option value="">No scheduled subjects</option>}
                {subjectOptions.map((sb) => (
                  <option key={sb.id} value={sb.id}>
                    {sb.code} — {sb.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <Label htmlFor="att-date">Academic Date (Defaults to Today)</Label>
              <Input
                id="att-date"
                type="date"
                value={selectedDate || todaysEffective.data?.date || ""}
                onChange={(e) => setSelectedDate(e.target.value)}
              />
            </div>
          </div>

          <div className="border-t pt-3">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              3. Scheduled Hour(s) Allowed For You On {todaysEffective.data?.date ?? "Today"}
            </p>
            {filteredScheduledHours.length > 0 ? (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {filteredScheduledHours.map((s) => (
                  <div
                    key={`${s.id}-${s.is_substitute ? "sub" : "reg"}`}
                    className="flex items-center justify-between gap-2 rounded-lg border bg-card p-3 text-sm"
                  >
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 font-semibold">
                        <Clock className="h-3.5 w-3.5 text-primary" />
                        Hour {s.period_number} ({s.start_time.slice(0, 5)}–{s.end_time.slice(0, 5)})
                      </p>
                      <p className="truncate font-medium text-foreground">
                        {s.subject_code} — {s.subject_name}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {s.class_section_label}
                        {s.is_substitute ? " • Substitute" : ""}
                        {s.effective_source && s.effective_source !== "REGULAR" ? ` • ${s.effective_source}` : ""}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant={
                        s.attendance_status === "LOCKED" || s.attendance_status === "SUBMITTED"
                          ? "outline"
                          : "default"
                      }
                      disabled={
                        openMut.isPending ||
                        s.attendance_status === "LOCKED" ||
                        s.attendance_status === "SUBMITTED"
                      }
                      onClick={() =>
                        openMut.mutate({
                          timetable_session: s.id,
                          academic_date: todaysEffective.data!.date,
                        })
                      }
                    >
                      {s.attendance_status === "NOT_OPENED"
                        ? "Open & Scan QR"
                        : s.attendance_status === "PENDING"
                          ? "Continue QR Scan"
                          : s.attendance_status}
                    </Button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground">
                No scheduled teaching hours found for you on this date/course/subject. Staff can mark attendance only for hours scheduled for them on that day.
              </p>
            )}
          </div>
        </CardContent>
      </Card>

      {activeSession && (
        <Card className="border-primary/40">
          <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle className="text-base">
                {activeSession.subject_code} — {activeSession.subject_name} ({activeSession.class_section_label})
                {activeSession.is_extra_session ? " [EXTRA CLASS]" : ""}
              </CardTitle>
              <p className="text-xs text-muted-foreground">
                Date: {activeSession.academic_date} | Period {activeSession.period_number} ({activeSession.start_time.slice(0, 5)}–{activeSession.end_time.slice(0, 5)}) | Status: <strong>{activeSession.status}</strong> | Present/OD: <strong>{presentCount}/{activeSession.records.length}</strong>
              </p>
            </div>
          </CardHeader>

          <CardContent className="space-y-4">
            {activeSession.status === "PENDING" && (
              <div className="space-y-3 rounded-lg border bg-primary/5 p-4">
                <div className="flex items-center gap-2">
                  <QrCode className="h-4 w-4 text-primary" />
                  <h2 className="text-sm font-semibold">Student QR Attendance Scanner</h2>
                </div>

                <QrCameraScanner
                  disabled={scanQrMut.isPending}
                  onDecode={(code) =>
                    scanQrMut.mutate({ sessionId: activeSession.id, qrCode: code })
                  }
                />

                <form
                  className="flex flex-wrap items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!manualQrInput.trim() || scanQrMut.isPending) return;
                    scanQrMut.mutate({ sessionId: activeSession.id, qrCode: manualQrInput });
                  }}
                >
                  <Input
                    aria-label="Scan or paste student QR code"
                    className="flex-1 min-w-[240px] bg-background"
                    placeholder="USB scanner / paste student QR code (e.g. PUCS:STU:...)"
                    value={manualQrInput}
                    onChange={(e) => setManualQrInput(e.target.value)}
                  />
                  <Button
                    type="submit"
                    size="sm"
                    disabled={!manualQrInput.trim() || scanQrMut.isPending}
                  >
                    {scanQrMut.isPending ? "Checking..." : "Scan QR Code"}
                  </Button>
                </form>

                {scanLog.length > 0 && (
                  <div className="space-y-1 text-xs">
                    {scanLog.map((item, idx) => (
                      <p
                        key={idx}
                        className={item.ok ? "font-medium text-emerald-700" : "font-medium text-destructive"}
                      >
                        {item.text}
                      </p>
                    ))}
                  </div>
                )}
              </div>
            )}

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
                      <tr
                        key={rec.id}
                        className={`border-b ${
                          current === "PRESENT" || current === "OD" ? "bg-emerald-500/5" : ""
                        }`}
                      >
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
                            <option value="PENDING">Pending (Unscanned → Absent)</option>
                            <option value="PRESENT">Present</option>
                            <option value="ABSENT">Absent</option>
                            <option value="OD">OD / Official Duty</option>
                            <option value="EXEMPTED">Exempted</option>
                          </select>
                        </td>
                        <td className="text-xs text-muted-foreground">
                          {rec.correction_logs.length > 0
                            ? `${rec.correction_logs[0]!.previous_status}→${rec.correction_logs[0]!.new_status} (${rec.correction_logs[0]!.reason})`
                            : rec.remarks || "—"}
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
                  <Button onClick={() => setConfirmSubmit(true)}>Review &amp; Submit Attendance</Button>
                ) : (
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-sm font-medium">
                      Confirm submitting {activeSession.records.length} student(s) ({presentCount} Present/OD, {pendingCount} unscanned → Absent)?
                    </span>
                    <Button disabled={submitMut.isPending} onClick={() => submitMut.mutate()}>
                      <CheckCircle2 className="mr-1.5 h-4 w-4" /> Submit &amp; Lock
                    </Button>
                    <Button variant="outline" onClick={() => setConfirmSubmit(false)}>Cancel</Button>
                  </div>
                )}
              </div>
            )}

            {isAdmin && (activeSession.status === "LOCKED" || activeSession.status === "SUBMITTED") && (
              <div className="grid gap-3 border-t pt-4 sm:grid-cols-2">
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
                    <td><Button size="sm" variant="outline" onClick={() => hydrateSession(s, s.status === "PENDING")}>View</Button></td>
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
