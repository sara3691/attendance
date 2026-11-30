import { expect, test } from "@playwright/test";

test.describe("UniPulse ERP End-to-End & Responsiveness", () => {
  test("admin can sign in, view live dashboard, navigate key workflows, and sign out", async ({
    page,
    isMobile,
  }) => {
    await page.goto("/login");

    await expect(page.getByText("University ERP Sign In")).toBeVisible();
    await page.getByLabel("Username or Email").fill("e2eadmin");
    await page.getByLabel("Password").fill("StrongPassword!123");
    await page.getByRole("button", { name: "Sign In" }).click();

    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByText("University Administration Dashboard")).toBeVisible();
    await expect(page.getByText("Total Students")).toBeVisible();

    // Verify no horizontal overflow on desktop or mobile viewport
    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    );
    expect(hasHorizontalOverflow).toBe(false);

    if (isMobile) {
      await page.getByRole("button", { name: "Open navigation menu" }).click();
      await page.getByRole("link", { name: "Students & Enrollments" }).click();
    } else {
      await page.getByRole("link", { name: "Students & Enrollments" }).click();
    }
    await expect(page).toHaveURL(/\/students/);
    await expect(page.getByText("Student Roster")).toBeVisible();

    // Navigate to Excel Import Wizard
    await page.getByRole("link", { name: /Excel Import Wizard/i }).click();
    await expect(page).toHaveURL(/\/students\/import/);
    await expect(page.getByText("Excel Student Import Wizard")).toBeVisible();

    // Sign out
    if (isMobile) {
      await page.getByRole("button", { name: "Open navigation menu" }).click();
    }
    await page.getByRole("button", { name: "Sign Out" }).click();
    await expect(page).toHaveURL(/\/login/);
  });

  test("teaching staff sees staff dashboard and cannot access admin users page", async ({
    page,
    isMobile,
  }) => {
    await page.goto("/login");
    await page.getByLabel("Username or Email").fill("e2estaff");
    await page.getByLabel("Password").fill("StrongPassword!123");
    await page.getByRole("button", { name: "Sign In" }).click();

    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByText(/Teaching Staff Workspace/i)).toBeVisible();

    if (isMobile) {
      await page.getByRole("button", { name: "Open navigation menu" }).click();
    }
    await expect(page.getByRole("link", { name: "Users & Roles" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Audit Logs" })).toHaveCount(0);
  });
});
