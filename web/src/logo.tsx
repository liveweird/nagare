export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 64 64" width={size} height={size}>
      <use href="/nagare-logo.svg#nagare-logo" />
    </svg>
  );
}
