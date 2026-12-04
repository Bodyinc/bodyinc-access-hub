import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { assertAdmin } from "@/lib/admin-guard";

const MAX_RANGE_MS = 400 * 24 * 60 * 60 * 1000;
const ROW_CAP = 2000;
const IN_CHUNK = 80;

const inputSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
});

export type ReportMedicine = {
  name: string;
  directions: string | null;
};

export type ConsultationReportVisit = {
  id: string;
  completedAt: string;
  patientId: string | null;
  patientName: string;
  patientEmail: string | null;
  providerId: string | null;
  providerName: string;
  medicines: ReportMedicine[];
};

export type ConsultationReportProvider = {
  id: string;
  name: string;
  email: string | null;
  isActive: boolean;
};

export type ConsultationReport = {
  visits: ConsultationReportVisit[];
  providers: ConsultationReportProvider[];
  truncated: boolean;
};

type ConsultRow = {
  id: string;
  user_id: string;
  subscription_id: string;
  started_at: string;
  ended_at: string | null;
};

type RequestRow = {
  id: string;
  user_id: string | null;
  subscription_id: string | null;
  provider_id: string | null;
  created_at: string;
  medicine_name: string | null;
  order_group_id: string | null;
};

type EventRow = {
  id: string;
  request_id: string;
  created_by: string | null;
  actor_role: string;
  note: string | null;
  created_at: string;
};

type RxRow = {
  request_id: string;
  medicine_name: string;
  directions: string | null;
  status: string;
  created_at: string;
};

type ProfileRow = {
  id: string;
  full_name: string | null;
  email: string | null;
};

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function unique(ids: Array<string | null | undefined>): string[] {
  return [...new Set(ids.filter((id): id is string => Boolean(id)))];
}

function isCompletionNote(note: string | null): boolean {
  return /consultation (completed|ended)/i.test(note ?? "");
}

function isMissingEndedAt(error: { message?: string; code?: string }) {
  const message = error.message ?? "";
  return error.code === "42703" || /ended_at/i.test(message);
}

function isMissingConsultTable(error: { message?: string; code?: string }) {
  const message = error.message ?? "";
  if (/column|ended_at/i.test(message)) return false;
  if (error.code === "42P01") return true;
  return (
    /patient_consultations/i.test(message) && /does not exist|schema cache|could not find/i.test(message)
  );
}

function medicineName(value: unknown): string | null {
  if (!value) return null;
  if (Array.isArray(value)) {
    const first = value[0] as { name?: string } | undefined;
    return first?.name?.trim() || null;
  }
  const name = (value as { name?: string }).name;
  return name?.trim() || null;
}

function displayName(profile: ProfileRow | undefined, fallback: string): string {
  const name = profile?.full_name?.trim();
  if (name) return name;
  const email = profile?.email?.trim();
  if (email) return email;
  return fallback;
}

async function selectIn<T>(
  ids: string[],
  run: (batch: string[]) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (const batch of chunks(unique(ids), IN_CHUNK)) {
    const { data, error } = await run(batch);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
  }
  return rows;
}

function providerIdFor(requests: RequestRow[], events: EventRow[]): string | null {
  const completion = events
    .filter((event) => isCompletionNote(event.note))
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const byProvider = completion.find((event) => event.actor_role === "provider" && event.created_by);
  if (byProvider?.created_by) return byProvider.created_by;
  const eventRequestIds = new Set(completion.map((event) => event.request_id));
  const fromEventRequest = requests.find(
    (request) => eventRequestIds.has(request.id) && request.provider_id,
  );
  if (fromEventRequest?.provider_id) return fromEventRequest.provider_id;
  const assigned = [...requests]
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .find((request) => request.provider_id);
  return assigned?.provider_id ?? null;
}

async function loadProviderRoster(supabaseAdmin: {
  from: (table: string) => any;
}): Promise<ConsultationReportProvider[]> {
  const { data, error } = await supabaseAdmin
    .from("provider_directory")
    .select("id, full_name, email, is_active");
  if (error) throw new Error(error.message);
  return (
    (data ?? []) as Array<{
      id: string;
      full_name: string | null;
      email: string | null;
      is_active: boolean | null;
    }>
  )
    .map((row) => ({
      id: row.id,
      name: row.full_name?.trim() || row.email?.trim() || "Provider",
      email: row.email ?? null,
      isActive: Boolean(row.is_active),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function medicinesFor(requests: RequestRow[], prescriptions: RxRow[]): ReportMedicine[] {
  const requestIds = new Set(requests.map((request) => request.id));
  const seen = new Set<string>();
  const fromPrescriptions = prescriptions.flatMap((rx) => {
    if (!requestIds.has(rx.request_id) || rx.status === "voided") return [];
    const name = rx.medicine_name?.trim();
    if (!name) return [];
    const key = name.toLowerCase();
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ name, directions: rx.directions?.trim() || null }];
  });
  if (fromPrescriptions.length > 0) return fromPrescriptions;

  return requests.flatMap((request) => {
    const name = request.medicine_name?.trim();
    if (!name) return [];
    const key = name.toLowerCase();
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ name, directions: null }];
  });
}

export const getConsultationReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((raw: unknown) => inputSchema.parse(raw ?? {}))
  .handler(async ({ data, context }): Promise<ConsultationReport> => {
    await assertAdmin(context);
    const from = new Date(data.from);
    const to = new Date(data.to);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) {
      throw new Error("Choose a valid date range.");
    }
    if (to.getTime() - from.getTime() > MAX_RANGE_MS) {
      throw new Error("Choose a range of 400 days or less.");
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let truncated = false;
    let consults: ConsultRow[] = [];
    // Empty when the consultations table itself is missing. Without ended_at, completion
    // dates come from the "Consultation completed" order events instead.
    let consultColumns = "id, user_id, subscription_id, started_at, ended_at";

    const consultQuery = await supabaseAdmin
      .from("patient_consultations")
      .select("id, user_id, subscription_id, started_at, ended_at")
      .not("ended_at", "is", null)
      .gte("ended_at", from.toISOString())
      .lt("ended_at", to.toISOString())
      .order("ended_at", { ascending: false })
      .limit(ROW_CAP);

    if (consultQuery.error) {
      if (isMissingEndedAt(consultQuery.error)) {
        consultColumns = "id, user_id, subscription_id, started_at";
      } else if (isMissingConsultTable(consultQuery.error)) {
        consultColumns = "";
      } else {
        throw new Error(consultQuery.error.message);
      }
    } else {
      consults = (consultQuery.data ?? []) as unknown as ConsultRow[];
      if (consults.length >= ROW_CAP) truncated = true;
    }

    const eventQuery = await supabaseAdmin
      .from("medication_request_events")
      .select("id, request_id, created_by, actor_role, note, created_at")
      .gte("created_at", from.toISOString())
      .lt("created_at", to.toISOString())
      .ilike("note", "%consultation completed%")
      .order("created_at", { ascending: false })
      .limit(ROW_CAP);

    if (eventQuery.error) throw new Error(eventQuery.error.message);
    const rangedEvents = ((eventQuery.data ?? []) as EventRow[]).filter((event) =>
      isCompletionNote(event.note),
    );
    if ((eventQuery.data ?? []).length >= ROW_CAP) truncated = true;

    const providerRoster = await loadProviderRoster(supabaseAdmin);

    if (consults.length === 0 && rangedEvents.length === 0) {
      return { visits: [], providers: providerRoster, truncated };
    }

    const requestsFromEvents = await selectIn(rangedEvents.map((event) => event.request_id), (ids) =>
      supabaseAdmin
        .from("medication_requests")
        .select("id, user_id, subscription_id, provider_id, order_group_id, created_at, medicines(name)")
        .in("id", ids),
    );

    const subscriptionIds = unique([
      ...consults.map((row) => row.subscription_id),
      ...requestsFromEvents.map((row) => (row as { subscription_id?: string | null }).subscription_id),
    ]);

    const requestsFromSubs = await selectIn(subscriptionIds, (ids) =>
      supabaseAdmin
        .from("medication_requests")
        .select("id, user_id, subscription_id, provider_id, order_group_id, created_at, medicines(name)")
        .in("subscription_id", ids),
    );

    const requestById = new Map<string, RequestRow>();
    for (const raw of [...requestsFromEvents, ...requestsFromSubs]) {
      const row = raw as {
        id: string;
        user_id: string | null;
        subscription_id: string | null;
        provider_id: string | null;
        created_at: string;
        order_group_id?: string | null;
        medicines: unknown;
      };
      requestById.set(row.id, {
        id: row.id,
        user_id: row.user_id,
        subscription_id: row.subscription_id,
        provider_id: row.provider_id,
        created_at: row.created_at,
        medicine_name: medicineName(row.medicines),
        order_group_id: row.order_group_id ?? null,
      });
    }

    const groupIds = unique([...requestById.values()].map((row) => row.order_group_id));
    const siblings = await selectIn(groupIds, (ids) =>
      supabaseAdmin
        .from("medication_requests")
        .select("id, user_id, subscription_id, provider_id, order_group_id, created_at, medicines(name)")
        .in("order_group_id", ids),
    );
    for (const raw of siblings) {
      const row = raw as {
        id: string;
        user_id: string | null;
        subscription_id: string | null;
        provider_id: string | null;
        created_at: string;
        order_group_id?: string | null;
        medicines: unknown;
      };
      if (requestById.has(row.id)) continue;
      requestById.set(row.id, {
        id: row.id,
        user_id: row.user_id,
        subscription_id: row.subscription_id,
        provider_id: row.provider_id,
        created_at: row.created_at,
        medicine_name: medicineName(row.medicines),
        order_group_id: row.order_group_id ?? null,
      });
    }

    const withGroup = (seed: RequestRow[]) => {
      const groups = new Set(seed.map((row) => row.order_group_id).filter((id): id is string => Boolean(id)));
      if (groups.size === 0) return seed;
      const merged = new Map(seed.map((row) => [row.id, row]));
      for (const row of requestById.values()) {
        if (row.order_group_id && groups.has(row.order_group_id)) merged.set(row.id, row);
      }
      return [...merged.values()];
    };

    const knownSubs = new Set(consults.map((row) => row.subscription_id));
    const extraConsults = consultColumns
      ? await selectIn(subscriptionIds.filter((id) => !knownSubs.has(id)), (ids) =>
          supabaseAdmin.from("patient_consultations").select(consultColumns).in("subscription_id", ids),
        )
      : [];

    const consultBySub = new Map<string, ConsultRow>();
    for (const raw of [...consults, ...extraConsults]) {
      const row = raw as ConsultRow;
      consultBySub.set(row.subscription_id, {
        id: row.id,
        user_id: row.user_id,
        subscription_id: row.subscription_id,
        started_at: row.started_at,
        ended_at: row.ended_at ?? null,
      });
    }

    const attributionEvents = await selectIn(
      [...requestById.keys()],
      (ids) =>
        supabaseAdmin
          .from("medication_request_events")
          .select("id, request_id, created_by, actor_role, note, created_at")
          .in("request_id", ids)
          .ilike("note", "%consultation completed%"),
    );
    const eventsByRequest = new Map<string, EventRow[]>();
    for (const event of [...rangedEvents, ...(attributionEvents as EventRow[])]) {
      if (!isCompletionNote(event.note)) continue;
      const list = eventsByRequest.get(event.request_id) ?? [];
      if (!list.some((existing) => existing.id === event.id)) list.push(event);
      eventsByRequest.set(event.request_id, list);
    }

    const requestsForSub = (subscriptionId: string | null) =>
      subscriptionId
        ? [...requestById.values()].filter((request) => request.subscription_id === subscriptionId)
        : [];

    const eventsForRequests = (requests: RequestRow[]) =>
      requests.flatMap((request) => eventsByRequest.get(request.id) ?? []);

    type Draft = {
      id: string;
      completedAt: string;
      patientId: string | null;
      requestIds: string[];
      requests: RequestRow[];
      providerId: string | null;
    };

    const drafts = new Map<string, Draft>();

    for (const consult of consults) {
      if (!consult.ended_at) continue;
      const requests = withGroup(requestsForSub(consult.subscription_id));
      drafts.set(consult.id, {
        id: consult.id,
        completedAt: consult.ended_at,
        patientId: consult.user_id,
        requestIds: requests.map((request) => request.id),
        requests,
        providerId: providerIdFor(requests, eventsForRequests(requests)),
      });
    }

    for (const event of rangedEvents) {
      const request = requestById.get(event.request_id);
      if (!request) continue;
      const consult = request.subscription_id ? consultBySub.get(request.subscription_id) : undefined;
      if (consult?.ended_at) continue;
      const key = consult?.id ?? request.order_group_id ?? `request:${request.id}`;
      if (drafts.has(key)) continue;
      const requests = withGroup(consult ? requestsForSub(consult.subscription_id) : [request]);
      drafts.set(key, {
        id: key,
        completedAt: event.created_at,
        patientId: consult?.user_id ?? request.user_id,
        requestIds: requests.map((item) => item.id),
        requests,
        providerId: providerIdFor(requests, eventsForRequests(requests)),
      });
    }

    const prescriptions = await selectIn(
      [...drafts.values()].flatMap((draft) => draft.requestIds),
      (ids) =>
        supabaseAdmin
          .from("prescriptions")
          .select("request_id, medicine_name, directions, status, created_at")
          .in("request_id", ids)
          .neq("status", "voided")
          .limit(1000),
    );

    const rxByRequest = new Map<string, RxRow[]>();
    for (const rx of prescriptions as RxRow[]) {
      const list = rxByRequest.get(rx.request_id) ?? [];
      list.push(rx);
      rxByRequest.set(rx.request_id, list);
    }

    const profileIds = unique([
      ...[...drafts.values()].map((draft) => draft.patientId),
      ...[...drafts.values()].map((draft) => draft.providerId),
    ]);
    const profiles = await selectIn(profileIds, (ids) =>
      supabaseAdmin.from("profiles").select("id, full_name, email").in("id", ids),
    );
    const profileById = new Map((profiles as ProfileRow[]).map((profile) => [profile.id, profile]));

    const visits: ConsultationReportVisit[] = [...drafts.values()]
      .map((draft) => {
        const patient = draft.patientId ? profileById.get(draft.patientId) : undefined;
        const provider = draft.providerId ? profileById.get(draft.providerId) : undefined;
        const rxs = draft.requestIds.flatMap((id) => rxByRequest.get(id) ?? []);
        return {
          id: draft.id,
          completedAt: draft.completedAt,
          patientId: draft.patientId,
          patientName: displayName(patient, "Unknown patient"),
          patientEmail: patient?.email ?? null,
          providerId: draft.providerId,
          providerName: draft.providerId ? displayName(provider, "Unknown provider") : "Unassigned",
          medicines: medicinesFor(draft.requests, rxs),
        };
      })
      .sort((a, b) => b.completedAt.localeCompare(a.completedAt));

    return { visits, providers: providerRoster, truncated };
  });
