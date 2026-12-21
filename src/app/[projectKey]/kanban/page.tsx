import Link from "next/link";
import { notFound } from "next/navigation";
import { ProjectRole } from "@prisma/client";
import ProjectKanbanClient from "@/components/board/ProjectKanbanClient";
import { getProjectAccess, projectRoleAtLeast } from "@/server/auth/access";
import { getProjectKanban } from "@/server/queries/projectKanban";
import { usesZeroUiStore } from "@/server/ui/zero-legacy";
import { resolveProjectRouteContext } from "../projectRoute";

export default async function ProjectKanbanPage({ params }: { params: Promise<{ projectKey: string }> }) {
  if (!usesZeroUiStore()) notFound();
  const { projectKey } = await params;
  const project = await resolveProjectRouteContext({ projectKey, searchParams: {}, viewPath: "/kanban" });
  const access = await getProjectAccess(project.user, project.id, { workspaceId: project.workspaceId });
  if (!access) notFound();
  const board = await getProjectKanban(project.id, project.workspaceId);
  if (!board) notFound();
  const canManage = projectRoleAtLeast(access.role, ProjectRole.ADMIN);

  return (
    <main className="space-y-4">
      <header className="space-y-2">
        <nav className="flex flex-wrap gap-3 text-sm text-white/65">
          <Link href="/kanban" className="hover:underline">Все доски</Link>
          {canManage && <Link href="/settings/workspace#members" className="hover:underline">Участники</Link>}
        </nav>
        <h1 className="text-2xl font-semibold">{board.name}</h1>
        <p className="text-sm text-white/65">Владелец доски: {board.owner}. Доступ у участников рабочего пространства.</p>
      </header>
      <ProjectKanbanClient
        projectId={project.id}
        projectKey={project.key}
        columns={board.columns}
        canManage={canManage}
        canWrite={projectRoleAtLeast(access.role, ProjectRole.MEMBER)}
      />
    </main>
  );
}
