"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import Button from "@/components/ui/Button";
import Input from "@/components/ui/Input";
import { toast } from "@/components/ui/toast";
import {
  createWorkspaceProjectAction,
  renameWorkspaceProjectAction,
  setProjectArchivedAction,
} from "@/server/actions/workspaces";
import { useRouter } from "next/navigation";
import { projectKeyPathSegment } from "@/shared/projectKeyRoutes";

interface ProjectRow {
  id: string;
  key: string;
  name: string;
  archivedAt?: string | null;
}

interface WorkspaceProjectsClientProps {
  workspaceId: string;
  projects: ProjectRow[];
  kanbanEnabled?: boolean;
}

const WorkspaceProjectsClient: React.FC<WorkspaceProjectsClientProps> = ({
  workspaceId,
  projects,
  kanbanEnabled = false,
}) => {
  const [key, setKey] = useState("");
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const router = useRouter();

  const sorted = useMemo(() => {
    return [...projects].sort((a, b) => a.key.localeCompare(b.key));
  }, [projects]);

  const handleCreate = async () => {
    const trimmedKey = key.trim().toUpperCase();
    const trimmedName = name.trim();
    if (trimmedKey.length < 2 || trimmedName.length < 2) {
      toast.error("Укажите ключ и название продукта");
      return;
    }

    setCreating(true);
    const res = await createWorkspaceProjectAction({
      workspaceId,
      key: trimmedKey,
      name: trimmedName,
    });
    setCreating(false);

    if (!res.ok) {
      toast.error("Не удалось создать продукт", res.formError ?? "Попробуйте позже.");
      return;
    }

    setKey("");
    setName("");
    toast.success("Product created");
    router.refresh();
  };

  const handleArchiveToggle = async (projectId: string, archived: boolean) => {
    const res = await setProjectArchivedAction({ workspaceId, projectId, archived });
    if (!res.ok) {
      toast.error("Не удалось обновить продукт", res.formError ?? "Попробуйте позже.");
      return;
    }
    toast.success(kanbanEnabled ? archived ? "Доска удалена" : "Доска восстановлена" : archived ? "Product archived" : "Product restored");
    router.refresh();
  };

  const handleRename = async (event: React.FormEvent<HTMLFormElement>, projectId: string) => {
    event.preventDefault();
    const form = event.currentTarget;
    const name = String(new FormData(form).get("name") ?? "");
    const res = await renameWorkspaceProjectAction({ workspaceId, projectId, name });
    if (!res.ok) {
      toast.error("Не удалось переименовать доску", res.formError);
      return;
    }
    form.closest("details")?.removeAttribute("open");
    toast.success("Название доски сохранено");
    router.refresh();
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-white">{kanbanEnabled ? "Доски" : "Products"}</h2>
        <span className="text-xs text-white/40">{projects.length} total</span>
      </div>

      <div className="surface rounded-[var(--radius-lg)] p-4">
        <div className="grid gap-3 md:grid-cols-[140px_minmax(0,1fr)_auto]">
          <div className="space-y-1">
            <Input
              value={key}
              onChange={(event) =>
                setKey(
                  event.target.value
                    .toUpperCase()
                    .replace(/[^A-Z0-9]/g, "")
                    .slice(0, 10)
                )
              }
              placeholder="KEY"
              className="h-7 text-[11px] uppercase"
              maxLength={10}
            />
            <p className="px-1 text-[10px] text-white/35">
              2–10 symbols, keep short
            </p>
          </div>
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={kanbanEnabled ? "Название доски" : "Product name"}
            className="h-7 text-[11px]"
            maxLength={60}
          />
          <Button
            variant="primary"
            className="h-7 px-3 text-[11px]"
            onClick={handleCreate}
            disabled={creating}
          >
            {creating ? "Creating..." : kanbanEnabled ? "Создать доску" : "Add"}
          </Button>
        </div>
      </div>

      <div className="surface rounded-[var(--radius-lg)]">
        <div className="grid grid-cols-[140px_minmax(0,1fr)_auto] gap-2 border-b border-white/5 px-4 py-2 text-[10px] uppercase tracking-wide text-white/40">
          <span>Key</span>
          <span>Name</span>
          <span className="text-right">Actions</span>
        </div>
        <div className="divide-y divide-white/5">
          {sorted.length === 0 ? (
            <div className="px-4 py-4 text-sm text-[var(--color-text-secondary)]">
              Продуктов пока нет.
            </div>
          ) : (
            sorted.map((project) => (
              <div
                key={project.id}
                className="grid grid-cols-[140px_minmax(0,1fr)_auto] items-center gap-2 px-4 py-2"
              >
                <span className="text-xs text-white/80">{project.key}</span>
                <div className="min-w-0 text-sm text-white">
                  {kanbanEnabled && !project.archivedAt ? (
                    <Link href={`/${projectKeyPathSegment(project.key)}/kanban`} className="break-words hover:underline">{project.name}</Link>
                  ) : project.name}
                  {project.archivedAt ? (
                    <span className="ml-2 rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] text-white/60">
                      {kanbanEnabled ? "Удалена" : "archived"}
                    </span>
                  ) : null}
                  {kanbanEnabled && !project.archivedAt && (
                    <details className="mt-1">
                      <summary className="cursor-pointer text-xs text-white/65">Переименовать доску</summary>
                      <form className="mt-2 flex flex-wrap gap-2" onSubmit={(event) => void handleRename(event, project.id)}>
                        <Input name="name" aria-label="Новое название доски" defaultValue={project.name} required minLength={2} maxLength={60} className="h-7 min-w-0 text-xs" />
                        <Button type="submit" variant="ghost" className="h-7 px-2 text-xs">Сохранить</Button>
                      </form>
                    </details>
                  )}
                </div>
                <div className="flex justify-end">
                  <Button
                    variant="ghost"
                    className="h-6 px-2 text-[11px]"
                    onClick={() => handleArchiveToggle(project.id, !project.archivedAt)}
                  >
                    {kanbanEnabled ? project.archivedAt ? "Восстановить" : "Удалить доску" : project.archivedAt ? "Restore" : "Archive"}
                  </Button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

export default WorkspaceProjectsClient;
