"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Ticket2GrowLogo } from "@/components/brand/Ticket2GrowLogo";
import { Lock, KeyRound, AlertCircle, ArrowRight, Eye, EyeOff } from "lucide-react";

export default function LoginPage() {
  const router = useRouter();
  const [loginId, setLoginId] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const handleManualLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loginId || !password) {
      setError("Please enter your Login ID and password.");
      return;
    }

    setLoading(true);
    setError("");

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ loginId, password }),
      });

      const data = await res.json();

      if (!res.ok) {
        setError(data.error || "Invalid login credentials.");
        setLoading(false);
        return;
      }

      router.push(data.redirectTo || "/dashboard");
    } catch {
      setError("Network or server connection issue. Please try again.");
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-marble-luxury text-neutral-900 flex flex-col justify-center py-10 px-4 sm:px-6 lg:px-8 relative overflow-x-hidden selection:bg-emerald-600 selection:text-white">
      <div className="max-w-md w-full mx-auto text-center mb-6 flex flex-col items-center">
        <Link href="/" className="inline-flex items-center gap-3 group">
          <Ticket2GrowLogo size="lg" variant="dark" showTagline={true} />
        </Link>

        {error && (
          <div className="mt-4 w-full p-3.5 rounded-2xl bg-red-50 border border-red-200 flex items-start gap-2.5 text-red-900 text-xs font-semibold text-left">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" />
            <span>{error}</span>
          </div>
        )}
      </div>

      <div className="max-w-md w-full mx-auto">
        <div className="bg-white border-2 border-emerald-600 py-8 px-6 shadow-xl shadow-emerald-900/10 rounded-3xl sm:px-10">
          <h2 className="text-xl font-black tracking-tight text-neutral-950 mb-1">
            Sign In With Credentials
          </h2>
          <p className="text-xs text-neutral-500 mb-6">
            Enter your system-issued Login ID and password to access your store.
          </p>

          <form onSubmit={handleManualLogin} autoComplete="off" className="space-y-5">
            <div>
              <label className="block text-[11px] font-black text-neutral-700 uppercase tracking-wider mb-2">
                Unique Login ID
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-emerald-700">
                  <KeyRound className="w-4 h-4" />
                </div>
                <input
                  type="text"
                  name="pos_login_id"
                  autoComplete="off"
                  value={loginId}
                  onChange={(e) => setLoginId(e.target.value)}
                  placeholder="e.g. T2G-10293 or EMP-10293"
                  required
                  autoFocus
                  className="w-full pl-10 pr-4 py-3 bg-neutral-50 hover:bg-white focus:bg-white border border-neutral-300 focus:border-emerald-600 rounded-xl text-neutral-950 placeholder-neutral-400 text-sm font-mono font-bold tracking-wider focus:outline-none focus:ring-2 focus:ring-emerald-500 transition-all uppercase shadow-2xs"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-black text-neutral-700 uppercase tracking-wider mb-2">
                Password
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-emerald-700">
                  <Lock className="w-4 h-4" />
                </div>
                <input
                  type={showPassword ? "text" : "password"}
                  name="pos_password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••••"
                  required
                  className="w-full pl-10 pr-10 py-3 bg-neutral-50 hover:bg-white focus:bg-white border border-neutral-300 focus:border-emerald-600 rounded-xl text-neutral-950 placeholder-neutral-400 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500 transition-all shadow-2xs"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-neutral-400 hover:text-emerald-700 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3.5 px-4 bg-gradient-to-r from-emerald-600 to-emerald-800 hover:from-emerald-500 hover:to-emerald-700 text-white font-black rounded-xl text-sm shadow-md shadow-emerald-900/30 flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50 mt-2"
            >
              {loading ? (
                <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
              ) : (
                <>
                  <span>Sign In to Dashboard</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </form>
        </div>
      </div>

      <div className="max-w-md w-full mx-auto text-center mt-10 text-xs text-neutral-400">
        <p>© 2026 Ticket2Grow Cloud SaaS • Designed & Engineered for High-Growth Modern Enterprises</p>
      </div>
    </div>
  );
}
