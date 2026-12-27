export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 64 64" width={size} height={size}>
      <rect width="64" height="64" rx="14" fill="currentColor" />
      <path d="M12 19c11 0 12 26 24 26 7 0 10-6 16-14M12 33c11 0 13 12 23 12" fill="none" stroke="white" strokeWidth="6" strokeLinecap="round" />
    </svg>
  );
}
