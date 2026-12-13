"use client";

import { useState } from "react";
import Link from "next/link";
import { signIn } from "next-auth/react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AuthShell, AuthHeading, AUTH_LABEL, AUTH_SECONDARY } from "../_components/auth-shell";
import { useToast } from "@/lib/hooks/use-toast";
import { trpc } from "@/lib/trpc/client";
import { RestoreFromDriveLink } from "@/components/backup/restore-from-drive-link";
import { Loader2, MailCheck } from "lucide-react";

function PasswordStrength({ password }: { password: string }) {
  const score = [
    password.length >= 8,
    /[A-Z]/.test(password),
    /[0-9]/.test(password),
    /[^A-Za-z0-9]/.test(password),
  ].filter(Boolean).length;

  const colors = ["", "#C05151", "#C9A86A", "#93C4AE", "#1A6644"];
  const labels = ["", "Weak", "Fair", "Good", "Strong"];

  if (!password) return null;
  return (
    <div className="flex items-center gap-2 mt-1.5">
      <div className="flex gap-1 flex-1">
        {[1, 2, 3, 4].map((i) => (
          <div
            key={i}
            className="h-1 flex-1 rounded-full transition-[color,background-color,border-color,box-shadow,transform,opacity,width] duration-300"
            style={{ background: i <= score ? colors[score] : "#E4E1D8" }}
          />
        ))}
      </div>
      <span className="text-muted-foreground text-xs font-medium">
        {labels[score]}
      </span>
    </div>
  );
}

export default function RegisterPage() {
  const { toast } = useToast();
  const router = useRouter();
  const [form, setForm] = useState({ name: "", email: "", password: "", confirmPassword: "" });
  const [gdprConsent, setGdprConsent] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const register = trpc.auth.register.useMutation({
    onSuccess: async () => {
       // Desktop/standalone builds have no email provider, so a "check your
       // inbox" prompt can never resolve — and an already-existing account
       // returns success WITHOUT skipVerification. Always attempt the sign-in
       // straight in; fall back to the verification screen only when sign-in
       // genuinely fails (hosted SaaS, where verification is still required).
      const signInResult = await signIn("credentials", {
        email: form.email,
        password: form.password,
        redirect: false,
       });
      if (signInResult?.error) {
        setSubmitted(true);
       } else {
        router.push("/dashboard");
        router.refresh();
       }
    },
    onError: (err) => toast({ variant: "destructive", title: err.message }),
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (form.password !== form.confirmPassword) {
      toast({ variant: "destructive", title: "Passwords do not match" });
      return;
    }
    if (!gdprConsent) {
      toast({ variant: "destructive", title: "Please accept the Privacy Policy to continue" });
      return;
    }
    register.mutate({ name: form.name, email: form.email, password: form.password });
  };

  return (
    <AuthShell>
      {submitted ? (
        <div className="text-center">
          <MailCheck className="text-primary mx-auto mb-5 h-10 w-10" />
          <AuthHeading title="Check your inbox">
            We sent a verification link to <strong className="text-foreground">{form.email}</strong>. Click
            it to activate your account.
          </AuthHeading>
          <p className="text-muted-foreground mb-6 text-xs">
            Didn&apos;t receive it? Check your spam folder, or{" "}
            <button className="underline underline-offset-2" onClick={() => setSubmitted(false)}>
              try again
            </button>
            .
          </p>
          <Link href="/login" className={AUTH_SECONDARY}>Go to sign in</Link>
        </div>
      ) : (
        <>
          <AuthHeading title="Create your account">Free and open source. No card needed.</AuthHeading>

          <form onSubmit={handleSubmit} className="space-y-5">
            <div className="space-y-1.5">
              <Label htmlFor="name" className={AUTH_LABEL}>Full name</Label>
              <Input id="name" placeholder="Jane Smith" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} required autoComplete="name" className="bg-card h-11" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="email" className={AUTH_LABEL}>Email</Label>
              <Input id="email" type="email" placeholder="you@example.com" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} required autoComplete="email" className="bg-card h-11" />
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="password" className={AUTH_LABEL}>Password</Label>
                <Input id="password" type="password" placeholder="8+ characters" value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} required minLength={8} autoComplete="new-password" className="bg-card h-11" />
                <PasswordStrength password={form.password} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="confirmPassword" className={AUTH_LABEL}>Repeat it</Label>
                <Input id="confirmPassword" type="password" placeholder="••••••••" value={form.confirmPassword} onChange={(e) => setForm((f) => ({ ...f, confirmPassword: e.target.value }))} required autoComplete="new-password" className="bg-card h-11" />
              </div>
            </div>

            <div className="flex items-start gap-3">
              <input id="gdprConsent" type="checkbox" checked={gdprConsent} onChange={(e) => setGdprConsent(e.target.checked)} className="border-border accent-primary mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded" />
              <label htmlFor="gdprConsent" className="text-muted-foreground cursor-pointer text-xs leading-relaxed">
                I have read and agree to the{" "}
                <Link href="/privacy" className="hover:text-foreground font-medium underline underline-offset-2">Privacy Policy</Link>
                {" "}and consent to the processing of my personal data to provide this service.
              </label>
            </div>

            <Button type="submit" disabled={register.isPending || !gdprConsent} className="h-11 w-full">
              {register.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {register.isPending ? "Creating account…" : "Create account"}
            </Button>
          </form>

          <div className="border-border mt-8 border-t pt-6">
            <p className="text-muted-foreground mb-3 text-center text-xs">Already have an account?</p>
            <Link href="/login" className={AUTH_SECONDARY}>Sign in instead</Link>
            <RestoreFromDriveLink />
          </div>
        </>
      )}
    </AuthShell>
  );
}
