import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { getZeroPool } from "@/zero/db";
import { rankAfter } from "@/zero/stage3";

type Actor = { workspaceId: string; projectId: string; userId: string };
type Board = { workflow_id: string; key: string; shared: boolean };
type ColumnInput = { name: string; columnId?: string };
type MoveInput =
  | { issueId: string; columnId: string }
  | { issueId: string; direction: "up" | "down" };

async function editBoard<T>(
  actor: Actor,
  minimumRole: "ADMIN" | "MEMBER",
  operation: (client: PoolClient, board: Board) => Promise<T>
) {
  const client = await getZeroPool().connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<Board>(
      `SELECT project.workflow_id, project.key, workflow.is_default OR EXISTS (
         SELECT 1 FROM projects AS other
         WHERE other.workflow_id = project.workflow_id AND other.id <> project.id
       ) AS shared
       FROM projects AS project
       JOIN workflows AS workflow ON workflow.id = project.workflow_id
       JOIN workspaces AS workspace ON workspace.id = project.workspace_id
       JOIN workspace_members AS member
         ON member.workspace_id = project.workspace_id AND member.user_id = $3
       WHERE project.id = $1 AND project.workspace_id = $2
         AND project.archived_at IS NULL AND workspace.archived_at IS NULL
         AND (member.role IN ('OWNER', 'ADMIN') OR ($4 = 'MEMBER' AND member.role = 'MEMBER'))
       FOR UPDATE OF project`,
      [actor.projectId, actor.workspaceId, actor.userId, minimumRole]
    );
    if (!rows[0]) throw new Error("Нет доступа к изменению доски.");
    const result = await operation(client, rows[0]);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function makePrivateWorkflow(client: PoolClient, actor: Actor, board: Board) {
  if (!board.shared) return { id: board.workflow_id, copiedIds: new Map<string, string>() };

  const id = randomUUID();
  await client.query(
    `INSERT INTO workflows (id, workspace_id, name) VALUES ($1, $2, $3)`,
    [id, actor.workspaceId, `Kanban ${board.key}`]
  );
  // Remap the board and its cards in one statement so immediate foreign keys
  // see matching workflow IDs. Archived cards need the same remapping.
  const { rows } = await client.query<{ previous: string; current: string }>(
    `WITH state_ids AS MATERIALIZED (
       SELECT id AS previous, gen_random_uuid() AS current, name, board_label,
              category, color, rank, archived_at
       FROM workflow_states WHERE workflow_id = $1
     ), copied AS (
       INSERT INTO workflow_states (
         id, workspace_id, workflow_id, name, board_label, category, color, rank, archived_at
       )
       SELECT current, $2, $3, name, board_label, category, color, rank, archived_at FROM state_ids
       RETURNING id
     ), switched AS (
       UPDATE projects SET workflow_id = $3, updated_at = now() WHERE id = $4 RETURNING id
     ), remapped AS (
       UPDATE issues AS issue SET workflow_id = $3, state_id = state_ids.current
       FROM state_ids, copied, switched
       WHERE issue.project_id = switched.id AND issue.state_id = state_ids.previous
         AND copied.id = state_ids.current
     )
     SELECT previous, current FROM state_ids`,
    [board.workflow_id, actor.workspaceId, id, actor.projectId]
  );
  return { id, copiedIds: new Map(rows.map((row) => [row.previous, row.current])) };
}

export async function saveKanbanColumn(actor: Actor, input: ColumnInput) {
  return editBoard(actor, "ADMIN", async (client, board) => {
    const workflow = await makePrivateWorkflow(client, actor, board);
    const { rows: columns } = await client.query<{ id: string; label: string; rank: string }>(
      `SELECT id, coalesce(board_label, name) AS label, rank FROM workflow_states
       WHERE workflow_id = $1 AND archived_at IS NULL`,
      [workflow.id]
    );
    const name = input.name.trim();
    const id = input.columnId
      ? workflow.copiedIds.get(input.columnId) ?? input.columnId
      : randomUUID();
    if (columns.some((column) => column.id !== id && column.label.toLowerCase() === name.toLowerCase())) {
      throw new Error("Колонка с таким названием уже есть.");
    }
    if (input.columnId) {
      const current = columns.find((column) => column.id === id);
      if (!current) throw new Error("Колонка не найдена. Обновите доску.");
      if (current.label === name) return id;
      await client.query(
        "UPDATE workflow_states SET board_label = $2, updated_at = now() WHERE id = $1",
        [id, name]
      );
    } else {
      await client.query(
        `INSERT INTO workflow_states (id, workspace_id, workflow_id, name, board_label, category, rank)
         VALUES ($1, $2, $3, 'Custom column', $4, 'STARTED', $5)`,
        [id, actor.workspaceId, workflow.id, name, rankAfter(columns.map((column) => column.rank))]
      );
    }
    return id;
  });
}

export async function moveKanbanCard(actor: Actor, input: MoveInput) {
  return editBoard(actor, "MEMBER", async (client, board) => {
    const { rows: [issue] } = await client.query<{ state_id: string }>(
      `SELECT state_id FROM issues
       WHERE id = $1 AND project_id = $2 AND archived_at IS NULL FOR UPDATE`,
      [input.issueId, actor.projectId]
    );
    if (!issue) throw new Error("Карточка не найдена.");

    const columnId = "columnId" in input ? input.columnId : issue.state_id;
    const target = await client.query(
      `SELECT 1 FROM workflow_states WHERE id = $1 AND workflow_id = $2 AND archived_at IS NULL`,
      [columnId, board.workflow_id]
    );
    if (!target.rowCount) throw new Error("Колонка не найдена. Обновите доску.");
    if ("columnId" in input && columnId === issue.state_id) return;

    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM issues WHERE project_id = $1 AND state_id = $2 AND archived_at IS NULL
       ORDER BY rank, id FOR UPDATE`,
      [actor.projectId, columnId]
    );
    const ids = rows.map((row) => row.id);
    if ("direction" in input) {
      const index = ids.indexOf(input.issueId);
      const adjacent = index + (input.direction === "up" ? -1 : 1);
      if (adjacent < 0 || adjacent >= ids.length) return;
      [ids[index], ids[adjacent]] = [ids[adjacent], ids[index]];
    } else {
      ids.push(input.issueId);
    }
    await client.query(
      `UPDATE issues AS issue
       SET state_id = $1, rank = lpad((ordered.ordinality * 1024)::text, 20, '0'),
           updated_at = CASE WHEN issue.id = $3 THEN now() ELSE issue.updated_at END
       FROM unnest($2::uuid[]) WITH ORDINALITY AS ordered(id, ordinality)
       WHERE issue.id = ordered.id`,
      [columnId, ids, input.issueId]
    );
    await client.query(
      `INSERT INTO audit_events (id, workspace_id, actor_id, action, entity_type, entity_id, changes)
       VALUES (gen_random_uuid(), $1, $2, 'issue.kanban_moved', 'issue', $3,
               jsonb_build_object('from', $4::uuid, 'to', $5::uuid, 'position', $6::integer))`,
      [actor.workspaceId, actor.userId, input.issueId, issue.state_id, columnId, ids.indexOf(input.issueId) + 1]
    );
  });
}
