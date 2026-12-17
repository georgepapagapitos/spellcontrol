import { useEffect, useRef } from 'react';
import { ListPlus, RotateCcw, X } from 'lucide-react';
import { Button } from '@/components/shared/Button';

/**
 * The scanner's error state, in place of the camera. Its buttons are the only
 * way on, so focus moves to the first (Close) as it shows, as a dialog's would:
 * a keyboard or screen reader user starts there rather than on the page behind.
 * With no camera at all, Retry cannot help, so the next step is the action
 * that does work, Add from list, where the caller offers it (overlay audit
 * P3-3, STYLE_GUIDE "Where a retry cannot work there is no Retry"). A camera
 * that will not start is a device error, not a failed load, so this is not
 * LoadError (STYLE_GUIDE "A failed LOAD is LoadError").
 */
export function ScannerError({
  message,
  noCamera,
  onClose,
  onRetry,
  onAddFromList,
}: {
  message: string;
  noCamera: boolean;
  onClose: () => void;
  onRetry: () => void;
  onAddFromList?: () => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('button')?.focus();
  }, []);

  return (
    <div className="scanner-error" role="alert" ref={ref}>
      <p>{message}</p>
      <div className="scanner-error-actions">
        <Button onClick={onClose} icon={<X width={14} height={14} strokeWidth={1.8} />}>
          Close
        </Button>
        {noCamera ? (
          onAddFromList && (
            <Button
              variant="primary"
              onClick={onAddFromList}
              icon={<ListPlus width={14} height={14} strokeWidth={1.8} />}
            >
              Add from list
            </Button>
          )
        ) : (
          <Button
            variant="primary"
            onClick={onRetry}
            icon={<RotateCcw width={14} height={14} strokeWidth={1.8} />}
          >
            Retry
          </Button>
        )}
      </div>
    </div>
  );
}
