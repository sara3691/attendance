import axios, { AxiosError } from "axios";
import type { ApiErrorResponse } from "@/types/auth";

const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL || "/api/v1";

export function getCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie
    .split("; ")
    .find((row) => row.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.split("=")[1]) : null;
}

export const apiClient = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
  headers: {
    "Content-Type": "application/json",
  },
});

apiClient.interceptors.request.use((config) => {
  const method = (config.method || "get").toLowerCase();
  if (["post", "put", "patch", "delete"].includes(method)) {
    const csrfToken = getCookie("csrftoken");
    if (csrfToken) {
      config.headers["X-CSRFToken"] = csrfToken;
    }
  }
  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    if (axios.isAxiosError(error)) {
      const data = error.response?.data;
      if (
        typeof Blob !== "undefined" &&
        data instanceof Blob &&
        data.type.toLowerCase().includes("json")
      ) {
        try {
          const text = await data.text();
          error.response!.data = JSON.parse(text);
        } catch {
          // keep original blob if malformed
        }
      }
      if (error.response?.status === 401 && typeof window !== "undefined") {
        const reqUrl = error.config?.url || "";
        if (!reqUrl.includes("/auth/login/") && !reqUrl.includes("/auth/me/")) {
          window.dispatchEvent(new CustomEvent("unipulse:session-expired"));
        }
      }
    }
    return Promise.reject(error);
  }
);

export function extractApiErrorMessage(err: unknown): string {
  if (axios.isAxiosError(err)) {
    const axiosErr = err as AxiosError<ApiErrorResponse>;
    if (axiosErr.response?.data?.error?.message) {
      return axiosErr.response.data.error.message;
    }
    if (axiosErr.message) return axiosErr.message;
  }
  if (err instanceof Error) return err.message;
  return "An unexpected error occurred.";
}
