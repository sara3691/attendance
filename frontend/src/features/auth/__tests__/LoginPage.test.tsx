import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as authApi from "@/features/auth/authApi";
import { AuthProvider } from "@/features/auth/AuthContext";
import { LoginPage } from "@/pages/LoginPage";

function renderLoginPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AuthProvider>
          <LoginPage />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe("LoginPage", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(authApi, "fetchCurrentUser").mockRejectedValue(new Error("Unauthenticated"));
  });

  it("shows validation errors when submitting empty form", async () => {
    const user = userEvent.setup();
    renderLoginPage();

    await user.click(screen.getByRole("button", { name: /sign in/i }));

    expect(await screen.findByText(/username or email is required/i)).toBeInTheDocument();
    expect(await screen.findByText(/password is required/i)).toBeInTheDocument();
  });

  it("submits credentials via session login API", async () => {
    const user = userEvent.setup();
    const loginSpy = vi.spyOn(authApi, "loginWithSession").mockResolvedValue({
      id: "123",
      username: "profsharma",
      email: "staff@university.edu",
      full_name: "Prof. Sharma",
      is_active: true,
      roles: ["TEACHING_STAFF"],
      role_assignments: [],
    });

    renderLoginPage();

    await user.type(screen.getByLabelText(/username or email/i), "profsharma");
    await user.type(screen.getByLabelText(/password/i), "StrongPassword!123");
    await user.click(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => {
      expect(loginSpy).toHaveBeenCalledWith({
        identifier: "profsharma",
        password: "StrongPassword!123",
      });
    });
  });

  it("displays server error alert when login fails", async () => {
    const user = userEvent.setup();
    vi.spyOn(authApi, "loginWithSession").mockRejectedValue(new Error("Invalid credentials."));

    renderLoginPage();

    await user.type(screen.getByLabelText(/username or email/i), "profsharma");
    await user.type(screen.getByLabelText(/password/i), "wrongpass");
    await user.click(screen.getByRole("button", { name: /sign in/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/invalid credentials/i);
  });
});
