import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Calendar, CheckCircle2, Copy, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { listClassSections, listUniversities } from "@/features/academics/academicsApi";
import { useAuth } from "@/features/auth/AuthContext";
import { listStaff } from "@/features/staff/staffApi";
import { listSubjects } from "@/features/subjects/subjectsApi";
import {
  cloneTimetableVersion,
  createSaturdayOverride,
  createTimetableSession,
  createTimetableVersion,
  fetchMyPersonalSchedule,
  listSaturdayOverrides,
  listTimetableVersions,
  publishTimetableVersion,
} from "@/features/timetable/timetableApi";
import { extractApiErrorMessage } from "@/services/api";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function TimetablePage() {
  const qc = useQueryClient();
  const { hasAnyRole } = useAuth();
  const isAdmin = hasAnyRole(["SUPER_ADMIN", "UNIVERSITY_ADMIN", "DEPARTMENT_ADMIN"]);
  const [viewMode, setViewMode] = useState<"personal" | "manage">(isAdmin ? "manage" : "personal");
  const [selectedClass, setSelectedClass] = useState("");
  const [selectedVersionId, setSelectedVersionId] = useState("");
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);

  const universities = useQuery({ queryKey: ["universities"], queryFn: listUniversities, enabled: isAdmin });
  const classes = useQuery({ queryKey: ["classes"], queryFn: listClassSections, enabled: isAdmin });
  const subjects = useQuery({ queryKey: ["subjects"], queryFn: listSubjects, enabled: isAdmin });
  const staff = useQuery({ queryKey: ["staff"], queryFn: () => listStaff(), enabled: isAdmin });
  const versions = useQuery({
    queryKey: ["timetable-versions", selectedClass],
    queryFn: () => listTimetableVersions(selectedClass || undefined),
    enabled: isAdmin,
  });
  const satOverrides = useQuery({
    queryKey: ["saturday-overrides"],
    queryFn: listSaturdayOverrides,
    enabled: isAdmin,
  });
  const mySchedule = useQuery({
    queryKey: ["my-schedule"],
    queryFn: fetchMyPersonalSchedule,
  });

  const [sessionForm, setSessionForm] = useState({
    day_of_week: 0,
    period_number: 1,
    start_time: "09:00",
    end_time: "10:00",
    subject: "",
    staff: "",
    room_code: "",
  });

  const [satForm, setSatForm] = useState({
    university: "",
    academic_date: "",
    mode: "FOLLOW_WEEKDAY" as "FOLLOW_WEEKDAY" | "CUSTOM_VERSION" | "SPECIAL_WORKING_DAY" | "NO_CLASSES",
    follow_weekday: 0,
    reason: "",
  });

  const activeVersion = (versions.data || []).find((v) => v.id === selectedVersionId) || (versions.data || [])[0];

  const createVersionMut = useMutation({
    mutationFn: () => createTimetableVersion({ class_section: selectedClass }),
    onSuccess: (v) => {
      qc.invalidateQueries({ queryKey: ["timetable-versions"] });
      setSelectedVersionId(v.id);
      setFeedback({ type: "ok", msg: `Created draft v${v.version_number}.` });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const addSessionMut = useMutation({
    mutationFn: () =>
      createTimetableSession({
        timetable_version: activeVersion!.id,
        day_of_week: sessionForm.day_of_week,
        period_number: sessionForm.period_number,
        start_time: `${sessionForm.start_time}:00`,
        end_time: `${sessionForm.end_time}:00`,
        subject: sessionForm.subject,
        staff: sessionForm.staff,
        room_code: sessionForm.room_code,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["timetable-versions"] });
      setFeedback({ type: "ok", msg: "Timetable period added." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const publishMut = useMutation({
    mutationFn: (id: string) => publishTimetableVersion(id),
    onSuccess: (v) => {
      qc.invalidateQueries({ queryKey: ["timetable-versions"] });
      qc.invalidateQueries({ queryKey: ["my-schedule"] });
      setFeedback({ type: "ok", msg: `Published timetable v${v.version_number}.` });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const cloneMut = useMutation({
    mutationFn: (id: string) => cloneTimetableVersion(id),
    onSuccess: (v) => {
      qc.invalidateQueries({ queryKey: ["timetable-versions"] });
      setSelectedVersionId(v.id);
      setFeedback({ type: "ok", msg: `Cloned to editable draft v${v.version_number}.` });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const satMut = useMutation({
    mutationFn: () =>
      createSaturdayOverride({
        university: satForm.university,
        academic_date: satForm.academic_date,
        mode: satForm.mode,
        follow_weekday: satForm.mode === "FOLLOW_WEEKDAY" ? satForm.follow_weekday : null,
        reason: satForm.reason,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["saturday-overrides"] });
      setFeedback({ type: "ok", msg: "Saturday rule saved." });
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Timetable Management</h1>
          <p className="text-sm text-muted-foreground">
            Versioned weekly schedules with staff/room conflict detection and Saturday rules.
          </p>
        </div>
        {isAdmin && (
          <div className="flex gap-2">
            <Button variant={viewMode === "manage" ? "default" : "outline"} size="sm" onClick={() => setViewMode("manage")}>
              Admin Builder
            </Button>
            <Button variant={viewMode === "personal" ? "default" : "outline"} size="sm" onClick={() => setViewMode("personal")}>
              My Personal Schedule
            </Button>
          </div>
        )}
      </div>

      {feedback && (
        <div role={feedback.type === "err" ? "alert" : "status"} className={`rounded-md border px-4 py-2 text-sm ${feedback.type === "err" ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700"}`}>
          {feedback.msg}
        </div>
      )}

      {viewMode === "personal" && (
        <Card>
          <CardHeader><CardTitle className="text-base flex items-center gap-2"><Calendar className="h-4 w-4 text-primary" /> My Weekly Teaching Schedule</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 md:grid-cols-3">
              {(mySchedule.data?.sessions || []).map((s) => (
                <div key={s.id} className="rounded-lg border-l-4 border-l-primary border bg-primary/5 p-3 text-sm">
                  <div className="flex justify-between font-semibold">
                    <span>{WEEKDAYS[s.day_of_week]} • Period {s.period_number}</span>
                    <span className="text-xs text-muted-foreground">{s.start_time.slice(0, 5)}–{s.end_time.slice(0, 5)}</span>
                  </div>
                  <p className="mt-1 font-medium">{s.subject_code} — {s.subject_name}</p>
                  <p className="text-xs text-muted-foreground">{s.class_section_label} {s.room_code ? `• Room ${s.room_code}` : ""}</p>
                </div>
              ))}
              {(mySchedule.data?.sessions || []).length === 0 && (
                <p className="text-sm text-muted-foreground">No published sessions assigned to your account yet.</p>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {viewMode === "manage" && isAdmin && (
        <div className="space-y-6">
          <Card>
            <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <CardTitle className="text-base">Class Timetable Versions</CardTitle>
              <div className="flex flex-wrap gap-2">
                <select className="h-10 rounded-md border px-3 text-sm" value={selectedClass} onChange={(e) => setSelectedClass(e.target.value)}>
                  <option value="">Select class...</option>
                  {(classes.data || []).map((c) => <option key={c.id} value={c.id}>{c.course_code} {c.name} ({c.semester_name})</option>)}
                </select>
                <Button disabled={!selectedClass || createVersionMut.isPending} onClick={() => createVersionMut.mutate()}>
                  <Plus className="mr-1 h-4 w-4" /> New Draft Version
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex flex-wrap gap-2">
                {(versions.data || []).map((v) => (
                  <Button
                    key={v.id}
                    variant={activeVersion?.id === v.id ? "default" : "outline"}
                    size="sm"
                    onClick={() => setSelectedVersionId(v.id)}
                  >
                    v{v.version_number} ({v.status})
                  </Button>
                ))}
              </div>

              {activeVersion && (
                <div className="space-y-4 border-t pt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-semibold">
                      {activeVersion.class_section_label} — Version {activeVersion.version_number} [{activeVersion.status}]
                    </p>
                    <div className="flex gap-2">
                      {activeVersion.status === "DRAFT" ? (
                        <Button size="sm" onClick={() => publishMut.mutate(activeVersion.id)}>
                          <CheckCircle2 className="mr-1 h-4 w-4" /> Publish Version
                        </Button>
                      ) : (
                        <Button size="sm" variant="outline" onClick={() => cloneMut.mutate(activeVersion.id)}>
                          <Copy className="mr-1 h-4 w-4" /> Clone to New Draft
                        </Button>
                      )}
                    </div>
                  </div>

                  {activeVersion.status === "DRAFT" && (
                    <div className="grid gap-3 sm:grid-cols-4 rounded-md border bg-muted/30 p-3">
                      <div>
                        <Label>Weekday</Label>
                        <select className="mt-1 h-9 w-full rounded-md border px-2 text-sm" value={sessionForm.day_of_week} onChange={(e) => setSessionForm({ ...sessionForm, day_of_week: Number(e.target.value) })}>
                          {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
                        </select>
                      </div>
                      <div><Label>Period #</Label><Input type="number" min={1} value={sessionForm.period_number} onChange={(e) => setSessionForm({ ...sessionForm, period_number: Number(e.target.value) })} /></div>
                      <div><Label>Start</Label><Input type="time" value={sessionForm.start_time} onChange={(e) => setSessionForm({ ...sessionForm, start_time: e.target.value })} /></div>
                      <div><Label>End</Label><Input type="time" value={sessionForm.end_time} onChange={(e) => setSessionForm({ ...sessionForm, end_time: e.target.value })} /></div>
                      <div>
                        <Label>Subject</Label>
                        <select className="mt-1 h-9 w-full rounded-md border px-2 text-sm" value={sessionForm.subject} onChange={(e) => setSessionForm({ ...sessionForm, subject: e.target.value })}>
                          <option value="">Select subject...</option>
                          {(subjects.data || []).map((sb) => <option key={sb.id} value={sb.id}>{sb.code} - {sb.name}</option>)}
                        </select>
                      </div>
                      <div>
                        <Label>Staff</Label>
                        <select className="mt-1 h-9 w-full rounded-md border px-2 text-sm" value={sessionForm.staff} onChange={(e) => setSessionForm({ ...sessionForm, staff: e.target.value })}>
                          <option value="">Select staff...</option>
                          {(staff.data || []).map((st) => <option key={st.id} value={st.id}>{st.full_name}</option>)}
                        </select>
                      </div>
                      <div><Label>Room</Label><Input value={sessionForm.room_code} onChange={(e) => setSessionForm({ ...sessionForm, room_code: e.target.value })} placeholder="R101" /></div>
                      <div className="flex items-end">
                        <Button className="w-full" disabled={addSessionMut.isPending} onClick={() => addSessionMut.mutate()}>Add Period</Button>
                      </div>
                    </div>
                  )}

                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead><tr className="border-b text-left text-muted-foreground"><th className="py-2">Day</th><th>Period</th><th>Time</th><th>Subject</th><th>Staff</th><th>Room</th></tr></thead>
                      <tbody>
                        {activeVersion.sessions.map((s) => (
                          <tr key={s.id} className="border-b">
                            <td className="py-2 font-medium">{WEEKDAYS[s.day_of_week]}</td>
                            <td>P{s.period_number}</td>
                            <td>{s.start_time.slice(0, 5)}–{s.end_time.slice(0, 5)}</td>
                            <td>{s.subject_code} — {s.subject_name}</td>
                            <td>{s.staff_name}</td>
                            <td>{s.room_code || "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">Saturday Timetable Overrides</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-5 items-end">
                <div>
                  <Label>University</Label>
                  <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={satForm.university} onChange={(e) => setSatForm({ ...satForm, university: e.target.value })}>
                    <option value="">Select...</option>
                    {(universities.data || []).map((u) => <option key={u.id} value={u.id}>{u.code}</option>)}
                  </select>
                </div>
                <div><Label>Saturday Date</Label><Input type="date" value={satForm.academic_date} onChange={(e) => setSatForm({ ...satForm, academic_date: e.target.value })} /></div>
                <div>
                  <Label>Mode</Label>
                  <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={satForm.mode} onChange={(e) => setSatForm({ ...satForm, mode: e.target.value as "FOLLOW_WEEKDAY" })}>
                    <option value="FOLLOW_WEEKDAY">Follow Weekday</option>
                    <option value="SPECIAL_WORKING_DAY">Special Working Day</option>
                    <option value="NO_CLASSES">No Classes</option>
                  </select>
                </div>
                <div>
                  <Label>Follow Weekday</Label>
                  <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={satForm.follow_weekday} onChange={(e) => setSatForm({ ...satForm, follow_weekday: Number(e.target.value) })}>
                    {WEEKDAYS.slice(0, 5).map((d, i) => <option key={d} value={i}>{d}</option>)}
                  </select>
                </div>
                <Button disabled={satMut.isPending} onClick={() => satMut.mutate()}>Save Saturday Rule</Button>
              </div>
              <ul className="divide-y text-sm">
                {(satOverrides.data || []).map((o) => (
                  <li key={o.id} className="py-1.5 flex justify-between">
                    <span>{o.academic_date} — {o.mode}</span>
                    <span className="text-muted-foreground">{o.follow_weekday !== null ? `Follows ${WEEKDAYS[o.follow_weekday]}` : o.reason}</span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
