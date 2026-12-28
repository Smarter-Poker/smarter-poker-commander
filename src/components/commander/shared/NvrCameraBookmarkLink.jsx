import { Video } from 'lucide-react';

export default function NvrCameraBookmarkLink({
  clipUrl,
  testId = 'nvr-camera-bookmark-link',
  fullWidth = false,
}) {
  if (typeof clipUrl !== 'string' || !clipUrl.startsWith('https://')) {
    return null;
  }
  return (
    <a
      href={clipUrl}
      target="_blank"
      rel="noopener noreferrer"
      data-testid={testId}
      className={`${
        fullWidth ? 'w-full justify-center' : 'inline-flex'
      } min-h-[44px] px-3 py-2 rounded-lg bg-[#102238] border border-[#0C55C0] hover:bg-[#1054AE]/25 text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5`}
    >
      <Video className="w-3.5 h-3.5" aria-hidden="true" />
      Open Camera (T-30s)
    </a>
  );
}
