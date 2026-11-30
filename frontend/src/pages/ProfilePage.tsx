import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { KeyRound, UserCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/features/auth/AuthContext";
import { apiClient, extractApiErrorMessage } from "@/services/api";

const changePasswordSchema = z
  .object({
    current_password: z.string().min(1, "Current password is required"),
    new_password: z.string().min(10, "New password must be at least 10 characters"),
    confirm_password: z.string().min(1, "Please confirm your new password"),
  })
  .refine((data) => data.new_password === data.confirm_password, {
    message: "Passwords do not match",
    path: ["confirm_password"],
  });

type ChangePasswordValues = z.infer<typeof changePasswordSchema>;

export function ProfilePage() {
  const { user } = useAuth();
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<ChangePasswordValues>({
    resolver: zodResolver(changePasswordSchema),
  });

  const onSubmit = async (values: ChangePasswordValues) => {
    setFeedback(null);
    try {
      await apiClient.post("/auth/change-password/", {
        current_password: values.current_password,
        new_password: values.new_password,
      });
      reset();
      setFeedback({ type: "ok", msg: "Password updated successfully." });
    } catch (err) {
      setFeedback({ type: "err", msg: extractApiErrorMessage(err) });
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">My Profile & Security</h1>
        <p className="text-sm text-muted-foreground">View your assigned roles and update your password.</p>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <UserCheck className="h-4 w-4 text-primary" /> Account Information
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div><span className="text-muted-foreground">Full Name:</span> <strong>{user?.full_name}</strong></div>
            <div><span className="text-muted-foreground">Username:</span> <strong>{user?.username}</strong></div>
            <div><span className="text-muted-foreground">Email:</span> <strong>{user?.email}</strong></div>
            <div className="pt-2">
              <p className="font-medium mb-1">Active Role Assignments</p>
              <ul className="space-y-1 text-xs text-muted-foreground">
                {(user?.role_assignments || []).map((ra) => (
                  <li key={ra.id} className="rounded border px-2.5 py-1.5">
                    <strong>{ra.role}</strong>
                    {ra.university_id ? ` • Univ: ${ra.university_id.slice(0, 8)}` : " • Global"}
                    {ra.department_id ? ` • Dept: ${ra.department_id.slice(0, 8)}` : ""}
                  </li>
                ))}
              </ul>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-primary" /> Change Password
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit(onSubmit)} className="space-y-3" noValidate>
              {feedback && (
                <div
                  role={feedback.type === "err" ? "alert" : "status"}
                  className={`rounded-md border px-3 py-2 text-sm ${
                    feedback.type === "err"
                      ? "border-destructive/40 bg-destructive/10 text-destructive"
                      : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700"
                  }`}
                >
                  {feedback.msg}
                </div>
              )}
              <div>
                <Label htmlFor="current_password">Current Password</Label>
                <Input id="current_password" type="password" {...register("current_password")} />
                {errors.current_password && <p className="text-xs text-destructive">{errors.current_password.message}</p>}
              </div>
              <div>
                <Label htmlFor="new_password">New Password (min 10 chars)</Label>
                <Input id="new_password" type="password" {...register("new_password")} />
                {errors.new_password && <p className="text-xs text-destructive">{errors.new_password.message}</p>}
              </div>
              <div>
                <Label htmlFor="confirm_password">Confirm New Password</Label>
                <Input id="confirm_password" type="password" {...register("confirm_password")} />
                {errors.confirm_password && <p className="text-xs text-destructive">{errors.confirm_password.message}</p>}
              </div>
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting ? "Updating..." : "Update Password"}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
