export interface ThemeTransitionOrigin {
  x: number;
  y: number;
}

export type ThemeTransitionEffect =
  | "ripple"
  | "organic"
  | "elliptic-wave"
  | "diagonal-sweep"
  | "diamond-prism"
  | "curtain-split";

const EFFECTS: readonly ThemeTransitionEffect[] = [
  "ripple",
  "organic",
  "elliptic-wave",
  "diagonal-sweep",
  "diamond-prism",
  "curtain-split",
];

let recentEffects: ThemeTransitionEffect[] = [];

type ViewTransitionLike = {
  ready: Promise<void>;
  finished: Promise<void>;
};

type DocumentWithViewTransition = Document & {
  startViewTransition?: (updateCallback: () => void | Promise<void>) => ViewTransitionLike;
};

/** Extract viewport pointer coordinates (or target element center) from a DOM/React event. */
export function getTransitionOrigin(
  event?: { clientX?: number; clientY?: number; currentTarget?: EventTarget | null } | null
): ThemeTransitionOrigin | undefined {
  if (!event || typeof window === "undefined") return undefined;
  if (
    typeof event.clientX === "number" &&
    typeof event.clientY === "number" &&
    (event.clientX !== 0 || event.clientY !== 0)
  ) {
    return { x: event.clientX, y: event.clientY };
  }
  const target = event.currentTarget;
  if (target && target instanceof Element) {
    const rect = target.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }
  return undefined;
}

/** Pick a random transition effect without repeating the previous two switches. */
export function pickThemeTransitionEffect(): ThemeTransitionEffect {
  const candidates = EFFECTS.filter((item) => !recentEffects.includes(item));
  const pool = candidates.length > 0 ? candidates : EFFECTS;
  const chosen = pool[Math.floor(Math.random() * pool.length)] ?? "ripple";
  recentEffects = [chosen, ...recentEffects].slice(0, 2);
  return chosen;
}

function buildOrganicPolygon(
  cx: number,
  cy: number,
  maxRadius: number,
  progress: number,
  phases: readonly [number, number, number],
  exponents: readonly number[]
): string {
  const count = exponents.length;
  const points: string[] = [];
  // Scale past maxRadius at completion so every concave valley clears the farthest corner.
  const endReach = maxRadius * 1.48;
  // Irregularity peaks mid-flight and smooths gently near completion.
  const wobble = Math.sin(progress * Math.PI);

  for (let i = 0; i < count; i += 1) {
    const angle = (i / count) * Math.PI * 2;
    const harmonic =
      0.24 * Math.sin(angle * 3 + phases[0]) +
      0.16 * Math.cos(angle * 5 + phases[1]) +
      0.12 * Math.sin(angle * 2 - phases[2]);
    const localProgress = Math.pow(progress, exponents[i]);
    const radius =
      progress <= 0
        ? 0
        : endReach * localProgress * (1 + harmonic * wobble);
    const px = cx + Math.cos(angle) * Math.max(0, radius);
    const py = cy + Math.sin(angle) * Math.max(0, radius);
    points.push(`${px.toFixed(1)}px ${py.toFixed(1)}px`);
  }
  return `polygon(${points.join(", ")})`;
}

function buildDiamondPolygon(
  cx: number,
  cy: number,
  radius: number,
  twistRad: number,
  starRatio: number
): string {
  const vertices = 8;
  const points: string[] = [];
  for (let i = 0; i < vertices; i += 1) {
    const angle = (i / vertices) * Math.PI * 2 + twistRad;
    const r = i % 2 === 0 ? radius : radius * starRatio;
    const px = cx + Math.cos(angle) * r;
    const py = cy + Math.sin(angle) * r;
    points.push(`${px.toFixed(1)}px ${py.toFixed(1)}px`);
  }
  return `polygon(${points.join(", ")})`;
}

function buildAnimationSpec(
  effect: ThemeTransitionEffect,
  x: number,
  y: number,
  vw: number,
  vh: number
): { keyframes: Keyframe[]; options: KeyframeAnimationOptions } {
  const maxRadius = Math.hypot(Math.max(x, vw - x), Math.max(y, vh - y));

  switch (effect) {
    case "ripple": {
      return {
        keyframes: [
          {
            clipPath: `circle(0px at ${x.toFixed(1)}px ${y.toFixed(1)}px)`,
            filter: "brightness(1.07) saturate(1.12)",
          },
          {
            clipPath: `circle(${(maxRadius * 0.42).toFixed(1)}px at ${x.toFixed(1)}px ${y.toFixed(1)}px)`,
            filter: "brightness(1.03) saturate(1.06)",
            offset: 0.45,
          },
          {
            clipPath: `circle(${(maxRadius * 1.06).toFixed(1)}px at ${x.toFixed(1)}px ${y.toFixed(1)}px)`,
            filter: "brightness(1) saturate(1)",
          },
        ],
        options: {
          duration: 680,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          pseudoElement: "::view-transition-new(root)",
        },
      };
    }

    case "organic": {
      const count = 24;
      const phases: [number, number, number] = [
        Math.random() * Math.PI * 2,
        Math.random() * Math.PI * 2,
        Math.random() * Math.PI * 2,
      ];
      // Distinct per-direction expansion speeds create true uneven interior ink spread.
      const exponents = Array.from({ length: count }, (_, idx) => {
        const theta = (idx / count) * Math.PI * 2;
        const drift = 0.28 * Math.sin(theta * 2 + phases[0]) + 0.18 * Math.cos(theta * 3 - phases[1]);
        return Math.max(0.55, Math.min(1.48, 0.96 + drift));
      });
      const steps = [0, 0.18, 0.38, 0.62, 0.84, 1];
      return {
        keyframes: steps.map((t, index) => ({
          clipPath: buildOrganicPolygon(x, y, maxRadius, t, phases, exponents),
          filter: index === 0 ? "brightness(1.06)" : index === steps.length - 1 ? "brightness(1)" : "brightness(1.02)",
          offset: t,
        })),
        options: {
          duration: 780,
          easing: "cubic-bezier(0.25, 0.9, 0.32, 1)",
          pseudoElement: "::view-transition-new(root)",
        },
      };
    }

    case "elliptic-wave": {
      const horizontalFirst = Math.random() > 0.5;
      const rxMid = maxRadius * (horizontalFirst ? 0.78 : 0.36);
      const ryMid = maxRadius * (horizontalFirst ? 0.36 : 0.78);
      const reach = maxRadius * 1.24;
      return {
        keyframes: [
          {
            clipPath: `ellipse(0px 0px at ${x.toFixed(1)}px ${y.toFixed(1)}px)`,
            filter: "brightness(1.06)",
          },
          {
            clipPath: `ellipse(${rxMid.toFixed(1)}px ${ryMid.toFixed(1)}px at ${x.toFixed(1)}px ${y.toFixed(1)}px)`,
            filter: "brightness(1.02)",
            offset: 0.48,
          },
          {
            clipPath: `ellipse(${reach.toFixed(1)}px ${reach.toFixed(1)}px at ${x.toFixed(1)}px ${y.toFixed(1)}px)`,
            filter: "brightness(1)",
          },
        ],
        options: {
          duration: 700,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          pseudoElement: "::view-transition-new(root)",
        },
      };
    }

    case "diagonal-sweep": {
      const fromRight = x > vw / 2;
      const fromBottom = y > vh / 2;
      const keyframes: Keyframe[] = fromRight
        ? fromBottom
          ? [
              { clipPath: "polygon(100% 100%, 100% 100%, 100% 100%, 100% 100%)" },
              { clipPath: "polygon(100% -28%, 100% 100%, -28% 100%, 42% 34%)", offset: 0.52 },
              { clipPath: "polygon(-45% -45%, 100% -45%, 100% 100%, -45% 100%)" },
            ]
          : [
              { clipPath: "polygon(100% 0%, 100% 0%, 100% 0%, 100% 0%)" },
              { clipPath: "polygon(-18% 0%, 100% 0%, 100% 118%, 34% 62%)", offset: 0.52 },
              { clipPath: "polygon(-45% 0%, 100% 0%, 100% 145%, -45% 145%)" },
            ]
        : fromBottom
          ? [
              { clipPath: "polygon(0% 100%, 0% 100%, 0% 100%, 0% 100%)" },
              { clipPath: "polygon(0% -22%, 62% 38%, 122% 100%, 0% 100%)", offset: 0.52 },
              { clipPath: "polygon(0% -45%, 145% -45%, 145% 100%, 0% 100%)" },
            ]
          : [
              { clipPath: "polygon(0% 0%, 0% 0%, 0% 0%, 0% 0%)" },
              { clipPath: "polygon(0% 0%, 118% 0%, 64% 62%, 0% 118%)", offset: 0.52 },
              { clipPath: "polygon(0% 0%, 145% 0%, 145% 145%, 0% 145%)" },
            ];
      return {
        keyframes,
        options: {
          duration: 660,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          pseudoElement: "::view-transition-new(root)",
        },
      };
    }

    case "diamond-prism": {
      const endRadius = maxRadius * 1.55;
      const startTwist = (Math.random() - 0.5) * 0.5;
      return {
        keyframes: [
          {
            clipPath: buildDiamondPolygon(x, y, 0, startTwist, 0.42),
            filter: "brightness(1.08)",
          },
          {
            clipPath: buildDiamondPolygon(x, y, endRadius * 0.44, startTwist + 0.35, 0.58),
            filter: "brightness(1.03)",
            offset: 0.48,
          },
          {
            clipPath: buildDiamondPolygon(x, y, endRadius, startTwist + 0.78, 0.92),
            filter: "brightness(1)",
          },
        ],
        options: {
          duration: 720,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          pseudoElement: "::view-transition-new(root)",
        },
      };
    }

    case "curtain-split": {
      const vertical = Math.random() > 0.45;
      const pctX = Math.max(8, Math.min(92, (x / Math.max(1, vw)) * 100));
      const pctY = Math.max(8, Math.min(92, (y / Math.max(1, vh)) * 100));
      const keyframes: Keyframe[] = vertical
        ? [
            { clipPath: `polygon(${pctX}% 0%, ${pctX}% 0%, ${pctX}% 100%, ${pctX}% 100%)` },
            {
              clipPath: `polygon(${Math.max(0, pctX - 24)}% 0%, ${Math.min(100, pctX + 34)}% 0%, ${Math.min(100, pctX + 24)}% 100%, ${Math.max(0, pctX - 34)}% 100%)`,
              offset: 0.48,
            },
            { clipPath: "polygon(0% 0%, 100% 0%, 100% 100%, 0% 100%)" },
          ]
        : [
            { clipPath: `polygon(0% ${pctY}%, 100% ${pctY}%, 100% ${pctY}%, 0% ${pctY}%)` },
            {
              clipPath: `polygon(0% ${Math.max(0, pctY - 32)}%, 100% ${Math.max(0, pctY - 20)}%, 100% ${Math.min(100, pctY + 32)}%, 0% ${Math.min(100, pctY + 20)}%)`,
              offset: 0.48,
            },
            { clipPath: "polygon(0% 0%, 100% 0%, 100% 100%, 0% 100%)" },
          ];
      return {
        keyframes,
        options: {
          duration: 640,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          pseudoElement: "::view-transition-new(root)",
        },
      };
    }
  }
}

/**
 * Run a theme or palette switch with a randomized GPU View Transition effect
 * anchored at the interaction origin, falling back to a smooth CSS color fade.
 */
export function runThemeTransition(
  apply: () => void,
  origin?: ThemeTransitionOrigin,
  preferredEffect?: ThemeTransitionEffect
): ThemeTransitionEffect | "fade" {
  if (typeof document === "undefined" || typeof window === "undefined") {
    apply();
    return "fade";
  }

  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  const doc = document as DocumentWithViewTransition;

  if (reducedMotion || typeof doc.startViewTransition !== "function") {
    const root = document.documentElement;
    root.classList.add("nya-theme-transition");
    apply();
    window.setTimeout(() => {
      root.classList.remove("nya-theme-transition");
    }, 420);
    return "fade";
  }

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const x = origin?.x ?? vw - 56;
  const y = origin?.y ?? 28;
  const effect = preferredEffect ?? pickThemeTransitionEffect();
  const root = document.documentElement;

  root.dataset.nyaThemeTransition = effect;
  const transition = doc.startViewTransition(() => {
    apply();
  });

  transition.ready
    .then(() => {
      const { keyframes, options } = buildAnimationSpec(effect, x, y, vw, vh);
      document.documentElement.animate(keyframes, options);
    })
    .catch(() => {
      /* ignore aborted/skipped view transitions */
    });

  transition.finished
    .finally(() => {
      if (root.dataset.nyaThemeTransition === effect) {
        delete root.dataset.nyaThemeTransition;
      }
    })
    .catch(() => {
      /* ignore */
    });

  return effect;
}
