import { cn } from "@/lib/utils";

interface PageHeaderProps {
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}

export function PageHeader({ title, description, action, className }: PageHeaderProps) {
  return (
    <div
      className={cn(
        "page-header sticky top-0 z-10 w-full border-b border-border/40 backdrop-blur-sm bg-background/95",
        className
      )}
    >
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between md:px-8">
        <div className="min-w-0">
          <h1 className="font-serif text-2xl font-medium text-foreground leading-tight">{title}</h1>
          {description && (
            <p className="text-muted-foreground mt-1 max-w-2xl text-sm leading-snug">{description}</p>
          )}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
    </div>
  );
}
