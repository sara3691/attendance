import React, { createContext, useContext, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchCurrentUser, logoutSession } from "@/features/auth/authApi";
import type { AuthUser, UserRole } from "@/types/auth";

interface AuthContextValue {
  user: AuthUser | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  hasAnyRole: (roles: UserRole[]) => boolean;
  setUser: (user: AuthUser | null) => void;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();

  const { data: user = null, isLoading } = useQuery<AuthUser | null>({
    queryKey: ["auth", "me"],
    queryFn: async () => {
      try {
        return await fetchCurrentUser();
      } catch {
        return null;
      }
    },
    retry: false,
    staleTime: 5 * 60 * 1000,
  });

  useEffect(() => {
    const onExpired = () => {
      queryClient.setQueryData(["auth", "me"], null);
      queryClient.clear();
    };
    window.addEventListener("unipulse:session-expired", onExpired);
    return () => window.removeEventListener("unipulse:session-expired", onExpired);
  }, [queryClient]);

  const setUser = (nextUser: AuthUser | null) => {
    queryClient.clear();
    queryClient.setQueryData(["auth", "me"], nextUser);
  };

  const hasAnyRole = (roles: UserRole[]) => {
    if (!user) return false;
    return roles.some((r) => user.roles.includes(r));
  };

  const logout = async () => {
    try {
      await logoutSession();
    } finally {
      await queryClient.cancelQueries();
      queryClient.clear();
      queryClient.setQueryData(["auth", "me"], null);
    }
  };

  const refreshUser = async () => {
    await queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading,
        isAuthenticated: Boolean(user),
        hasAnyRole,
        setUser,
        logout,
        refreshUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
