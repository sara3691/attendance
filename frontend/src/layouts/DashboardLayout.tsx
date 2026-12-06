import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  BarChart3,
  Bell,
  BookOpen,
  Calendar,
  ClipboardCheck,
  FileSpreadsheet,
  GraduationCap,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  ShieldCheck,
  Users,
  X,
} from "lucide-react";
import { useAuth } from "@/features/auth/AuthContext";
import { listNotifications, markNotificationRead } from "@/features/reports/reportsApi";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { UserRole } from "@/types/auth";

interface NavItem {
  label: string;
  to: string;
  icon: React.ComponentType<{ className?: string }>;
  roles?: UserRole[];
}

const NAV_ITEMS: NavItem[] = [
  { label: "Dashboard", to: "/dashboard", icon: LayoutDashboard },
  {
    label: "Academics Setup",
    to: "/academics",
    icon: GraduationCap,
    roles: ["SUPER_ADMIN", "UNIVERSITY_ADMIN", "DEPARTMENT_ADMIN"],
  },
  {
    label: "Staff Directory",
    to: "/staff",
    icon: Users,
    roles: ["SUPER_ADMIN", "UNIVERSITY_ADMIN", "DEPARTMENT_ADMIN"],
  },
  {
    label: "Students & Enrollments",
    to: "/students",
    icon: FileSpreadsheet,
  },
  {
    label: "Subjects & Assignments",
    to: "/subjects",
    icon: BookOpen,
  },
  {
    label: "Timetable",
    to: "/timetable",
    icon: Calendar,
  },
  {
    label: "Attendance",
    to: "/attendance",
    icon: ClipboardCheck,
  },
  {
    label: "Leaves & Holidays",
    to: "/leaves",
    icon: Calendar,
  },
  {
    label: "Rules Engine",
    to: "/rules",
    icon: ShieldCheck,
    roles: ["SUPER_ADMIN", "UNIVERSITY_ADMIN"],
  },
  {
    label: "Internal Assessment",
    to: "/assessments",
    icon: BookOpen,
  },
  {
    label: "Reports & Exports",
    to: "/reports",
    icon: BarChart3,
  },
  {
    label: "Audit Logs",
    to: "/audit-logs",
    icon: History,
    roles: ["SUPER_ADMIN", "UNIVERSITY_ADMIN"],
  },
  {
    label: "Users & Roles",
    to: "/users",
    icon: Users,
    roles: ["SUPER_ADMIN", "UNIVERSITY_ADMIN"],
  },
];

export function DashboardLayout() {
  const { user, hasAnyRole, logout } = useAuth();
  const qc = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);

  const notifications = useQuery({
    queryKey: ["notifications"],
    queryFn: listNotifications,
    staleTime: 60 * 1000,
  });
  const markReadMut = useMutation({
    mutationFn: markNotificationRead,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["notifications"] }),
  });
  const unreadCount = (notifications.data || []).filter((n) => !n.is_read).length;

  const visibleNav = NAV_ITEMS.filter(
    (item) => !item.roles || hasAnyRole(item.roles)
  );

  const handleLogout = async () => {
    await logout();
    navigate("/login", { replace: true });
  };

  const SidebarContent = (
    <div className="flex flex-1 flex-col justify-between gap-4 p-4">
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2.5 px-1">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/periyar-logo.jpg"
              alt="Periyar University Logo"
              className="h-10 w-10 shrink-0 rounded-full bg-white object-contain p-0.5 ring-1 ring-border"
            />
            <div className="min-w-0">
              <p className="truncate text-sm font-bold leading-tight text-foreground">Periyar University</p>
              <p className="truncate text-[11px] font-medium text-muted-foreground">Computer Science Dept</p>
            </div>
          </div>
          {mobileOpen && (
            <Button
              variant="ghost"
              size="icon"
              className="md:hidden"
              aria-label="Close navigation menu"
              onClick={() => setMobileOpen(false)}
            >
              <X className="h-5 w-5" />
            </Button>
          )}
        </div>

        <nav className="space-y-0.5" aria-label="Main Navigation">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const active = location.pathname.startsWith(item.to);
            return (
              <Link
                key={item.to}
                to={item.to}
                onClick={() => setMobileOpen(false)}
                className={cn(
                  "flex items-center justify-between rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                  active
                    ? "bg-primary/10 text-primary"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                )}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4" />
                  {item.label}
                </span>
              </Link>
            );
          })}
        </nav>
      </div>

      <div className="border-t pt-3">
        <Link
          to="/profile"
          onClick={() => setMobileOpen(false)}
          className="mb-2 block rounded-md px-2 py-1.5 transition-colors hover:bg-accent"
        >
          <p className="truncate text-sm font-semibold">{user?.full_name}</p>
          <p className="truncate text-xs text-muted-foreground">{user?.email}</p>
          <p className="mt-0.5 text-[11px] font-medium text-primary">Profile &amp; Password</p>
        </Link>
        <Button
          variant="outline"
          size="sm"
          className="w-full justify-start gap-2"
          onClick={handleLogout}
        >
          <LogOut className="h-4 w-4" />
          Sign Out
        </Button>
      </div>
    </div>
  );

  return (
    <div className="flex h-screen overflow-hidden bg-background print:block print:h-auto print:overflow-visible">
      {/* Desktop Sidebar — stationary full-height navigation */}
      <aside aria-label="Primary sidebar" className="hidden h-full w-64 shrink-0 flex-col overflow-y-auto border-r bg-card md:flex print:hidden">
        {SidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden print:hidden">
          <div
            className="fixed inset-0 bg-black/40"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <aside aria-label="Mobile sidebar" className="relative z-10 flex h-full w-64 flex-col overflow-y-auto bg-card shadow-xl">
            {SidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content Shell — top bar stays pinned, only main body scrolls */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden print:block print:overflow-visible">
        <header className="flex h-14 shrink-0 items-center justify-between border-b bg-card px-4 md:px-6 print:hidden">
          <div className="flex items-center gap-3 min-w-0">
            <Button
              variant="ghost"
              size="icon"
              className="md:hidden"
              aria-label="Open navigation menu"
              onClick={() => setMobileOpen(true)}
            >
              <Menu className="h-5 w-5" />
            </Button>
            <div className="flex items-center gap-2 min-w-0 md:hidden">
              <img
                src="/periyar-logo.jpg"
                alt="Periyar University"
                className="h-7 w-7 shrink-0 rounded-full bg-white object-contain"
              />
              <span className="truncate text-xs font-bold">Periyar University • CS</span>
            </div>
            <span className="hidden truncate text-xs font-medium text-muted-foreground md:inline">
              Periyar University • Department of Computer Science (Asia/Kolkata)
            </span>
          </div>
          <div className="relative flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              aria-label="Notifications"
              onClick={() => setNotifOpen((o) => !o)}
              className="relative"
            >
              <Bell className="h-4 w-4" />
              {unreadCount > 0 && (
                <span className="absolute -right-0.5 -top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-destructive text-[10px] font-bold text-white">
                  {unreadCount}
                </span>
              )}
            </Button>
            {notifOpen && (
              <>
                <div
                  className="fixed inset-0 z-30"
                  aria-hidden="true"
                  onClick={() => setNotifOpen(false)}
                />
                <div className="absolute right-0 top-11 z-40 w-80 rounded-lg border bg-card p-3 shadow-lg">
                  <div className="mb-2 flex items-center justify-between">
                    <p className="text-xs font-semibold uppercase text-muted-foreground">Notifications</p>
                    <button
                      type="button"
                      className="text-xs text-muted-foreground hover:text-foreground"
                      onClick={() => setNotifOpen(false)}
                    >
                      Close
                    </button>
                  </div>
                  <div className="max-h-64 space-y-2 overflow-y-auto text-xs">
                    {(notifications.data || []).map((n) => (
                      <div
                        key={n.id}
                        className={`rounded border p-2 ${n.is_read ? "opacity-60" : "bg-primary/5"}`}
                      >
                        <div className="flex justify-between font-semibold">
                          <span>{n.title}</span>
                          {!n.is_read && (
                            <button
                              type="button"
                              className="text-primary hover:underline"
                              onClick={() => markReadMut.mutate(n.id)}
                            >
                              Mark read
                            </button>
                          )}
                        </div>
                        <p className="mt-0.5 text-muted-foreground">{n.message}</p>
                      </div>
                    ))}
                    {(notifications.data || []).length === 0 && (
                      <p className="py-3 text-center text-muted-foreground">No notifications.</p>
                    )}
                  </div>
                </div>
              </>
            )}
            {user?.roles.map((role) => (
              <span
                key={role}
                className="hidden rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary sm:inline-flex"
              >
                {role.replace("_", " ")}
              </span>
            ))}
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-4 md:p-6 print:overflow-visible print:p-0">
          <div className="mx-auto max-w-7xl">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
