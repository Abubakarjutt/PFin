"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AuthShell, AuthHeading, AUTH_LABEL, AUTH_SECONDARY } from "../_components/auth-shell";
import { useToast } from "@/lib/hooks/use-toast";
import { Loader2, ArrowLeft, Mail } from "lucide-react";

export default function ForgotPasswordPage() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [email, setEmail] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      if (res.ok) {
        setSent(true);
      } else {
        const data = await res.json();
        toast({ variant: "destructive", title: data.error || "Something went wrong" });
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell>
      {sent ? (
        <div className="text-center">
          <Mail className="text-primary mx-auto mb-5 h-10 w-10" />
          <AuthHeading title="Check your email">
            If an account exists for <strong className="text-foreground">{email}</strong>, we&apos;ve sent a
            password reset link. It expires in 1 hour.
          </AuthHeading>
          <Link href="/login" className={AUTH_SECONDARY}>Back to sign in</Link>
        </div>
      ) : (
        <>
          <AuthHeading title="Forgot password?">Enter your email and we&apos;ll send you a reset link.</AuthHeading>

          <form onSubmit={handleSubmit} className="space-y-5">
            <div className="space-y-1.5">
              <Label htmlFor="email" className={AUTH_LABEL}>Email</Label>
              <Input
                id="email"
                type="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                autoComplete="email"
                className="bg-card h-11"
              />
            </div>
            <Button type="submit" disabled={loading} className="h-11 w-full">
              {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {loading ? "Sending…" : "Send reset link"}
            </Button>
          </form>

          <Link href="/login" className="text-muted-foreground hover:text-foreground mt-6 inline-flex items-center gap-1.5 text-sm">
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to sign in
          </Link>
        </>
      )}
    </AuthShell>
  );
}
