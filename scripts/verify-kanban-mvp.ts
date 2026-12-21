import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Role } from "@prisma/client";
import { addApiComment, createApiIssue, createApiProject, getApiIssue, updateApiIssue } from "@/server/api/zero-domain";
import { getAccessibleProjectIds, getProjectAccess } from "@/server/auth/access";
import { hashPassword } from "@/server/auth/password";
import { registerZeroPasswordUser } from "@/server/auth/zero-store";
import { getDeadlineReminders } from "@/server/queries/deadlineReminders";
import { getProjectKanban } from "@/server/queries/projectKanban";
import { moveKanbanCard, saveKanbanColumn } from "@/server/ui/zero-project-kanban";
import { updateZeroTaskForUI } from "@/server/ui/zero-actions";
import { renameZeroProject, setZeroProjectArchived } from "@/server/ui/zero-workspace-actions";
import { getZeroPool } from "@/zero/db";

const url = new URL(process.env.ZERO_UPSTREAM_DB ?? "postgres://invalid");
assert.equal(url.hostname, "127.0.0.1", "Use an isolated PostgreSQL instance");
assert.equal(url.pathname, "/pulsar", "Use the local practice database");
assert.equal(process.env.PULSAR_AUTH_STORE, "zero");
const password = process.env.KANBAN_DEMO_PASSWORD;
assert.ok(password, "Set KANBAN_DEMO_PASSWORD for local test accounts");

const pool = getZeroPool();
const suffix = randomUUID().slice(0, 6);
const key = (prefix: string) => `${prefix}${suffix.toUpperCase()}`;

async function main(demoPassword: string) {
  const passwordHash = await hashPassword(demoPassword);
  async function register(role: string) {
    return registerZeroPasswordUser({
      email: `${role.toLowerCase().replaceAll(" ", "-")}-${suffix}@example.test`,
      displayName: role,
      passwordHash,
    });
  }

  const owner = await register("Kanban Owner");
  const member = await register("Kanban Member");
  const viewer = await register("Kanban Viewer");
  const outsider = await register("Outsider");
  const { rows: [{ workspace_id: workspaceId }] } = await pool.query<{ workspace_id: string }>(
    "SELECT workspace_id FROM workspace_members WHERE user_id = $1 AND role = 'OWNER'", [owner.id]
  );
  for (const [user, role] of [[member, "MEMBER"], [viewer, "VIEWER"]] as const) {
    await pool.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, $3)", [workspaceId, user.id, role]);
  }

  const ownerUser = { id: owner.id, name: owner.displayName, email: null };
  const memberUser = { id: member.id, name: member.displayName, email: null };
  const ownerAccess = { id: owner.id, role: Role.USER };
  const board = await createApiProject(ownerUser, { workspaceId, key: key("M"), name: "Проверка MVP" });
  const neighbor = await createApiProject(ownerUser, { workspaceId, key: key("B"), name: "Соседняя доска" });
  const ownerActor = { userId: owner.id, workspaceId, projectId: board.id };
  const memberActor = { ...ownerActor, userId: member.id };

  const create = (title: string, kanbanColumnId?: string) =>
    createApiIssue(memberUser, {
      projectKey: board.key, kanbanColumnId, title, description: "Демо", status: "TODO",
      priority: "MEDIUM", type: "TASK", tags: [], assigneeId: owner.id,
    });

  assert.ok((await getAccessibleProjectIds(ownerAccess, workspaceId)).includes(board.id));
  assert.equal((await getProjectAccess({ id: viewer.id, role: Role.USER }, board.id))?.role, "VIEWER");
  assert.equal(await getProjectAccess({ id: outsider.id, role: Role.USER }, board.id), null);
  const oldCard = await create("Карточка до изменения колонок");
  const before = await getProjectKanban(board.id, workspaceId);
  assert.ok(before);
  const todo = before.columns.find((column) => column.name === "Todo");
  assert.ok(todo);
  assert.equal(todo.cards[0].id, oldCard.id);

  const todoId = await saveKanbanColumn(ownerActor, { columnId: todo.id, name: "Запланировано" });
  assert.notEqual(todoId, todo.id, "Existing shared workflows must be detached");
  assert.ok((await getProjectKanban(neighbor.id, workspaceId))?.columns.some((column) => column.id === todo.id));
  assert.equal((await getProjectKanban(board.id, workspaceId))?.columns.find((column) => column.id === todoId)?.cards[0].id, oldCard.id);

  const columnId = await saveKanbanColumn(ownerActor, { name: "Приёмка" });
  await saveKanbanColumn(ownerActor, { columnId, name: "На согласовании" });
  await assert.rejects(() => saveKanbanColumn(ownerActor, { name: "на согласовании" }));
  await assert.rejects(() => saveKanbanColumn(memberActor, { name: "Чужая настройка" }));
  await assert.rejects(() => create("Карточка в чужой колонке", todo.id));

  const first = await create("Первая карточка", columnId);
  const second = await create("Вторая карточка", columnId);
  await moveKanbanCard(memberActor, { issueId: oldCard.id, columnId });
  await moveKanbanCard(memberActor, { issueId: oldCard.id, direction: "up" });
  await moveKanbanCard(memberActor, { issueId: first.id, direction: "down" });
  const current = await getProjectKanban(board.id, workspaceId);
  assert.deepEqual(current?.columns.find((column) => column.id === columnId)?.cards.map((card) => card.id), [oldCard.id, first.id, second.id]);
  await assert.rejects(() => moveKanbanCard({ ...ownerActor, userId: viewer.id }, { issueId: first.id, direction: "up" }));
  await assert.rejects(() => moveKanbanCard({ ...ownerActor, userId: outsider.id }, { issueId: first.id, direction: "up" }));
  await assert.rejects(() => moveKanbanCard(memberActor, { issueId: first.id, columnId: todo.id }));

  await updateApiIssue(memberUser, first.key, { title: "Заголовок изменён", description: "Описание изменено" });
  await addApiComment(memberUser, first.key, { text: "Карточка проверена" });
  const date = new Date().toISOString().slice(0, 10);
  await updateZeroTaskForUI({ user: memberUser, workspaceID: workspaceId, issueID: first.id, dueDate: date, assigneeID: member.id });
  const detail = await getApiIssue(ownerUser, first.key);
  assert.equal(detail.title, "Заголовок изменён");
  assert.equal(detail.description, "Описание изменено");
  assert.equal(detail.assignee?.id, member.id);
  assert.deepEqual(detail.comments.map((comment) => comment.text), ["Карточка проверена"]);
  assert.ok((await getDeadlineReminders({ id: member.id, role: Role.USER }, workspaceId)).reminders.some((item) => item.ref === first.key && item.dueDate === date));

  const projectInput = { actorID: owner.id, workspaceID: workspaceId, projectID: board.id };
  await assert.rejects(() => renameZeroProject({ ...projectInput, actorID: member.id, name: "Нет прав" }));
  await renameZeroProject({ ...projectInput, name: "Доска команды" });
  assert.equal((await getProjectKanban(board.id, workspaceId))?.name, "Доска команды");
  await setZeroProjectArchived({ ...projectInput, archived: true });
  assert.equal(await getProjectKanban(board.id, workspaceId), null);
  assert.ok(!(await getAccessibleProjectIds(ownerAccess, workspaceId)).includes(board.id));
  await assert.rejects(() => moveKanbanCard(ownerActor, { issueId: first.id, direction: "down" }));
  await setZeroProjectArchived({ ...projectInput, archived: false });
  assert.equal((await getApiIssue(ownerUser, first.key)).comments[0].text, "Карточка проверена");

  console.log(JSON.stringify({
    checks: [
      "board ownership and roles", "create, list, rename, delete to archive and restore",
      "add and rename column, existing data and board isolation",
      "create, edit, move, persist order, assign, due date and comment",
      "viewer, outsider and cross-board column rejection",
    ],
    demo: { owner: owner.email, member: member.email, viewer: viewer.email, projectKey: board.key },
  }));
}

main(password).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => pool.end());
