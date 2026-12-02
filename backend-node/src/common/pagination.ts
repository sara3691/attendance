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
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.min(100_000, Math.floor(rawPage)) : 1;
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
  const [basePath, rawQuery] = (request.url || "/").split("?");
  const makeUrl = (targetPage: number) => {
    const params = new URLSearchParams(rawQuery || "");
    params.set("page", String(targetPage));
    params.set("page_size", String(pageSize));
    return `${basePath || "/"}?${params.toString()}`;
  };

  return {
    count,
    next: page < totalPages ? makeUrl(page + 1) : null,
    previous: page > 1 ? makeUrl(page - 1) : null,
    results,
  };
}
