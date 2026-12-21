"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { changeProjectKanban } from "@/server/actions/projectKanban";
import type { KanbanColumn } from "@/server/queries/projectKanban";
import { projectKeyPathSegment } from "@/shared/projectKeyRoutes";

const fieldClass = "min-w-0 rounded-md border border-white/15 bg-slate-950/40 px-2.5 py-2 text-sm text-white";
const buttonClass = "rounded-md border border-white/15 px-2.5 py-1.5 text-sm text-white hover:bg-white/10 disabled:opacity-40";

type Props = {
  projectId: string;
  projectKey: string;
  columns: KanbanColumn[];
  canManage: boolean;
  canWrite: boolean;
};

export default function ProjectKanbanClient({ projectId, projectKey, columns, canManage, canWrite }: Props) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const key = projectKeyPathSegment(projectKey);

  async function change(
    command: Parameters<typeof changeProjectKanban>[1],
    form?: HTMLFormElement
  ) {
    setPending(true);
    setError("");
    try {
      const result = await changeProjectKanban(projectId, command);
      if (!result.ok) {
        setError(result.formError);
        return;
      }
      form?.reset();
      form?.closest("details")?.removeAttribute("open");
      router.refresh();
    } catch {
      setError("Не удалось обновить доску.");
    } finally {
      setPending(false);
    }
  }

  function saveColumn(event: FormEvent<HTMLFormElement>, columnId?: string) {
    event.preventDefault();
    const form = event.currentTarget;
    void change({ type: "column", columnId, name: String(new FormData(form).get("name") ?? "") }, form);
  }

  function createCard(event: FormEvent<HTMLFormElement>, columnId: string) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    void change({
      type: "create", columnId,
      title: String(data.get("title") ?? ""),
      description: String(data.get("description") ?? ""),
    }, form);
  }

  return (
    <div className="space-y-4">
      {canManage && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => saveColumn(event)}>
          <label className="grid gap-1 text-xs text-white/70">
            Название новой колонки
            <input className={fieldClass} name="name" required maxLength={80} />
          </label>
          <button className={buttonClass} disabled={pending}>Добавить колонку</button>
        </form>
      )}
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      <div className="flex items-start gap-3 overflow-x-auto pb-5">
        {columns.map((column) => (
          <section aria-label={column.name} key={column.id} className="w-[268px] shrink-0 space-y-3 rounded-xl border border-white/10 bg-white/[0.03] p-3">
            <header className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="break-all text-sm font-semibold text-white">{column.name} <span className="text-white/45">{column.cards.length}</span></h2>
              {canManage && (
                <details className="w-full">
                  <summary className="cursor-pointer text-xs text-white/60">Переименовать колонку</summary>
                  <form className="mt-2 grid gap-2" onSubmit={(event) => saveColumn(event, column.id)}>
                    <label className="grid gap-1 text-xs text-white/70">
                      Название колонки
                      <input className={fieldClass} name="name" defaultValue={column.name} required maxLength={80} />
                    </label>
                    <button className={buttonClass} disabled={pending}>Сохранить название</button>
                  </form>
                </details>
              )}
            </header>
            <ol className="space-y-2">
              {column.cards.map((card, index) => {
                const reference = `${projectKey}-${card.number}`;
                return (
                  <li key={card.id} className="space-y-2 rounded-lg border border-white/10 bg-[var(--color-card-bg)] p-2.5">
                    <Link href={`/${key}/issues/${reference}`} className="block break-words text-sm text-white hover:underline">
                      <span className="mr-2 text-xs text-white/55">{reference}</span>{card.title}
                    </Link>
                    {card.dueDate && <time dateTime={card.dueDate} className="text-xs text-white/60">{new Date(`${card.dueDate}T00:00:00Z`).toLocaleDateString("ru-RU", { timeZone: "UTC" })}</time>}
                    {canWrite && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button type="button" className={buttonClass} disabled={pending || index === 0} aria-label={`Поднять ${reference}`} onClick={() => void change({ type: "reorder", issueId: card.id, direction: "up" })}>↑</button>
                        <button type="button" className={buttonClass} disabled={pending || index === column.cards.length - 1} aria-label={`Опустить ${reference}`} onClick={() => void change({ type: "reorder", issueId: card.id, direction: "down" })}>↓</button>
                        <select
                          aria-label={`Переместить ${reference}`}
                          className={`${fieldClass} w-full text-xs`}
                          disabled={pending}
                          value=""
                          onChange={(event) => void change({ type: "move", issueId: card.id, columnId: event.target.value })}
                        >
                          <option value="" disabled>Переместить в…</option>
                          {columns.filter((target) => target.id !== column.id).map((target) => (
                            <option key={target.id} value={target.id}>{target.name}</option>
                          ))}
                        </select>
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
            {canWrite && (
              <details>
                <summary className="cursor-pointer text-sm text-white/70">Добавить карточку</summary>
                <form className="mt-2 grid gap-2" onSubmit={(event) => createCard(event, column.id)}>
                  <label className="grid gap-1 text-xs text-white/70">
                    Название карточки
                    <input className={fieldClass} name="title" required maxLength={240} />
                  </label>
                  <label className="grid gap-1 text-xs text-white/70">
                    Описание карточки
                    <textarea className={fieldClass} name="description" rows={3} maxLength={8000} />
                  </label>
                  <button className={buttonClass} disabled={pending}>Создать карточку</button>
                </form>
              </details>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
