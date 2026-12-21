import { randomUUID } from "node:crypto";
import type { z } from "zod";
import {
  getZeroDatabase,
  getZeroPool,
  withZeroTransaction,
  type ZeroTransaction,
} from "../../zero/db";
import { recordAudit, zeroMutators } from "../../zero/mutators";
import { setZeroIssueParent } from "../queries/issueHierarchy";
import { zeroQueries } from "../../zero/queries";
import { issueKey, rankAfter } from "../../zero/stage3";
import type { WorkflowCategory, WorkspaceRole } from "../../zero/schema";
import type { ApiActor } from "./auth";
import { ApiError } from "./errors";
import { findIssueCandidateIDs } from "./issue-search";
import type {
  addCommentApiSchema,
  createIssueApiSchema,
  createProjectApiSchema,
  issueStatusSchema,
  updateIssueApiSchema,
} from "./schemas";

type CreateProjectInput = z.infer<typeof createProjectApiSchema>;
type CreateIssueInput = z.infer<typeof createIssueApiSchema> & { parentId?: string; assigneeId?: string | null };
type UpdateIssueInput = z.infer<typeof updateIssueApiSchema>;
type AddCommentInput = z.infer<typeof addCommentApiSchema>;
type ApiIssueStatus = z.infer<typeof issueStatusSchema>;
type QueryResultRows<T> = { rows: T[] } | Iterable<T>;

const statusCategory: Record<ApiIssueStatus, WorkflowCategory> = {
  NEW: "BACKLOG",
  TODO: "UNSTARTED",
  HOLD: "STARTED",
  IN_PROGRESS: "STARTED",
  TESTING: "STARTED",
  DONE: "COMPLETED",
  REJECT: "CANCELED",
};

function apiRole(role: WorkspaceRole) {
  return role === "OWNER" ? "ADMIN" : role;
}

function apiStatus(state: { name: string; category: WorkflowCategory }) {
  const byName: Record<string, ApiIssueStatus> = {
    backlog: "NEW",
    new: "NEW",
    todo: "TODO",
    hold: "HOLD",
    "in progress": "IN_PROGRESS",
    testing: "TESTING",
    done: "DONE",
    rejected: "REJECT",
    canceled: "REJECT",
    cancelled: "REJECT",
  };
  return (
    byName[state.name.trim().toLowerCase()] ??
    ({
      BACKLOG: "NEW",
      UNSTARTED: "TODO",
      STARTED: "IN_PROGRESS",
      COMPLETED: "DONE",
      CANCELED: "REJECT",
    } satisfies Record<WorkflowCategory, ApiIssueStatus>)[state.category]
  );
}

function publicUser(
  user: { id: string; displayName?: string | null } | undefined
) {
  return user
    ? {
        id: user.id,
        name: user.displayName ?? null,
        email: null,
      }
    : null;
}

function iso(value: number) {
  return new Date(value).toISOString();
}

function firstQueryRow<T>(result: QueryResultRows<T>) {
  if ("rows" in result) return result.rows[0];
  return [...result][0];
}

function asApiError(error: unknown): never {
  if (error instanceof ApiError) throw error;
  if (error instanceof Error && /access denied|administration denied/i.test(error.message)) {
    throw new ApiError(403, "forbidden", error.message);
  }
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "23505"
  ) {
    throw new ApiError(409, "conflict", "Ресурс с таким ключом уже существует");
  }
  throw error;
}

async function workspaceRows(userID: string) {
  return getZeroDatabase().run(
    zeroQueries.workspaces.mine.fn({ ctx: { userID } })
  );
}

async function workspaceRole(userID: string, workspaceID: string) {
  const members = await getZeroDatabase().run(
    zeroQueries.members.byWorkspace.fn({
      args: { workspaceID },
      ctx: { userID },
    })
  );
  return members.find((member) => member.userID === userID)?.role ?? null;
}

async function projectRows(userID: string, workspaceID?: string | null) {
  const workspaces = await workspaceRows(userID);
  const selected = workspaceID
    ? workspaces.filter((workspace) => workspace.id === workspaceID)
    : workspaces;
  const groups = await Promise.all(
    selected.map(async (workspace) => ({
      workspace,
      role: await workspaceRole(userID, workspace.id),
      projects: await getZeroDatabase().run(
        zeroQueries.projects.byWorkspace.fn({
          args: { workspaceID: workspace.id },
          ctx: { userID },
        })
      ),
    }))
  );
  return groups.flatMap(({ workspace, role, projects }) =>
    projects.map((project) => ({ project, role, workspace }))
  );
}

export async function requireApiProjectByKey(
  userID: string,
  projectKey: string
) {
  const normalized = projectKey.trim().toUpperCase();
  const match = (await projectRows(userID)).find(
    ({ project }) => project.key === normalized
  );
  if (!match) {
    throw new ApiError(404, "project_not_found", "Проект не найден");
  }
  return match;
}

export async function nextIssueRankForState(
  tx: ZeroTransaction,
  input: { projectID: string; stateID: string }
) {
  if (tx.location === "server") {
    await tx.dbTransaction.query(
      `SELECT id
       FROM projects
       WHERE id = $1
       FOR UPDATE`,
      [input.projectID]
    );
    const result = await tx.dbTransaction.query(
      `SELECT rank
       FROM issues
       WHERE project_id = $1
         AND state_id = $2
         AND archived_at IS NULL
       ORDER BY rank DESC
       LIMIT 1`,
      [input.projectID, input.stateID]
    );
    const row = firstQueryRow(result as QueryResultRows<{ rank: string }>);
    return rankAfter(row?.rank ? [row.rank] : []);
  }

  const result = await getZeroPool().query<{ rank: string }>(
    `SELECT rank
     FROM issues
     WHERE project_id = $1
       AND state_id = $2
       AND archived_at IS NULL
     ORDER BY rank DESC
     LIMIT 1`,
    [input.projectID, input.stateID]
  );
  return rankAfter(result.rows[0]?.rank ? [result.rows[0].rank] : []);
}

export async function requireApiIssueByKey(userID: string, key: string) {
  const match = /^([A-Z][A-Z0-9]{1,9})-(\d+)$/.exec(
    key.trim().toUpperCase()
  );
  if (!match) {
    throw new ApiError(404, "issue_not_found", "Задача не найдена");
  }

  const project = await requireApiProjectByKey(userID, match[1]);
  const issues = await getZeroDatabase().run(
    zeroQueries.issues.byProject.fn({
      args: { projectID: project.project.id },
      ctx: { userID },
    })
  );
  const issue = issues.find((row) => row.number === Number(match[2]));
  if (!issue) {
    throw new ApiError(404, "issue_not_found", "Задача не найдена");
  }
  return { issue, ...project };
}

function serializeIssue(
  row: Pick<
    Awaited<ReturnType<typeof requireApiIssueByKey>>,
    "issue" | "project"
  >
) {
  const { issue, project } = row;
  if (!issue.state) {
    throw new ApiError(409, "workflow_state_missing", "Задача не содержит state");
  }
  const assignee = issue.participants.find(
    (participant) => participant.role === "ASSIGNEE"
  );
  return {
    id: issue.id,
    key: issueKey(project.key, issue.number),
    number: issue.number,
    title: issue.title,
    description: issue.description ?? null,
    type: issue.type,
    priority: issue.priority,
    status: apiStatus(issue.state),
    tags: issue.tags.map((tag) => tag.name),
    createdAt: iso(issue.createdAt),
    updatedAt: iso(issue.updatedAt),
    project: {
      id: project.id,
      key: project.key,
      name: project.name,
    },
    assignee: publicUser(assignee?.user),
    reporter: publicUser(issue.reporter),
  };
}

async function loadApiIssueDetail(
  user: ApiActor,
  row: {
    issue: { id: string };
    project: Awaited<
      ReturnType<typeof requireApiIssueByKey>
    >["project"];
  },
  transaction?: ZeroTransaction
) {
  const issueQuery = zeroQueries.issues.byID.fn({
    args: { issueID: row.issue.id },
    ctx: { userID: user.id },
  });
  const commentsQuery = zeroQueries.comments.byIssue.fn({
    args: { issueID: row.issue.id },
    ctx: { userID: user.id },
  });
  const linksQuery = zeroQueries.issueWikiLinks.byIssue.fn({
    args: { issueID: row.issue.id },
    ctx: { userID: user.id },
  });
  const attachmentsQuery = zeroQueries.attachments.byIssue.fn({
    args: { issueID: row.issue.id },
    ctx: { userID: user.id },
  });
  const [issue, comments, knowledgeLinks, attachments] = transaction
    ? await Promise.all([
        transaction.run(issueQuery),
        transaction.run(commentsQuery),
        transaction.run(linksQuery),
        transaction.run(attachmentsQuery),
      ])
    : await Promise.all([
        getZeroDatabase().run(issueQuery),
        getZeroDatabase().run(commentsQuery),
        getZeroDatabase().run(linksQuery),
        getZeroDatabase().run(attachmentsQuery),
      ]);
  if (!issue) {
    throw new ApiError(404, "issue_not_found", "Задача не найдена");
  }

  return {
    ...serializeIssue({ issue, project: row.project }),
    creator: publicUser(issue.creator),
    comments: comments.map((comment) => ({
      id: comment.id,
      text: comment.body,
      userId: comment.authorID,
      authorName: null,
      createdAt: iso(comment.createdAt),
      user: publicUser(comment.author),
    })),
    activities: [],
    knowledgeLinks: knowledgeLinks.flatMap((link) =>
      link.page && !link.page.archivedAt
        ? [
            {
              id: link.id,
              provider: "NATIVE" as const,
              documentKey: link.page.id,
              title: link.page.title,
              url: null,
              createdAt: iso(link.createdAt),
            },
          ]
        : []
    ),
    attachments: attachments.map((attachment) => ({
      id: attachment.id,
      fileName: attachment.fileName,
      contentType: attachment.contentType,
      sizeBytes: attachment.sizeBytes,
      uploadedById: attachment.uploadedByID,
      uploadedBy: publicUser(attachment.uploader),
      createdAt: iso(attachment.createdAt),
    })),
  };
}

async function workflowStates(userID: string, workflowID: string) {
  return getZeroDatabase().run(
    zeroQueries.workflowStates.byWorkflow.fn({
      args: { workflowID },
      ctx: { userID },
    })
  );
}

function stateForStatus(
  states: Awaited<ReturnType<typeof workflowStates>>,
  status: ApiIssueStatus
) {
  const named = states.find(
    (state) =>
      state.name.trim().toLowerCase() ===
      {
        NEW: "backlog",
        TODO: "todo",
        HOLD: "hold",
        IN_PROGRESS: "in progress",
        TESTING: "testing",
        DONE: "done",
        REJECT: "rejected",
      }[status]
  );
  const state =
    named ?? states.find((candidate) => candidate.category === statusCategory[status]);
  if (!state) {
    throw new ApiError(
      409,
      "workflow_state_missing",
      `Workflow не содержит state для статуса ${status}`
    );
  }
  return state;
}

export async function listApiWorkspaces(user: ApiActor) {
  const rows = await workspaceRows(user.id);
  const projects = await projectRows(user.id);
  return Promise.all(
    rows.map(async (workspace) => ({
      id: workspace.id,
      name: workspace.name,
      slug: workspace.slug,
      createdAt: iso(workspace.createdAt),
      role: await workspaceRole(user.id, workspace.id),
      projectCount: projects.filter(
        ({ project }) => project.workspaceID === workspace.id
      ).length,
    }))
  );
}

export async function listApiProjects(
  user: ApiActor,
  workspaceID?: string | null
) {
  return (await projectRows(user.id, workspaceID)).map(serializeApiProject);
}

function serializeApiProject({
  project,
  role,
  workspace,
}: Awaited<ReturnType<typeof projectRows>>[number]) {
  return {
    id: project.id,
    key: project.key,
    name: project.name,
    role: role ? apiRole(role) : "VIEWER",
    workspace: {
      id: workspace.id,
      name: workspace.name,
      slug: workspace.slug,
    },
    knowledge: {
      provider: project.knowledgeProvider,
      externalUrl: project.knowledgeExternalURL ?? null,
    },
  };
}

export async function searchApiIssues(
  user: ApiActor,
  input: {
    projectKey?: string | null;
    query: string;
    statuses: ApiIssueStatus[];
    limit: number;
  }
) {
  const project = input.projectKey
    ? await requireApiProjectByKey(user.id, input.projectKey)
    : null;
  const candidateIDs = await findIssueCandidateIDs(getZeroPool(), {
    userID: user.id,
    query: input.query,
    projectKey: project?.project.key,
    statuses: input.statuses,
    limit: input.limit,
  });
  if (candidateIDs.length === 0) return [];

  const issues = await getZeroDatabase().run(
    zeroQueries.issues.byIDs.fn({
      args: { issueIDs: candidateIDs },
      ctx: { userID: user.id },
    })
  );
  const issueByID = new Map(issues.map((issue) => [issue.id, issue]));
  return candidateIDs.flatMap((issueID) => {
    const issue = issueByID.get(issueID);
    return issue?.project
      ? [serializeIssue({ issue, project: issue.project })]
      : [];
  });
}

export async function getApiIssue(user: ApiActor, key: string) {
  const row = await requireApiIssueByKey(user.id, key);
  return loadApiIssueDetail(user, row);
}

export async function createApiProject(
  user: ApiActor,
  input: CreateProjectInput,
  transaction?: ZeroTransaction
) {
  const [workflows, workspaces] = await Promise.all([
    getZeroDatabase().run(
      zeroQueries.workflows.byWorkspace.fn({
        args: { workspaceID: input.workspaceId },
        ctx: { userID: user.id },
      })
    ),
    workspaceRows(user.id),
  ]);
  const workflow =
    workflows.find((candidate) => candidate.isDefault) ?? workflows[0];
  if (!workflow) {
    throw new ApiError(409, "workflow_missing", "Workspace не содержит workflow");
  }
  const workspace = workspaces.find(
    (candidate) => candidate.id === input.workspaceId
  );
  const role = await workspaceRole(user.id, input.workspaceId);
  if (!workspace || !role) {
    throw new ApiError(403, "forbidden", "Workspace access denied");
  }

  const id = randomUUID();
  try {
    return await withZeroTransaction(transaction, async (tx) => {
      await zeroMutators.projects.create.fn({
        args: {
          id,
          workspaceID: input.workspaceId,
          workflowID: workflow.id,
          key: input.key,
          name: input.name,
          description: input.description,
        },
        ctx: { userID: user.id },
        tx,
      });
      const projects = await tx.run(
        zeroQueries.projects.byWorkspace.fn({
          args: { workspaceID: input.workspaceId },
          ctx: { userID: user.id },
        })
      );
      const created = projects.find((project) => project.id === id);
      if (!created) {
        throw new ApiError(
          500,
          "project_not_found_after_create",
          "Созданный проект не найден"
        );
      }
      return serializeApiProject({ project: created, role, workspace });
    });
  } catch (error) {
    asApiError(error);
  }
}

export async function createApiIssue(
  user: ApiActor,
  input: CreateIssueInput & { kanbanColumnId?: string },
  transaction?: ZeroTransaction
) {
  const project = await requireApiProjectByKey(user.id, input.projectKey);
  const states = await workflowStates(user.id, project.project.workflowID);
  const state = input.kanbanColumnId
    ? states.find((column) => column.id === input.kanbanColumnId)
    : stateForStatus(states, input.status);
  if (!state) throw new ApiError(400, "invalid_kanban_column", "Колонка не найдена");
  const id = randomUUID();

  try {
    return await withZeroTransaction(transaction, async (tx) => {
      const rank = await nextIssueRankForState(tx, {
        projectID: project.project.id,
        stateID: state.id,
      });
      await zeroMutators.issues.create.fn({
        args: {
          id,
          projectID: project.project.id,
          stateID: state.id,
          title: input.title,
          description: input.description,
          type: input.type,
          priority: input.priority,
          rank,
        },
        ctx: { userID: user.id },
        tx,
      });
      if (input.parentId) {
        await setZeroIssueParent(tx, { projectId: project.project.id, childId: id, parentId: input.parentId, existing: false });
      }
      if (input.assigneeId) {
        await zeroMutators.participants.add.fn({
          tx, ctx: { userID: user.id }, args: { issueID: id, userID: input.assigneeId, role: "ASSIGNEE" },
        });
        await recordAudit(tx, {
          workspaceID: project.workspace.id, actorID: user.id, action: "issue.assignee_changed",
          entityType: "issue", entityID: id, changes: { assigneeID: input.assigneeId },
        });
      }
      await zeroMutators.issues.setTags.fn({
        args: {
          id,
          tags: input.tags.map((name) => ({ id: randomUUID(), name })),
        },
        ctx: { userID: user.id },
        tx,
      });
      return loadApiIssueDetail(
        user,
        { issue: { id }, project: project.project },
        tx
      );
    });
  } catch (error) {
    asApiError(error);
  }
}

export async function updateApiIssue(
  user: ApiActor,
  key: string,
  input: UpdateIssueInput & { type?: import("@/shared/taskEnums").TaskType },
  transaction?: ZeroTransaction
) {
  const row = await requireApiIssueByKey(user.id, key);
  const states = input.status
    ? await workflowStates(user.id, row.project.workflowID)
    : [];
  try {
    return await withZeroTransaction(transaction, async (tx) => {
      const fields = {
        ...(input.type !== undefined ? { type: input.type } : {}),
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined
          ? { description: input.description }
          : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.status !== undefined
          ? { stateID: stateForStatus(states, input.status).id }
          : {}),
      };
      if (Object.keys(fields).length > 0) {
        await zeroMutators.issues.update.fn({
          args: { id: row.issue.id, ...fields },
          ctx: { userID: user.id },
          tx,
        });
      }
      if (input.tags !== undefined) {
        await zeroMutators.issues.setTags.fn({
          args: {
            id: row.issue.id,
            tags: input.tags.map((name) => ({
              id: randomUUID(),
              name,
            })),
          },
          ctx: { userID: user.id },
          tx,
        });
      }
      return loadApiIssueDetail(user, row, tx);
    });
  } catch (error) {
    asApiError(error);
  }
}

export async function addApiComment(
  user: ApiActor,
  key: string,
  input: AddCommentInput,
  transaction?: ZeroTransaction
) {
  const row = await requireApiIssueByKey(user.id, key);
  const id = randomUUID();
  try {
    return await withZeroTransaction(transaction, async (tx) => {
      await zeroMutators.comments.create.fn({
        args: { id, issueID: row.issue.id, body: input.text },
        ctx: { userID: user.id },
        tx,
      });
      const comments = await tx.run(
        zeroQueries.comments.byIssue.fn({
          args: { issueID: row.issue.id },
          ctx: { userID: user.id },
        })
      );
      const comment = comments.find((candidate) => candidate.id === id);
      if (!comment) {
        throw new ApiError(
          500,
          "comment_not_found_after_create",
          "Созданный комментарий не найден"
        );
      }
      return {
        id: comment.id,
        taskId: row.issue.id,
        text: comment.body,
        userId: comment.authorID,
        authorName: null,
        createdAt: iso(comment.createdAt),
        user: publicUser(comment.author),
      };
    });
  } catch (error) {
    asApiError(error);
  }
}
