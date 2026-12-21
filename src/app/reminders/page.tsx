import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/server/auth/session";
import { getCurrentWorkspaceId } from "@/server/auth/workspace";
import { getDeadlineReminders } from "@/server/queries/deadlineReminders";

const dateFormat = new Intl.DateTimeFormat("ru-RU", {
  dateStyle: "long",
  timeZone: "UTC",
});

export default async function RemindersPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/signin?redirect=%2Freminders");

  const workspaceId = await getCurrentWorkspaceId();
  if (!workspaceId) redirect("/welcome");
  const { today, reminders } = await getDeadlineReminders(user, workspaceId);

  return (
    <section className="mx-auto max-w-3xl space-y-4 p-5">
      <h1 className="text-xl font-semibold">Напоминания о сроках</h1>
      <p className="text-sm text-white/65">
        Просроченные задачи и задачи со сроком сегодня или в ближайшие семь дней.
      </p>
      {reminders.length === 0 ? (
        <p className="rounded-lg border border-white/10 p-4 text-sm">
          У вас нет задач с приближающимся или истекшим сроком.
        </p>
      ) : (
        <ul className="divide-y divide-white/10 rounded-lg border border-white/10">
          {reminders.map(({ ref, title, dueDate }) => (
            <li key={ref} className="flex flex-wrap items-baseline justify-between gap-2 p-3">
              <Link
                href={`/tasks/${encodeURIComponent(ref)}`}
                className="min-w-0 break-words hover:underline"
              >
                <span className="mr-2 text-sm text-white/60">{ref}</span>
                {title}
              </Link>
              <p className={dueDate < today ? "text-sm text-rose-300" : "text-sm text-white/70"}>
                {dueDate < today ? "Просрочено · " : dueDate === today ? "Сегодня · " : ""}
                <time dateTime={dueDate}>{dateFormat.format(new Date(dueDate))}</time>
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
