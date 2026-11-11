export const memberHue = (handle: string) =>
  [...handle].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 17);
// Who wrote a message of a former team or specialist, shown above it.
export function MemberBadge({
  handle,
  name,
}: {
  handle: string;
  name?: string;
}) {
  return (
    <span
      className="member-badge"
      style={{ "--member-hue": memberHue(handle) } as any}
      title={name}
    >
      @{handle}
    </span>
  );
}
