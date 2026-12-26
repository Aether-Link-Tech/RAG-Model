import { isFollowed, type UploadItem } from '../hooks/useUploadQueue';

/**
 * The line under a file in the upload lists. While the file is sent it shows the real percentage,
 * from 0 to 100. The server does not report a percentage for the steps after that (saving, scanning,
 * reading), so the line then moves without a number.
 */
export default function UploadProgress({ item }: { item: UploadItem }) {
  if (item.status !== 'uploading' && !isFollowed(item)) return null;
  const percent = Math.max(0, Math.min(100, Math.round(item.progress)));
  const sending = item.status === 'uploading' && percent < 100;

  if (!sending) return <div className="upload-line upload-line--working" aria-hidden="true" />;
  return (
    <div className="upload-line-row">
      <div
        className="upload-line"
        role="progressbar"
        aria-label={`Uploading ${item.name}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <span style={{ transform: `scaleX(${percent / 100})` }} />
      </div>
      <strong>{percent}%</strong>
    </div>
  );
}
