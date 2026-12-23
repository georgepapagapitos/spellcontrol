import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { IconButton } from '@/components/shared/Button';

/** How long the message holds your tools before it puts itself away. */
export const NOTICE_EXPIRE_MS = 45_000;

/**
 * The lost-tap message inside your own panel. The caller keys it by the loss
 * count, so each loss is inserted as a new alert. It goes on its own after
 * `NOTICE_EXPIRE_MS`, never while it has focus or the pointer is on it.
 */
export function LostTapNotice({
  message,
  onDismiss,
  onExpire,
}: {
  message: string;
  onDismiss: () => void;
  onExpire: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const held = hovered || focused;

  // `onExpire` is new on every render; the clock runs from the message.
  const expire = useRef(onExpire);
  useEffect(() => {
    expire.current = onExpire;
  });
  useEffect(() => {
    if (held) return;
    const timer = setTimeout(() => expire.current(), NOTICE_EXPIRE_MS);
    return () => clearTimeout(timer);
  }, [held, message]);

  return (
    <div
      className="ogv-error"
      role="alert"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <span>{message}</span>
      <IconButton
        className="ogv-error-close"
        label="Dismiss"
        onClick={onDismiss}
        icon={<X width={16} height={16} strokeWidth={2} />}
      />
    </div>
  );
}
