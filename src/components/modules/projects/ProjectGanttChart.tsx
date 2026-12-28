"use client";

import React, { useMemo } from "react";
import type { ClientProjectTask, Project } from "@/types";
import {
  buildGanttTimeline,
  formatGanttRange,
  formatShortDayMonth,
} from "@/lib/project-gantt";
import { Calendar } from "lucide-react";

interface ProjectGanttChartProps {
  project: Project;
  tasks: ClientProjectTask[];
  onSelectTask?: (task: ClientProjectTask) => void;
  emptyMessage?: string;
}

const STATUS_BAR_STYLES = {
  completed: "bg-emerald-500 hover:bg-emerald-600",
  overdue: "bg-rose-500 hover:bg-rose-600",
  active: "bg-[#004ac6] hover:bg-[#003da6]",
} as const;

const STATUS_DOT_STYLES = {
  completed: "bg-emerald-500",
  overdue: "bg-rose-500",
  active: "bg-[#004ac6]",
} as const;

export function ProjectGanttChart({
  project,
  tasks,
  onSelectTask,
  emptyMessage = "No hay tareas en el cronograma.",
}: ProjectGanttChartProps) {
  const timeline = useMemo(
    () => buildGanttTimeline(project, tasks),
    [project, tasks]
  );

  return (
    <div className="space-y-3">
      {/* Compact Legend */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <span className="h-2.5 w-2.5 rounded-full bg-[#004ac6]" />
            En curso
          </span>
          <span className="inline-flex items-center gap-1.5 font-medium">
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" />
            Completada ({timeline.completedCount})
          </span>
          <span className="inline-flex items-center gap-1.5 font-medium">
            <span className="h-2.5 w-2.5 rounded-full bg-rose-500" />
            Vencida ({timeline.overdueCount})
          </span>
          {timeline.todayPercent !== null && (
            <span className="inline-flex items-center gap-1.5 font-medium text-rose-600">
              <span className="h-3 w-0.5 bg-rose-500" />
              Hoy ({formatShortDayMonth(timeline.todayDate)})
            </span>
          )}
        </div>
        <span className="text-[11px] font-medium text-slate-500">
          Ventana: {formatGanttRange(project.startDate, project.endDate)} ({timeline.projectBar.durationDays} días)
        </span>
      </div>

      {/* Gantt Grid */}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <div className="min-w-[680px]">
          {/* Timeline Axis Header */}
          <div className="grid grid-cols-[240px_1fr] border-b border-slate-200 bg-[#f8f9ff]">
            <div className="border-r border-slate-200 px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-[#004ac6]">
              Tarea / Fase
            </div>
            <div className="relative h-8 px-3">
              {timeline.ticks.map((tick, idx) => {
                const isFirst = idx === 0;
                const isLast = idx === timeline.ticks.length - 1;
                return (
                  <span
                    key={tick.date}
                    style={{ left: `${tick.leftPercent}%` }}
                    className={`absolute top-1/2 -translate-y-1/2 whitespace-nowrap text-[10px] font-semibold text-slate-500 ${
                      isFirst ? "translate-x-0" : isLast ? "-translate-x-full" : "-translate-x-1/2"
                    }`}
                  >
                    {tick.label}
                  </span>
                );
              })}
            </div>
          </div>

          {/* Row 0: Global Project Span */}
          <div className="grid grid-cols-[240px_1fr] border-b border-slate-200 bg-slate-50/70">
            <div className="border-r border-slate-200 px-3 py-2.5 min-w-0">
              <div className="truncate text-xs font-bold text-slate-900">
                Proyecto completo
              </div>
              <div className="text-[11px] text-slate-500">
                {timeline.completedCount}/{timeline.rows.length} tareas ({timeline.progressPercent}%)
              </div>
            </div>
            <div className="relative flex items-center px-3 py-2.5">
              {/* Vertical guide lines */}
              {timeline.ticks.map((tick) => (
                <div
                  key={tick.date}
                  style={{ left: `${tick.leftPercent}%` }}
                  className="pointer-events-none absolute inset-y-0 w-px bg-slate-200/70"
                />
              ))}
              {timeline.todayPercent !== null && (
                <div
                  style={{ left: `${timeline.todayPercent}%` }}
                  className="pointer-events-none absolute inset-y-0 z-10 w-px border-l border-dashed border-rose-500"
                />
              )}

              {/* Project span track */}
              <div className="relative h-5 w-full">
                <div
                  style={{
                    left: `${timeline.projectBar.leftPercent}%`,
                    width: `${timeline.projectBar.widthPercent}%`,
                  }}
                  title={`Proyecto: ${formatGanttRange(timeline.projectBar.startDate, timeline.projectBar.endDate)} (${timeline.projectBar.durationDays} días)`}
                  className="absolute inset-y-0 overflow-hidden rounded-md border border-[#004ac6]/30 bg-blue-100"
                >
                  <div
                    className="h-full bg-[#004ac6]/85 transition-all"
                    style={{ width: `${timeline.progressPercent}%` }}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Task Rows */}
          {timeline.rows.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1.5 py-10 text-center text-xs text-slate-400">
              <Calendar className="h-6 w-6 text-slate-300" />
              <span>{emptyMessage}</span>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {timeline.rows.map((row) => {
                const clickable = Boolean(onSelectTask);
                const dateLabel = row.bar.isMilestone
                  ? formatShortDayMonth(row.bar.endDate)
                  : `${formatShortDayMonth(row.bar.startDate)} – ${formatShortDayMonth(row.bar.endDate)}`;
                const durationText =
                  row.bar.durationDays === 1 ? "1 día" : `${row.bar.durationDays} días`;

                return (
                  <div
                    key={row.task.id}
                    onClick={clickable ? () => onSelectTask?.(row.task) : undefined}
                    className={`grid grid-cols-[240px_1fr] items-center transition-colors ${
                      clickable ? "cursor-pointer hover:bg-blue-50/40" : "hover:bg-slate-50/60"
                    }`}
                  >
                    {/* Task label column */}
                    <div className="border-r border-slate-200 px-3 py-2.5 min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT_STYLES[row.status]}`}
                        />
                        <span
                          className="truncate text-xs font-semibold text-slate-900"
                          title={row.task.title}
                        >
                          {row.task.title}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 truncate pl-3.5 text-[11px] text-slate-500">
                        <span className="truncate font-medium text-slate-600">{row.phaseLabel}</span>
                        {row.task.assignedTo && (
                          <>
                            <span className="text-slate-300">·</span>
                            <span className="truncate">{row.task.assignedTo}</span>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Timeline bar column */}
                    <div className="relative flex items-center px-3 py-2.5">
                      {/* Grid lines */}
                      {timeline.ticks.map((tick) => (
                        <div
                          key={tick.date}
                          style={{ left: `${tick.leftPercent}%` }}
                          className="pointer-events-none absolute inset-y-0 w-px bg-slate-100"
                        />
                      ))}

                      {/* Today vertical line */}
                      {timeline.todayPercent !== null && (
                        <div
                          style={{ left: `${timeline.todayPercent}%` }}
                          className="pointer-events-none absolute inset-y-0 z-10 w-px border-l border-dashed border-rose-400"
                        />
                      )}

                      {/* Bar track */}
                      <div className="relative h-6 w-full">
                        <div
                          style={{
                            left: `${row.bar.leftPercent}%`,
                            width: `${row.bar.widthPercent}%`,
                          }}
                          title={`${row.task.title} · ${row.phaseLabel} · ${formatGanttRange(row.bar.startDate, row.bar.endDate)} (${durationText})`}
                          className={`absolute top-1/2 flex h-5 -translate-y-1/2 items-center overflow-hidden rounded-md px-2 text-[10px] font-semibold text-white shadow-2xs transition-colors ${STATUS_BAR_STYLES[row.status]}`}
                        >
                          {row.bar.widthPercent >= 16 && (
                            <span className="truncate">{dateLabel}</span>
                          )}
                        </div>

                        {/* External date tag for narrow bars so dates are always readable without overflow */}
                        {row.bar.widthPercent < 16 && (
                          <span
                            style={
                              row.bar.leftPercent > 72
                                ? { right: `${100 - row.bar.leftPercent + 1}%` }
                                : { left: `${Math.min(98, row.bar.leftPercent + row.bar.widthPercent + 1)}%` }
                            }
                            className="pointer-events-none absolute top-1/2 -translate-y-1/2 whitespace-nowrap text-[10px] font-medium text-slate-600"
                          >
                            {dateLabel}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
