import { apiClient, getCookie } from "@/services/api";
import type { AuthUser } from "@/types/auth";

export async function ensureCsrfCookie(): Promise<void> {
  if (getCookie("csrftoken")) {
    return;
  }
  await apiClient.get("/auth/csrf/");
}

export async function loginWithSession(payload: {
  identifier: string;
  password: string;
}): Promise<AuthUser> {
  await ensureCsrfCookie();
  const { data } = await apiClient.post<AuthUser>("/auth/login/", payload);
  return data;
}

export async function logoutSession(): Promise<void> {
  await apiClient.post("/auth/logout/");
}

export async function fetchCurrentUser(): Promise<AuthUser> {
  const { data } = await apiClient.get<AuthUser>("/auth/me/");
  return data;
}
