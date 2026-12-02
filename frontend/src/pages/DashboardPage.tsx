import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useAuth } from "@/features/auth/AuthContext";
import { fetchDashboardSummary } from "@/features/reports/reportsApi";

export function DashboardPage() {
  const { user } = useAuth();
  const dash = useQuery({ queryKey: ["dashboard-summary"], queryFn: fetchDashboardSummary });

  if (dash.isLoading) {
    return <p className="text-sm text-muted-foreground">Loading live dashboard metrics...</p>;
  }

  const data = dash.data;

  if (data?.role_view === "STAFF") {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Welcome, {user?.full_name}</h1>
          <p className="text-sm text-muted-foreground">Teaching Staff Workspace — {data.date} (Asia/Kolkata)</p>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <Card><CardHeader><CardTitle className="text-sm text-muted-foreground">Assigned Classes</CardTitle></CardHeader><CardContent><p className="text-3xl font-bold">{data.assigned_classes_count}</p></CardContent></Card>
          <Card><CardHeader><CardTitle className="text-sm text-muted-foreground">Assigned Subjects</CardTitle></CardHeader><CardContent><p className="text-3xl font-bold">{data.assigned_subjects_count}</p></CardContent></Card>
          <Card><CardHeader><CardTitle className="text-sm text-muted-foreground">Pending Attendance Tasks</CardTitle></CardHeader><CardContent><p className="text-3xl font-bold text-amber-600">{data.attendance_tasks.length}</p></CardContent></Card>
        </div>

        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader><CardTitle className="text-base">Today&apos;s Timetable</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm">
              {data.todays_timetable.map((t) => (
                <div key={t.timetable_session_id} className="flex items-center justify-between rounded border p-2.5">
                  <div>
                    <p className="font-medium">P{t.period_number} ({t.start_time}–{t.end_time}) • {t.subject_code}</p>
                    <p className="text-xs text-muted-foreground">{t.class_section} — {t.subject_name}</p>
                  </div>
                  <Link to="/attendance" className="text-xs font-semibold text-primary hover:underline">
                    {t.attendance_status}
                  </Link>
                </div>
              ))}
              {data.todays_timetable.length === 0 && <p className="text-muted-foreground">No classes scheduled for today.</p>}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">Recent Leave & Substitute Status</CardTitle></CardHeader>
            <CardContent className="space-y-3 text-sm">
              <div>
                <p className="font-semibold text-xs uppercase text-muted-foreground mb-1">Leaves</p>
                {data.my_leaves.map((l) => (
                  <p key={l.id} className="py-1 border-b">{l.start_date} to {l.end_date} — <strong>{l.status}</strong></p>
                ))}
                {data.my_leaves.length === 0 && <p className="text-muted-foreground">No leave requests.</p>}
              </div>
              <div>
                <p className="font-semibold text-xs uppercase text-muted-foreground mb-1">Substitutions</p>
                {data.my_substitutions.map((s) => (
                  <p key={s.id} className="py-1 border-b">{s.academic_date} — <strong>{s.status}</strong> ({s.reason})</p>
                ))}
                {data.my_substitutions.length === 0 && <p className="text-muted-foreground">No substitute requests.</p>}
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  const admin = data;
  const chartData = admin
    ? Object.entries(admin.attendance_summary).map(([name, count]) => ({ name, count }))
    : [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">University Administration Dashboard</h1>
        <p className="text-sm text-muted-foreground">Live ERP overview — {admin?.date} (Asia/Kolkata)</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card><CardHeader><CardTitle className="text-sm text-muted-foreground">Total Students</CardTitle></CardHeader><CardContent><p className="text-3xl font-bold">{admin?.total_students ?? 0}</p></CardContent></Card>
        <Card><CardHeader><CardTitle className="text-sm text-muted-foreground">Total Staff</CardTitle></CardHeader><CardContent><p className="text-3xl font-bold">{admin?.total_staff ?? 0}</p></CardContent></Card>
        <Card><CardHeader><CardTitle className="text-sm text-muted-foreground">Departments / Classes</CardTitle></CardHeader><CardContent><p className="text-3xl font-bold">{admin?.total_departments ?? 0} / {admin?.active_classes ?? 0}</p></CardContent></Card>
        <Card><CardHeader><CardTitle className="text-sm text-muted-foreground">Pending Approvals (Leave / Sub / Enroll)</CardTitle></CardHeader><CardContent><p className="text-3xl font-bold text-amber-600">{admin?.pending_leave_requests ?? 0} / {admin?.pending_substitute_requests ?? 0} / {admin?.pending_enrollment_requests ?? 0}</p></CardContent></Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="text-base">Attendance Distribution</CardTitle></CardHeader>
          <CardContent className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="name" fontSize={12} />
                <YAxis allowDecimals={false} fontSize={12} />
                <Tooltip />
                <Bar dataKey="count" fill="#1d4ed8" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Recent Excel Imports & Audit Activity</CardTitle></CardHeader>
          <CardContent className="space-y-4 text-sm">
            <div>
              <p className="font-semibold text-xs uppercase text-muted-foreground mb-1">Recent Imports</p>
              {(admin?.recent_imports || []).map((imp) => (
                <div key={imp.id} className="flex justify-between py-1 border-b">
                  <span>{imp.filename}</span>
                  <span className="text-muted-foreground">{imp.status} ({imp.inserted_rows} inserted)</span>
                </div>
              ))}
              {(admin?.recent_imports || []).length === 0 && <p className="text-muted-foreground">No imports yet.</p>}
            </div>

            <div>
              <p className="font-semibold text-xs uppercase text-muted-foreground mb-1">Recent Audit Events</p>
              {(admin?.recent_audit_activity || []).map((a) => (
                <div key={a.id} className="flex justify-between py-1 border-b text-xs">
                  <span><strong>{a.action}</strong> {a.entity_type}</span>
                  <span className="text-muted-foreground">{a.actor}</span>
                </div>
              ))}
              {(admin?.recent_audit_activity || []).length === 0 && <p className="text-muted-foreground text-xs">No audit events yet.</p>}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
