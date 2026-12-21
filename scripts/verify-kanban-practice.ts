import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Role } from "@prisma/client";
import { createApiIssue, createApiProject } from "@/server/api/zero-domain";
import { hashPassword } from "@/server/auth/password";
import { registerZeroPasswordUser } from "@/server/auth/zero-store";
import { getDeadlineReminders } from "@/server/queries/deadlineReminders";
import { updateZeroTaskForUI } from "@/server/ui/zero-actions";
import { getZeroPool } from "@/zero/db";

const url = new URL(process.env.ZERO_UPSTREAM_DB ?? "postgres://invalid");
assert.equal(url.hostname, "127.0.0.1", "Use an isolated PostgreSQL instance");
assert.equal(url.pathname, "/pulsar", "Use the local practice database");
assert.equal(process.env.PULSAR_AUTH_STORE, "zero");
const password = process.env.KANBAN_DEMO_PASSWORD;
assert.ok(password, "Set KANBAN_DEMO_PASSWORD for the local demo accounts");

const pool = getZeroPool();
const suffix = randomUUID().slice(0, 6);
const projectKey = `K${suffix.toUpperCase()}`;
const ownerEmail = `kanban-owner-${suffix}@example.test`;
const viewerEmail = `kanban-viewer-${suffix}@example.test`;
const today = new Date();
const dateAt = (offset: number) => {
  const date = new Date(today);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
};

async function main() {
  const passwordHash = await hashPassword(password!);
  const owner = await registerZeroPasswordUser({ email: ownerEmail, displayName: "Kanban Demo Owner", passwordHash });
  const viewer = await registerZeroPasswordUser({ email: viewerEmail, displayName: "Kanban Demo Viewer", passwordHash });
  const actor = { id: owner.id, name: "Kanban Demo Owner", email: null };
  const membership = await pool.query<{ workspace_id: string }>(
    "SELECT workspace_id FROM workspace_members WHERE user_id = $1 AND role = 'OWNER'",
    [owner.id]
  );
  const workspaceId = membership.rows[0].workspace_id;
  await pool.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'VIEWER')", [workspaceId, viewer.id]);

  const project = await createApiProject(actor, { workspaceId, key: projectKey, name: "Kanban Demo" });
  const create = (title: string, assigneeId: string, status: "TODO" | "DONE" = "TODO") =>
    createApiIssue(actor, { projectKey, title, type: "TASK", priority: "MEDIUM", status, tags: [], assigneeId });
  const issues = {
    late: await create("Подготовить отчёт", owner.id),
    boundary: await create("Проверить сборку", owner.id),
    future: await create("Запланировать следующую версию", owner.id),
    finished: await create("Закрытая задача", owner.id, "DONE"),
    other: await create("Задача наблюдателя", viewer.id),
  };

  const setDueDate = (issueID: string, dueDate: string | null) =>
    updateZeroTaskForUI({ user: actor, workspaceID: workspaceId, issueID, dueDate });
  for (const [issue, offset] of [
    [issues.late, -1], [issues.boundary, 7], [issues.future, 8],
    [issues.finished, 0], [issues.other, 0],
  ] as const) {
    const { task } = await setDueDate(issue.id, dateAt(offset));
    assert.equal(task.dueDate?.toISOString().slice(0, 10), dateAt(offset));
  }
  await setDueDate(issues.late.id, dateAt(-1));
  const audit = await pool.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM audit_events WHERE entity_id = $1 AND action = 'issue.due_date_changed'",
    [issues.late.id]
  );
  assert.equal(audit.rows[0].count, 1, "Saving the same date again creates no audit duplicate");

  await assert.rejects(() => updateZeroTaskForUI({
    user: { id: viewer.id, name: "Kanban Demo Viewer" },
    workspaceID: workspaceId,
    issueID: issues.late.id,
    dueDate: dateAt(0),
  }));
  const reminders = await getDeadlineReminders({ id: owner.id, role: Role.USER }, workspaceId, today);
  assert.deepEqual(reminders.reminders.map((item) => item.ref), [issues.late.key, issues.boundary.key]);
  const viewerReminders = await getDeadlineReminders({ id: viewer.id, role: Role.USER }, workspaceId, today);
  assert.deepEqual(viewerReminders.reminders.map((item) => item.ref), [issues.other.key]);

  assert.equal((await setDueDate(issues.boundary.id, null)).task.dueDate, null);
  const afterClear = await getDeadlineReminders({ id: owner.id, role: Role.USER }, workspaceId, today);
  assert.deepEqual(afterClear.reminders.map((item) => item.ref), [issues.late.key]);
  await setDueDate(issues.boundary.id, dateAt(7));

  console.log(JSON.stringify({ ownerEmail, viewerEmail, workspaceId, projectId: project.id, projectKey, task: issues.late.key, dueDate: dateAt(-1), checks: "persistence, repeat save, role, assignment, day boundary, completed status, clearing" }));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => pool.end());
