"use client";

import React, { useMemo } from "react";
import { Project, ClientProjectTask } from "@/types";
import { canViewFinancialAmounts } from "@/lib/permissions";
import { useApp } from "@/lib/state";
import { ProjectGanttChart } from "./ProjectGanttChart";
import { buildGanttTimeline } from "@/lib/project-gantt";
import { X, Calendar } from "lucide-react";

interface ProjectGanttModalProps {
  isOpen: boolean;
  onClose: () => void;
  project: Project | null;
  tasks: ClientProjectTask[];
  onSelectTask?: (task: ClientProjectTask) => void;
}

export function ProjectGanttModal({
  isOpen,
  onClose,
  project,
  tasks,
  onSelectTask,
}: ProjectGanttModalProps) {
  const { currentUser } = useApp();
  const showFinancialAmounts = canViewFinancialAmounts(currentUser);

  const projectTasks = useMemo(() => {
    if (!project) return [];
    return tasks.filter(
      (t) => t.projectId === project.id || (!t.projectId && Boolean(project.clientId) && t.clientId === project.clientId)
    );
  }, [tasks, project]);

  const timeline = useMemo(() => {
    if (!project) return null;
    return buildGanttTimeline(project, projectTasks);
  }, [project, projectTasks]);

  const executedTotal = useMemo(() => {
    if (!project) return 0;
    return projectTasks.reduce(
      (sum, task) => sum + (task.executedCost || 0),
      project.executedCost || 0
    );
  }, [project, projectTasks]);

  if (!isOpen || !project || !timeline) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs animate-in fade-in">
      <div className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#003da6] bg-[#004ac6] text-white px-5 py-3.5">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/15 text-white">
              <Calendar className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h3 className="truncate text-sm font-bold text-white">{project.title}</h3>
              <p className="truncate text-[11px] text-white/80">
                Cronograma Gantt
                {(project.type === "cliente" ? project.clientName : project.nodeName)
                  ? ` · ${project.type === "cliente" ? project.clientName : project.nodeName}`
                  : ""}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-4">
            <div className="flex items-center gap-3 text-xs text-white/90">
              <span>
                Avance: <strong className="font-mono text-white">{timeline.progressPercent}%</strong>{" "}
                ({timeline.completedCount}/{projectTasks.length})
              </span>
              {showFinancialAmounts && (
                <>
                  <span className="text-white/40">|</span>
                  <span>
                    Ejecutado:{" "}
                    <strong className="font-mono text-white">
                      ${executedTotal.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </strong>
                    {project.estimatedBudget > 0 && (
                      <span className="text-white/75">
                        {" "}
                        / ${project.estimatedBudget.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                    )}
                  </span>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar diagrama Gantt"
              className="cursor-pointer rounded-lg p-1.5 text-white/80 transition-colors hover:bg-white/15 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          <ProjectGanttChart
            project={project}
            tasks={projectTasks}
            onSelectTask={
              onSelectTask
                ? (task) => {
                    onClose();
                    onSelectTask(task);
                  }
                : undefined
            }
          />
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end border-t border-slate-100 bg-slate-50 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-lg border border-slate-200 bg-white px-4 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100"
          >
            Cerrar
          </button>
        </div>
      </div>
    </div>
  );
}
