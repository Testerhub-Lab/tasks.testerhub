import { getZeroPool } from "@/zero/db";

export type KanbanCard = { id: string; number: number; title: string; dueDate: string | null };
export type KanbanColumn = { id: string; name: string; cards: KanbanCard[] };

export async function getProjectKanban(projectId: string, workspaceId: string) {
  const { rows } = await getZeroPool().query<{
    column_id: string;
    column_name: string;
    card_id: string | null;
    card_number: number;
    card_title: string;
    due_date: string | null;
    board_name: string;
    owner_name: string;
  }>(
    `SELECT state.id AS column_id, coalesce(state.board_label, state.name) AS column_name,
            issue.id AS card_id, issue.number AS card_number, issue.title AS card_title,
            issue.due_date::text, project.name AS board_name,
            coalesce(owner.display_name, 'Пользователь') AS owner_name
     FROM projects AS project
     JOIN users AS owner ON owner.id = project.created_by_id
     JOIN workflow_states AS state ON state.workflow_id = project.workflow_id
       AND state.workspace_id = project.workspace_id AND state.archived_at IS NULL
     LEFT JOIN issues AS issue ON issue.project_id = project.id
       AND issue.state_id = state.id AND issue.archived_at IS NULL
     WHERE project.id = $1 AND project.workspace_id = $2 AND project.archived_at IS NULL
     ORDER BY state.rank, state.id, issue.rank, issue.id`,
    [projectId, workspaceId]
  );

  const board = rows[0];
  if (!board) return null;
  const columns = new Map<string, KanbanColumn>();
  for (const row of rows) {
    const column = columns.get(row.column_id) ?? {
      id: row.column_id,
      name: row.column_name,
      cards: [],
    };
    if (row.card_id) {
      column.cards.push({ id: row.card_id, number: row.card_number, title: row.card_title, dueDate: row.due_date });
    }
    columns.set(row.column_id, column);
  }
  return { name: board.board_name, owner: board.owner_name, columns: [...columns.values()] };
}
