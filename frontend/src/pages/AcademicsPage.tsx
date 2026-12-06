import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  createAcademicYear,
  createClassSection,
  createCourse,
  createSemester,
  listAcademicYears,
  listClassSections,
  listCourses,
  listDepartments,
  listSemesters,
  listUniversities,
} from "@/features/academics/academicsApi";
import { extractApiErrorMessage } from "@/services/api";

type TabKey = "courses" | "years" | "classes";

export function AcademicsPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<TabKey>("courses");
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);

  const universities = useQuery({ queryKey: ["universities"], queryFn: listUniversities });
  const departments = useQuery({ queryKey: ["departments"], queryFn: listDepartments });
  const courses = useQuery({ queryKey: ["courses"], queryFn: listCourses });
  const years = useQuery({ queryKey: ["academic-years"], queryFn: listAcademicYears });
  const semesters = useQuery({ queryKey: ["semesters"], queryFn: listSemesters });
  const classes = useQuery({ queryKey: ["classes"], queryFn: listClassSections });

  const defaultUniversityId = universities.data?.[0]?.id || "";
  const defaultDepartmentId = departments.data?.[0]?.id || "";

  // Form states
  const [courseForm, setCourseForm] = useState({ name: "", code: "", duration_years: 3 });
  const [ayForm, setAyForm] = useState({ name: "2026-2027", start_date: "", end_date: "", is_current: true });
  const [semForm, setSemForm] = useState({ academic_year: "", name: "Semester 1", number: 1, start_date: "", end_date: "", is_current: true });
  const [classForm, setClassForm] = useState({ course: "", semester: "", name: "A", room_code: "" });

  const onSuccess = (key: string, msg: string) => {
    qc.invalidateQueries({ queryKey: [key] });
    qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
    setFeedback({ type: "ok", msg });
  };
  const onError = (err: unknown) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) });

  const courseMut = useMutation({
    mutationFn: () => createCourse({ ...courseForm, department: defaultDepartmentId }),
    onSuccess: () => {
      setCourseForm({ name: "", code: "", duration_years: 3 });
      onSuccess("courses", "Course created.");
    },
    onError,
  });

  const ayMut = useMutation({
    mutationFn: () => createAcademicYear({ ...ayForm, university: defaultUniversityId }),
    onSuccess: () => {
      setAyForm((f) => ({ ...f, name: "", start_date: "", end_date: "" }));
      onSuccess("academic-years", "Academic Year created.");
    },
    onError,
  });

  const semMut = useMutation({
    mutationFn: createSemester,
    onSuccess: () => {
      setSemForm((f) => ({ ...f, name: "", start_date: "", end_date: "" }));
      onSuccess("semesters", "Semester created.");
    },
    onError,
  });

  const classMut = useMutation({
    mutationFn: createClassSection,
    onSuccess: () => {
      setClassForm((f) => ({ ...f, name: "", room_code: "" }));
      onSuccess("classes", "Class section created.");
    },
    onError,
  });

  const tabs: { key: TabKey; label: string }[] = [
    { key: "courses", label: "Courses" },
    { key: "years", label: "Years & Semesters" },
    { key: "classes", label: "Classes / Sections" },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Academic Setup</h1>
        <p className="text-sm text-muted-foreground">
          Periyar University — Computer Science Department Courses, Academic Years, Semesters, and Class Sections.
        </p>
      </div>

      {feedback && (
        <div
          role={feedback.type === "err" ? "alert" : "status"}
          className={`rounded-md border px-4 py-2 text-sm ${
            feedback.type === "err"
              ? "border-destructive/40 bg-destructive/10 text-destructive"
              : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700"
          }`}
        >
          {feedback.msg}
        </div>
      )}

      <div className="flex flex-wrap gap-2 border-b pb-2">
        {tabs.map((t) => (
          <Button
            key={t.key}
            variant={tab === t.key ? "default" : "outline"}
            size="sm"
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </Button>
        ))}
      </div>

      {tab === "courses" && (
        <div className="grid gap-6 lg:grid-cols-3">
          <Card>
            <CardHeader><CardTitle className="text-base">Add CS Programme / Course</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div><Label>Course Name</Label><Input value={courseForm.name} onChange={(e) => setCourseForm({ ...courseForm, name: e.target.value })} placeholder="e.g. B.Sc. Computer Science" /></div>
              <div><Label>Code</Label><Input value={courseForm.code} onChange={(e) => setCourseForm({ ...courseForm, code: e.target.value })} placeholder="BSCCS" /></div>
              <div><Label>Duration (Years)</Label><Input type="number" min={1} value={courseForm.duration_years} onChange={(e) => setCourseForm({ ...courseForm, duration_years: Number(e.target.value) })} /></div>
              <Button disabled={!defaultDepartmentId || !courseForm.name.trim() || !courseForm.code.trim() || courseMut.isPending} onClick={() => courseMut.mutate()}>Create Course</Button>
            </CardContent>
          </Card>
          <Card className="lg:col-span-2">
            <CardHeader><CardTitle className="text-base">Courses</CardTitle></CardHeader>
            <CardContent>
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-muted-foreground"><th className="py-2">Code</th><th>Name</th><th>Duration</th></tr></thead>
                <tbody>
                  {(courses.data || []).map((c) => (
                    <tr key={c.id} className="border-b"><td className="py-2 font-medium">{c.code}</td><td>{c.name}</td><td>{c.duration_years} yrs</td></tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </div>
      )}

      {tab === "years" && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader><CardTitle className="text-base">Academic Years</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div><Label>Name</Label><Input value={ayForm.name} onChange={(e) => setAyForm({ ...ayForm, name: e.target.value })} /></div>
              <div className="grid grid-cols-2 gap-2">
                <div><Label>Start Date</Label><Input type="date" value={ayForm.start_date} onChange={(e) => setAyForm({ ...ayForm, start_date: e.target.value })} /></div>
                <div><Label>End Date</Label><Input type="date" value={ayForm.end_date} onChange={(e) => setAyForm({ ...ayForm, end_date: e.target.value })} /></div>
              </div>
              <Button disabled={!defaultUniversityId || !ayForm.name.trim() || ayMut.isPending} onClick={() => ayMut.mutate()}>Create Academic Year</Button>
              <ul className="divide-y pt-2 text-sm">
                {(years.data || []).map((y) => (
                  <li key={y.id} className="py-1.5 flex justify-between"><span>{y.name}</span><span className="text-muted-foreground">{y.start_date} to {y.end_date}</span></li>
                ))}
              </ul>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">Semesters</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div>
                <Label>Academic Year</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={semForm.academic_year} onChange={(e) => setSemForm({ ...semForm, academic_year: e.target.value })}>
                  <option value="">Select academic year...</option>
                  {(years.data || []).map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div><Label>Name</Label><Input value={semForm.name} onChange={(e) => setSemForm({ ...semForm, name: e.target.value })} /></div>
                <div><Label>Number</Label><Input type="number" min={1} value={semForm.number} onChange={(e) => setSemForm({ ...semForm, number: Number(e.target.value) })} /></div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div><Label>Start Date</Label><Input type="date" value={semForm.start_date} onChange={(e) => setSemForm({ ...semForm, start_date: e.target.value })} /></div>
                <div><Label>End Date</Label><Input type="date" value={semForm.end_date} onChange={(e) => setSemForm({ ...semForm, end_date: e.target.value })} /></div>
              </div>
              <Button
                disabled={
                  !semForm.academic_year ||
                  !semForm.name.trim() ||
                  !semForm.start_date ||
                  !semForm.end_date ||
                  semMut.isPending
                }
                onClick={() => semMut.mutate(semForm)}
              >
                Create Semester
              </Button>
              <ul className="divide-y pt-2 text-sm">
                {(semesters.data || []).map((s) => (
                  <li key={s.id} className="py-1.5 flex justify-between"><span>{s.academic_year_name} — {s.name}</span><span className="text-muted-foreground">{s.start_date}</span></li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </div>
      )}

      {tab === "classes" && (
        <div className="grid gap-6 lg:grid-cols-3">
          <Card>
            <CardHeader><CardTitle className="text-base">Add Class / Section</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div>
                <Label>Course</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={classForm.course} onChange={(e) => setClassForm({ ...classForm, course: e.target.value })}>
                  <option value="">Select course...</option>
                  {(courses.data || []).map((c) => <option key={c.id} value={c.id}>{c.code} - {c.name}</option>)}
                </select>
              </div>
              <div>
                <Label>Semester</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={classForm.semester} onChange={(e) => setClassForm({ ...classForm, semester: e.target.value })}>
                  <option value="">Select semester...</option>
                  {(semesters.data || []).map((s) => <option key={s.id} value={s.id}>{s.academic_year_name} - {s.name}</option>)}
                </select>
              </div>
              <div><Label>Section Name</Label><Input value={classForm.name} onChange={(e) => setClassForm({ ...classForm, name: e.target.value })} placeholder="A" /></div>
              <div><Label>Room Code</Label><Input value={classForm.room_code} onChange={(e) => setClassForm({ ...classForm, room_code: e.target.value })} placeholder="CS-101" /></div>
              <Button
                disabled={!classForm.course || !classForm.semester || !classForm.name.trim() || classMut.isPending}
                onClick={() => classMut.mutate(classForm)}
              >
                Create Class Section
              </Button>
            </CardContent>
          </Card>
          <Card className="lg:col-span-2">
            <CardHeader><CardTitle className="text-base">Class Sections</CardTitle></CardHeader>
            <CardContent>
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-muted-foreground"><th className="py-2">Course</th><th>Semester</th><th>Section</th><th>Room</th></tr></thead>
                <tbody>
                  {(classes.data || []).map((cls) => (
                    <tr key={cls.id} className="border-b"><td className="py-2 font-medium">{cls.course_code}</td><td>{cls.semester_name}</td><td>{cls.name}</td><td>{cls.room_code || "—"}</td></tr>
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
