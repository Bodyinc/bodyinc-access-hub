import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Fragment, useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { RefreshButton } from "@/components/admin/refresh-button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  adminBtnSecondary,
  adminInput,
  adminPageSubtitle,
  adminPageTitle,
} from "@/lib/admin-ui";
import { formatDateTime } from "@/lib/format";
import {
  getConsultationReport,
  type ConsultationReportProvider,
  type ConsultationReportVisit,
} from "@/lib/reports.functions";
import { toastError } from "@/lib/toast-message";

export const Route = createFileRoute("/_authenticated/admin/reports/")({
  head: () => ({
    meta: [
      { title: "Reports · Body Inc Admin" },
      {
        name: "description",
        content: "Completed consultations by provider, patient, and prescribed medicine.",
      },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: AdminReportsPage,
});

function toDateInputValue(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseDateInput(value: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, (month ?? 1) - 1, day ?? 1);
}

function shiftDays(value: string, days: number): string {
  const date = parseDateInput(value);
  date.setDate(date.getDate() + days);
  return toDateInputValue(date);
}

type ProviderSummary = {
  providerId: string | null;
  providerName: string;
  count: number;
  isActive: boolean;
};

function summarizeProviders(
  visits: ConsultationReportVisit[],
  roster: ConsultationReportProvider[],
): ProviderSummary[] {
  const counts = new Map<string, { name: string; count: number }>();
  for (const visit of visits) {
    const key = visit.providerId ?? "unassigned";
    const current = counts.get(key) ?? { name: visit.providerName, count: 0 };
    current.count += 1;
    counts.set(key, current);
  }

  const rows: ProviderSummary[] = roster
    .filter((provider) => provider.isActive || (counts.get(provider.id)?.count ?? 0) > 0)
    .map((provider) => ({
      providerId: provider.id,
      providerName: provider.name,
      count: counts.get(provider.id)?.count ?? 0,
      isActive: provider.isActive,
    }));

  const known = new Set(rows.map((row) => row.providerId));
  for (const [key, value] of counts) {
    if (key === "unassigned" || known.has(key)) continue;
    rows.push({
      providerId: key,
      providerName: value.name,
      count: value.count,
      isActive: true,
    });
  }
  if ((counts.get("unassigned")?.count ?? 0) > 0) {
    rows.push({
      providerId: null,
      providerName: "Unassigned",
      count: counts.get("unassigned")?.count ?? 0,
      isActive: true,
    });
  }

  return rows.sort((a, b) => b.count - a.count || a.providerName.localeCompare(b.providerName));
}

function providerKey(providerId: string | null): string {
  return providerId ?? "unassigned";
}

function AdminReportsPage() {
  const report = useServerFn(getConsultationReport);
  const today = toDateInputValue(new Date());
  const [from, setFrom] = useState(() =>
    toDateInputValue(new Date(new Date().getFullYear(), new Date().getMonth(), 1)),
  );
  const [to, setTo] = useState(today);
  const [openProvider, setOpenProvider] = useState<string | null>(null);

  const bounds = useMemo(() => {
    let start = parseDateInput(from);
    let end = parseDateInput(to);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
    if (start > end) [start, end] = [end, start];
    start.setHours(0, 0, 0, 0);
    end.setHours(0, 0, 0, 0);
    end.setDate(end.getDate() + 1);
    return { from: start.toISOString(), to: end.toISOString() };
  }, [from, to]);

  const q = useQuery({
    queryKey: ["admin-consultation-report", bounds?.from ?? "", bounds?.to ?? ""],
    queryFn: () => report({ data: bounds! }),
    enabled: Boolean(bounds),
  });

  const visits = q.data?.visits ?? [];
  const providers = useMemo(
    () => summarizeProviders(visits, q.data?.providers ?? []),
    [visits, q.data?.providers],
  );
  const patientCount = useMemo(() => {
    const ids = new Set(visits.map((visit) => visit.patientId ?? visit.patientName));
    return ids.size;
  }, [visits]);
  const providersWithVisits = providers.filter((provider) => provider.count > 0).length;

  function toggleProvider(key: string) {
    setOpenProvider((current) => (current === key ? null : key));
  }

  return (
    <div className="admin-page-shell !max-w-none space-y-5 font-['DM_Sans',sans-serif] sm:space-y-6">
      <div className="admin-page-header">
        <div className="min-w-0 space-y-2 sm:space-y-4">
          <h2 className={adminPageTitle}>Reports</h2>
          <p className={adminPageSubtitle}>
            Completed consultations for the dates you choose. Open a provider to see the patients
            consulted and the medicines prescribed.
          </p>
        </div>
        <RefreshButton onClick={() => q.refetch()} loading={q.isFetching} />
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
        <label className="flex flex-col gap-1.5 text-[13px] font-medium text-[#3B4759]">
          From
          <input
            type="date"
            value={from}
            onChange={(event) => setFrom(event.target.value)}
            className={`${adminInput} w-full sm:w-[180px]`}
          />
        </label>
        <label className="flex flex-col gap-1.5 text-[13px] font-medium text-[#3B4759]">
          To
          <input
            type="date"
            value={to}
            onChange={(event) => setTo(event.target.value)}
            className={`${adminInput} w-full sm:w-[180px]`}
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={adminBtnSecondary}
            onClick={() => {
              setFrom(today);
              setTo(today);
            }}
          >
            Today
          </button>
          <button
            type="button"
            className={adminBtnSecondary}
            onClick={() => {
              setFrom(shiftDays(today, -6));
              setTo(today);
            }}
          >
            Last 7 days
          </button>
          <button
            type="button"
            className={adminBtnSecondary}
            onClick={() => {
              setFrom(toDateInputValue(new Date(new Date().getFullYear(), new Date().getMonth(), 1)));
              setTo(today);
            }}
          >
            This month
          </button>
        </div>
      </div>

      {q.isLoading ? (
        <p className="text-[15px] text-[#3B4759]/80">Loading report…</p>
      ) : q.error ? (
        <p className="text-[15px] text-[#8F4A33]">{toastError(q.error)}</p>
      ) : (
        <>
          {q.data?.truncated ? (
            <p className="rounded-[8px] border border-[#E7CFC3] bg-[#FBF1EC] px-4 py-3 text-[14px] text-[#8F4A33]">
              This range has more completed consultations than the report can list. Narrow the dates
              to see every visit.
            </p>
          ) : null}

          <div className="flex flex-wrap gap-3 text-[14px] text-[#3B4759]">
            <span className="rounded-full bg-[#F2F7F6] px-3 py-1.5 font-medium">
              {visits.length} consultation{visits.length === 1 ? "" : "s"}
            </span>
            <span className="rounded-full bg-[#F2F7F6] px-3 py-1.5 font-medium">
              {providersWithVisits} provider{providersWithVisits === 1 ? "" : "s"}
            </span>
            <span className="rounded-full bg-[#F2F7F6] px-3 py-1.5 font-medium">
              {patientCount} patient{patientCount === 1 ? "" : "s"}
            </span>
          </div>

          <section className="space-y-3">
            <h3 className="text-[20px] font-semibold text-[#3B4759]">
              How many consultations each provider completed
            </h3>
            {providers.length === 0 ? (
              <p className="text-[15px] text-[#3B4759]/70">No providers to show.</p>
            ) : (
              <div className="overflow-hidden rounded-xl border border-[#D5DEDD]">
                <Table>
                  <TableHeader className="bg-[#F8FBFA]">
                    <TableRow>
                      <TableHead className="h-11 text-[13px] font-semibold text-[#3B4759]">Provider</TableHead>
                      <TableHead className="h-11 text-right text-[13px] font-semibold text-[#3B4759]">
                        Completed
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {providers.map((provider) => {
                      const key = providerKey(provider.providerId);
                      const open = openProvider === key;
                      const providerVisits = visits
                        .filter((visit) => providerKey(visit.providerId) === key)
                        .sort((a, b) => b.completedAt.localeCompare(a.completedAt));
                      return (
                        <Fragment key={key}>
                          <TableRow className={open ? "bg-[#F2F7F6]" : undefined}>
                            <TableCell className="text-[14px] font-medium text-[#152A51]">
                              <button
                                type="button"
                                aria-expanded={open}
                                onClick={() => toggleProvider(key)}
                                className="flex items-center gap-2 text-left"
                              >
                                <ChevronDown
                                  className={`h-4 w-4 shrink-0 text-[#3B4759] transition-transform ${
                                    open ? "rotate-0" : "-rotate-90"
                                  }`}
                                />
                                <span className="hover:underline">{provider.providerName}</span>
                                {!provider.isActive && provider.providerId ? (
                                  <span className="text-[12px] font-semibold text-[#3B4759]/60">
                                    Inactive
                                  </span>
                                ) : null}
                              </button>
                            </TableCell>
                            <TableCell className="text-right text-[14px] font-semibold text-[#3B4759]">
                              <button type="button" onClick={() => toggleProvider(key)} className="w-full text-right">
                                {provider.count}
                              </button>
                            </TableCell>
                          </TableRow>
                          {open ? (
                            <TableRow>
                              <TableCell colSpan={2} className="bg-[#F8FBFA] p-3 sm:p-4">
                                {providerVisits.length === 0 ? (
                                  <p className="text-[14px] text-[#3B4759]/70">
                                    No completed consultations in this period.
                                  </p>
                                ) : (
                                  <div className="overflow-hidden rounded-lg border border-[#D5DEDD] bg-white">
                                    <Table>
                                      <TableHeader className="bg-white">
                                        <TableRow>
                                          <TableHead className="h-10 text-[13px] font-semibold text-[#3B4759]">
                                            Completed
                                          </TableHead>
                                          <TableHead className="h-10 text-[13px] font-semibold text-[#3B4759]">
                                            Patient
                                          </TableHead>
                                          <TableHead className="h-10 text-[13px] font-semibold text-[#3B4759]">
                                            Medicines prescribed
                                          </TableHead>
                                        </TableRow>
                                      </TableHeader>
                                      <TableBody>
                                        {providerVisits.map((visit) => (
                                          <TableRow key={visit.id}>
                                            <TableCell className="whitespace-nowrap text-[14px] text-[#3B4759]">
                                              {formatDateTime(visit.completedAt)}
                                            </TableCell>
                                            <TableCell className="text-[14px]">
                                              {visit.patientId ? (
                                                <Link
                                                  to="/admin/patients/$patientId"
                                                  params={{ patientId: visit.patientId }}
                                                  className="font-medium text-[#152A51] hover:underline"
                                                >
                                                  {visit.patientName}
                                                </Link>
                                              ) : (
                                                <span className="font-medium text-[#152A51]">
                                                  {visit.patientName}
                                                </span>
                                              )}
                                              {visit.patientEmail ? (
                                                <span className="mt-0.5 block text-[13px] text-[#3B4759]/70">
                                                  {visit.patientEmail}
                                                </span>
                                              ) : null}
                                            </TableCell>
                                            <TableCell className="text-[14px] text-[#3B4759]">
                                              {visit.medicines.length === 0 ? (
                                                <span className="text-[#3B4759]/60">None recorded</span>
                                              ) : (
                                                <ul className="space-y-1">
                                                  {visit.medicines.map((medicine) => (
                                                    <li key={`${visit.id}-${medicine.name}`}>
                                                      <span className="font-medium text-[#152A51]">
                                                        {medicine.name}
                                                      </span>
                                                      {medicine.directions ? (
                                                        <span className="block text-[13px] text-[#3B4759]/70">
                                                          {medicine.directions}
                                                        </span>
                                                      ) : null}
                                                    </li>
                                                  ))}
                                                </ul>
                                              )}
                                            </TableCell>
                                          </TableRow>
                                        ))}
                                      </TableBody>
                                    </Table>
                                  </div>
                                )}
                              </TableCell>
                            </TableRow>
                          ) : null}
                        </Fragment>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
            {providers.length > 0 ? (
              <p className="text-[13px] text-[#3B4759]/70">
                Press a provider to see the patients consulted and the medicines prescribed.
              </p>
            ) : null}
          </section>
        </>
      )}
    </div>
  );
}
