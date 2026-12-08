export function LinkIcon({ size }: { size: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m9 15 6-6 M8 10l-2 2a4.25 4.25 0 0 0 6 6l2-2 M10 8l2-2a4.25 4.25 0 0 1 6 6l-2 2" />
    </svg>
  );
}
