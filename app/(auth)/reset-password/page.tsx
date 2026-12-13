"use client";

import { useState, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AuthShell, AuthHeading, AUTH_LABEL } from "../_components/auth-shell";
import { useToast } from "@/lib/hooks/use-toast";
import { Loader2, ArrowLeft } from "lucide-react";

function ResetPasswordForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get("token");
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");

  if (!token) {
    return (
      <div className="text-center">
        <p className="text-muted-foreground text-sm mb-4">Invalid or missing reset link.</p>
        <Link href="/forgot-password" className="text-primary font-medium text-sm hover:underline">
          Request a new one
        </Link>
      </div>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== confirm) {
      toast({ variant: "destructive", title: "Passwords don't match" });
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const data = await res.json();
      if (res.ok) {
        toast({ title: "Password updated! Please sign in." });
        router.push("/login");
      } else {
        toast({ variant: "destructive", title: data.error || "Something went wrong" });
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <div className="space-y-2">
        <Label htmlFor="password" className={AUTH_LABEL}>
          New password
        </Label>
        <Input
          id="password"
          type="password"
          placeholder="Min. 8 characters"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          minLength={8}
          className="bg-card h-11"
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="confirm" className={AUTH_LABEL}>
          Confirm password
        </Label>
        <Input
          id="confirm"
          type="password"
          placeholder="Repeat password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          required
          minLength={8}
          className="bg-card h-11"
        />
      </div>
      <Button
        type="submit"
        disabled={loading}
        className="h-11 w-full"
      >
        {loading && <Loader2 className="animate-spin mr-2 h-4 w-4" />}
        {loading ? "Updating…" : "Set new password"}
      </Button>
    </form>
  );
}

export default function ResetPasswordPage() {
  return (
    <AuthShell>
      <AuthHeading title="Set new password">Choose a strong password for your account.</AuthHeading>

      <Suspense fallback={<div className="text-muted-foreground text-sm">Loading…</div>}>
        <ResetPasswordForm />
      </Suspense>

      <Link href="/login" className="text-muted-foreground hover:text-foreground mt-6 inline-flex items-center gap-1.5 text-sm">
        <ArrowLeft className="h-3.5 w-3.5" />
        Back to sign in
      </Link>
    </AuthShell>
  );
}
