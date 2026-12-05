import { type ReactNode } from "react";
import { Link, Navigate, NavLink, Outlet, Route, Routes, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, type ClassificationJob, type StatsSummary, type SyncRun } from "./api";
import { clearSessionCache, useAuth } from "./auth";
import { Spinner } from "./components/ui";
import { useTheme, type ThemeChoice } from "./theme";
import Dashboard from "./pages/Dashboard";
import Login from "./pages/Login";
import Followings from "./pages/Followings";
import Groups from "./pages/Groups";
import Review from "./pages/Review";
import Reminders from "./pages/Reminders";
import ReminderSettings from "./pages/ReminderSettings";
import History from "./pages/History";
import WeeklyReport from "./pages/WeeklyReport";
import Settings from "./pages/Settings";

interface NavItem {
  to: string;
  label: string;
  end?: boolean;
  badgeKey?: "pending_suggestions" | "open_reminders";
  icon: ReactNode;
}

const s = "w-4 h-4 shrink-0";
const NAV: NavItem[] = [
  {
    to: "/",
    label: "仪表盘",
    end: true,
    icon: (
      <svg className={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <rect x="3" y="3" width="8" height="8" rx="2" />
        <rect x="13" y="3" width="8" height="5" rx="2" />
        <rect x="13" y="10" width="8" height="11" rx="2" />
        <rect x="3" y="13" width="8" height="8" rx="2" />
      </svg>
    ),
  },
  {
    to: "/followings",
    label: "关注管理",
    icon: (
      <svg className={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
        <circle cx="9" cy="7" r="4" />
        <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
        <path d="M16 3.13a4 4 0 0 1 0 7.75" />
      </svg>
    ),
  },
  {
    to: "/groups",
    label: "本地分组",
    icon: (
      <svg className={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
      </svg>
    ),
  },
  {
    to: "/review",
    label: "AI 审核",
    badgeKey: "pending_suggestions",
    icon: (
      <svg className={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z" />
      </svg>
    ),
  },
  {
    to: "/reminders",
    label: "提醒中心",
    badgeKey: "open_reminders",
    icon: (
      <svg className={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
        <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
      </svg>
    ),
  },
  {
    to: "/reminders-config",
    label: "提醒配置",
    icon: (
      <svg className={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <line x1="4" x2="20" y1="6" y2="6" />
        <line x1="4" x2="20" y1="12" y2="12" />
        <line x1="4" x2="20" y1="18" y2="18" />
        <circle cx="8" cy="6" r="2" />
        <circle cx="16" cy="12" r="2" />
        <circle cx="10" cy="18" r="2" />
      </svg>
    ),
  },
  {
    to: "/history",
    label: "观看历史",
    icon: (
      <svg className={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <polyline points="12 7 12 12 15.5 14" />
      </svg>
    ),
  },
  {
    to: "/weekly-report",
    label: "周报",
    icon: (
      <svg className={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <line x1="18" x2="18" y1="20" y2="10" />
        <line x1="12" x2="12" y1="20" y2="4" />
        <line x1="6" x2="6" y1="20" y2="14" />
      </svg>
    ),
  },
  {
    to: "/settings",
    label: "设置",
    icon: (
      <svg className={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.02 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
      </svg>
    ),
  },
];

const THEME_LABELS: Record<ThemeChoice, string> = {
  dark: "深色",
  light: "浅色",
  system: "跟随",
};

function nextTheme(current: ThemeChoice): ThemeChoice {
  if (current === "dark") return "light";
  if (current === "light") return "system";
  return "dark";
}

function Shell() {
  const { username, demoMode } = useAuth();
  const navigate = useNavigate();
  const [themeChoice, , setTheme] = useTheme();

  const statsQuery = useQuery({
    queryKey: ["system-stats"],
    queryFn: () => api<StatsSummary>("/system/stats"),
    enabled: Boolean(username),
    staleTime: 15_000,
  });

  const jobQuery = useQuery({
    queryKey: ["review-job-current"],
    queryFn: () => api<ClassificationJob | null>("/review/jobs/current"),
    enabled: Boolean(username),
    refetchInterval: (q) => (q.state.data?.status === "running" ? 2500 : false),
    staleTime: 10_000,
  });

  const syncRunsQuery = useQuery({
    queryKey: ["shell-sync-runs"],
    queryFn: () => api<SyncRun[]>("/bilibili/sync/runs", { query: { limit: 3 } }),
    enabled: Boolean(username),
    refetchInterval: (q) => ((q.state.data ?? []).some((r) => r.status === "running") ? 3000 : false),
    staleTime: 10_000,
  });

  if (!username) return <Navigate to="/login" replace />;

  const activeSync = (syncRunsQuery.data ?? []).find((r) => r.status === "running");
  const activeJob =
    jobQuery.data && (jobQuery.data.status === "running" || jobQuery.data.status === "paused")
      ? jobQuery.data
      : null;

  async function handleLogout() {
    try {
      await api("/auth/logout", { method: "POST" });
    } finally {
      clearSessionCache();
      navigate("/login");
    }
  }

  return (
    <div className="flex min-h-screen">
      <aside className="w-56 shrink-0 border-r border-slate-800/80 bg-slate-950/65 backdrop-blur-md hidden md:flex flex-col sticky top-0 h-screen">
        <div className="px-4 py-5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-base font-bold tracking-wide">
              BiliUP <span className="brand-grad">Organizer</span>
            </p>
          </div>
          <div className="brand-rule mt-2 w-12" aria-hidden="true" />
          {demoMode && (
            <span className="mt-2.5 inline-block px-2 py-0.5 rounded-full text-xs bg-amber-500/15 text-amber-300 border border-amber-500/20">
              演示模式
            </span>
          )}
        </div>

        <nav className="flex-1 px-2.5 space-y-1 overflow-y-auto" aria-label="主导航">
          {NAV.map((item) => {
            const count = item.badgeKey && statsQuery.data ? statsQuery.data[item.badgeKey] : 0;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                aria-label={item.label}
                className={({ isActive }) =>
                  `flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm transition-all ${
                    isActive
                      ? "bg-indigo-500/15 text-indigo-300 font-medium shadow-[inset_0_0_0_1px_rgba(236,72,153,0.22)]"
                      : "text-slate-400 hover:text-white hover:bg-white/5"
                  }`
                }
              >
                {item.icon}
                <span className="flex-1 truncate">{item.label}</span>
                {count > 0 && (
                  <span
                    aria-hidden="true"
                    className="px-1.5 py-0.5 text-[11px] leading-none rounded-full bg-indigo-500/20 text-indigo-300 tabular-nums"
                  >
                    {count > 99 ? "99+" : count}
                  </span>
                )}
              </NavLink>
            );
          })}
        </nav>

        {(activeSync || activeJob) && (
          <div className="mx-2.5 mb-2 rounded-xl border border-indigo-500/25 bg-indigo-500/10 p-2.5 text-xs space-y-1">
            {activeSync && (
              <Link to="/" className="flex items-center gap-2 text-indigo-300 hover:underline">
                <span className="h-2 w-2 rounded-full bg-indigo-400 animate-pulse shrink-0" aria-hidden="true" />
                <span className="truncate">同步进行中（{activeSync.kind}）</span>
              </Link>
            )}
            {activeJob && (
              <Link to="/review" className="flex items-center gap-2 text-indigo-300 hover:underline">
                <span
                  className={`h-2 w-2 rounded-full shrink-0 ${
                    activeJob.status === "running" ? "bg-emerald-400 animate-pulse" : "bg-amber-400"
                  }`}
                  aria-hidden="true"
                />
                <span className="truncate tabular-nums">
                  AI 分类 {activeJob.processed}/{activeJob.total}
                </span>
              </Link>
            )}
          </div>
        )}

        <div className="p-3.5 text-xs text-slate-500 border-t border-slate-800/80 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-slate-300 truncate">{username}</span>
            <button
              type="button"
              onClick={() => setTheme(nextTheme(themeChoice))}
              className="px-2 py-0.5 rounded-md border border-slate-700/80 text-slate-400 hover:text-white hover:bg-white/5 transition-colors"
              title="切换深色 / 浅色 / 跟随系统"
            >
              主题：{THEME_LABELS[themeChoice]}
            </button>
          </div>
          <button
            type="button"
            className="text-slate-400 hover:text-white transition-colors"
            onClick={handleLogout}
          >
            退出登录
          </button>
        </div>
      </aside>

      <main className="flex-1 p-4 md:p-6 max-w-[1280px] mx-auto w-full min-w-0">
        <div className="md:hidden mb-3 flex items-center gap-2">
          <span className="text-sm font-bold mr-1">
            BiliUP <span className="brand-grad">Organizer</span>
          </span>
          {demoMode && (
            <span
              data-testid="mobile-demo-badge"
              className="px-2 py-0.5 rounded-full text-xs bg-amber-500/15 text-amber-300"
            >
              演示模式
            </span>
          )}
          <span className="text-xs text-slate-500 truncate">{username}</span>
          <button
            type="button"
            onClick={() => setTheme(nextTheme(themeChoice))}
            className="ml-auto text-xs px-2 py-0.5 rounded border border-slate-700 text-slate-400"
          >
            {THEME_LABELS[themeChoice]}
          </button>
          <button
            type="button"
            className="text-xs text-slate-400 underline underline-offset-2"
            onClick={handleLogout}
          >
            退出登录
          </button>
        </div>

        <nav aria-label="主导航" className="md:hidden mb-4 flex gap-1.5 overflow-x-auto pb-1">
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              aria-label={item.label}
              className={({ isActive }) =>
                `whitespace-nowrap px-3 py-1.5 rounded-full text-xs border transition-colors ${
                  isActive
                    ? "border-indigo-400 bg-indigo-500/15 text-indigo-300 font-medium"
                    : "border-slate-700/80 text-slate-400"
                }`
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>

        <Outlet />
      </main>
    </div>
  );
}

function Guard() {
  const { data, isLoading } = useQuery({
    queryKey: ["auth-status"],
    queryFn: () => api<{ needs_setup: boolean; demo_mode: boolean; authenticated: boolean }>("/auth/status"),
  });
  if (isLoading || !data) return <Spinner />;
  if (data.authenticated) return <Navigate to="/" replace />;
  return <Login needsSetup={data.needs_setup} demoMode={data.demo_mode} />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Guard />} />
      <Route element={<Shell />}>
        <Route path="/" element={<Dashboard />} />
        <Route path="/followings" element={<Followings />} />
        <Route path="/groups" element={<Groups />} />
        <Route path="/review" element={<Review />} />
        <Route path="/reminders" element={<Reminders />} />
        <Route path="/reminders-config" element={<ReminderSettings />} />
        <Route path="/history" element={<History />} />
        <Route path="/weekly-report" element={<WeeklyReport />} />
        <Route path="/settings" element={<Settings />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
