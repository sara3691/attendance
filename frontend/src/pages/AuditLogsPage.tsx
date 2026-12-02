import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PaginationBar } from "@/components/ui/pagination";
import { Select } from "@/components/ui/select";
import { listAuditLogsPaginated } from "@/features/reports/reportsApi";

export function AuditLogsPage() {
  const [actionFilter, setActionFilter] = useState("");
  const [entityFilter, setEntityFilter] = useState("");
  const [page, setPage] = useState(1);

  const logs = useQuery({
    queryKey: ["audit-logs", actionFilter, entityFilter, page],
    queryFn: () =>
      listAuditLogsPaginated({
        action: actionFilter || undefined,
        entity_type: entityFilter || undefined,
        page,
        page_size: 25,
      }),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Audit Logs</h1>
        <p className="text-sm text-muted-foreground">
          Immutable trail of sensitive operations, attendance corrections, rule changes, imports, and exports.
        </p>
      </div>

      <Card>
        <CardHeader className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label>Action</Label>
            <Select
              className="mt-1"
              value={actionFilter}
              onChange={(e) => {
                setActionFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All Actions</option>
              <option value="CREATE">CREATE</option>
              <option value="UPDATE">UPDATE</option>
              <option value="DELETE">DELETE</option>
              <option value="LOGIN">LOGIN</option>
              <option value="LOGOUT">LOGOUT</option>
              <option value="APPROVE">APPROVE</option>
              <option value="REJECT">REJECT</option>
              <option value="CORRECT_ATTENDANCE">CORRECT_ATTENDANCE</option>
              <option value="FINALIZE">FINALIZE</option>
              <option value="RECALCULATE">RECALCULATE</option>
              <option value="IMPORT">IMPORT</option>
              <option value="EXPORT">EXPORT</option>
              <option value="PROMOTE">PROMOTE</option>
            </Select>
          </div>
          <div>
            <Label>Entity Type</Label>
            <Input
              value={entityFilter}
              onChange={(e) => {
                setEntityFilter(e.target.value);
                setPage(1);
              }}
              placeholder="e.g. AttendanceSession, Student"
            />
          </div>
        </CardHeader>
        <CardContent className="space-y-4 overflow-x-auto">
          <table className="w-full text-xs sm:text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="py-2">Timestamp</th>
                <th>Actor</th>
                <th>Action</th>
                <th>Entity</th>
                <th>Reason</th>
                <th>Request ID</th>
              </tr>
            </thead>
            <tbody>
              {(logs.data?.results || []).map((log) => (
                <tr key={log.id} className="border-b">
                  <td className="py-2">{new Date(log.created_at).toLocaleString()}</td>
                  <td>{log.actor_username || "system"}</td>
                  <td className="font-semibold">{log.action}</td>
                  <td>{log.entity_type} ({log.entity_id.slice(0, 8)})</td>
                  <td>{log.reason || "—"}</td>
                  <td className="font-mono text-xs text-muted-foreground">{log.request_id}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <PaginationBar
            page={page}
            pageSize={25}
            totalCount={logs.data?.count ?? 0}
            onPageChange={setPage}
          />
        </CardContent>
      </Card>
    </div>
  );
}
