"use client";

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Button from "../ui/Button";
import Input from "../ui/Input";
import { useDebouncedQueryParam } from "../../hooks/useDebouncedQueryParam";
import {
  buildProjectIssueViewHref,
  buildIssueViewHref,
  type IssueViewPath,
} from "../../shared/issueNavigation";
import { saveIssueViewPreferenceAction } from "@/server/actions/issueViewPreferences";
import {
  issueViewPathToLayout,
  resolveIssueViewScope,
  type IssueViewLayout,
} from "@/shared/issueViews";
import { findProjectByRouteContext } from "@/shared/projectKeyRoutes";
import { getDisplayName } from "@/server/auth/displayName";
import { useAuth } from "@/lib/auth/useAuth";
import type { TaskStatus } from "@/server/validators/task";

const viewTabs: Array<{ label: string; href: IssueViewPath; layout: IssueViewLayout }> = [
  { label: "Board", href: "/board", layout: "board" },
  { label: "List", href: "/issues", layout: "list" },
];

const CreateTaskModal = dynamic(() => import("../modals/CreateTaskModal"), {
  ssr: false,
});

const PENDING_LAYOUT_PREFERENCE_KEY = "pulsar:pending-issue-view-layout";

function isIssueViewRootPath(pathname: string) {
  return (
    pathname === "/board" ||
    pathname === "/issues" ||
    /^\/[^/]+\/(?:board|issues)$/.test(pathname)
  );
}

function queueLayoutPreferenceSave(layout: IssueViewLayout) {
  if (typeof window === "undefined") return;
  window.sessionStorage.setItem(
    PENDING_LAYOUT_PREFERENCE_KEY,
    JSON.stringify({ layout })
  );
}

function readQueuedLayoutPreference() {
  if (typeof window === "undefined") return null;
  const raw = window.sessionStorage.getItem(PENDING_LAYOUT_PREFERENCE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { layout?: string };
    return parsed.layout === "board" || parsed.layout === "list"
      ? parsed.layout
      : null;
  } catch {
    return null;
  }
}

type ProjectOption = {
  id: string;
  name: string;
  key: string;
  canWrite: boolean;
};
type UserOption = { id: string; name: string | null; email: string };
type OpenCreateModalDetail = {
  projectId?: string | null;
  status?: TaskStatus | null;
};

interface TopBarClientProps {
  projects: ProjectOption[];
  users: UserOption[];
}

const TopBarClient: React.FC<TopBarClientProps> = ({
  projects,
  users,
}) => {
  const pathname = usePathname();
  const router = useRouter();
  const searchRef = useRef<HTMLInputElement | null>(null);

  const [isModalOpen, setModalOpen] = useState(false);
  const [initialProjectId, setInitialProjectId] = useState<string | null>(null);
  const [initialStatus, setInitialStatus] = useState<TaskStatus | null>(null);
  const [isUserMenuOpen, setUserMenuOpen] = useState(false);
  const [, startViewPreferenceTransition] = useTransition();
  const { user, loading, refresh } = useAuth();
  const userId = user?.id;
  const [backgroundPreference, setBackgroundPreference] = useState<{
    userId: string;
    enabled: boolean;
  } | null>(null);
  const isPulsarBackgroundEnabled = Boolean(
    userId && backgroundPreference?.userId === userId && backgroundPreference.enabled
  );

  useEffect(() => {
    if (!userId) return;
    const key = `pulsar:background:${userId}`;
    const readPreference = () => {
      let enabled = true;
      try {
        enabled = window.localStorage.getItem(key) !== "off";
      } catch {
        // Storage can be disabled by the browser.
      }
      setBackgroundPreference({ userId, enabled });
    };
    readPreference();
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) readPreference();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [userId]);

  useEffect(() => {
    document.documentElement.dataset.pulsarBackground = isPulsarBackgroundEnabled ? "on" : "off";
    return () => { delete document.documentElement.dataset.pulsarBackground; };
  }, [isPulsarBackgroundEnabled]);

  const togglePulsarBackground = () => {
    if (!userId) return;
    const enabled = !isPulsarBackgroundEnabled;
    setBackgroundPreference({ userId, enabled });
    try {
      window.localStorage.setItem(`pulsar:background:${userId}`, enabled ? "on" : "off");
    } catch {
      // Keep the choice for this session when storage is unavailable.
    }
  };
  const writableProjects = useMemo(
    () => projects.filter((project) => project.canWrite),
    [projects]
  );

  const q = useDebouncedQueryParam({ key: "q", debounceMs: 300, scroll: false });
  const searchParams = useSearchParams();
  const assigneeFilter = searchParams.get("assignee");
  const legacyProjectId = searchParams.get("projectId");
  const activeProject = useMemo(
    () =>
      findProjectByRouteContext(projects, {
        pathname,
        projectId: legacyProjectId,
      }),
    [pathname, projects, legacyProjectId]
  );

  const currentPath = useMemo(() => {
    const qs = searchParams.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  }, [pathname, searchParams]);
  const activeProjectName = projects.find((project) => project.id === activeProject?.id)?.name;
  const signInUrl = useMemo(
    () => `/signin?redirect=${encodeURIComponent(currentPath)}`,
    [currentPath]
  );

  const openModal = () => {
    setInitialProjectId(activeProject?.id ?? searchParams.get("projectId"));
    setInitialStatus(null);
    setModalOpen(true);
  };
  const closeModal = () => {
    setModalOpen(false);
    setInitialProjectId(null);
    setInitialStatus(null);
  };

  useEffect(() => {
    const handleOpen = (event: Event) => {
      const detail = (event as CustomEvent<OpenCreateModalDetail>).detail;
      setInitialProjectId(detail?.projectId ?? null);
      setInitialStatus(detail?.status ?? null);
      setModalOpen(true);
    };
    window.addEventListener("open-create-modal", handleOpen);
    return () => {
      window.removeEventListener("open-create-modal", handleOpen);
    };
  }, []);

  useEffect(() => {
    const createParam = searchParams.get("create");
    if (createParam !== "1") return;
    const targetProjectId = searchParams.get("createProjectId");
    if (targetProjectId) {
      setInitialProjectId(targetProjectId);
    }
    setModalOpen(true);

    const params = new URLSearchParams(searchParams.toString());
    params.delete("create");
    params.delete("createProjectId");
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [searchParams, pathname, router]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const isCmdK = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k";
      const isSlash = e.key === "/";

      if (!isCmdK && !isSlash) return;

      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      const isTypingContext =
        tag === "input" || tag === "textarea" || target?.isContentEditable;

      if (isTypingContext) return;

      e.preventDefault();
      searchRef.current?.focus();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleLogout = async () => {
    try {
      const { clearZeroClientDataOnLogout } = await import("@/zero/logout");
      await clearZeroClientDataOnLogout();
    } catch (error) {
      console.error("Failed to clear local Zero data during logout", error);
    }
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => null);
    setUserMenuOpen(false);
    await refresh();
    router.refresh();
  };

  const saveLayoutPreference = useCallback((layout: IssueViewLayout) => {
    const scope = resolveIssueViewScope({
      projectId: activeProject?.id ?? legacyProjectId,
      assignee: assigneeFilter,
    });

    startViewPreferenceTransition(() => {
      void saveIssueViewPreferenceAction({
        ...scope,
        layout,
      }).catch((error) => {
        console.error("Failed to save issue view preference", error);
      });
    });
  }, [
    activeProject?.id,
    assigneeFilter,
    legacyProjectId,
    startViewPreferenceTransition,
  ]);

  const activeLayout = issueViewPathToLayout(pathname);

  useEffect(() => {
    if (!activeLayout || !isIssueViewRootPath(pathname)) return;
    const queuedLayout = readQueuedLayoutPreference();
    if (queuedLayout !== activeLayout) return;
    window.sessionStorage.removeItem(PENDING_LAYOUT_PREFERENCE_KEY);
    const timeoutId = window.setTimeout(() => {
      saveLayoutPreference(activeLayout);
    }, 1500);
    return () => window.clearTimeout(timeoutId);
  }, [activeLayout, pathname, saveLayoutPreference]);

  return (
    <header className="topbar" style={isUserMenuOpen ? { zIndex: 40 } : undefined}>
      <div className="topbar__left">
        <div className="topbar__context" title={activeProjectName}>
          {activeProjectName ?? (pathname.startsWith("/wiki") ? "Wiki" : pathname.startsWith("/backlog") ? "Backlog" : pathname.startsWith("/settings") ? "Settings" : pathname.startsWith("/trash") ? "Trash" : "Issues")}
        </div>

        <nav className="topbar__views" aria-label="Issue view">
          {viewTabs.map((tab) => {
            const isActive = activeLayout === tab.layout;
            const href = activeProject
              ? buildProjectIssueViewHref(activeProject.key, tab.href, searchParams)
              : buildIssueViewHref(tab.href, searchParams);
            return (
              <a
                key={tab.href}
                href={href}
                onClick={(event) => {
                  if (
                    event.defaultPrevented ||
                    event.metaKey ||
                    event.altKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.button !== 0 ||
                    isActive
                  ) {
                    return;
                  }
                  queueLayoutPreferenceSave(tab.layout);
                }}
                aria-current={isActive ? "page" : undefined}
                className={[
                  "inline-flex h-7 items-center justify-center rounded-sm px-2 text-xs",
                  isActive ? "text-white bg-white/10" : "text-white/70 hover:bg-white/5",
                ].join(" ")}
              >
                {tab.label}
              </a>
            );
          })}
        </nav>

      </div>

      <div className="topbar__right">
        <div className="topbar__search">
          <Input
            ref={searchRef}
            type="text"
            placeholder="Search issues  ⌘/"
            aria-label="Search issues"
            value={q.value}
            onChange={(event) => q.setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                q.flush();
              }
              if (event.key === "Escape") {
                event.preventDefault();
                q.resetToUrl();
                (event.currentTarget as HTMLInputElement).blur();
              }
            }}
          />
        </div>

        <Button
          variant="secondary"
          onClick={openModal}
          className="topbar__create cursor-pointer"
          aria-label="Create issue"
          title="Create issue"
          disabled={writableProjects.length === 0}
        >
          <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M12 5v14M5 12h14" /></svg>
          <span>Create</span>
        </Button>

        {!loading && user ? (
            <Link
              href="/reminders"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white/70 hover:bg-white/10 hover:text-white"
              aria-label="Напоминания о сроках"
              title="Напоминания о сроках"
            >
              <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0" />
              </svg>
            </Link>
        ) : null}

        {loading ? (
          <div className="ml-2 h-9 w-28 rounded-full border border-white/10 bg-white/5 animate-pulse" />
        ) : user ? (
          <div className="relative">
            <button
              type="button"
              onClick={() => setUserMenuOpen((v) => !v)}
              className="topbar__user cursor-pointer"
              title={getDisplayName({ user, fallbackName: null })}
              aria-label={`Account: ${getDisplayName({ user, fallbackName: null })}`}
              aria-expanded={isUserMenuOpen}
            >
              {getDisplayName({ user, fallbackName: null }).split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}
            </button>
            {isUserMenuOpen ? (
              <div className="absolute right-0 mt-2 w-64 rounded-lg border border-white/10 bg-[var(--surface-popover)] p-1 shadow-lg backdrop-blur">
                <div className="px-3 pb-1 pt-2 text-[11px] text-white/40">Оформление</div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={isPulsarBackgroundEnabled}
                  onClick={togglePulsarBackground}
                  className="flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-sm text-slate-200/90 hover:bg-white/5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--ring)]"
                >
                  <span>Пульсар на фоне</span>
                  <span aria-hidden="true" className={`flex h-5 w-8 shrink-0 items-center rounded-full p-0.5 ${isPulsarBackgroundEnabled ? "bg-[var(--primary)] justify-end" : "bg-white/15 justify-start"}`}>
                    <span className={`h-4 w-4 rounded-full ${isPulsarBackgroundEnabled ? "bg-[var(--on-primary)]" : "bg-white/60"}`} />
                  </span>
                </button>
                <div className="my-1 border-t border-white/10" />
                <Link
                  href="/settings/integrations"
                  onClick={() => setUserMenuOpen(false)}
                  className="block w-full rounded-md px-3 py-2 text-left text-sm text-slate-200/90 hover:bg-white/5"
                >
                  API и интеграции
                </Link>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="w-full rounded-md px-3 py-2 text-left text-sm text-slate-200/90 hover:bg-white/5 cursor-pointer"
                >
                  Logout
                </button>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="ml-2 flex items-center gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                window.location.href = signInUrl;
              }}
            >
              Sign in
            </Button>
            <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[11px] text-white/70">
              Гость
            </span>
          </div>
        )}
      </div>

      <CreateTaskModal
        isOpen={isModalOpen}
        onClose={closeModal}
        projects={writableProjects}
        users={users}
        initialProjectId={initialProjectId}
        initialStatus={initialStatus}
      />
    </header>
  );
};

export default TopBarClient;
