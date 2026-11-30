import type { FastifyRequest } from "fastify";

export interface PaginationParams {
  page: number;
  pageSize: number;
  skip: number;
  take: number;
}

export function parsePagination(request: FastifyRequest): PaginationParams {
  const q = request.query as Record<string, string | undefined>;
  const rawPage = Number(q.page || 1);
  const rawSize = Number(q.page_size || 25);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const pageSize =
    Number.isFinite(rawSize) && rawSize >= 1 ? Math.min(200, Math.floor(rawSize)) : 25;
  return {
    page,
    pageSize,
    skip: (page - 1) * pageSize,
    take: pageSize,
  };
}

export function buildPaginatedResponse<T>(opts: {
  count: number;
  results: T[];
  page: number;
  pageSize: number;
  request: FastifyRequest;
}) {
  const { count, results, page, pageSize, request } = opts;
  const totalPages = Math.max(1, Math.ceil(count / pageSize));
  const basePath = request.url.split("?")[0] || "/";
  const makeUrl = (targetPage: number) => `${basePath}?page=${targetPage}&page_size=${pageSize}`;

  return {
    count,
    next: page < totalPages ? makeUrl(page + 1) : null,
    previous: page > 1 ? makeUrl(page - 1) : null,
    results,
  };
}
