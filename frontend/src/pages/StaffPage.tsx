import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { listDepartments } from "@/features/academics/academicsApi";
import { createStaff, listStaff, resetStaffPassword } from "@/features/staff/staffApi";
import { extractApiErrorMessage } from "@/services/api";

export function StaffPage() {
  const qc = useQueryClient();
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);
  const departments = useQuery({ queryKey: ["departments"], queryFn: listDepartments });
  const staffList = useQuery({ queryKey: ["staff"], queryFn: () => listStaff() });

  const [form, setForm] = useState({
    full_name: "",
    username: "",
    email: "",
    password: "",
    department: "",
    employee_code: "",
    designation: "Assistant Professor",
    phone: "",
    role: "TEACHING_STAFF" as "TEACHING_STAFF" | "DEPARTMENT_ADMIN",
  });

  const [resetTarget, setResetTarget] = useState<{ id: string; name: string } | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [resetReason, setResetReason] = useState("");

  const mut = useMutation({
    mutationFn: createStaff,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["staff"] });
      qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
      setFeedback({ type: "ok", msg: "Staff member created." });
      setForm((f) => ({ ...f, full_name: "", username: "", email: "", password: "", employee_code: "", phone: "" }));
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const resetMut = useMutation({
    mutationFn: () =>
      resetStaffPassword(resetTarget!.id, {
        new_password: resetPassword,
        reason: resetReason || undefined,
      }),
    onSuccess: (res) => {
      setFeedback({ type: "ok", msg: res.detail });
      setResetTarget(null);
      setResetPassword("");
      setResetReason("");
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Staff Management</h1>
        <p className="text-sm text-muted-foreground">Create and manage Teaching Staff and Department Admin accounts.</p>
      </div>

      {feedback && (
        <div role={feedback.type === "err" ? "alert" : "status"} className={`rounded-md border px-4 py-2 text-sm ${feedback.type === "err" ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700"}`}>
          {feedback.msg}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader><CardTitle className="text-base">Add Staff Member</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div><Label>Full Name</Label><Input value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} /></div>
            <div className="grid grid-cols-2 gap-2">
              <div><Label>Username</Label><Input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} /></div>
              <div><Label>Employee Code</Label><Input value={form.employee_code} onChange={(e) => setForm({ ...form, employee_code: e.target.value })} /></div>
            </div>
            <div><Label>Email</Label><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
            <div><Label>Initial Password (min 10 chars)</Label><Input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></div>
            <div>
              <Label>Department</Label>
              <Select className="mt-1" value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })}>
                <option value="">Select department...</option>
                {(departments.data || []).map((d) => <option key={d.id} value={d.id}>{d.code} - {d.name}</option>)}
              </Select>
            </div>
            <div>
              <Label>Role</Label>
              <Select className="mt-1" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as "TEACHING_STAFF" | "DEPARTMENT_ADMIN" })}>
                <option value="TEACHING_STAFF">Teaching Staff</option>
                <option value="DEPARTMENT_ADMIN">Department Admin</option>
              </Select>
            </div>
            <div><Label>Designation</Label><Input value={form.designation} onChange={(e) => setForm({ ...form, designation: e.target.value })} /></div>
            <Button disabled={mut.isPending} onClick={() => mut.mutate(form)} className="w-full">
              {mut.isPending ? "Creating..." : "Create Staff Account"}
            </Button>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader><CardTitle className="text-base">Staff Directory</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            {resetTarget && (
              <div className="rounded-md border bg-muted/40 p-4 space-y-3">
                <p className="text-sm font-semibold">Reset Password for {resetTarget.name}</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <div>
                    <Label>New Password (min 10 chars)</Label>
                    <Input
                      type="password"
                      value={resetPassword}
                      onChange={(e) => setResetPassword(e.target.value)}
                      placeholder="Enter new strong password"
                    />
                  </div>
                  <div>
                    <Label>Reason (optional)</Label>
                    <Input
                      value={resetReason}
                      onChange={(e) => setResetReason(e.target.value)}
                      placeholder="e.g. Staff forgot password"
                    />
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    disabled={resetMut.isPending || resetPassword.length < 10}
                    onClick={() => resetMut.mutate()}
                  >
                    {resetMut.isPending ? "Resetting..." : "Confirm Password Reset"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setResetTarget(null);
                      setResetPassword("");
                      setResetReason("");
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-muted-foreground"><th className="py-2">Code</th><th>Name</th><th>Department</th><th>Designation</th><th>Email</th><th>Actions</th></tr></thead>
                <tbody>
                  {(staffList.data || []).map((s) => (
                    <tr key={s.id} className="border-b">
                      <td className="py-2 font-medium">{s.employee_code}</td>
                      <td>{s.full_name}</td>
                      <td>{s.department_name}</td>
                      <td>{s.designation}</td>
                      <td>{s.email}</td>
                      <td>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setResetTarget({ id: s.id, name: s.full_name });
                            setResetPassword("");
                            setResetReason("");
                          }}
                        >
                          <KeyRound className="mr-1 h-3.5 w-3.5" /> Reset Password
                        </Button>
                      </td>
                    </tr>
                  ))}
                  {!staffList.isLoading && (staffList.data || []).length === 0 && (
                    <tr><td colSpan={6} className="py-6 text-center text-muted-foreground">No staff records found.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
