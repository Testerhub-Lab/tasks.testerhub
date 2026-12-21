import { Status } from "@prisma/client";
import prisma from "@/lib/prisma";
import { getAccessibleProjectIds, type AccessUser } from "../auth/access";
import { usesZeroUiStore } from "../ui/zero-legacy";
import { getZeroPool } from "@/zero/db";

type DeadlineReminder = {
  ref: string;
  title: string;
  dueDate: string;
};

const defaultLimit = 100;

export async function getDeadlineReminders(
  user: AccessUser,
  workspaceId: string,
  now = new Date()
) {
  const today = now.toISOString().slice(0, 10);
  const cutoff = new Date(today);
  cutoff.setUTCDate(cutoff.getUTCDate() + 8);

  const projectIds = await getAccessibleProjectIds(user, workspaceId);
  let reminders: DeadlineReminder[] = [];
  if (projectIds.length && usesZeroUiStore()) {
    const { rows } = await getZeroPool().query<DeadlineReminder>(
      `SELECT project.key || '-' || issue.number AS ref,
              issue.title,
              issue.due_date::text AS "dueDate"
       FROM issues AS issue
       JOIN projects AS project ON project.id = issue.project_id
       JOIN workflow_states AS state ON state.id = issue.state_id
       JOIN issue_participants AS participant
         ON participant.issue_id = issue.id AND participant.role = 'ASSIGNEE'
       WHERE issue.workspace_id = $1 AND issue.project_id = ANY($2::uuid[])
         AND participant.user_id = $3
         AND issue.archived_at IS NULL AND project.archived_at IS NULL
         AND state.category NOT IN ('COMPLETED', 'CANCELED')
         AND issue.due_date < $4::date
       ORDER BY issue.due_date, issue.id
       LIMIT $5`,
      [workspaceId, projectIds, user.id, cutoff.toISOString().slice(0, 10), defaultLimit]
    );
    reminders = rows;
  } else if (projectIds.length) {
    const tasks = await prisma.task.findMany({
      where: {
        projectId: { in: projectIds },
        assigneeId: user.id,
        status: { notIn: [Status.DONE, Status.REJECT] },
        isDeleted: false,
        dueDate: { lt: cutoff },
      },
      select: { id: true, key: true, title: true, dueDate: true },
      orderBy: [{ dueDate: "asc" }, { id: "asc" }],
      take: defaultLimit,
    });
    reminders = tasks.flatMap(({ id, key, title, dueDate }) =>
      dueDate ? [{ ref: key ?? id, title, dueDate: dueDate.toISOString().slice(0, 10) }] : []
    );
  }
  return { today, reminders };
}
