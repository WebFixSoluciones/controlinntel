import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  addCalendarDays,
  buildGanttTimeline,
  formatGanttRange,
  formatShortDayMonth,
  isTaskCompleted,
  resolvePhaseLabel,
} from "./project-gantt.ts";
import type { ClientProjectTask, Project } from "@/types";

const sampleProject: Project = {
  id: "proj-1",
  title: "IPROTEL",
  description: "",
  type: "cliente",
  clientId: "cli-1",
  clientName: "GUALOTO RAMIREZ PAULO CESAR",
  startDate: "2026-11-16",
  endDate: "2026-12-16",
  estimatedBudget: 500,
  executedCost: 100,
  status: "en_proceso",
  isDeleted: false,
  columns: [
    { id: "col-init", label: "Inicio", color: "slate" },
    { id: "col-prog", label: "En Proceso", color: "blue" },
    { id: "col-done", label: "Entregado", color: "emerald" },
  ],
  createdAt: "2026-11-16T00:00:00.000Z",
  updatedAt: "2026-11-16T00:00:00.000Z",
};

function makeTask(overrides: Partial<ClientProjectTask>): ClientProjectTask {
  return {
    id: "task-1",
    projectId: "proj-1",
    clientId: "cli-1",
    clientName: "GUALOTO RAMIREZ PAULO CESAR",
    title: "Configurar IPv6",
    description: "",
    boardFlow: "general",
    column: "col-prog",
    priority: "media",
    assignedTo: "ANABEL VALLE",
    startDate: "2026-11-20",
    dueDate: "2026-11-23",
    estimatedBudget: 0,
    executedCost: 0,
    checklist: [],
    notesThread: [],
    createdAt: "2026-11-16T00:00:00.000Z",
    updatedAt: "2026-11-16T00:00:00.000Z",
    ...overrides,
  };
}

describe("project-gantt timeline helpers", () => {
  it("computes accurate calendar-day bars, status, custom phase labels and today line without UTC shift", () => {
    const tasks: ClientProjectTask[] = [
      makeTask({
        id: "t-done",
        title: "Levantamiento inicial",
        column: "col-done",
        startDate: "2026-11-16",
        dueDate: "2026-11-18",
      }),
      makeTask({
        id: "t-overdue",
        title: "Configurar IPv6",
        column: "col-prog",
        startDate: "2026-11-20",
        dueDate: "2026-11-23",
      }),
      makeTask({
        id: "t-active",
        title: "Pruebas de enlace",
        column: "col-init",
        startDate: "2026-11-26",
        dueDate: "2026-12-05",
      }),
    ];

    const timeline = buildGanttTimeline(sampleProject, tasks, "2026-11-25");

    assert.equal(timeline.completedCount, 1);
    assert.equal(timeline.overdueCount, 1);
    assert.equal(timeline.progressPercent, 33);
    assert.equal(timeline.rows.length, 3);
    assert.ok(timeline.ticks.length >= 2 && timeline.ticks.length <= 5);
    assert.ok(timeline.todayPercent !== null && timeline.todayPercent > 0 && timeline.todayPercent < 100);

    // Rows are sorted chronologically
    assert.equal(timeline.rows[0].task.id, "t-done");
    assert.equal(timeline.rows[0].status, "completed");
    assert.equal(timeline.rows[0].phaseLabel, "Entregado");
    assert.equal(timeline.rows[0].bar.durationDays, 3);

    assert.equal(timeline.rows[1].task.id, "t-overdue");
    assert.equal(timeline.rows[1].status, "overdue");
    assert.equal(timeline.rows[1].phaseLabel, "En Proceso");
    assert.equal(timeline.rows[1].bar.durationDays, 4);

    assert.equal(timeline.rows[2].task.id, "t-active");
    assert.equal(timeline.rows[2].status, "active");
    assert.equal(timeline.rows[2].phaseLabel, "Inicio");

    // Bars stay strictly inside [0, 100]
    for (const row of timeline.rows) {
      assert.ok(row.bar.leftPercent >= 0);
      assert.ok(row.bar.widthPercent > 0);
      assert.ok(row.bar.leftPercent + row.bar.widthPercent <= 100.01);
    }
  });

  it("handles single-day milestone tasks and reversed dates gracefully", () => {
    const tasks: ClientProjectTask[] = [
      makeTask({
        id: "t-milestone",
        title: "Corte de fibra",
        startDate: "2026-12-01",
        dueDate: "2026-12-01",
      }),
      makeTask({
        id: "t-reversed",
        title: "Fecha invertida",
        startDate: "2026-12-10",
        dueDate: "2026-12-04",
      }),
    ];

    const timeline = buildGanttTimeline(sampleProject, tasks, "2027-01-10");
    assert.equal(timeline.todayPercent, null);

    const milestone = timeline.rows.find((r) => r.task.id === "t-milestone");
    assert.ok(milestone);
    assert.equal(milestone.bar.isMilestone, true);
    assert.equal(milestone.bar.durationDays, 1);

    const reversed = timeline.rows.find((r) => r.task.id === "t-reversed");
    assert.ok(reversed);
    assert.equal(reversed.bar.startDate, "2026-12-04");
    assert.equal(reversed.bar.endDate, "2026-12-04");
  });

  it("formats dates cleanly in Spanish and resolves custom/last columns", () => {
    assert.equal(addCalendarDays("2026-11-30", 1), "2026-12-01");
    assert.equal(formatShortDayMonth("2026-11-23"), "23 nov");
    assert.equal(formatGanttRange("2026-11-16", "2026-12-16"), "16/11/2026 – 16/12/2026");
    assert.equal(isTaskCompleted(makeTask({ column: "col-done" }), sampleProject), true);
    assert.equal(resolvePhaseLabel(makeTask({ column: "col-1799999" }), sampleProject), "Sin fase");
  });

  it("mounts ProjectModal inside activeWorkspaceProject branch and removes raw LaTeX from ProjectWorkspace", () => {
    const rootDir = process.cwd();
    const managerSrc = fs.readFileSync(
      path.resolve(rootDir, "src/components/modules/projects/ProjectsManager.tsx"),
      "utf8"
    );
    const workspaceSrc = fs.readFileSync(
      path.resolve(rootDir, "src/components/modules/projects/ProjectWorkspace.tsx"),
      "utf8"
    );

    const branchStart = managerSrc.indexOf("if (activeWorkspaceProject)");
    const branchEnd = managerSrc.indexOf("return (", branchStart + 40);
    const workspaceBranch = managerSrc.slice(branchStart, branchEnd > branchStart ? branchEnd : branchStart + 700);
    assert.ok(
      workspaceBranch.includes("<ProjectWorkspace") && workspaceBranch.includes("<ProjectModal"),
      "ProjectsManager debe montar ProjectModal junto a ProjectWorkspace para que el botón Editar funcione"
    );

    assert.ok(
      !workspaceSrc.includes("$\\rightarrow$"),
      "ProjectWorkspace no debe mostrar sintaxis LaTeX rota en el cronograma"
    );
    assert.ok(
      workspaceSrc.includes("<ProjectGanttChart"),
      "ProjectWorkspace debe usar ProjectGanttChart para un diagrama Gantt limpio y real"
    );
  });
});
