import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <div className="bg-background flex min-h-screen flex-col items-center justify-center px-6 text-center">
      <p aria-hidden className="text-primary/20 font-serif text-[120px] leading-none font-medium select-none">
        404
      </p>
      <h1 className="mt-4 font-serif text-2xl font-medium">This page isn&apos;t here</h1>
      <p className="text-muted-foreground mt-2 max-w-sm text-sm">
        The address may be wrong, or the page has moved. Your data is not affected.
      </p>
      <Button asChild className="mt-6">
        <Link href="/pf/dashboard">Go to Overview</Link>
      </Button>
    </div>
  );
}
