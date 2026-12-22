import clsx from "clsx";

export function Logo({ className }: { className?: string }) {
  return (
    <span
      className={clsx(
        "font-mono font-bold tracking-tight text-primary text-lg",
        className,
      )}
    >
      NoMoXcel
    </span>
  );
}
