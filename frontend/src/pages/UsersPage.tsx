import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { listDepartments, listUniversities } from "@/features/academics/academicsApi";
import { apiClient, extractApiErrorMessage } from "@/services/api";
import type { PaginatedResponse } from "@/types/academics";
import type { AuthUser, UserRole } from "@/types/auth";

export function UsersPage() {
  const qc = useQueryClient();
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);

  const usersQuery = useQuery({
    queryKey: ["users"],
    queryFn: async () => {
      const { data } = await apiClient.get<PaginatedResponse<AuthUser>>("/auth/users/", {
        params: { page_size: 200 },
      });
      return data.results;
    },
  });
  const universities = useQuery({ queryKey: ["universities"], queryFn: listUniversities });
  const departments = useQuery({ queryKey: ["departments"], queryFn: listDepartments });

  const [form, setForm] = useState({
    full_name: "",
    username: "",
    email: "",
    password: "",
    role: "UNIVERSITY_ADMIN" as UserRole,
    university_id: "",
    department_id: "",
  });

  const [resetTarget, setResetTarget] = useState<{ id: string; username: string } | null>(null);
  const [resetPassword, setResetPassword] = useState("");

  const filteredDepts = (departments.data || []).filter(
    (d) => !form.university_id || d.university === form.university_id
  );

  const mut = useMutation({
    mutationFn: async () => {
      const { data } = await apiClient.post("/auth/users/", {
        ...form,
        university_id: form.university_id || null,
        department_id: form.department_id || null,
      });
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["users"] });
      setFeedback({ type: "ok", msg: "User account created." });
      setForm((f) => ({ ...f, full_name: "", username: "", email: "", password: "" }));
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  const resetMut = useMutation({
    mutationFn: async () => {
      const { data } = await apiClient.post<{ detail: string }>(
        `/auth/users/${resetTarget!.id}/reset-password/`,
        { new_password: resetPassword }
      );
      return data;
    },
    onSuccess: (res) => {
      setFeedback({ type: "ok", msg: res.detail });
      setResetTarget(null);
      setResetPassword("");
    },
    onError: (err) => setFeedback({ type: "err", msg: extractApiErrorMessage(err) }),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Users & Role Assignments</h1>
        <p className="text-sm text-muted-foreground">Manage university administrators, department admins, and user accounts.</p>
      </div>

      {feedback && (
        <div role={feedback.type === "err" ? "alert" : "status"} className={`rounded-md border px-4 py-2 text-sm ${feedback.type === "err" ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700"}`}>
          {feedback.msg}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader><CardTitle className="text-base">Create User Account</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div><Label>Full Name</Label><Input value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} /></div>
            <div><Label>Username</Label><Input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} /></div>
            <div><Label>Email</Label><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
            <div><Label>Password (min 10 chars)</Label><Input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></div>
            <div>
              <Label>Role</Label>
              <Select
                className="mt-1"
                value={form.role}
                onChange={(e) => {
                  const nextRole = e.target.value as UserRole;
                  setForm({
                    ...form,
                    role: nextRole,
                    department_id: nextRole === "DEPARTMENT_ADMIN" ? form.department_id : "",
                  });
                }}
              >
                <option value="UNIVERSITY_ADMIN">University Admin</option>
                <option value="DEPARTMENT_ADMIN">Department Admin</option>
                <option value="TEACHING_STAFF">Teaching Staff</option>
              </Select>
            </div>
            <div>
              <Label>University Scope</Label>
              <Select
                className="mt-1"
                value={form.university_id}
                onChange={(e) =>
                  setForm({ ...form, university_id: e.target.value, department_id: "" })
                }
              >
                <option value="">Select university...</option>
                {(universities.data || []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </Select>
            </div>
            {form.role === "DEPARTMENT_ADMIN" && (
              <div>
                <Label>Department Scope</Label>
                <Select className="mt-1" value={form.department_id} onChange={(e) => setForm({ ...form, department_id: e.target.value })}>
                  <option value="">Select department...</option>
                  {filteredDepts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </Select>
              </div>
            )}
            <Button className="w-full" disabled={mut.isPending} onClick={() => mut.mutate()}>Create User</Button>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader><CardTitle className="text-base">Active Accounts</CardTitle></CardHeader>
          <CardContent className="space-y-4 overflow-x-auto">
            {resetTarget && (
              <div className="rounded-md border bg-muted/40 p-4 space-y-3">
                <p className="text-sm font-semibold">Reset Password for {resetTarget.username}</p>
                <div className="flex flex-wrap gap-2 items-end">
                  <div className="flex-1 min-w-[200px]">
                    <Label>New Password (min 10 chars)</Label>
                    <Input
                      type="password"
                      value={resetPassword}
                      onChange={(e) => setResetPassword(e.target.value)}
                      placeholder="Enter new strong password"
                    />
                  </div>
                  <Button
                    size="sm"
                    disabled={resetMut.isPending || resetPassword.length < 10}
                    onClick={() => resetMut.mutate()}
                  >
                    {resetMut.isPending ? "Resetting..." : "Confirm Reset"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setResetTarget(null);
                      setResetPassword("");
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            )}
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-muted-foreground"><th className="py-2">Username</th><th>Name</th><th>Email</th><th>Roles</th><th>Actions</th></tr></thead>
              <tbody>
                {(usersQuery.data || []).map((u) => (
                  <tr key={u.id} className="border-b">
                    <td className="py-2 font-medium">{u.username}</td>
                    <td>{u.full_name}</td>
                    <td>{u.email}</td>
                    <td>{u.role_assignments.map((r) => r.role).join(", ")}</td>
                    <td>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setResetTarget({ id: u.id, username: u.username });
                          setResetPassword("");
                        }}
                      >
                        <KeyRound className="mr-1 h-3.5 w-3.5" /> Reset Password
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
