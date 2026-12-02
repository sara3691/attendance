import { apiClient } from "@/services/api";
import type {
  AcademicYear,
  ClassSection,
  Course,
  Department,
  PaginatedResponse,
  Semester,
  University,
} from "@/types/academics";

export async function listUniversities() {
  const { data } = await apiClient.get<PaginatedResponse<University>>("/universities/", {
    params: { page_size: 200 },
  });
  return data.results;
}

export async function createUniversity(payload: {
  name: string;
  code: string;
  timezone?: string;
  contact_email?: string;
}) {
  const { data } = await apiClient.post<University>("/universities/", payload);
  return data;
}

export async function listDepartments() {
  const { data } = await apiClient.get<PaginatedResponse<Department>>("/departments/", {
    params: { page_size: 200 },
  });
  return data.results;
}

export async function createDepartment(payload: {
  university: string;
  name: string;
  code: string;
}) {
  const { data } = await apiClient.post<Department>("/departments/", payload);
  return data;
}

export async function listCourses() {
  const { data } = await apiClient.get<PaginatedResponse<Course>>("/courses/", {
    params: { page_size: 200 },
  });
  return data.results;
}

export async function createCourse(payload: {
  department: string;
  name: string;
  code: string;
  duration_years: number;
}) {
  const { data } = await apiClient.post<Course>("/courses/", payload);
  return data;
}

export async function listAcademicYears() {
  const { data } = await apiClient.get<PaginatedResponse<AcademicYear>>("/academic-years/", {
    params: { page_size: 200 },
  });
  return data.results;
}

export async function createAcademicYear(payload: {
  university: string;
  name: string;
  start_date: string;
  end_date: string;
  is_current: boolean;
}) {
  const { data } = await apiClient.post<AcademicYear>("/academic-years/", payload);
  return data;
}

export async function listSemesters() {
  const { data } = await apiClient.get<PaginatedResponse<Semester>>("/semesters/", {
    params: { page_size: 200 },
  });
  return data.results;
}

export async function createSemester(payload: {
  academic_year: string;
  name: string;
  number: number;
  start_date: string;
  end_date: string;
  is_current: boolean;
}) {
  const { data } = await apiClient.post<Semester>("/semesters/", payload);
  return data;
}

export async function listClassSections() {
  const { data } = await apiClient.get<PaginatedResponse<ClassSection>>("/classes/", {
    params: { page_size: 200 },
  });
  return data.results;
}

export async function createClassSection(payload: {
  course: string;
  semester: string;
  name: string;
  room_code?: string;
}) {
  const { data } = await apiClient.post<ClassSection>("/classes/", payload);
  return data;
}
