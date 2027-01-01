/** The Parewa pigeon, drawn for this project. */
export function Mark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <path
        fill="currentColor"
        d="M28.4 9.5 25.9 7.7C25.3 5.5 23.7 4.3 21.8 4.3c-2.6 0-4.2 1.9-4.5 4.3-.3 2-1.7 3.3-3.7 4.6L2.6 21.3c-.6.5-.3 1.4.5 1.4l7.3-.1c2.2 2.6 5.2 4 8.4 3.6 5.1-.6 8.5-4.8 8.2-9.6-.1-2.2-1-3.7-1.2-5.8z"
      />
      <path className="mark-wing" fill="none" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" d="M9.3 19.6 16 14.7c.4 3.6 2.8 5.6 6.4 5.3" />
      <circle className="mark-eye" cx="22.4" cy="8.3" r="1.05" />
    </svg>
  );
}
