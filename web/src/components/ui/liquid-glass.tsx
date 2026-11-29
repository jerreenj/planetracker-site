import {
  useEffect,
  useRef,
  type ComponentPropsWithoutRef,
  type ElementType,
  type ReactNode,
} from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import "./liquid-glass.css";

/**
 * Planetracker's glass, distilled from the two reference components in this
 * folder: the rim, edge light, gloss and frost of `glassy-dashboard` and the
 * material variables (frost, saturation, edge) of
 * `adjustable-glass-dashboard`, retuned for dark glass over the live globe.
 *
 * The material is plain CSS (liquid-glass.css) so the scroll engine can
 * animate any `.glass` element directly.
 */

type SurfaceProps<T extends ElementType> = {
  as?: T;
  /** panel: cards and sheets · bar: top bar and docks · chip: small floating labels */
  variant?: "panel" | "bar" | "chip";
  className?: string;
  children?: ReactNode;
} & Omit<ComponentPropsWithoutRef<T>, "as" | "className" | "children">;

export function GlassSurface<T extends ElementType = "div">({
  as,
  variant = "panel",
  className,
  children,
  ...rest
}: SurfaceProps<T>) {
  const Tag = (as ?? "div") as ElementType;
  return (
    <Tag className={cn("glass", variant !== "panel" && `glass-${variant}`, className)} {...rest}>
      {children}
    </Tag>
  );
}

export type DockItem = { id: string; href: string; label: string; short?: string; icon: LucideIcon };

/**
 * A glass dock with a sliding indicator (from glassy-dashboard's Dock).
 * `orientation="vertical"` sits on the right edge on desktop; the bottom
 * dock is the phone layout.
 */
export function GlassDock({
  items,
  active,
  visible = true,
  orientation = "horizontal",
  label,
  className,
}: {
  items: DockItem[];
  active: string | null;
  visible?: boolean;
  orientation?: "horizontal" | "vertical";
  label: string;
  className?: string;
}) {
  const nav = useRef<HTMLElement>(null);
  const marker = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const container = nav.current;
    const indicator = marker.current;
    if (!container || !indicator) return;
    const adjust = () => {
      const current = container.querySelector<HTMLElement>('[aria-current="step"]');
      if (!current) {
        indicator.dataset.ready = "false";
        return;
      }
      indicator.style.width = `${current.offsetWidth}px`;
      indicator.style.height = `${current.offsetHeight}px`;
      indicator.style.transform = `translate(${current.offsetLeft}px, ${current.offsetTop}px)`;
      indicator.dataset.ready = "true";
    };
    const observer = new ResizeObserver(adjust);
    observer.observe(container);
    container.querySelectorAll("a").forEach((link) => observer.observe(link));
    adjust();
    return () => observer.disconnect();
  }, [active]);

  return (
    <nav
      ref={nav}
      aria-label={label}
      data-visible={visible}
      className={cn("glass glass-bar lg-dock", orientation === "vertical" ? "lg-dock-v" : "lg-dock-h", className)}
    >
      <span ref={marker} className="lg-dock-indicator" aria-hidden="true" />
      {items.map(({ id, href, label: text, short, icon: Icon }) => (
        <a key={id} href={href} aria-current={active === id ? "step" : undefined} tabIndex={visible ? undefined : -1}>
          <Icon aria-hidden="true" />
          <span className="lg-dock-text">{text}</span>
          <span className="lg-dock-short" aria-hidden="true">{short ?? text}</span>
        </a>
      ))}
    </nav>
  );
}

/**
 * The prompt pill from glassy-dashboard's top bar. Here it asks the question
 * the next scene answers, and jumps there; the text retypes on every change.
 */
export function AskPill({
  prompt,
  href,
  hint,
  icon: Icon,
  trailing: Trailing,
}: {
  prompt: string;
  href: string;
  hint: string;
  icon: LucideIcon;
  trailing: LucideIcon;
}) {
  return (
    <a className="lg-ask" href={href} aria-label={`${prompt} ${hint}`}>
      <span className="lg-ask-mark" aria-hidden="true">
        <Icon />
      </span>
      <span className="lg-ask-prompt" key={prompt} aria-hidden="true">
        {prompt}
      </span>
      <span className="lg-ask-go" aria-hidden="true">
        <Trailing />
      </span>
    </a>
  );
}
