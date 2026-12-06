const icons = {
  attachment:
    "M21.4 11.5 12 20.9a5 5 0 0 1-7.1-7.1l9.4-9.4a3.3 3.3 0 0 1 4.7 4.7l-9.4 9.4a1.7 1.7 0 0 1-2.4-2.4l8.7-8.7",
  document:
    "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zm0 0v6h6M8 13h8m-8 4h8",
  image: "M3 4h18v16H3zM3 16l5-5 4 4 3-3 6 6M16 8h.01",
  close: "M6 6l12 12M18 6 6 18",
  failure: "M12 8v4m0 4h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z",
} as const;

export function DraftFileIcon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}
