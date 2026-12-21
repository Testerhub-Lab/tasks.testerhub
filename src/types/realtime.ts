import type { Priority, Status } from "@prisma/client";

export type RealtimeEventType =
  | "task_created"
  | "task_updated"
  | "task_deleted"
  | "task_restored"
  | "comment_added";

export interface RealtimeTask {
  id: string;
  projectId: string;
  key: string;
  title: string;
  description: string | null;
  type: string;
  tags?: string[];
  parentId?: string | null;
  priority: Priority;
  status: Status;
  assigneeId: string | null;
  dueDate?: string | null;
  requesterName: string | null;
  createdAt: string;
}

export interface RealtimeComment {
  id: string;
  taskId: string;
  text: string;
  userId: string | null;
  authorName: string | null;
  createdAt: string;
}

export interface TaskCreatedEvent {
  type: "task_created";
  payload: {
    task: RealtimeTask;
  };
}

export interface TaskUpdatedEvent {
  type: "task_updated";
  payload: {
    task: Partial<RealtimeTask> & Pick<RealtimeTask, "id" | "projectId">;
  };
}

export interface TaskDeletedEvent {
  type: "task_deleted";
  payload: {
    taskId: string;
    projectId: string;
  };
}

export interface TaskRestoredEvent {
  type: "task_restored";
  payload: {
    taskId: string;
    projectId: string;
    task?: RealtimeTask;
  };
}

export interface CommentAddedEvent {
  type: "comment_added";
  payload: {
    projectId: string;
    comment: RealtimeComment;
  };
}

export type RealtimeEvent =
  | TaskCreatedEvent
  | TaskUpdatedEvent
  | TaskDeletedEvent
  | TaskRestoredEvent
  | CommentAddedEvent;

export interface HeartbeatEvent {
  type: "heartbeat";
}
