import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, FileSpreadsheet, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { listAcademicYears, listClassSections, listDepartments, listSemesters } from "@/features/academics/academicsApi";
import { useAuth } from "@/features/auth/AuthContext";
import { exportReportFile, generateReport } from "@/features/reports/reportsApi";
import { listStaff } from "@/features/staff/staffApi";
import { listSubjects } from "@/features/subjects/subjectsApi";
import { extractApiErrorMessage } from "@/services/api";

const ALL_REPORT_TYPES = [
  { value: "student_attendance", label: "Individual Student Attendance" },
  { value: "class_attendance", label: "Class-wise Attendance" },
  { value: "subject_attendance", label: "Subject-wise Attendance" },
  { value: "staff_attendance", label: "Staff-wise Sessions & Attendance" },
  { value: "daily_attendance", label: "Daily Attendance Summary" },
  { value: "monthly_attendance", label: "Monthly Attendance Summary" },
  { value: "semester_attendance", label: "Semester Attendance Summary" },
  { value: "attendance_eligibility", label: "Attendance Eligibility" },
  { value: "defaulters", label: "Attendance Defaulters / Shortage Only" },
  { value: "attendance_internal_marks", label: "Attendance Internal Marks" },
  { value: "test_wise_marks", label: "Test-wise & Model Marks" },
  { value: "best_of_two", label: "Best-of-One & Model Internal Preview" },
  { value: "final_internal_assessment", label: "Final Internal Assessment Snapshot" },
  { value: "leaves_substitutes", label: "Leave & Substitute Report" },
  { value: "import_history", label: "Excel Import History (Admin)", adminOnly: true },
];

export function ReportsPage() {
  const { hasAnyRole } = useAuth();
  const isAdmin = hasAnyRole(["SUPER_ADMIN", "UNIVERSITY_ADMIN", "DEPARTMENT_ADMIN"]);

  const [reportType, setReportType] = useState("class_attendance");
  const [filters, setFilters] = useState({
    academic_year: "",
    semester: "",
    department: "",
    class_section: "",
    subject: "",
    staff: "",
    start_date: "",
    end_date: "",
  });
  const [exportErr, setExportErr] = useState<string | null>(null);

  const years = useQuery({ queryKey: ["academic-years"], queryFn: listAcademicYears, enabled: isAdmin });
  const semesters = useQuery({ queryKey: ["semesters"], queryFn: listSemesters, enabled: isAdmin });
  const departments = useQuery({ queryKey: ["departments"], queryFn: listDepartments, enabled: isAdmin });
  const classes = useQuery({ queryKey: ["classes"], queryFn: listClassSections, enabled: isAdmin });
  const staff = useQuery({ queryKey: ["staff"], queryFn: () => listStaff(), enabled: isAdmin });
  const subjects = useQuery({ queryKey: ["subjects"], queryFn: listSubjects });

  const cleanParams: Record<string, string> = { type: reportType };
  for (const [k, v] of Object.entries(filters)) {
    if (v) cleanParams[k] = v;
  }

  const reportQuery = useQuery({
    queryKey: ["generated-report", cleanParams],
    queryFn: () => generateReport(cleanParams),
  });

  const handleExport = async (fmt: "pdf" | "xlsx" | "csv") => {
    setExportErr(null);
    try {
      const blob = await exportReportFile(cleanParams, fmt);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${reportType}.${fmt}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setExportErr(extractApiErrorMessage(err));
    }
  };

  const visibleTypes = ALL_REPORT_TYPES.filter((r) => !r.adminOnly || isAdmin);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Reports & Exports</h1>
          <p className="text-sm text-muted-foreground">
            Generate permission-scoped attendance, eligibility, Best-of-Two, and operational reports.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => handleExport("csv")}>
            <Download className="mr-1 h-4 w-4" /> CSV
          </Button>
          <Button variant="outline" size="sm" onClick={() => handleExport("xlsx")}>
            <FileSpreadsheet className="mr-1 h-4 w-4" /> Excel
          </Button>
          <Button size="sm" onClick={() => handleExport("pdf")}>
            <FileText className="mr-1 h-4 w-4" /> PDF
          </Button>
        </div>
      </div>

      {exportErr && (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-2 text-sm text-destructive">
          {exportErr}
        </div>
      )}

      <Card>
        <CardHeader><CardTitle className="text-base">Report Type & Filters</CardTitle></CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <Label>Report Type</Label>
            <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={reportType} onChange={(e) => setReportType(e.target.value)}>
              {visibleTypes.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
            </select>
          </div>
          {isAdmin && (
            <>
              <div>
                <Label>Department</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={filters.department} onChange={(e) => setFilters({ ...filters, department: e.target.value })}>
                  <option value="">All Scoped Departments</option>
                  {(departments.data || []).map((d) => <option key={d.id} value={d.id}>{d.code} - {d.name}</option>)}
                </select>
              </div>
              <div>
                <Label>Academic Year</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={filters.academic_year} onChange={(e) => setFilters({ ...filters, academic_year: e.target.value })}>
                  <option value="">All Years</option>
                  {(years.data || []).map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
                </select>
              </div>
              <div>
                <Label>Semester</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={filters.semester} onChange={(e) => setFilters({ ...filters, semester: e.target.value })}>
                  <option value="">All Semesters</option>
                  {(semesters.data || []).map((s) => <option key={s.id} value={s.id}>{s.academic_year_name} - {s.name}</option>)}
                </select>
              </div>
              <div>
                <Label>Class Section</Label>
                <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={filters.class_section} onChange={(e) => setFilters({ ...filters, class_section: e.target.value })}>
                  <option value="">All Classes</option>
                  {(classes.data || []).map((c) => <option key={c.id} value={c.id}>{c.course_code} {c.name}</option>)}
                </select>
              </div>
            </>
          )}
          <div>
            <Label>Subject</Label>
            <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={filters.subject} onChange={(e) => setFilters({ ...filters, subject: e.target.value })}>
              <option value="">All Assigned Subjects</option>
              {(subjects.data || []).map((s) => <option key={s.id} value={s.id}>{s.code} - {s.name}</option>)}
            </select>
          </div>
          {isAdmin && (
            <div>
              <Label>Staff Member</Label>
              <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={filters.staff} onChange={(e) => setFilters({ ...filters, staff: e.target.value })}>
                <option value="">All Staff</option>
                {(staff.data || []).map((st) => <option key={st.id} value={st.id}>{st.employee_code} - {st.full_name}</option>)}
              </select>
            </div>
          )}
          <div><Label>Start Date</Label><Input type="date" value={filters.start_date} onChange={(e) => setFilters({ ...filters, start_date: e.target.value })} /></div>
          <div><Label>End Date</Label><Input type="date" value={filters.end_date} onChange={(e) => setFilters({ ...filters, end_date: e.target.value })} /></div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{reportQuery.data?.title || "Report Preview"}</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {reportQuery.isError && (
            <p className="text-sm text-destructive">{extractApiErrorMessage(reportQuery.error)}</p>
          )}
          {reportQuery.data && (
            <table className="w-full text-xs sm:text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  {reportQuery.data.columns.map((col) => (
                    <th key={col} className="py-2 pr-4 uppercase text-xs">{col.replace(/_/g, " ")}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {reportQuery.data.rows.map((row, idx) => (
                  <tr key={idx} className="border-b">
                    {reportQuery.data!.columns.map((col) => (
                      <td key={col} className="py-2 pr-4">{String(row[col] ?? "—")}</td>
                    ))}
                  </tr>
                ))}
                {reportQuery.data.rows.length === 0 && (
                  <tr>
                    <td colSpan={reportQuery.data.columns.length} className="py-8 text-center text-muted-foreground">
                      No matching records for the selected filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
