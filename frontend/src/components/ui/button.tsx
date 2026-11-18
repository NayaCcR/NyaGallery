"use client";

import { Slot } from "@/components/ui/slot";
import { forwardRef, type ButtonHTMLAttributes, type PointerEvent } from "react";
import { cn } from "@/lib/utils";

type Variant = "default" | "secondary" | "outline" | "ghost" | "destructive" | "link";
type Size = "sm" | "md" | "lg" | "icon";

const VARIANT: Record<Variant, string> = {
  default:
    "nya-btn-spring button-glow-primary bg-primary text-primary-foreground hover:bg-primary/90 shadow-sm",
  secondary:
    "nya-btn-spring button-glow-secondary bg-secondary text-secondary-foreground hover:bg-secondary/85",
  outline:
    "nya-btn-spring button-glow-secondary border border-input bg-transparent hover:border-primary/45 hover:bg-accent hover:text-accent-foreground",
  ghost:
    "nya-btn-spring control-glow hover:bg-accent hover:text-accent-foreground",
  destructive:
    "nya-btn-spring bg-destructive text-destructive-foreground hover:bg-destructive/90 shadow-sm",
  link: "text-primary underline-offset-4 hover:underline",
};

const SIZE: Record<Size, string> = {
  sm: "h-8 px-3 text-sm rounded-lg",
  md: "h-9 px-4 text-sm rounded-lg",
  lg: "h-10 px-5 text-sm rounded-lg",
  icon: "h-9 w-9 rounded-lg",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  asChild?: boolean;
  magnetic?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant = "default",
      size = "md",
      asChild,
      magnetic = variant !== "link",
      onPointerMove,
      onPointerLeave,
      ...props
    },
    ref
  ) => {
    const Comp = asChild ? Slot : "button";

    const handlePointerMove = (event: PointerEvent<HTMLButtonElement>) => {
      onPointerMove?.(event);
      if (!magnetic || event.pointerType === "touch") return;
      const el = event.currentTarget;
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const dx = (x / rect.width - 0.5) * 7;
      const dy = (y / rect.height - 0.5) * 6;
      el.dataset.magnet = "true";
      el.style.setProperty("--nya-mx", `${x.toFixed(1)}px`);
      el.style.setProperty("--nya-my", `${y.toFixed(1)}px`);
      el.style.setProperty("--nya-tx", `${dx.toFixed(2)}px`);
      el.style.setProperty("--nya-ty", `${dy.toFixed(2)}px`);
    };

    const handlePointerLeave = (event: PointerEvent<HTMLButtonElement>) => {
      onPointerLeave?.(event);
      if (!magnetic) return;
      const el = event.currentTarget;
      delete el.dataset.magnet;
      el.style.setProperty("--nya-tx", "0px");
      el.style.setProperty("--nya-ty", "0px");
    };

    return (
      <Comp
        ref={ref as never}
        onPointerMove={handlePointerMove as never}
        onPointerLeave={handlePointerLeave as never}
        className={cn(
          "inline-flex items-center justify-center gap-2 whitespace-nowrap font-medium focus-ring disabled:pointer-events-none disabled:opacity-50",
          VARIANT[variant],
          SIZE[size],
          className
        )}
        {...props}
      />
    );
  }
);
Button.displayName = "Button";
