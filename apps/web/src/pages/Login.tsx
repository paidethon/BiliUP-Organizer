import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "../api";
import { Button, Input } from "../components/ui";

export default function Login({ needsSetup, demoMode }: { needsSetup: boolean; demoMode: boolean }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const queryClient = useQueryClient();

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(needsSetup ? "/auth/setup" : "/auth/login", {
        method: "POST",
        body: { username, password },
      });
      await queryClient.invalidateQueries();
      window.location.href = "/";
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "登录失败，请重试");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="surface glow w-full max-w-sm p-8">
        <div className="text-center">
          <h1 className="text-xl font-bold tracking-wide">
            BiliUP <span className="brand-grad">Organizer</span>
          </h1>
          <div className="brand-rule mx-auto mt-2.5 w-12" aria-hidden="true" />
          <p className="text-xs text-slate-400 mt-3">
            {needsSetup ? "首次使用，请创建本地管理员账号" : "登录以继续"}
          </p>
        </div>

        <form className="mt-6 space-y-4" onSubmit={submit}>
          <label className="block text-sm">
            <span className="text-slate-300 text-xs font-medium">用户名</span>
            <Input
              className="mt-1.5 w-full py-2"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              required
            />
          </label>
          <label className="block text-sm">
            <span className="text-slate-300 text-xs font-medium">密码</span>
            <Input
              type="password"
              className="mt-1.5 w-full py-2"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={needsSetup ? "new-password" : "current-password"}
              minLength={needsSetup ? 8 : 1}
              required
            />
          </label>
          {error && (
            <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2" role="alert">
              {error}
            </p>
          )}
          <Button type="submit" variant="primary" disabled={busy} className="w-full py-2">
            {busy ? "请稍候…" : needsSetup ? "创建账号" : "登录"}
          </Button>
        </form>

        {demoMode && (
          <p className="mt-4 text-xs text-amber-300 text-center bg-amber-500/10 border border-amber-500/20 rounded-lg py-1.5 px-2">
            演示模式：任意用户名密码均可登录
          </p>
        )}
      </div>
    </div>
  );
}
