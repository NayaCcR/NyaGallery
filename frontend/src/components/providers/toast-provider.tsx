"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Bell, CheckCircle2, Info, X, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";

type ToastVariant = "default" | "success" | "error" | "notification";

type Toast = {
  id: number;
  message: string;
  variant: ToastVariant;
  title?: string;
  href?: string;
  durationMs: number;
  leaving?: boolean;
};

type ToastOptions = { title?: string; href?: string; durationMs?: number };

type ToastContextValue = {
  push: (message: string, variant?: ToastVariant, options?: ToastOptions) => void;
  success: (message: string) => void;
  error: (message: string) => void;
  notify: (message: string, options?: ToastOptions) => void;
};

const ToastContext = createContext<ToastContextValue | null>(null);
const MAX_VISIBLE = 4;
const EXIT_MS = 280;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const remove = useCallback((id: number) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  }, []);

  const dismiss = useCallback(
    (id: number) => {
      setToasts((prev) =>
        prev.map((toast) => (toast.id === id ? { ...toast, leaving: true } : toast))
      );
      window.setTimeout(() => remove(id), EXIT_MS);
    },
    [remove]
  );

  const push = useCallback(
    (message: string, variant: ToastVariant = "default", options: ToastOptions = {}) => {
      const id = Date.now() + Math.floor(Math.random() * 1000);
      const durationMs =
        options.durationMs ??
        (variant === "error" ? 6000 : variant === "notification" ? 8000 : 3500);
      setToasts((prev) =>
        [...prev, { id, message, variant, title: options.title, href: options.href, durationMs }].slice(
          -MAX_VISIBLE
        )
      );
    },
    []
  );

  const value = useMemo<ToastContextValue>(
    () => ({
      push,
      success: (message: string) => push(message, "success"),
      error: (message: string) => push(message, "error"),
      notify: (message: string, options?: ToastOptions) => push(message, "notification", options),
    }),
    [push]
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      {/* Top-right stack below the 64px header so it never covers the header controls. */}
      <div
        aria-live="polite"
        className="pointer-events-none fixed right-3 top-[4.5rem] z-50 flex w-[min(22rem,calc(100vw-1.5rem))] flex-col items-stretch gap-2 sm:right-4"
      >
        {toasts.map((toast) => (
          <ToastCard key={toast.id} toast={toast} onDismiss={() => dismiss(toast.id)} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

function ToastCard({ toast, onDismiss }: { toast: Toast; onDismiss: () => void }) {
  const remainingRef = useRef(toast.durationMs);
  const startedAtRef = useRef<number>(Date.now());
  const timerRef = useRef<number | null>(null);

  const startTimer = useCallback(() => {
    if (toast.leaving) return;
    startedAtRef.current = Date.now();
    timerRef.current = window.setTimeout(onDismiss, Math.max(200, remainingRef.current));
  }, [onDismiss, toast.leaving]);

  const pauseTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
      remainingRef.current = Math.max(0, remainingRef.current - (Date.now() - startedAtRef.current));
    }
  }, []);

  useEffect(() => {
    startTimer();
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, [startTimer]);

  const Icon =
    toast.variant === "success"
      ? CheckCircle2
      : toast.variant === "error"
        ? XCircle
        : toast.variant === "notification"
          ? Bell
          : Info;

  const body = (
    <div className="flex min-w-0 flex-1 items-start gap-2.5">
      <Icon
        className={cn(
          "mt-0.5 h-4 w-4 shrink-0",
          toast.variant === "success" && "text-emerald-500",
          toast.variant === "error" && "text-destructive",
          toast.variant === "notification" && "text-primary",
          toast.variant === "default" && "text-muted-foreground"
        )}
      />
      <div className="min-w-0 flex-1">
        {toast.title && <div className="truncate text-xs font-medium text-muted-foreground">{toast.title}</div>}
        <div className="break-words text-sm leading-5">{toast.message}</div>
      </div>
    </div>
  );

  return (
    <div
      role={toast.variant === "error" ? "alert" : "status"}
      onMouseEnter={pauseTimer}
      onMouseLeave={startTimer}
      className={cn(
        "group nya-glass-float pointer-events-auto relative overflow-hidden rounded-xl px-3 py-2.5 text-card-foreground transition-all duration-300 ease-[cubic-bezier(.16,1,.3,1)]",
        toast.leaving ? "translate-x-8 scale-95 opacity-0" : "animate-slide-in-right",
        toast.variant === "success" && "border-emerald-500/40",
        toast.variant === "error" && "border-destructive/45",
        toast.variant === "notification" && "border-primary/40",
        toast.variant === "default" && "border-border/80"
      )}
    >
      <div className="flex items-start gap-2">
        {toast.href ? (
          <Link href={toast.href} onClick={onDismiss} className="flex min-w-0 flex-1 hover:opacity-90">
            {body}
          </Link>
        ) : (
          body
        )}
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="-mr-1 grid h-6 w-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-ring"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <span
        aria-hidden="true"
        style={{ ["--toast-duration" as string]: `${toast.durationMs}ms` }}
        className={cn(
          "nya-toast-bar absolute inset-x-0 bottom-0 h-[2px] opacity-65",
          toast.variant === "success" && "bg-emerald-500",
          toast.variant === "error" && "bg-destructive",
          toast.variant === "notification" && "bg-primary",
          toast.variant === "default" && "bg-muted-foreground/60"
        )}
      />
    </div>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}
