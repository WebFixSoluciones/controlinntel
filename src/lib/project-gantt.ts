import { diffInCalendarDays, formatDateEC, getEcuadorDate } from "./date-utils.ts";
import type { ClientProjectTask, Project } from "@/types";

export type GanttTaskStatus = "completed" | "overdue" | "active";

export interface GanttAxisTick {
  date: string;
  label: string;
  leftPercent: number;
}

export interface GanttBarLayout {
  startDate: string;
  endDate: string;
  durationDays: number;
  leftPercent: number;
  widthPercent: number;
  isMilestone: boolean;
}

export interface GanttTaskRow {
  task: ClientProjectTask;
  phaseLabel: string;
  status: GanttTaskStatus;
  bar: GanttBarLayout;
}

export interface GanttTimelineModel {
  rangeStart: string;
  rangeEnd: string;
  totalDays: number;
  todayDate: string;
  todayPercent: number | null;
  projectBar: GanttBarLayout;
  ticks: GanttAxisTick[];
  rows: GanttTaskRow[];
  completedCount: number;
  overdueCount: number;
  progressPercent: number;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SHORT_MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

export function isIsoDate(value?: string | null): value is string {
  return Boolean(value && ISO_DATE_RE.test(value.trim()));
}

export function addCalendarDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + days));
  const yy = String(dt.getUTCFullYear()).padStart(4, "0");
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export function formatShortDayMonth(dateStr?: string | null): string {
  if (!isIsoDate(dateStr)) return "—";
  const [, m, d] = dateStr.split("-");
  const monthLabel = SHORT_MONTHS[Number(m) - 1] || m;
  return `${Number(d)} ${monthLabel}`;
}

export function isTaskCompleted(task: ClientProjectTask, project: Project): boolean {
  const lastColId = project.columns?.[project.columns.length - 1]?.id;
  return (
    (Boolean(lastColId) && task.column === lastColId) ||
    task.column === "terminado" ||
    task.column === "completado" ||
    task.column === "finalizado"
  );
}

export function resolvePhaseLabel(task: ClientProjectTask, project: Project): string {
  const matched = project.columns?.find((col) => col.id === task.column);
  if (matched?.label) return matched.label;
  if (!task.column || task.column.startsWith("col-")) return "Sin fase";
  return task.column.replace(/_/g, " ");
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function computeBarLayout(
  rawStart: string,
  rawEnd: string,
  rangeStart: string,
  totalSpanDays: number
): GanttBarLayout {
  const startDate = rawStart <= rawEnd ? rawStart : rawEnd;
  const endDate = rawEnd >= rawStart ? rawEnd : rawStart;
  const durationDays = Math.max(1, diffInCalendarDays(startDate, endDate) + 1);

  const offsetDays = diffInCalendarDays(rangeStart, startDate);
  const leftPercent = clamp((offsetDays / totalSpanDays) * 100, 0, 96);
  const rawWidth = (durationDays / totalSpanDays) * 100;
  const maxAvailableWidth = Math.max(2, 100 - leftPercent);
  const widthPercent = clamp(rawWidth, Math.min(2.5, maxAvailableWidth), maxAvailableWidth);

  return {
    startDate,
    endDate,
    durationDays,
    leftPercent: Number(leftPercent.toFixed(2)),
    widthPercent: Number(widthPercent.toFixed(2)),
    isMilestone: durationDays === 1,
  };
}

export function buildGanttTimeline(
  project: Project,
  tasks: ClientProjectTask[],
  todayOverride?: string
): GanttTimelineModel {
  const todayDate = isIsoDate(todayOverride) ? todayOverride : getEcuadorDate();

  const projectStart = isIsoDate(project.startDate) ? project.startDate : todayDate;
  const projectEndCandidate = isIsoDate(project.endDate) ? project.endDate : addCalendarDays(projectStart, 14);
  const projectEnd = projectEndCandidate >= projectStart ? projectEndCandidate : projectStart;

  const normalizedTasks = tasks.map((task) => {
    const hasStart = isIsoDate(task.startDate);
    const hasDue = isIsoDate(task.dueDate);
    let start = hasStart ? task.startDate! : hasDue ? task.dueDate! : projectStart;
    let end = hasDue ? task.dueDate! : start;
    if (end < start) {
      start = end;
    }
    return { task, start, end };
  });

  const allDates: string[] = [projectStart, projectEnd];
  for (const item of normalizedTasks) {
    allDates.push(item.start, item.end);
  }
  allDates.sort();

  const minDate = allDates[0] || projectStart;
  const maxDate = allDates[allDates.length - 1] || projectEnd;
  const rawSpan = Math.max(1, diffInCalendarDays(minDate, maxDate) + 1);
  // Subtle visual padding (1 day on longer spans) so bars don't jam against edges
  const padDays = rawSpan >= 10 ? 1 : 0;
  const rangeStart = padDays > 0 ? addCalendarDays(minDate, -padDays) : minDate;
  const rangeEnd = padDays > 0 ? addCalendarDays(maxDate, padDays) : maxDate;
  const totalDays = Math.max(1, diffInCalendarDays(rangeStart, rangeEnd) + 1);

  // Build 5 clean evenly spaced date ticks along the top axis
  const tickCount = Math.min(5, Math.max(2, totalDays));
  const ticks: GanttAxisTick[] = [];
  const seenDates = new Set<string>();
  for (let i = 0; i < tickCount; i++) {
    const ratio = tickCount === 1 ? 0 : i / (tickCount - 1);
    const offset = Math.round(ratio * (totalDays - 1));
    const date = addCalendarDays(rangeStart, offset);
    if (seenDates.has(date)) continue;
    seenDates.add(date);
    ticks.push({
      date,
      label: formatShortDayMonth(date),
      leftPercent: Number((ratio * 100).toFixed(2)),
    });
  }

  // "Hoy" marker only when within visible range
  let todayPercent: number | null = null;
  if (todayDate >= rangeStart && todayDate <= rangeEnd) {
    const offsetToday = diffInCalendarDays(rangeStart, todayDate) + 0.5;
    todayPercent = Number(clamp((offsetToday / totalDays) * 100, 0, 100).toFixed(2));
  }

  const projectBar = computeBarLayout(projectStart, projectEnd, rangeStart, totalDays);

  // Sort tasks chronologically by startDate, then dueDate, then title
  const sortedTasks = [...normalizedTasks].sort(
    (a, b) =>
      a.start.localeCompare(b.start) ||
      a.end.localeCompare(b.end) ||
      a.task.title.localeCompare(b.task.title)
  );

  let completedCount = 0;
  let overdueCount = 0;

  const rows: GanttTaskRow[] = sortedTasks.map(({ task, start, end }) => {
    const done = isTaskCompleted(task, project);
    const overdue = !done && end < todayDate;
    if (done) completedCount += 1;
    else if (overdue) overdueCount += 1;

    return {
      task,
      phaseLabel: resolvePhaseLabel(task, project),
      status: done ? "completed" : overdue ? "overdue" : "active",
      bar: computeBarLayout(start, end, rangeStart, totalDays),
    };
  });

  const progressPercent = tasks.length > 0 ? Math.round((completedCount / tasks.length) * 100) : 0;

  return {
    rangeStart,
    rangeEnd,
    totalDays,
    todayDate,
    todayPercent,
    projectBar,
    ticks,
    rows,
    completedCount,
    overdueCount,
    progressPercent,
  };
}

export function formatGanttRange(startDate?: string | null, endDate?: string | null): string {
  const start = isIsoDate(startDate) ? formatDateEC(startDate, "short") : "—";
  const end = isIsoDate(endDate) ? formatDateEC(endDate, "short") : "—";
  if (start === end) return start;
  return `${start} – ${end}`;
}
