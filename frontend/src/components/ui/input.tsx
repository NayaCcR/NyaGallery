"use client";

import { forwardRef, useState, type InputHTMLAttributes } from "react";
import { Eye, EyeOff } from "lucide-react";
import { cn } from "@/lib/utils";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  hidePasswordToggle?: boolean;
  showPasswordLabel?: string;
  hidePasswordLabel?: string;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  (
    {
      className,
      type = "text",
      hidePasswordToggle = false,
      showPasswordLabel = "Show password",
      hidePasswordLabel = "Hide password",
      disabled,
      ...props
    },
    ref
  ) => {
    const [revealed, setRevealed] = useState(false);
    const isPassword = type === "password" && !hidePasswordToggle;
    const resolvedType = isPassword ? (revealed ? "text" : "password") : type;

    const field = (
      <input
        ref={ref}
        type={resolvedType}
        disabled={disabled}
        className={cn(
          "nya-input-alive flex h-9 w-full rounded-lg border border-input bg-background px-3 py-1 text-sm shadow-sm",
          "placeholder:text-muted-foreground",
          "disabled:cursor-not-allowed disabled:opacity-50",
          isPassword && "pr-9",
          className
        )}
        {...props}
      />
    );

    if (!isPassword) return field;

    return (
      <div className="relative w-full">
        {field}
        <button
          type="button"
          tabIndex={-1}
          disabled={disabled}
          aria-pressed={revealed}
          aria-label={revealed ? hidePasswordLabel : showPasswordLabel}
          title={revealed ? hidePasswordLabel : showPasswordLabel}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setRevealed((prev) => !prev)}
          className="focus-ring absolute right-1.5 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-md text-muted-foreground transition-all duration-150 hover:bg-muted/80 hover:text-foreground active:scale-90 disabled:pointer-events-none disabled:opacity-40"
        >
          {revealed ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
        </button>
      </div>
    );
  }
);
Input.displayName = "Input";
