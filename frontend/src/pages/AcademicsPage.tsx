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
  createDepartment,
  createSemester,
  createUniversity,
  listAcademicYears,
  listClassSections,
  listCourses,
  listDepartments,
  listSemesters,
  listUniversities,
} from "@/features/academics/academicsApi";
import { extractApiErrorMessage } from "@/services/api";

type TabKey = "universities" | "departments" | "courses" | "years" | "classes";

export function AcademicsPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<TabKey>("universities");
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);

  const universities = useQuery({ queryKey: ["universities"], queryFn: listUniversities });
  const departments = useQuery({ queryKey: ["departments"], queryFn: listDepartments });
  const courses = useQuery({ queryKey: ["courses"], queryFn: listCourses });
  const years = useQuery({ queryKey: ["academic-years"], queryFn: listAcademicYears });
  const semesters = useQuery({ queryKey: ["semesters"], queryFn: listSemesters });
  const classes = useQuery({ queryKey: ["classes"], queryFn: listClassSections });

  // Form states
  const [univForm, setUnivForm] = useState({ name: "", code: "", contact_email: "" });
  const [deptForm, setDeptForm] = useState({ university: "", name: "", code: "" });
  const [courseForm, setCourseForm] = useState({ department: "", name: "", code: "", duration_years: 3 });
  const [ayForm, setAyForm] = useState({ university: "", name: "2026-2027", start_date: "", end_date: "", is_current: true });
  const [semForm, setSemForm] = useState({ academic_year: "", name: "Semester 1", number: 1, start_date: "", end_date: "", is_current: true });
  const [classForm, setClassForm] = useState({ course: "", semester: "", name: "A", room_code: "" });

  const onSuccess = (key: string, msg: string) => {
    qc.invalidateQueries({ queryKey: [key] });
    qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
    setFeedback({ type: "ok", msg });
  };
  const onError = (err: unknown) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) });

  const univMut = useMutation({
    mutationFn: createUniversity,
    onSuccess: () => {
      setUnivForm({ name: "", code: "", contact_email: "" });
      onSuccess("universities", "University created.");
    },
    onError,
  });

  const deptMut = useMutation({
    mutationFn: createDepartment,
    onSuccess: () => {
      setDeptForm((f) => ({ ...f, name: "", code: "" }));
      onSuccess("departments", "Department created.");
    },
    onError,
  });

  const courseMut = useMutation({
    mutationFn: createCourse,
    onSuccess: () => {
      setCourseForm((f) => ({ ...f, name: "", code: "" }));
      onSuccess("courses", "Course created.");
    },
    onError,
  });

  const ayMut = useMutation({
    mutationFn: createAcademicYear,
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
    { key: "universities", label: "Universities" },
    { key: "departments", label: "Departments" },
    { key: "courses", label: "Courses" },
    { key: "years", label: "Years & Semesters" },
    { key: "classes", label: "Classes / Sections" },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Academic Hierarchy Setup</h1>
        <p className="text-sm text-muted-foreground">
          Configure Universities, Departments, Courses, Academic Years, Semesters, and Class Sections.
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

      {tab === "universities" && (
        <div className="grid gap-6 lg:grid-cols-3">
          <Card>
            <CardHeader><CardTitle className="text-base">Add University</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div><Label>Name</Label><Input value={univForm.name} onChange={(e) => setUnivForm({ ...univForm, name: e.target.value })} /></div>
              <div><Label>Code</Label><Input value={univForm.code} onChange={(e) => setUnivForm({ ...univForm, code: e.target.value })} placeholder="GTU" /></div>
              <div><Label>Contact Email</Label><Input value={univForm.contact_email} onChange={(e) => setUnivForm({ ...univForm, contact_email: e.target.value })} /></div>
              <Button disabled={univMut.isPending} onClick={() => univMut.mutate({ ...univForm, timezone: "Asia/Kolkata" })}>
                Create University
              </Button>
            </CardContent>
          </Card>
          <Card className="lg:col-span-2">
            <CardHeader><CardTitle className="text-base">Universities</CardTitle></CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b text-left text-muted-foreground"><th className="py-2">Code</th><th>Name</th><th>Timezone</th></tr></thead>
                  <tbody>
                    {(universities.data || []).map((u) => (
                      <tr key={u.id} className="border-b"><td className="py-2 font-medium">{u.code}</td><td>{u.name}</td><td>{u.timezone}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {tab === "departments" && (
        <div className="grid gap-6 lg:grid-cols-3">
          <Card>
            <CardHeader><CardTitle className="text-base">Add Department</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div>
                <Label>University</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={deptForm.university} onChange={(e) => setDeptForm({ ...deptForm, university: e.target.value })}>
                  <option value="">Select university...</option>
                  {(universities.data || []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              </div>
              <div><Label>Department Name</Label><Input value={deptForm.name} onChange={(e) => setDeptForm({ ...deptForm, name: e.target.value })} /></div>
              <div><Label>Code</Label><Input value={deptForm.code} onChange={(e) => setDeptForm({ ...deptForm, code: e.target.value })} placeholder="CSE" /></div>
              <Button disabled={deptMut.isPending} onClick={() => deptMut.mutate(deptForm)}>Create Department</Button>
            </CardContent>
          </Card>
          <Card className="lg:col-span-2">
            <CardHeader><CardTitle className="text-base">Departments</CardTitle></CardHeader>
            <CardContent>
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-muted-foreground"><th className="py-2">Code</th><th>Name</th><th>University</th></tr></thead>
                <tbody>
                  {(departments.data || []).map((d) => (
                    <tr key={d.id} className="border-b"><td className="py-2 font-medium">{d.code}</td><td>{d.name}</td><td>{d.university_name}</td></tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </div>
      )}

      {tab === "courses" && (
        <div className="grid gap-6 lg:grid-cols-3">
          <Card>
            <CardHeader><CardTitle className="text-base">Add Course / Programme</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div>
                <Label>Department</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={courseForm.department} onChange={(e) => setCourseForm({ ...courseForm, department: e.target.value })}>
                  <option value="">Select department...</option>
                  {(departments.data || []).map((d) => <option key={d.id} value={d.id}>{d.code} - {d.name}</option>)}
                </select>
              </div>
              <div><Label>Course Name</Label><Input value={courseForm.name} onChange={(e) => setCourseForm({ ...courseForm, name: e.target.value })} /></div>
              <div><Label>Code</Label><Input value={courseForm.code} onChange={(e) => setCourseForm({ ...courseForm, code: e.target.value })} /></div>
              <div><Label>Duration (Years)</Label><Input type="number" min={1} value={courseForm.duration_years} onChange={(e) => setCourseForm({ ...courseForm, duration_years: Number(e.target.value) })} /></div>
              <Button disabled={courseMut.isPending} onClick={() => courseMut.mutate(courseForm)}>Create Course</Button>
            </CardContent>
          </Card>
          <Card className="lg:col-span-2">
            <CardHeader><CardTitle className="text-base">Courses</CardTitle></CardHeader>
            <CardContent>
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-muted-foreground"><th className="py-2">Code</th><th>Name</th><th>Department</th></tr></thead>
                <tbody>
                  {(courses.data || []).map((c) => (
                    <tr key={c.id} className="border-b"><td className="py-2 font-medium">{c.code}</td><td>{c.name}</td><td>{c.department_name}</td></tr>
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
              <div>
                <Label>University</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={ayForm.university} onChange={(e) => setAyForm({ ...ayForm, university: e.target.value })}>
                  <option value="">Select university...</option>
                  {(universities.data || []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              </div>
              <div><Label>Name</Label><Input value={ayForm.name} onChange={(e) => setAyForm({ ...ayForm, name: e.target.value })} /></div>
              <div className="grid grid-cols-2 gap-2">
                <div><Label>Start Date</Label><Input type="date" value={ayForm.start_date} onChange={(e) => setAyForm({ ...ayForm, start_date: e.target.value })} /></div>
                <div><Label>End Date</Label><Input type="date" value={ayForm.end_date} onChange={(e) => setAyForm({ ...ayForm, end_date: e.target.value })} /></div>
              </div>
              <Button disabled={ayMut.isPending} onClick={() => ayMut.mutate(ayForm)}>Create Academic Year</Button>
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
              <Button disabled={semMut.isPending} onClick={() => semMut.mutate(semForm)}>Create Semester</Button>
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
              <Button disabled={classMut.isPending} onClick={() => classMut.mutate(classForm)}>Create Class Section</Button>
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
