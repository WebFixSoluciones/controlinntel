"use client";

import React, { useState, useMemo } from "react";
import { ActionIconButton } from "@/components/ui/ActionIconButton";
import { BackButton } from "@/components/ui/BackButton";
import { Badge } from "@/components/ui/Badge";
import { DocumentTablePagination, useDocumentPagination } from "@/components/ui/DocumentTablePagination";
import { canRoleAction, canViewFinancialAmounts } from "@/lib/permissions";
import { formatDateEC, getEcuadorDate } from "@/lib/date-utils";
import { formatGanttRange, formatShortDayMonth, isTaskCompleted } from "@/lib/project-gantt";
import { useApp } from "@/lib/state";
import { useToast } from "@/lib/toast-context";
import {
  Project,
  ProjectCustomColumn,
  ClientProjectTask,
  ProjectStatus,
} from "@/types";
import { ProjectTaskModal } from "./ProjectTaskModal";
import { ProjectGanttModal } from "./ProjectGanttModal";
import { ProjectGanttChart } from "./ProjectGanttChart";
import {
  Kanban,
  ListTodo,
  Calendar,
  TrendingUp,
  Plus,
  Search,
  Clock,
  Building2,
  Radio,
  User,
  CheckSquare,
  MessageSquare,
  X,
  Maximize2,
  FileText,
} from "lucide-react";

export const COLUMN_COLORS: Record<
  string,
  { bg: string; border: string; text: string; badge: string; dot: string; lightBg: string }
> = {
  slate: {
    bg: "bg-slate-100/90",
    border: "border-slate-300",
    text: "text-slate-800",
    badge: "bg-slate-100 text-slate-700 border-slate-300",
    dot: "bg-slate-500",
    lightBg: "bg-slate-50/70",
  },
  blue: {
    bg: "bg-blue-50/90",
    border: "border-blue-300",
    text: "text-blue-800",
    badge: "bg-blue-100 text-blue-800 border-blue-300",
    dot: "bg-blue-600",
    lightBg: "bg-blue-50/30",
  },
  amber: {
    bg: "bg-amber-50/90",
    border: "border-amber-300",
    text: "text-amber-800",
    badge: "bg-amber-100 text-amber-800 border-amber-300",
    dot: "bg-amber-600",
    lightBg: "bg-amber-50/30",
  },
  emerald: {
    bg: "bg-emerald-50/90",
    border: "border-emerald-300",
    text: "text-emerald-800",
    badge: "bg-emerald-100 text-emerald-800 border-emerald-300",
    dot: "bg-emerald-600",
    lightBg: "bg-emerald-50/30",
  },
  purple: {
    bg: "bg-purple-50/90",
    border: "border-purple-300",
    text: "text-purple-800",
    badge: "bg-purple-100 text-purple-800 border-purple-300",
    dot: "bg-purple-600",
    lightBg: "bg-purple-50/30",
  },
  rose: {
    bg: "bg-rose-50/90",
    border: "border-rose-300",
    text: "text-rose-800",
    badge: "bg-rose-100 text-rose-800 border-rose-300",
    dot: "bg-rose-600",
    lightBg: "bg-rose-50/30",
  },
  indigo: {
    bg: "bg-indigo-50/90",
    border: "border-indigo-300",
    text: "text-indigo-800",
    badge: "bg-indigo-100 text-indigo-800 border-indigo-300",
    dot: "bg-indigo-600",
    lightBg: "bg-indigo-50/30",
  },
};

const getColStyle = (color?: string) => {
  return COLUMN_COLORS[color || "slate"] || COLUMN_COLORS.slate;
};

const STATUS_STYLES: Record<ProjectStatus, { bg: string; text: string; border: string; label: string }> = {
  inicio: { bg: "bg-slate-100", text: "text-slate-700", border: "border-slate-300", label: "Inicio / Planeado" },
  en_proceso: { bg: "bg-blue-100", text: "text-blue-800", border: "border-blue-300", label: "En Proceso" },
  revision: { bg: "bg-amber-100", text: "text-amber-800", border: "border-amber-300", label: "En Revisión" },
  terminado: { bg: "bg-emerald-100", text: "text-emerald-800", border: "border-emerald-300", label: "Terminado" },
  en_pausa: { bg: "bg-purple-100", text: "text-purple-800", border: "border-purple-300", label: "En Pausa" },
  cancelado: { bg: "bg-rose-100", text: "text-rose-800", border: "border-rose-300", label: "Cancelado" },
};

const PRIORITY_BADGES: Record<string, { bg: string; text: string }> = {
  urgente: { bg: "bg-rose-50 text-rose-700 border border-rose-200", text: "Urgente" },
  alta: { bg: "bg-amber-50 text-amber-700 border border-amber-200", text: "Alta" },
  media: { bg: "bg-[#eff4ff] text-[#004ac6] border border-[#dce9ff]", text: "Media" },
  baja: { bg: "bg-emerald-50 text-emerald-700 border border-emerald-200", text: "Baja" },
};

interface ProjectWorkspaceProps {
  project: Project;
  onBack: () => void;
  onEditProject: (project: Project) => void;
}

export function ProjectWorkspace({
  project,
  onBack,
  onEditProject,
}: ProjectWorkspaceProps) {
  const {
    currentUser,
    clientProjects,
    regulatoryTramites,
    updateProject,
    updateProjectColumns,
    moveProjectTaskColumn,
    deleteClientProjectTask,
  } = useApp();
  const showFinancialAmounts = canViewFinancialAmounts(currentUser);
  const canEditProject = canRoleAction(currentUser, "proyectos", "canEditProject");
  const { showSuccess, showConfirm, showError } = useToast();

  const [activeTab, setActiveTab] = useState<"kanban" | "list" | "gantt">("kanban");
  const [searchQuery, setSearchQuery] = useState("");
  const [priorityFilter, setPriorityFilter] = useState<string>("todas");

  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null);
  const [dragOverColumnId, setDragOverColumnId] = useState<string | null>(null);

  const [isTaskModalOpen, setIsTaskModalOpen] = useState(false);
  const [taskToEdit, setTaskToEdit] = useState<ClientProjectTask | null>(null);
  const [defaultColumnForNewTask, setDefaultColumnForNewTask] = useState<string | undefined>(undefined);

  const [isGanttModalOpen, setIsGanttModalOpen] = useState(false);

  const [isAddColumnModalOpen, setIsAddColumnModalOpen] = useState(false);
  const [newColumnLabel, setNewColumnLabel] = useState("");
  const [newColumnColor, setNewColumnColor] = useState<ProjectCustomColumn["color"]>("blue");

  const today = useMemo(() => getEcuadorDate(), []);

  const projectTasks = useMemo(() => {
    return clientProjects.filter(
      (t) =>
        t.projectId === project.id ||
        (!t.projectId && Boolean(project.clientId) && t.clientId === project.clientId)
    );
  }, [clientProjects, project.id, project.clientId]);

  const filteredTasks = useMemo(() => {
    return projectTasks.filter((t) => {
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchTitle = t.title.toLowerCase().includes(q);
        const matchDesc = (t.description || "").toLowerCase().includes(q);
        const matchAssignee = (t.assignedTo || "").toLowerCase().includes(q);
        if (!matchTitle && !matchDesc && !matchAssignee) return false;
      }
      if (priorityFilter !== "todas" && t.priority !== priorityFilter) {
        return false;
      }
      return true;
    });
  }, [projectTasks, searchQuery, priorityFilter]);

  const listTasksPage = useDocumentPagination(filteredTasks, [project.id, searchQuery, priorityFilter]);

  const progressStats = useMemo(() => {
    const total = projectTasks.length;
    if (total === 0) return { total: 0, completed: 0, percent: 0, pending: 0 };
    const completed = projectTasks.filter((t) => isTaskCompleted(t, project)).length;
    const percent = Math.round((completed / total) * 100);
    return { total, completed, percent, pending: total - completed };
  }, [projectTasks, project]);

  const financialStats = useMemo(() => {
    const budget = project.estimatedBudget || 0;
    const executed = projectTasks.reduce(
      (acc, t) => acc + (t.executedCost || 0),
      project.executedCost || 0
    );
    const balance = budget - executed;
    return { budget, executed, balance };
  }, [project, projectTasks]);

  const handleDragStart = (e: React.DragEvent, taskId: string) => {
    e.dataTransfer.setData("text/plain", taskId);
    setDraggedTaskId(taskId);
  };

  const handleDragOver = (e: React.DragEvent, colId: string) => {
    e.preventDefault();
    if (dragOverColumnId !== colId) {
      setDragOverColumnId(colId);
    }
  };

  const handleDragLeave = () => {
    setDragOverColumnId(null);
  };

  const handleDrop = async (e: React.DragEvent, colId: string) => {
    e.preventDefault();
    const taskId = e.dataTransfer.getData("text/plain") || draggedTaskId;
    setDragOverColumnId(null);
    setDraggedTaskId(null);

    if (taskId) {
      const currentTask = projectTasks.find((t) => t.id === taskId);
      if (currentTask && currentTask.column !== colId) {
        try {
          await moveProjectTaskColumn(taskId, colId);
          showSuccess("Tarea movida", "La tarea ha cambiado de fase.");
        } catch {
          showError("Error", "No se pudo mover la tarea.");
        }
      }
    }
  };

  const handleOpenCreateTask = (columnId?: string) => {
    setTaskToEdit(null);
    setDefaultColumnForNewTask(columnId || project.columns[0]?.id || "inicio");
    setIsTaskModalOpen(true);
  };

  const handleOpenEditTask = (task: ClientProjectTask) => {
    setTaskToEdit(task);
    setDefaultColumnForNewTask(task.column);
    setIsTaskModalOpen(true);
  };

  const handleDeleteTask = (taskId: string, title: string) => {
    showConfirm(
      "¿Eliminar tarea?",
      `¿Estás seguro de que deseas eliminar permanentemente la tarea "${title}"?`,
      async () => {
        try {
          await deleteClientProjectTask(taskId);
          showSuccess("Tarea eliminada", "La tarea ha sido retirada del proyecto.");
        } catch {
          showError("Error", "No se pudo eliminar la tarea.");
        }
      },
      "Eliminar tarea"
    );
  };

  const handleAddColumn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newColumnLabel.trim()) return;

    try {
      const newCol: ProjectCustomColumn = {
        id: "col-" + Date.now(),
        label: newColumnLabel.trim(),
        color: newColumnColor,
      };
      await updateProjectColumns(project.id, [...project.columns, newCol]);
      showSuccess("Columna creada", `Se añadió "${newCol.label}" al tablero.`);
      setNewColumnLabel("");
      setIsAddColumnModalOpen(false);
    } catch {
      showError("Error", "No se pudo añadir la columna.");
    }
  };

  const handleDeleteColumn = (colId: string, colLabel: string) => {
    if (project.columns.length <= 1) {
      showError("Acción no permitida", "El proyecto debe conservar al menos una columna.");
      return;
    }

    const tasksInCol = projectTasks.filter((t) => t.column === colId);
    showConfirm(
      `¿Eliminar columna "${colLabel}"?`,
      tasksInCol.length > 0
        ? `Esta columna contiene ${tasksInCol.length} tarea(s), que se moverán a la primera columna disponible.`
        : "¿Confirmas que deseas eliminar esta columna?",
      async () => {
        try {
          const remainingCols = project.columns.filter((c) => c.id !== colId);
          const fallbackColId = remainingCols[0]?.id || "inicio";
          for (const t of tasksInCol) {
            await moveProjectTaskColumn(t.id, fallbackColId);
          }
          await updateProjectColumns(project.id, remainingCols);
          showSuccess("Columna eliminada", `Se retiró la columna "${colLabel}".`);
        } catch {
          showError("Error", "No se pudo eliminar la columna.");
        }
      },
      "Eliminar columna"
    );
  };

  const handleStatusChange = async (newStatus: ProjectStatus) => {
    try {
      await updateProject(project.id, { status: newStatus });
      showSuccess("Estado actualizado", `El proyecto pasó a "${STATUS_STYLES[newStatus]?.label || newStatus}".`);
    } catch {
      showError("Error", "No se pudo actualizar el estado del proyecto.");
    }
  };

  const currentStatusStyle = STATUS_STYLES[project.status] || STATUS_STYLES.inicio;

  return (
    <div className="space-y-4">
      {/* Unified Compact Header Card */}
      <div className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-xs">
        {/* Top Row: Navigation, Identity & Primary Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <BackButton onClick={onBack} label="Volver a Proyectos" />
            <div className="min-w-0">
              <h1 className="truncate text-lg font-extrabold tracking-tight text-slate-900">
                {project.title}
              </h1>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500">
                <span className="inline-flex items-center gap-1 font-semibold text-slate-700">
                  {project.type === "cliente" ? (
                    <>
                      <Building2 className="h-3.5 w-3.5 text-[#004ac6]" />
                      {project.clientName || "Cliente asignado"}
                    </>
                  ) : (
                    <>
                      <Radio className="h-3.5 w-3.5 text-[#004ac6]" />
                      {project.nodeName || "POP / Infraestructura"}
                    </>
                  )}
                </span>
                <span className="text-slate-300">·</span>
                <span className="inline-flex items-center gap-1">
                  <Calendar className="h-3.5 w-3.5 text-slate-400" />
                  {formatGanttRange(project.startDate, project.endDate)}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={project.status}
              disabled={!canEditProject}
              aria-label="Estado del proyecto"
              onChange={(e) => handleStatusChange(e.target.value as ProjectStatus)}
              className={`cursor-pointer rounded-lg border px-2.5 py-1.5 text-xs font-bold focus:outline-hidden disabled:cursor-not-allowed disabled:opacity-60 ${currentStatusStyle.bg} ${currentStatusStyle.text} ${currentStatusStyle.border}`}
            >
              {Object.entries(STATUS_STYLES).map(([key, item]) => (
                <option key={key} value={key}>
                  {item.label}
                </option>
              ))}
            </select>

            <ActionIconButton
              action="edit"
              disabled={!canEditProject}
              label="Editar proyecto"
              title="Editar proyecto"
              onClick={() => onEditProject(project)}
            />

            <button
              type="button"
              onClick={() => handleOpenCreateTask()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#004ac6] px-3.5 py-1.5 text-xs font-bold text-white shadow-xs transition-colors hover:bg-[#003da6]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Nueva tarea</span>
            </button>
          </div>
        </div>

        {project.description && (
          <div className="border-t border-slate-100 px-4 py-2 text-xs text-slate-600 sm:px-5">
            {project.description}
          </div>
        )}

        {/* Compact Single-Line Metrics Strip */}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-slate-100 bg-slate-50/50 px-4 py-2.5 text-xs sm:px-5">
          <div className="flex items-center gap-2.5">
            <span className="font-semibold text-slate-500">Avance</span>
            <div className="h-1.5 w-24 overflow-hidden rounded-full bg-slate-200">
              <div
                className="h-full bg-[#004ac6] transition-all duration-300"
                style={{ width: `${progressStats.percent}%` }}
              />
            </div>
            <span className="font-bold text-slate-900">{progressStats.percent}%</span>
            <span className="text-slate-500">
              ({progressStats.completed}/{progressStats.total})
            </span>
          </div>

          <span className="hidden text-slate-300 sm:inline">·</span>

          <div className="flex items-center gap-1.5">
            <span className="font-semibold text-slate-500">Pendientes:</span>
            <span className="font-bold text-amber-600">{progressStats.pending}</span>
          </div>

          {showFinancialAmounts && (
            <>
              <span className="hidden text-slate-300 sm:inline">·</span>
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-slate-500">Presupuesto:</span>
                <span className="font-bold text-slate-900">
                  ${financialStats.budget.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>
              <span className="hidden text-slate-300 sm:inline">·</span>
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-slate-500">Ejecutado:</span>
                <span
                  className={`font-bold ${
                    financialStats.executed > financialStats.budget && financialStats.budget > 0
                      ? "text-rose-600"
                      : "text-emerald-700"
                  }`}
                >
                  ${financialStats.executed.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>
            </>
          )}
        </div>

        {/* View Switcher & Filters */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 bg-slate-50/80 px-4 py-2 sm:px-5">
          <div role="group" aria-label="Vistas del proyecto" className="soft-tab-strip">
            <button
              type="button"
              onClick={() => setActiveTab("kanban")}
              aria-pressed={activeTab === "kanban"}
              className="soft-nav-item soft-tab"
            >
              <Kanban className="h-4 w-4" />
              <span>Tablero</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("list")}
              aria-pressed={activeTab === "list"}
              className="soft-nav-item soft-tab"
            >
              <ListTodo className="h-4 w-4" />
              <span>Lista</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("gantt")}
              aria-pressed={activeTab === "gantt"}
              className="soft-nav-item soft-tab"
            >
              <TrendingUp className="h-4 w-4" />
              <span>Diagrama Gantt</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                aria-label="Buscar tareas del proyecto"
                placeholder="Buscar tarea..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-44 rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-2.5 text-xs transition-all focus:border-[#004ac6] focus:outline-hidden sm:w-52"
              />
            </div>
            <select
              value={priorityFilter}
              aria-label="Filtrar por prioridad"
              onChange={(e) => setPriorityFilter(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-[#004ac6] focus:outline-hidden"
            >
              <option value="todas">Prioridad: Todas</option>
              <option value="urgente">Urgente</option>
              <option value="alta">Alta</option>
              <option value="media">Media</option>
              <option value="baja">Baja</option>
            </select>
          </div>
        </div>
      </div>

      {/* VIEW 1: TABLERO KANBAN */}
      {activeTab === "kanban" && (
        <div className="flex items-start gap-4 overflow-x-auto pb-3">
          {project.columns.map((column) => {
            const colStyle = getColStyle(column.color);
            const columnTasks = filteredTasks.filter((t) => t.column === column.id);
            const isDragOver = dragOverColumnId === column.id;

            return (
              <div
                key={column.id}
                onDragOver={(e) => handleDragOver(e, column.id)}
                onDragLeave={handleDragLeave}
                onDrop={(e) => handleDrop(e, column.id)}
                className={`flex-shrink-0 w-80 rounded-xl border transition-all duration-150 flex flex-col max-h-[75vh] ${
                  isDragOver
                    ? "border-[#004ac6] bg-blue-50/40 ring-2 ring-[#004ac6]"
                    : "bg-[#f8f9fa] border-[#e2e8f0]"
                }`}
              >
                {/* Column Header */}
                <div className="flex items-center justify-between rounded-t-xl border-b border-[#e2e8f0] bg-white px-3.5 py-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${colStyle.dot}`} />
                    <h3 className="truncate text-xs font-bold uppercase tracking-wider text-[#0b1c30]">
                      {column.label}
                    </h3>
                    <Badge className="rounded-md bg-[#e2e8f0] px-2 py-0.5 text-xs font-bold text-[#475569]">
                      {columnTasks.length}
                    </Badge>
                  </div>

                  {project.columns.length > 1 && (
                    <ActionIconButton
                      action="delete"
                      onClick={() => handleDeleteColumn(column.id, column.label)}
                      title="Eliminar columna"
                      label={`Eliminar columna ${column.label}`}
                    />
                  )}
                </div>

                {/* Tasks Cards List */}
                <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
                  {columnTasks.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-[#cbd5e1] bg-white/60 py-7 text-center text-xs font-medium text-[#94a3b8]">
                      Sin tareas
                    </div>
                  ) : (
                    columnTasks.map((task) => {
                      const completedSubtasks = task.checklist?.filter((c) => c.done).length || 0;
                      const totalSubtasks = task.checklist?.length || 0;
                      const taskTramites = regulatoryTramites.filter(
                        (t) => (task.tramiteIds || []).includes(t.id) || t.taskId === task.id
                      );
                      const isOverdue = !isTaskCompleted(task, project) && Boolean(task.dueDate) && task.dueDate < today;

                      return (
                        <div
                          key={task.id}
                          draggable
                          onDragStart={(e) => handleDragStart(e, task.id)}
                          onClick={() => handleOpenEditTask(task)}
                          className="group cursor-pointer space-y-2.5 bg-white p-3.5 rounded-lg border border-[#e2e8f0] shadow-2xs transition-all hover:border-[#cbd5e1] hover:shadow-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`inline-flex items-center gap-1 text-xs font-semibold ${
                                isOverdue ? "text-rose-600" : "text-[#878a99]"
                              }`}
                            >
                              <Clock className={`h-3.5 w-3.5 ${isOverdue ? "text-rose-500" : "text-[#94a3b8]"}`} />
                              {formatShortDayMonth(task.dueDate)}
                            </span>

                            <div className="flex items-center gap-1">
                              <Badge
                                className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                                  PRIORITY_BADGES[task.priority]?.bg || "border border-slate-200 bg-slate-100 text-slate-700"
                                }`}
                              >
                                {PRIORITY_BADGES[task.priority]?.text || task.priority}
                              </Badge>

                              <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                                <ActionIconButton
                                  action="edit"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleOpenEditTask(task);
                                  }}
                                  title="Editar tarea"
                                  label={`Editar tarea ${task.title}`}
                                />
                                <ActionIconButton
                                  action="delete"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleDeleteTask(task.id, task.title);
                                  }}
                                  title="Eliminar tarea"
                                  label={`Eliminar tarea ${task.title}`}
                                />
                              </div>
                            </div>
                          </div>

                          {taskTramites.length > 0 && (
                            <div className="flex items-center gap-1">
                              <Badge className="inline-flex items-center gap-1 rounded-md border border-[#dce9ff] bg-[#eff4ff] px-2 py-0.5 text-[10px] font-bold text-[#004ac6]">
                                <FileText className="h-3 w-3 text-[#004ac6]" />
                                <span>
                                  {taskTramites.length} {taskTramites.length === 1 ? "Trámite" : "Trámites"}
                                </span>
                              </Badge>
                            </div>
                          )}

                          <h4 className="line-clamp-2 text-xs font-bold leading-snug text-[#0b1c30] transition-colors group-hover:text-[#004ac6] sm:text-sm">
                            {task.title}
                          </h4>

                          {task.description && (
                            <p className="line-clamp-2 text-xs leading-relaxed text-[#64748b]">
                              {task.description}
                            </p>
                          )}

                          {totalSubtasks > 0 && (
                            <div className="space-y-1 border-t border-[#f1f5f9] pt-1">
                              <div className="flex items-center justify-between text-xs font-medium text-[#64748b]">
                                <span className="flex items-center gap-1">
                                  <CheckSquare className="h-3.5 w-3.5 text-[#94a3b8]" />
                                  Checklist
                                </span>
                                <span className="text-[11px] font-semibold">
                                  {completedSubtasks}/{totalSubtasks}
                                </span>
                              </div>
                              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#f1f5f9]">
                                <div
                                  className="h-full bg-emerald-500 transition-all"
                                  style={{ width: `${(completedSubtasks / totalSubtasks) * 100}%` }}
                                />
                              </div>
                            </div>
                          )}

                          <div className="flex items-center justify-between border-t border-[#f1f5f9] pt-2 text-xs text-[#64748b]">
                            <span className="inline-flex max-w-[170px] items-center gap-1.5 truncate font-semibold text-[#475569]">
                              <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[#dce9ff] bg-[#eff4ff] text-[10px] font-bold text-[#004ac6]">
                                {(task.assignedTo || "N").charAt(0).toUpperCase()}
                              </div>
                              <span className="truncate">{task.assignedTo || "Sin asignar"}</span>
                            </span>

                            {(task.notesThread?.length || 0) > 0 && (
                              <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#64748b]">
                                <MessageSquare className="h-3.5 w-3.5 text-[#94a3b8]" />
                                {task.notesThread?.length}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Add task button at bottom of column */}
                <div className="rounded-b-xl border-t border-[#e2e8f0] bg-white p-2">
                  <button
                    type="button"
                    onClick={() => handleOpenCreateTask(column.id)}
                    className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold text-[#475569] transition-colors hover:bg-[#eff4ff] hover:text-[#004ac6]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Añadir tarea</span>
                  </button>
                </div>
              </div>
            );
          })}

          {/* Single Clean Add Column Trigger */}
          <div className="w-60 flex-shrink-0">
            <button
              type="button"
              onClick={() => setIsAddColumnModalOpen(true)}
              className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-white/60 px-4 py-3.5 text-xs font-bold text-slate-500 transition-colors hover:border-[#004ac6] hover:bg-blue-50/40 hover:text-[#004ac6]"
            >
              <Plus className="h-4 w-4" />
              <span>Añadir columna</span>
            </button>
          </div>
        </div>
      )}

      {/* VIEW 2: LISTA DE TAREAS */}
      {activeTab === "list" && (
        <div className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-xs">
          <div className="overflow-x-auto">
            <table className="table-fixed w-full border-collapse text-left text-xs">
              <thead className="border-b border-[#e2e8f0] bg-[#f8f9ff] text-[#004ac6] text-xs font-bold uppercase tracking-wider">
                <tr>
                  <th className="w-[24%] px-4 py-3">Tarea</th>
                  <th className="w-[15%] px-4 py-3">Fase</th>
                  <th className="w-[10%] px-4 py-3">Prioridad</th>
                  <th className="w-[14%] px-4 py-3">Responsable</th>
                  <th className="w-[11%] px-4 py-3">Fecha límite</th>
                  <th className="w-[10%] px-4 py-3">Trámites</th>
                  <th className="w-[8%] px-4 py-3">Checklist</th>
                  {showFinancialAmounts && <th className="w-[10%] px-4 py-3">Costo</th>}
                  <th className="w-[8%] px-4 py-3 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-medium">
                {listTasksPage.rows.length === 0 ? (
                  <tr>
                    <td colSpan={showFinancialAmounts ? 9 : 8} className="py-10 text-center text-xs text-slate-400">
                      No hay tareas registradas en este proyecto.
                    </td>
                  </tr>
                ) : (
                  listTasksPage.rows.map((task) => {
                    const currentCol = project.columns.find((c) => c.id === task.column);
                    const colStyle = getColStyle(currentCol?.color);
                    const completedSubtasks = task.checklist?.filter((c) => c.done).length || 0;
                    const totalSubtasks = task.checklist?.length || 0;
                    const taskTramites = regulatoryTramites.filter(
                      (t) => (task.tramiteIds || []).includes(t.id) || t.taskId === task.id
                    );
                    const isOverdue = !isTaskCompleted(task, project) && Boolean(task.dueDate) && task.dueDate < today;

                    return (
                      <tr key={task.id} className="transition-colors hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <div
                            className="cursor-pointer truncate font-bold text-slate-900 hover:text-[#004ac6]"
                            onClick={() => handleOpenEditTask(task)}
                            title={task.title}
                          >
                            {task.title}
                          </div>
                          {task.description && (
                            <div className="truncate text-[11px] text-slate-400">
                              {task.description}
                            </div>
                          )}
                        </td>

                        <td className="px-4 py-3">
                          <select
                            value={task.column}
                            aria-label={`Fase de ${task.title}`}
                            onChange={async (e) => {
                              try {
                                await moveProjectTaskColumn(task.id, e.target.value);
                                showSuccess("Fase actualizada", "Tarea movida correctamente.");
                              } catch {
                                showError("Error", "No se pudo cambiar la fase de la tarea.");
                              }
                            }}
                            className={`max-w-full cursor-pointer rounded-lg border px-2 py-1 text-[11px] font-bold focus:outline-hidden ${colStyle.badge}`}
                          >
                            {project.columns.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.label}
                              </option>
                            ))}
                          </select>
                        </td>

                        <td className="px-4 py-3">
                          <Badge
                            className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                              PRIORITY_BADGES[task.priority]?.bg || "bg-slate-100 text-slate-700"
                            }`}
                          >
                            {PRIORITY_BADGES[task.priority]?.text || task.priority}
                          </Badge>
                        </td>

                        <td className="px-4 py-3">
                          <span className="inline-flex max-w-full items-center gap-1.5 truncate text-slate-700">
                            <User className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                            <span className="truncate">{task.assignedTo || "Sin asignar"}</span>
                          </span>
                        </td>

                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex items-center gap-1 font-mono text-[11px] ${
                              isOverdue ? "font-bold text-rose-600" : "text-slate-600"
                            }`}
                          >
                            {formatDateEC(task.dueDate)}
                          </span>
                        </td>

                        <td className="px-4 py-3">
                          {taskTramites.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-1">
                              {taskTramites.map((trm) => (
                                <Badge
                                  key={trm.id}
                                  className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700"
                                  title={`${trm.documentNumber}: ${trm.reason}`}
                                >
                                  <FileText className="h-3 w-3 shrink-0 text-indigo-600" />
                                  <span className="truncate font-mono">{trm.documentNumber}</span>
                                </Badge>
                              ))}
                            </div>
                          ) : (
                            <span className="text-[11px] text-slate-400">—</span>
                          )}
                        </td>

                        <td className="px-4 py-3">
                          {totalSubtasks > 0 ? (
                            <span className="text-[11px] font-semibold text-slate-700">
                              {completedSubtasks}/{totalSubtasks}
                            </span>
                          ) : (
                            <span className="text-[11px] text-slate-400">—</span>
                          )}
                        </td>

                        {showFinancialAmounts && (
                          <td className="px-4 py-3 font-mono text-[11px] text-slate-700">
                            ${(task.executedCost || 0).toFixed(2)}
                            {task.estimatedBudget ? ` / $${task.estimatedBudget.toFixed(2)}` : ""}
                          </td>
                        )}

                        <td className="px-4 py-3 text-right">
                          <div className="flex items-center justify-end gap-1">
                            <ActionIconButton
                              action="edit"
                              onClick={() => handleOpenEditTask(task)}
                              title="Editar tarea"
                              label={`Editar tarea ${task.title}`}
                            />
                            <ActionIconButton
                              action="delete"
                              onClick={() => handleDeleteTask(task.id, task.title)}
                              title="Eliminar tarea"
                              label={`Eliminar tarea ${task.title}`}
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          <DocumentTablePagination {...listTasksPage.controls} />
        </div>
      )}

      {/* VIEW 3: DIAGRAMA GANTT */}
      {activeTab === "gantt" && (
        <div className="space-y-3 rounded-xl border border-slate-200/90 bg-white p-4 shadow-xs sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
              Cronograma Gantt
            </h3>
            <button
              type="button"
              onClick={() => setIsGanttModalOpen(true)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50"
            >
              <Maximize2 className="h-3.5 w-3.5 text-[#004ac6]" />
              <span>Ampliar</span>
            </button>
          </div>

          <ProjectGanttChart
            project={project}
            tasks={filteredTasks}
            onSelectTask={handleOpenEditTask}
          />
        </div>
      )}

      {/* MODAL: AÑADIR COLUMNA */}
      {isAddColumnModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs animate-in fade-in">
          <div className="w-full max-w-md overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#003da6] bg-[#004ac6] p-4 text-white">
              <h3 className="flex items-center gap-2 text-sm font-bold text-white">
                <Kanban className="h-4 w-4 text-white" />
                <span>Añadir columna</span>
              </h3>
              <button
                type="button"
                onClick={() => setIsAddColumnModalOpen(false)}
                aria-label="Cerrar"
                className="cursor-pointer rounded-lg p-1 text-white/80 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleAddColumn} className="space-y-4 p-5">
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Nombre de la fase <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="Ej: Pruebas, Instalación, Entrega..."
                  value={newColumnLabel}
                  onChange={(e) => setNewColumnLabel(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs focus:border-[#004ac6] focus:outline-hidden"
                />
              </div>

              <div>
                <label className="mb-2 block text-xs font-bold text-slate-700">
                  Color
                </label>
                <div className="grid grid-cols-4 gap-2">
                  {(
                    ["blue", "slate", "amber", "emerald", "purple", "rose", "indigo"] as ProjectCustomColumn["color"][]
                  ).map((colorKey) => {
                    const st = COLUMN_COLORS[colorKey];
                    return (
                      <button
                        type="button"
                        key={colorKey}
                        onClick={() => setNewColumnColor(colorKey)}
                        className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs font-bold transition-all ${
                          newColumnColor === colorKey
                            ? "border-[#004ac6] ring-2 ring-[#004ac6]"
                            : "border-slate-200 hover:bg-slate-50"
                        } ${st.bg} ${st.text}`}
                      >
                        <span className={`h-2 w-2 rounded-full ${st.dot}`} />
                        <span className="capitalize">{colorKey}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
                <button
                  type="button"
                  onClick={() => setIsAddColumnModalOpen(false)}
                  className="cursor-pointer rounded-lg px-3.5 py-2 text-xs font-bold text-slate-600 transition-colors hover:bg-slate-100"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="cursor-pointer rounded-lg bg-[#004ac6] px-4 py-2 text-xs font-bold text-white shadow-xs transition-colors hover:bg-[#003da6]"
                >
                  Crear columna
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Task Modal */}
      <ProjectTaskModal
        isOpen={isTaskModalOpen}
        onClose={() => {
          setIsTaskModalOpen(false);
          setTaskToEdit(null);
        }}
        taskToEdit={taskToEdit}
        defaultProjectId={project.id}
        defaultProjectName={project.title}
        defaultClientId={project.clientId}
        defaultClientName={project.clientName}
        availableColumns={project.columns}
        defaultColumn={defaultColumnForNewTask}
      />

      {/* Gantt Full Modal */}
      <ProjectGanttModal
        isOpen={isGanttModalOpen}
        onClose={() => setIsGanttModalOpen(false)}
        project={project}
        tasks={filteredTasks}
        onSelectTask={handleOpenEditTask}
      />
    </div>
  );
}
