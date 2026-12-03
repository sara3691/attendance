import React, { createContext, useContext, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchCurrentUser, logoutSession } from "@/features/auth/authApi";
import type { AuthUser, UserRole } from "@/types/auth";

const UI_USER_CACHE_KEY = "unipulse_ui_user";

function readCachedUiUser(): AuthUser | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const raw = window.sessionStorage.getItem(UI_USER_CACHE_KEY);
    return raw ? (JSON.parse(raw) as AuthUser) : undefined;
  } catch {
    return undefined;
  }
}

function writeCachedUiUser(user: AuthUser | null): void {
  if (typeof window === "undefined") return;
  try {
    if (user) {
      window.sessionStorage.setItem(UI_USER_CACHE_KEY, JSON.stringify(user));
    } else {
      window.sessionStorage.removeItem(UI_USER_CACHE_KEY);
    }
  } catch {
    // Ignore storage access errors in restricted environments
  }
}

interface AuthContextValue {
  user: AuthUser | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  isSessionVerified: boolean;
  hasAnyRole: (roles: UserRole[]) => boolean;
  setUser: (user: AuthUser | null) => void;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [verified, setVerified] = useState(false);

  const { data: user = null, isLoading } = useQuery<AuthUser | null>({
    queryKey: ["auth", "me"],
    queryFn: async () => {
      try {
        const me = await fetchCurrentUser();
        writeCachedUiUser(me);
        setVerified(true);
        return me;
      } catch {
        writeCachedUiUser(null);
        setVerified(false);
        return null;
      }
    },
    initialData: () => readCachedUiUser(),
    initialDataUpdatedAt: 0,
    retry: false,
    staleTime: 5 * 60 * 1000,
  });

  useEffect(() => {
    const onExpired = () => {
      writeCachedUiUser(null);
      setVerified(false);
      queryClient.setQueryData(["auth", "me"], null);
      queryClient.clear();
    };
    window.addEventListener("unipulse:session-expired", onExpired);
    return () => window.removeEventListener("unipulse:session-expired", onExpired);
  }, [queryClient]);

  const setUser = (nextUser: AuthUser | null) => {
    writeCachedUiUser(nextUser);
    setVerified(Boolean(nextUser));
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
      writeCachedUiUser(null);
      setVerified(false);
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
        isSessionVerified: verified && Boolean(user),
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

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
