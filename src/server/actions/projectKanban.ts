"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { ProjectRole } from "@prisma/client";
import { hasProjectRole } from "@/server/auth/access";
import { getCurrentUser } from "@/server/auth/session";
import { getCurrentWorkspaceId } from "@/server/auth/workspace";
import { createApiIssue } from "@/server/api/zero-domain";
import { moveKanbanCard, saveKanbanColumn } from "@/server/ui/zero-project-kanban";
import { usesZeroUiStore } from "@/server/ui/zero-legacy";
import { getProjectById } from "@/server/queries/projects";

const uuid = z.uuid();
const commands = z.discriminatedUnion("type", [
  z.object({ type: z.literal("column"), columnId: uuid.optional(), name: z.string().trim().min(1).max(80) }),
  z.object({
    type: z.literal("create"),
    columnId: uuid,
    title: z.string().trim().min(1).max(240),
    description: z.string().trim().max(8000),
  }),
  z.object({ type: z.literal("move"), issueId: uuid, columnId: uuid }),
  z.object({ type: z.literal("reorder"), issueId: uuid, direction: z.enum(["up", "down"]) }),
]);

export async function changeProjectKanban(projectId: string, command: z.input<typeof commands>) {
  const validated = commands.safeParse(command);
  if (!uuid.safeParse(projectId).success || !validated.success || !usesZeroUiStore()) {
    return { ok: false as const, formError: "Проверьте данные доски." };
  }
  const input = validated.data;
  const user = await getCurrentUser();
  const workspaceId = await getCurrentWorkspaceId();
  if (!user || !workspaceId || !(await hasProjectRole(
    user, projectId, input.type === "column" ? ProjectRole.ADMIN : ProjectRole.MEMBER, { workspaceId }
  ))) {
    return { ok: false as const, formError: "Недостаточно прав." };
  }
  const actor = { userId: user.id, workspaceId, projectId };
  try {
    if (input.type === "column") {
      await saveKanbanColumn(actor, input);
    } else if (input.type === "create") {
      const project = await getProjectById(projectId, workspaceId, user);
      if (!project) return { ok: false as const, formError: "Доска не найдена." };
      await createApiIssue({ id: user.id, email: null, name: user.name }, {
        projectKey: project.key,
        kanbanColumnId: input.columnId,
        title: input.title,
        description: input.description || null,
        type: "TASK",
        priority: "MEDIUM",
        status: "TODO",
        tags: [],
      });
    } else {
      await moveKanbanCard(actor, input);
    }

    revalidatePath("/[projectKey]/kanban", "page");
    return { ok: true as const };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const userErrors = [
      "Колонка с таким названием уже есть.",
      "Колонка не найдена. Обновите доску.",
      "Карточка не найдена.",
      "Нет доступа к изменению доски.",
    ];
    return { ok: false as const, formError: userErrors.includes(message) ? message : "Не удалось обновить доску." };
  }
}
