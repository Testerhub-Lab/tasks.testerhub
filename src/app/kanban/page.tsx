import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getWorkspaceRole } from "@/server/auth/access";
import { getCurrentUser } from "@/server/auth/session";
import { getCurrentWorkspaceId } from "@/server/auth/workspace";
import { getProjects } from "@/server/queries/projects";
import { usesZeroUiStore } from "@/server/ui/zero-legacy";
import { projectKeyPathSegment } from "@/shared/projectKeyRoutes";

export const dynamic = "force-dynamic";

export default async function KanbanBoardsPage() {
  if (!usesZeroUiStore()) notFound();
  const user = await getCurrentUser();
  const workspaceId = await getCurrentWorkspaceId();
  if (!user || !workspaceId) redirect("/signin?redirect=/kanban");
  const [projects, role] = await Promise.all([getProjects(workspaceId, user), getWorkspaceRole(user, workspaceId)]);
  return (
    <main className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Доски</h1>
        {role === "ADMIN" && <Link href="/settings/workspace#projects" className="text-sm text-white/75 underline">Управление досками</Link>}
      </div>
      {projects.length ? (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {projects.map((project) => (
            <li key={project.id}>
              <Link href={`/${projectKeyPathSegment(project.key)}/kanban`} className="block rounded-xl border border-white/10 bg-white/[0.03] p-4 hover:bg-white/10">
                <span className="block text-xs text-white/60">{project.key}</span>
                <span className="break-words">{project.name}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : <p className="text-white/65">Доступных досок пока нет.</p>}
    </main>
  );
}
